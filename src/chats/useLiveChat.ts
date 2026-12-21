import { useCallback, useEffect, useRef, useState } from "react";
import { acpDriver } from "../agents/acpDriver";
import { mockDriver } from "../agents/mockAgent";
import type { AgentConfig } from "../agents/types";
import { useAgentChat, type ChatKey } from "../agents/useAgentChat";
import type { WatchState } from "../chat/ChatBubble";
import type { Capture, Crop, PixelRect } from "../lib/capture";
import { lookLive, onLiveStopped, startLive, startLivePick, stopLive } from "../lib/live";
import { isTauri } from "../lib/platform";
import { fromSavedItems, type SavedChat } from "./saved";
import { createChat, keepSnap, loadSnap, snapUrl } from "./store";
import { useChatSaver } from "./useChatSaver";

/** A selection waiting to be sent to the agent. */
export type Snap = { id: string; crop: Crop };

let snapCount = 0;
const newSnap = (crop: Crop): Snap => ({ id: `snap${++snapCount}`, crop });

/**
 * The open chat: its agent, its folder, the snaps that go with the next
 * message, and whether the agent watches its region live. It lives as long as
 * the page, so the chat keeps its agent when the window switches between the
 * capture and the app.
 */
export function useLiveChat(agents: AgentConfig[], defaultAgentId: string) {
  const [agentId, setAgentId] = useState<string | null>(null);
  const [chatKey, setChatKey] = useState<ChatKey | null>(null);
  // When the open chat started, for its header.
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [snaps, setSnaps] = useState<Snap[]>([]);
  const [watch, setWatch] = useState<WatchState>("off");
  const watchRef = useRef(watch);
  watchRef.current = watch;
  // The watched region as first selected, sent as is in a browser preview.
  const [watched, setWatched] = useState<Crop | null>(null);
  // Snaps already sent in this chat, carried into a new chat when the agent changes.
  const sentSnaps = useRef<Crop[]>([]);
  // A picked-up chat's earlier snaps, read from its folder only if they're carried.
  const olderSnaps = useRef<{ dir: string; names: string[] } | null>(null);
  const keyRef = useRef(chatKey);
  keyRef.current = chatKey;

  const agent = agents.find((a) => a.id === (agentId ?? defaultAgentId)) ?? agents[0];
  const chat = useAgentChat({
    agent,
    chat: chatKey,
    driver: isTauri ? acpDriver : mockDriver,
    liveFrame: watch === "on" && watched ? () => lookLive(watched) : null,
  });
  const notice = chat.notice;
  useChatSaver({
    chat: chatKey,
    agent,
    items: chat.items,
    itemsChatId: chat.itemsChatId,
    sessionId: chat.sessionId,
  });

  useEffect(
    () =>
      onLiveStopped((reason) => {
        setWatch("off");
        if (reason) notice(`Live view ended. ${reason}`, "info");
      }),
    [notice],
  );

  /** Closes the chat. Its agent stops, and what was said stays saved. */
  const end = useCallback(() => {
    keyRef.current = null;
    setChatKey(null);
    setStartedAt(null);
    setAgentId(null);
    setSnaps([]);
    sentSnaps.current = [];
    olderSnaps.current = null;
    setWatch("off");
    setWatched(null);
    void stopLive();
  }, []);

  /**
   * Picks a saved chat up again with its agent, in place of the open chat.
   * `message` goes to the agent once it's ready.
   */
  const resume = useCallback(
    (saved: SavedChat, dir: string, message?: string) => {
      end();
      const key: ChatKey = {
        id: saved.id,
        cwd: saved.cwd,
        message,
        resume: {
          sessionId: saved.sessionId,
          createdAt: saved.createdAt,
          items: fromSavedItems(saved.items, dir, snapUrl),
        },
      };
      keyRef.current = key;
      olderSnaps.current = { dir, names: saved.snaps };
      setChatKey(key);
      setAgentId(saved.agentId);
      setStartedAt(saved.createdAt);
    },
    [end],
  );

  /** The snaps sent so far in this chat, including a picked-up chat's earlier ones. */
  const carriedSnaps = async (): Promise<Crop[]> => {
    const older = olderSnaps.current;
    const read = older
      ? await Promise.all(older.names.map((name) => loadSnap(older.dir, name).catch(() => null)))
      : [];
    return [...read.filter((c): c is Crop => c !== null), ...sentSnaps.current];
  };

  /** Moves a saved chat's snaps into a new chat with another agent. */
  const startFrom = async (saved: SavedChat, dir: string, id: string) => {
    end();
    olderSnaps.current = { dir, names: saved.snaps };
    const carried = await carriedSnaps();
    olderSnaps.current = null;
    await begin();
    setSnaps(carried.map(newSnap));
    setAgentId(id);
  };

  /** Starts a chat in a folder of its own, unless one is open. */
  const begin = useCallback(async (): Promise<ChatKey> => {
    if (keyRef.current) return keyRef.current;
    const created = await createChat();
    if (keyRef.current) return keyRef.current;
    const key = { id: created.id, cwd: created.dir };
    keyRef.current = key;
    setChatKey(key);
    setStartedAt(Date.now());
    return key;
  }, []);

  /**
   * Adds a snap to go with the next message, in place of `replacing` if that
   * one hasn't been sent. Returns the new snap's id.
   */
  const addSnap = useCallback((crop: Crop, replacing: string | null) => {
    const snap = newSnap(crop);
    setSnaps((prev) => [...prev.filter((s) => s.id !== replacing), snap]);
    return snap.id;
  }, []);

  const removeSnap = useCallback(
    (id: string) => setSnaps((prev) => prev.filter((s) => s.id !== id)),
    [],
  );

  /** Sends a snap as a picture only, without the text of what it shows. */
  const dropSnapText = useCallback(
    (id: string) =>
      setSnaps((prev) =>
        prev.map((s) => (s.id === id ? { ...s, crop: { ...s.crop, element: undefined } } : s)),
      ),
    [],
  );

  const send = (text: string) => {
    const crops = snaps.map((s) => s.crop);
    setSnaps([]);
    if (!chatKey) return chat.send(text, crops);
    // Each snap is copied into the chat's folder first, so the chat keeps it.
    void Promise.all(crops.map((c) => keepSnap(chatKey.id, c).catch(() => c))).then((kept) => {
      sentSnaps.current.push(...kept);
      chat.send(text, kept);
    });
  };

  /**
   * Each saved chat is one conversation with one agent. Once something has
   * been sent, switching agents starts a new chat, and the snaps come along.
   */
  const switchAgent = (id: string) => {
    if (!chatKey || !chat.items.some((it) => it.kind === "user")) return setAgentId(id);
    void Promise.all([carriedSnaps(), createChat()])
      .then(([carried, next]) => {
        sentSnaps.current = [];
        olderSnaps.current = null;
        keyRef.current = { id: next.id, cwd: next.dir };
        setChatKey(keyRef.current);
        setStartedAt(Date.now());
        setSnaps((prev) => [...carried.map(newSnap), ...prev]);
        setAgentId(id);
      })
      .catch(() => setAgentId(id));
  };

  /**
   * Lets the agent see `rect` of `capture` as it is now. The snap of that
   * region, `snapId`, isn't needed any more. Resolves to whether it started.
   */
  const startWatching = async (
    capture: Capture,
    rect: PixelRect,
    crop: Crop,
    snapId: string | null,
  ): Promise<boolean> => {
    setWatch("starting");
    try {
      await startLive(capture, rect);
      setWatched(crop);
      setWatch("on");
      setSnaps((prev) => prev.filter((s) => s.id !== snapId));
      return true;
    } catch (err) {
      setWatch("off");
      notice(`Couldn't start live view. ${String(err)}`, "error");
      return false;
    }
  };

  /** Watches the thing picked on the live screen, whose snap is `crop`. */
  const startWatchingPick = async (crop: Crop, snapId: string | null): Promise<boolean> => {
    setWatch("starting");
    try {
      await startLivePick();
      setWatched(crop);
      setWatch("on");
      setSnaps((prev) => prev.filter((s) => s.id !== snapId));
      return true;
    } catch (err) {
      setWatch("off");
      notice(`Couldn't start live view. ${String(err)}`, "error");
      return false;
    }
  };

  const stopWatching = async () => {
    await stopLive();
    setWatch("off");
    notice("Stopped watching. The agent now only sees what you send.", "info");
  };

  /** A new snap ends live view (Squint stops it when it captures). */
  const pauseWatching = useCallback(() => {
    if (watchRef.current !== "off") notice("Stopped watching to take a new snap.", "info");
    setWatch("off");
  }, [notice]);

  return {
    agent,
    chatKey,
    startedAt,
    items: chat.items,
    status: chat.status,
    stop: chat.stop,
    answer: chat.answer,
    snaps,
    watch,
    begin,
    end,
    resume,
    startFrom,
    addSnap,
    removeSnap,
    dropSnapText,
    send,
    switchAgent,
    startWatching,
    startWatchingPick,
    stopWatching,
    pauseWatching,
  };
}

export type LiveChat = ReturnType<typeof useLiveChat>;
