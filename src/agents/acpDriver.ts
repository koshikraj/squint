import * as acp from "@agentclientprotocol/sdk";
import { lookServer } from "../lib/live";
import { spawnAgentProcess } from "./processBridge";
import type { AgentDriver, AgentSession, AgentUpdate, PromptPart } from "./types";

const CLIENT_INFO = { name: "squint", title: "Squint", version: "0.1.0" };

/**
 * Starts an agent over the Agent Client Protocol: spawns its adapter, runs
 * `initialize` and `session/new`, and maps `session/update` into chat updates.
 */
export const acpDriver: AgentDriver = async (agent, cwd, handlers) => {
  const proc = await spawnAgentProcess(agent.command, agent.args, cwd);
  let sessionId: string | null = null;
  let closing = false;

  const app = acp
    .client({ name: "squint" })
    .onNotification("session/update", ({ params }) => {
      if (params.sessionId !== sessionId) return;
      const update = toChatUpdate(params.update);
      if (update) handlers.onUpdate(update);
    })
    .onRequest("session/request_permission", async ({ params }) => {
      const optionId = await handlers.onPermission({
        title: params.toolCall.title ?? "Use a tool",
        choices: params.options.map((o) => ({
          optionId: o.optionId,
          name: o.name,
          kind: o.kind,
        })),
      });
      return {
        outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" },
      };
    });

  const conn = app.connect(acp.ndJsonStream(proc.input, proc.output));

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
    const init = await conn.agent.request<acp.InitializeResponse, acp.InitializeRequest>("initialize", {
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: CLIENT_INFO,
    });
    // Squint's `look` tool lets the agent see the selected region live.
    const look = await lookServer().catch(() => null);
    const mcpServers: acp.McpServer[] = look
      ? [{ name: "squint", command: look.command, args: look.args, env: [] }]
      : [];
    const created = await conn.agent.request("session/new", { cwd, mcpServers });
    sessionId = created.sessionId;

    const supportsImages = Boolean(init.agentCapabilities?.promptCapabilities?.image);
    const id = created.sessionId;

    const session: AgentSession = {
      supportsImages,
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
    const detail = proc.stderrTail();
    throw new Error(detail ? `${errorText(err)}\n${detail}` : errorText(err));
  }
};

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
