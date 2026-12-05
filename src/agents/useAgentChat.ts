import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatItem, ChatStatus } from "../chat/types";
import type { Crop } from "../lib/capture";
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

const dirname = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";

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

type Options = {
  agent: AgentConfig | null;
  /** The selected image. A new crop starts a fresh session. */
  crop: Crop | null;
  driver: AgentDriver;
  /** While live view is on: the region as it looks now, sent with each message. */
  liveFrame?: (() => Promise<LiveFrame>) | null;
};

/**
 * Runs one chat with an agent about one selection: starts the agent session,
 * sends the image with the first message, and turns updates into chat items.
 */
export function useAgentChat({ agent, crop, driver, liveFrame }: Options) {
  const [items, setItems] = useState<ChatItem[]>([]);
  const [status, setStatus] = useState<ChatStatus>("connecting");
  const statusRef = useRef(status);
  statusRef.current = status;
  // Bumped to restart the agent after it failed to start or stopped.
  const [attempt, setAttempt] = useState(0);
  const started = useRef<{ crop: Crop | null; agentId?: string; attempt: number }>({
    crop: null,
    attempt: 0,
  });
  const session = useRef<AgentSession | null>(null);
  const cropRef = useRef<Crop | null>(crop);
  const imageSent = useRef(false);
  const queue = useRef<string[]>([]);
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
    async (text: string) => {
      const s = session.current;
      const c = cropRef.current;
      if (!s || !c) return;
      setStatus("thinking");
      const parts: PromptPart[] = [];
      const live = liveRef.current ? await liveRef.current().catch(() => null) : null;
      if (live) {
        // Live view: send the region as it looks now, every time.
        imageSent.current = true;
        if (s.supportsImages) {
          parts.push({ type: "image", base64: live.base64, mimeType: "image/png" });
        }
        parts.push({ type: "file", path: live.path, name: "live-region.png", mimeType: "image/png" });
        const at = new Date(live.takenAt || Date.now()).toLocaleTimeString();
        parts.push({
          type: "text",
          text: `${text}\n\n(Context: this is about the part of my screen I selected. The attached image shows it live, as of ${at}, and is saved at ${live.path}. You can call the \`look\` tool to see it again after you change something.)`,
        });
      } else if (!imageSent.current) {
        imageSent.current = true;
        if (s.supportsImages) {
          parts.push({ type: "image", base64: c.base64, mimeType: "image/png" });
        }
        parts.push({ type: "file", path: c.path, name: "selection.png", mimeType: "image/png" });
        parts.push({
          type: "text",
          text: `${text}\n\n(Context: this is about the part of my screen I just selected. The image is attached and saved at ${c.path}.)`,
        });
      } else {
        parts.push({ type: "text", text });
      }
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

  // A new selection or a different agent starts a new session; a retry
  // restarts the agent but keeps the conversation and any queued messages.
  useEffect(() => {
    const current = agentRef.current;
    cropRef.current = crop;
    if (!current || !crop) return;
    let alive = true;
    const prev = started.current;
    const retry = prev.crop === crop && prev.agentId === current.id && prev.attempt !== attempt;
    started.current = { crop, agentId: current.id, attempt };
    if (retry) {
      notice(`Starting ${current.name} again…`, "info");
    } else {
      setItems([]);
      queue.current = [];
    }
    setStatus("connecting");
    // A new session hasn't seen the image yet.
    imageSent.current = false;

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

    driver(current, dirname(crop.path), handlers)
      .then(async (s) => {
        if (!alive) return s.close();
        session.current = s;
        setStatus("ready");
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
  }, [agent?.id, crop, driver, runPrompt, notice, cancelPermissions, attempt]);

  /** Sends now, or queues until the agent is ready. After a failure, restarts it. */
  const send = useCallback(
    (text: string) => {
      setItems((prev) => [...prev, { kind: "user", id: nextId("u"), text }]);
      if (session.current) {
        void runPrompt(text);
        return;
      }
      queue.current.push(text);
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

  return { items, status, send, stop, answer, notice };
}

function message(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "object" && err && "message" in err) return String(err.message);
  return String(err);
}
