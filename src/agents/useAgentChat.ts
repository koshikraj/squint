import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatItem, ChatStatus } from "../chat/types";
import { cropDataUrl, type Crop } from "../lib/capture";
import type { LiveFrame } from "../lib/live";
import type {
  AgentConfig,
  AgentDriver,
  AgentHandlers,
  AgentSession,
  AgentUpdate,
  PromptPart,
} from "./types";

let counter = 0;
const nextId = (prefix: string) => `${prefix}${++counter}`;

const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Folds one agent update into the chat transcript. */
export function applyUpdate(items: ChatItem[], u: AgentUpdate): ChatItem[] {
  if (u.type === "text") {
    const last = items[items.length - 1];
    if (last?.kind === "agent") {
      return [...items.slice(0, -1), { ...last, text: last.text + u.text }];
    }
    return [...items, { kind: "agent", id: nextId("a"), text: u.text }];
  }
  const id = `tool:${u.id}`;
  const i = items.findIndex((it) => it.kind === "tool" && it.id === id);
  if (i === -1) {
    return [
      ...items,
      {
        kind: "tool",
        id,
        title: u.title ?? "Working",
        status: u.status ?? "pending",
        toolKind: u.toolKind,
      },
    ];
  }
  const prev = items[i] as Extract<ChatItem, { kind: "tool" }>;
  const next: ChatItem = {
    ...prev,
    title: u.title ?? prev.title,
    status: u.status ?? prev.status,
    toolKind: u.toolKind ?? prev.toolKind,
  };
  return [...items.slice(0, i), next, ...items.slice(i + 1)];
}

/**
 * One conversation, saved in its own folder, where the agent runs. A new one,
 * or a different agent, starts a fresh session.
 */
export type ChatKey = { id: string; cwd: string };

type Options = {
  agent: AgentConfig | null;
  chat: ChatKey | null;
  driver: AgentDriver;
  /** While live view is on: the region as it looks now, sent with each message. */
  liveFrame?: (() => Promise<LiveFrame>) | null;
};

type Outgoing = { text: string; snaps: Crop[] };

/**
 * Builds one prompt: the live region while watching, then the snaps, then the
 * message with a note on what is attached and where it is saved.
 */
export function buildPrompt(
  text: string,
  {
    live,
    snaps,
    followUp,
    images,
  }: {
    live: LiveFrame | null;
    snaps: Crop[];
    /** The agent has already seen images in this session. */
    followUp: boolean;
    /** The agent accepts images; otherwise it only gets the file paths. */
    images: boolean;
  },
): PromptPart[] {
  const parts: PromptPart[] = [];
  const notes: string[] = [];
  if (live) {
    if (images) parts.push({ type: "image", base64: live.base64, mimeType: "image/png" });
    parts.push({ type: "file", path: live.path, name: "live-region.png", mimeType: "image/png" });
    const at = new Date(live.takenAt || Date.now()).toLocaleTimeString();
    notes.push(
      `The ${snaps.length > 0 ? "first attached image" : "attached image"} shows the part of my screen I'm watching, live as of ${at}, and is saved at ${live.path}. You can call the \`look\` tool to see it again after you change something.`,
    );
  }
  for (const c of snaps) {
    if (images) parts.push({ type: "image", base64: c.base64, mimeType: "image/png" });
    parts.push({ type: "file", path: c.path, name: basename(c.path), mimeType: "image/png" });
  }
  if (snaps.length > 0) notes.push(snapNote(snaps, followUp || live !== null));
  parts.push({
    type: "text",
    text: notes.length > 0 ? `${text}\n\n(Context: ${notes.join(" ")})` : text,
  });
  return parts;
}

function snapNote(snaps: Crop[], more: boolean): string {
  const paths = snaps.map((c) => c.path).join(", ");
  if (snaps.length === 1) {
    return more
      ? `I also selected another part of my screen. It is attached and saved at ${paths}.`
      : `This is about the part of my screen I just selected. The image is attached and saved at ${paths}.`;
  }
  return more
    ? `I also selected ${snaps.length} more parts of my screen. They are attached in order and saved at ${paths}.`
    : `This is about ${snaps.length} parts of my screen I just selected. The images are attached in order and saved at ${paths}.`;
}

/**
 * Runs one chat with an agent: starts the agent session, sends each message
 * with the snaps that go with it, and turns updates into chat items.
 */
export function useAgentChat({ agent, chat, driver, liveFrame }: Options) {
  const [items, setItems] = useState<ChatItem[]>([]);
  const [status, setStatus] = useState<ChatStatus>("connecting");
  const statusRef = useRef(status);
  statusRef.current = status;
  // Bumped to restart the agent after it failed to start or stopped.
  const [attempt, setAttempt] = useState(0);
  const [sessionId, setSessionId] = useState<string | null>(null);
  // The chat `items` belong to. Right after the chat changes it still names
  // the old one, until the new session starts and clears them.
  const [itemsChatId, setItemsChatId] = useState<string | null>(null);
  const started = useRef<{ chatId: string | null; agentId?: string; attempt: number }>({
    chatId: null,
    attempt: 0,
  });
  const session = useRef<AgentSession | null>(null);
  // Snaps this session has been sent, and snaps from an earlier session of the
  // same chat that the next message sends again.
  const seen = useRef<Crop[]>([]);
  const resend = useRef<Crop[]>([]);
  const imagesShown = useRef(false);
  const queue = useRef<Outgoing[]>([]);
  const pending = useRef(new Map<string, (optionId: string | null) => void>());
  const agentRef = useRef(agent);
  agentRef.current = agent;
  const liveRef = useRef(liveFrame);
  liveRef.current = liveFrame;

  const notice = useCallback((text: string, tone: "error" | "info") => {
    setItems((prev) => [...prev, { kind: "notice", id: nextId("n"), text, tone }]);
  }, []);

  const cancelPermissions = useCallback(() => {
    for (const resolve of pending.current.values()) resolve(null);
    pending.current.clear();
  }, []);

  const runPrompt = useCallback(
    async ({ text, snaps }: Outgoing) => {
      const s = session.current;
      if (!s) return;
      setStatus("thinking");
      const live = liveRef.current ? await liveRef.current().catch(() => null) : null;
      const all = [...resend.current, ...snaps];
      resend.current = [];
      const parts = buildPrompt(text, {
        live,
        snaps: all,
        followUp: imagesShown.current,
        images: s.supportsImages,
      });
      seen.current.push(...all);
      if (live || all.length > 0) imagesShown.current = true;
      try {
        const stop = await s.prompt(parts);
        if (session.current !== s) return;
        if (stop === "cancelled") notice("Stopped.", "info");
        else if (stop === "refusal") notice("The agent declined to answer.", "info");
        else if (stop === "max_tokens") notice("The answer hit the length limit.", "info");
      } catch (err) {
        if (session.current === s) notice(`Something went wrong: ${message(err)}`, "error");
      } finally {
        if (session.current === s) setStatus("ready");
      }
    },
    [notice],
  );

  // A new chat or a different agent starts a new session; a retry restarts
  // the agent but keeps the conversation and any queued messages.
  useEffect(() => {
    const current = agentRef.current;
    if (!current || !chat) return;
    let alive = true;
    const prev = started.current;
    const sameChat = prev.chatId === chat.id;
    const retry = sameChat && prev.agentId === current.id && prev.attempt !== attempt;
    started.current = { chatId: chat.id, agentId: current.id, attempt };
    if (retry) {
      notice(`Starting ${current.name} again…`, "info");
    } else {
      setItems([]);
      setItemsChatId(chat.id);
      queue.current = [];
    }
    // A new session hasn't seen this chat's snaps yet.
    resend.current = sameChat ? [...resend.current, ...seen.current] : [];
    seen.current = [];
    imagesShown.current = false;
    setStatus("connecting");
    setSessionId(null);

    const handlers: AgentHandlers = {
      onUpdate: (u) => {
        if (alive) setItems((prev) => applyUpdate(prev, u));
      },
      onPermission: (req) =>
        new Promise((resolve) => {
          if (!alive) return resolve(null);
          const id = nextId("p");
          pending.current.set(id, resolve);
          setItems((prev) => [
            ...prev,
            { kind: "permission", id, title: req.title, choices: req.choices },
          ]);
        }),
      onExit: (msg) => {
        if (!alive) return;
        session.current = null;
        setStatus("error");
        notice(msg, "error");
      },
    };

    driver(current, chat.cwd, handlers)
      .then(async (s) => {
        if (!alive) return s.close();
        session.current = s;
        setSessionId(s.id);
        setStatus("ready");
        for (const note of s.notes) notice(note, "info");
        while (queue.current.length > 0 && session.current === s) {
          await runPrompt(queue.current.shift()!);
        }
      })
      .catch((err) => {
        if (!alive) return;
        setStatus("error");
        notice(`Couldn't start ${current.name}. ${message(err)}`, "error");
      });

    return () => {
      alive = false;
      cancelPermissions();
      session.current?.close();
      session.current = null;
    };
  }, [agent?.id, chat, driver, runPrompt, notice, cancelPermissions, attempt]);

  /**
   * Sends a message with the snaps that go with it, or queues it until the
   * agent is ready. After a failure, restarts the agent.
   */
  const send = useCallback(
    (text: string, snaps: Crop[] = []) => {
      setItems((prev) => [
        ...prev,
        {
          kind: "user",
          id: nextId("u"),
          text,
          images: snaps.length > 0 ? snaps.map(cropDataUrl) : undefined,
          snapPaths: snaps.length > 0 ? snaps.map((c) => c.path) : undefined,
        },
      ]);
      const message = { text, snaps };
      if (session.current) {
        void runPrompt(message);
        return;
      }
      queue.current.push(message);
      if (statusRef.current === "error") {
        statusRef.current = "connecting";
        setAttempt((a) => a + 1);
      }
    },
    [runPrompt],
  );

  const stop = useCallback(() => {
    cancelPermissions();
    void session.current?.cancel();
  }, [cancelPermissions]);

  const answer = useCallback((permissionId: string, optionId: string) => {
    pending.current.get(permissionId)?.(optionId);
    pending.current.delete(permissionId);
    setItems((prev) =>
      prev.map((it) =>
        it.kind === "permission" && it.id === permissionId ? { ...it, answer: optionId } : it,
      ),
    );
  }, []);

  return { items, itemsChatId, status, sessionId, send, stop, answer, notice };
}

function message(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "object" && err && "message" in err) return String(err.message);
  return String(err);
}
