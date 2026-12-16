import * as acp from "@agentclientprotocol/sdk";
import { lookServer } from "../lib/live";
import { withTimeout } from "../lib/timeout";
import {
  applySavedOptions,
  OPTION_CAPABILITIES,
  toAgentOptions,
  type AgentOption,
} from "./options";
import { openSession } from "./openSession";
import { spawnAgentProcess, type AgentProcess } from "./processBridge";
import { NotSignedIn, signInMessage } from "./signIn";
import type {
  AgentConfig,
  AgentDriver,
  AgentHandlers,
  AgentSession,
  AgentUpdate,
  PromptPart,
} from "./types";

const CLIENT_INFO = { name: "squint", title: "Squint", version: "0.1.0" };

/**
 * How long an agent gets to start and open a session when Squint reads its
 * options. The first run of an `npx` adapter downloads it, which can be slow.
 */
const READ_LIMIT_MS = 2 * 60_000;

/**
 * Connects to an agent process over the Agent Client Protocol. Without
 * handlers, updates are ignored and permission requests are cancelled.
 */
function connect(proc: AgentProcess, handlers?: AgentHandlers) {
  const state = { sessionId: null as string | null };
  const app = acp
    .client({ name: "squint" })
    .onNotification("session/update", ({ params }) => {
      if (!handlers || params.sessionId !== state.sessionId) return;
      const update = toChatUpdate(params.update);
      if (update) handlers.onUpdate(update);
    })
    .onRequest("session/request_permission", async ({ params }) => {
      const optionId = handlers
        ? await handlers.onPermission({
            title: params.toolCall.title ?? "Use a tool",
            choices: params.options.map((o) => ({
              optionId: o.optionId,
              name: o.name,
              kind: o.kind,
            })),
          })
        : null;
      return {
        outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" },
      };
    });
  const conn = app.connect(acp.ndJsonStream(proc.input, proc.output));

  const initialize = () =>
    conn.agent.request<acp.InitializeResponse, acp.InitializeRequest>("initialize", {
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        session: OPTION_CAPABILITIES,
      },
      clientInfo: CLIENT_INFO,
    });

  const newSession = async (cwd: string, mcpServers: acp.McpServer[]) => {
    const created = await conn.agent.request<acp.NewSessionResponse, acp.NewSessionRequest>(
      "session/new",
      { cwd, mcpServers },
    );
    state.sessionId = created.sessionId;
    return created;
  };

  /** Picks up an earlier session; the agent keeps what was said. */
  const resumeSession = async (sessionId: string, cwd: string, mcpServers: acp.McpServer[]) => {
    const res = await conn.agent.request<acp.ResumeSessionResponse, acp.ResumeSessionRequest>(
      "session/resume",
      { sessionId, cwd, mcpServers },
    );
    state.sessionId = sessionId;
    return { sessionId, configOptions: res.configOptions };
  };

  /**
   * Loads an earlier session. The agent replays the conversation first, which
   * Squint already shows, so it's dropped: the session isn't the one updates
   * are shown for until the load finishes.
   */
  const loadSession = async (sessionId: string, cwd: string, mcpServers: acp.McpServer[]) => {
    const res = await conn.agent.request<acp.LoadSessionResponse, acp.LoadSessionRequest>(
      "session/load",
      { sessionId, cwd, mcpServers },
    );
    state.sessionId = sessionId;
    return { sessionId, configOptions: res.configOptions };
  };

  return { conn, initialize, newSession, resumeSession, loadSession };
}

function failure(err: unknown, proc: AgentProcess, agent: AgentConfig): Error {
  const signIn = signInMessage(agent, err);
  if (signIn) return new NotSignedIn(signIn);
  const detail = proc.stderrTail();
  return new Error(detail ? `${errorText(err)}\n${detail}` : errorText(err));
}

/**
 * Starts an agent over the Agent Client Protocol: spawns its adapter, runs
 * `initialize`, picks up the session `resumeId` or opens a new one, sets the
 * options saved for it, and maps `session/update` into chat updates.
 */
export const acpDriver: AgentDriver = async (agent, cwd, handlers, resumeId) => {
  const proc = await spawnAgentProcess(agent.command, agent.args, cwd);
  let closing = false;
  const { conn, initialize, newSession, resumeSession, loadSession } = connect(proc, handlers);

  void proc.exited.then((code) => {
    conn.close();
    if (closing) return;
    const detail = proc.stderrTail();
    handlers.onExit(
      `${agent.name} stopped${code === null ? "" : ` (exit code ${code})`}.` +
        (detail ? `\n${detail}` : ""),
    );
  });

  try {
    const init = await initialize();
    // Squint's `look` tool lets the agent see the selected region live.
    const look = await lookServer().catch(() => null);
    const mcpServers: acp.McpServer[] = look
      ? [{ name: "squint", command: look.command, args: look.args, env: [] }]
      : [];
    const caps = init.agentCapabilities;
    const { how, session: created } = await openSession<{
      sessionId: string;
      configOptions?: acp.SessionConfigOption[] | null;
    }>({
      resume:
        resumeId && caps?.sessionCapabilities?.resume
          ? () => resumeSession(resumeId, cwd, mcpServers)
          : undefined,
      load: resumeId && caps?.loadSession ? () => loadSession(resumeId, cwd, mcpServers) : undefined,
      create: () => newSession(cwd, mcpServers),
    });
    const id = created.sessionId;

    const notes = await applySavedOptions(
      agent.options,
      toAgentOptions(created.configOptions),
      async (option, value) => {
        const res = await conn.agent.request<
          acp.SetSessionConfigOptionResponse,
          acp.SetSessionConfigOptionRequest
        >(
          "session/set_config_option",
          typeof value === "boolean"
            ? { sessionId: id, configId: option.id, type: "boolean", value }
            : { sessionId: id, configId: option.id, value },
        );
        return toAgentOptions(res.configOptions);
      },
    );

    const session: AgentSession = {
      id,
      opened: how,
      supportsImages: Boolean(init.agentCapabilities?.promptCapabilities?.image),
      notes,
      async prompt(parts) {
        const res = await conn.agent.request("session/prompt", {
          sessionId: id,
          prompt: parts.map(toContentBlock),
        });
        return res.stopReason;
      },
      async cancel() {
        await conn.agent.notify("session/cancel", { sessionId: id });
      },
      close() {
        closing = true;
        conn.close();
        void proc.kill();
      },
    };
    return session;
  } catch (err) {
    closing = true;
    conn.close();
    await proc.kill();
    throw failure(err, proc, agent);
  }
};

/**
 * Starts the agent just long enough to open a session and read the options it
 * offers (model, effort and so on), then stops it. Sends no prompt.
 */
export async function readAgentOptions(agent: AgentConfig, cwd: string): Promise<AgentOption[]> {
  const proc = await spawnAgentProcess(agent.command, agent.args, cwd);
  const { conn, initialize, newSession } = connect(proc);
  const read = async () => {
    await initialize();
    const created = await newSession(cwd, []);
    return toAgentOptions(created.configOptions);
  };
  try {
    // Agents are read one at a time, so a stuck one would hold up the rest.
    return await withTimeout(
      read(),
      READ_LIMIT_MS,
      `${agent.name} didn't answer within 2 minutes, so Squint stopped it.`,
    );
  } catch (err) {
    throw failure(err, proc, agent);
  } finally {
    conn.close();
    await proc.kill();
  }
}

function toContentBlock(part: PromptPart): acp.ContentBlock {
  switch (part.type) {
    case "text":
      return { type: "text", text: part.text };
    case "image":
      return { type: "image", data: part.base64, mimeType: part.mimeType };
    case "file":
      return {
        type: "resource_link",
        uri: `file://${part.path}`,
        name: part.name,
        mimeType: part.mimeType,
      };
  }
}

function toChatUpdate(u: acp.SessionUpdate): AgentUpdate | null {
  switch (u.sessionUpdate) {
    case "agent_message_chunk":
      return u.content.type === "text" ? { type: "text", text: u.content.text } : null;
    case "tool_call":
      return {
        type: "tool",
        id: u.toolCallId,
        title: u.title,
        status: u.status ?? "pending",
        toolKind: u.kind,
      };
    case "tool_call_update":
      return {
        type: "tool",
        id: u.toolCallId,
        title: u.title ?? undefined,
        status: u.status ?? undefined,
        toolKind: u.kind ?? undefined,
      };
    default:
      return null;
  }
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "object" && err && "message" in err) return String(err.message);
  return String(err);
}
