import { useCallback, useEffect, useRef } from "react";
import type { AgentConfig } from "../agents/types";
import type { ChatKey } from "../agents/useAgentChat";
import type { ChatItem } from "../chat/types";
import { chatTitle, snapNames, toSavedItems, type SavedChat } from "./saved";
import { saveChat } from "./store";

/** How long the chat must be still before it's saved. */
const PAUSE_MS = 500;
/** While an answer streams in, the chat is still saved this often. */
const MAX_WAIT_MS = 3000;

type Options = {
  chat: ChatKey | null;
  agent: AgentConfig | null;
  items: ChatItem[];
  /** The chat `items` belong to; they are only saved to that chat. */
  itemsChatId: string | null;
  sessionId: string | null;
};

/**
 * Saves the chat to its folder as it changes, once something has been sent:
 * after a short pause, at least every few seconds while the agent answers,
 * and straight away when the chat closes.
 */
export function useChatSaver({ chat, agent, items, itemsChatId, sessionId }: Options) {
  const createdAt = useRef(new Map<string, number>());
  const pending = useRef<SavedChat | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const since = useRef<number | null>(null);
  const writing = useRef<Promise<void>>(Promise.resolve());

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    since.current = null;
    const next = pending.current;
    if (!next) return;
    pending.current = null;
    // One write at a time, in order.
    writing.current = writing.current
      .then(() => saveChat(next))
      .catch((err) => console.error("Couldn't save the chat.", err));
  }, []);

  const agentId = agent?.id;
  const agentName = agent?.name;

  useEffect(() => {
    if (!chat || chat.id !== itemsChatId || !agentId || !agentName) return;
    if (!items.some((it) => it.kind === "user")) return;
    const now = Date.now();
    if (!createdAt.current.has(chat.id)) createdAt.current.set(chat.id, chat.resume?.createdAt ?? now);
    const saved = toSavedItems(items);
    pending.current = {
      version: 1,
      id: chat.id,
      title: chatTitle(items),
      agentId,
      agentName,
      sessionId,
      cwd: chat.cwd,
      createdAt: createdAt.current.get(chat.id) ?? now,
      updatedAt: now,
      snaps: snapNames(saved),
      items: saved,
    };
    since.current ??= now;
    window.clearTimeout(timer.current);
    const wait = Math.max(0, Math.min(PAUSE_MS, since.current + MAX_WAIT_MS - now));
    timer.current = window.setTimeout(flush, wait);
  }, [chat, itemsChatId, agentId, agentName, items, sessionId, flush]);

  // Saves straight away when the chat closes or another one starts.
  useEffect(() => () => flush(), [chat, flush]);
}
