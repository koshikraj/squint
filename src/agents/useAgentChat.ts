import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatItem, ChatStatus } from "../chat/types";
import { cropDataUrl, type Crop } from "../lib/capture";
import type { ElementText } from "../lib/elements";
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
export type ChatKey = {
  id: string;
  cwd: string;
  /** A saved chat picked up again: what was said, and the agent's session to resume. */
  resume?: { sessionId: string | null; createdAt: number; items: ChatItem[] };
  /** A message to send as soon as the agent is ready. */
  message?: string;
};

type Options = {
  agent: AgentConfig | null;
  chat: ChatKey | null;
  driver: AgentDriver;
  /** While live view is on: the region as it looks now, sent with each message. */
  liveFrame?: (() => Promise<LiveFrame>) | null;
};

type Outgoing = { text: string; snaps: Crop[] };

type Start = {
  chat: ChatKey | null;
  agentId?: string;
  attempt: number;
  retry: boolean;
  resumeId: string | null;
  /** Snaps the new session gets with the next message, unless it picks up the old one. */
  carry: Crop[];
};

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
    // A watched thing's text, read again now.
    if (live.text) parts.push({ type: "text", text: elementNote(live.text, null, at) });
  }
  snaps.forEach((c, i) => {
    if (images) parts.push({ type: "image", base64: c.base64, mimeType: "image/png" });
    parts.push({ type: "file", path: c.path, name: basename(c.path), mimeType: "image/png" });
    // A thing picked by clicking it brings its text, right after its image.
    if (c.element) parts.push({ type: "text", text: elementNote(c.element, snaps.length > 1 ? i + 1 : null) });
  });
  if (snaps.length > 0) notes.push(snapNote(snaps, followUp || live !== null));
  parts.push({
    type: "text",
    text: notes.length > 0 ? `${text}\n\n(Context: ${notes.join(" ")})` : text,
  });
  return parts;
}

/**
 * The text of a picked thing, fenced so the agent reads it as quoted. `at`
 * says when it was read, for a thing watched live.
 */
export function elementNote(e: ElementText, n: number | null, at?: string): string {
  const longest = Math.max(2, ...(e.text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const which = n === null ? "the image" : `image ${n}`;
  const when = at ? ` as of ${at}` : "";
  return `The text of what ${which} shows${when} (${e.app} · ${e.label}):\n${fence}\n${e.text}\n${fence}`;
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
  // The agent's session for this chat, picked up again after a restart.
  const lastSession = useRef<string | null>(null);
  // The chat `items` belong to. Right after the chat changes it still names
  // the old one, until the new session starts and clears them.
  const [itemsChatId, setItemsChatId] = useState<string | null>(null);
  // How the current session was started, so a repeat run starts it the same way.
  const started = useRef<Start>({ chat: null, attempt: 0, retry: false, resumeId: null, carry: [] });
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
    // React runs effects twice in development: the second run must start the
    // same way as the first, not as a switch to another agent.
    const again = prev.chat === chat && prev.agentId === current.id && prev.attempt === attempt;
    const sameChat = prev.chat?.id === chat.id;
    const retry = again ? prev.retry : sameChat && prev.agentId === current.id && prev.attempt !== attempt;
    // The session to pick up: this chat's own after a restart, or a saved chat's.
    const saved = chat.resume?.sessionId ?? null;
    const resumeId = again
      ? prev.resumeId
      : retry
        ? (lastSession.current ?? saved)
        : sameChat
          ? null
          : saved;
    // A new session hasn't seen this chat's snaps yet.
    const carry = again ? prev.carry : sameChat ? [...resend.current, ...seen.current] : [];
    started.current = { chat, agentId: current.id, attempt, retry, resumeId, carry };
    if (retry) {
      if (!again) notice(`Starting ${current.name} again…`, "info");
    } else {
      const first: ChatItem[] = chat.message
        ? [{ kind: "user", id: nextId("u"), text: chat.message }]
        : [];
      setItems([...(chat.resume?.items ?? []), ...first]);
      setItemsChatId(chat.id);
      queue.current = chat.message ? [{ text: chat.message, snaps: [] }] : [];
      lastSession.current = null;
    }
    resend.current = [];
    seen.current = [];
    imagesShown.current = false;
    setStatus("connecting");
    setSessionId(resumeId);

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

    driver(current, chat.cwd, handlers, resumeId)
      .then(async (s) => {
        if (!alive) return s.close();
        session.current = s;
        lastSession.current = s.id;
        setSessionId(s.id);
        setStatus("ready");
        const pickedUp = s.opened !== "new";
        // An agent that picked the session up has seen what was sent in it.
        if (pickedUp) imagesShown.current = true;
        else resend.current = carry;
        if (resumeId) {
          const said = pickedUp
            ? `Picked up again at ${timeNow()}. ${current.name} remembers this chat.`
            : `${current.name} couldn't pick this chat up, so it starts afresh and doesn't remember what was said above.`;
          const item: ChatItem = { kind: "notice", id: nextId("n"), text: said, tone: "info" };
          // Read now: the queue empties before React runs the update.
          const waiting = queue.current.length;
          setItems((prev) => beforeQueued(prev, item, waiting));
        }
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

/**
 * Puts `item` before the last `queued` messages you sent, which the agent
 * hasn't seen yet, so it reads in the order things happened.
 */
export function beforeQueued(items: ChatItem[], item: ChatItem, queued: number): ChatItem[] {
  let at = items.length;
  let found = 0;
  for (let i = items.length - 1; i >= 0 && found < queued; i--) {
    if (items[i].kind === "user") {
      found++;
      at = i;
    }
  }
  return [...items.slice(0, at), item, ...items.slice(at)];
}

const timeNow = () => new Date().toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

function message(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "object" && err && "message" in err) return String(err.message);
  return String(err);
}
