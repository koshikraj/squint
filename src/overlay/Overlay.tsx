import { useCallback, useEffect, useRef, useState } from "react";
import type { ComponentProps, PointerEvent as ReactPointerEvent } from "react";
import {
  closeOverlay,
  cropCapture,
  cropDataUrl,
  revealOverlay,
  takeSnap,
  watchCaptures,
  type Capture,
  type Crop,
  type PixelRect,
} from "../lib/capture";
import {
  lookLive,
  onLiveStopped,
  onOverlayDismissed,
  overlayAsWindow,
  startLive,
  stopLive,
} from "../lib/live";
import { isTauri } from "../lib/platform";
import { openSettingsWindow } from "../lib/system";
import { Squint } from "../mascot/Squint";
import { ChatBubble, type WatchState } from "../chat/ChatBubble";
import { acpDriver } from "../agents/acpDriver";
import { mockDriver } from "../agents/mockAgent";
import { useAgentChat, type ChatKey } from "../agents/useAgentChat";
import { createChat, keepSnap } from "../chats/store";
import { useChatSaver } from "../chats/useChatSaver";
import { useSettings, useTheme } from "../settings/settings";
import {
  isUsableSelection,
  placeBubble,
  rectFromDrag,
  tailDots,
  type Placement,
  type Point,
  type Rect,
  type Size,
} from "./geometry";
import "./overlay.css";

const BUBBLE_WIDTH = 380;

type Drag = { start: Point; current: Point };

/** A selection waiting to be sent to the agent. */
type Snap = { id: string; crop: Crop };

/** What the overlay showed before a new capture came in for the open chat. */
type Before = {
  capture: Capture;
  selection: Rect | null;
  crop: Crop | null;
  pixelRect: PixelRect | null;
  selectionSnap: string | null;
};

let snapCount = 0;

export function Overlay() {
  const rootRef = useRef<HTMLDivElement>(null);
  const [capture, setCapture] = useState<Capture | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [selection, setSelection] = useState<Rect | null>(null);
  const [crop, setCrop] = useState<Crop | null>(null);
  const [settings] = useSettings();
  const [agentId, setAgentId] = useState<string | null>(null);
  // `window`: the overlay became a movable chat window so the agent can watch live.
  const [layout, setLayout] = useState<"floating" | "window">("floating");
  const [watch, setWatch] = useState<WatchState>("off");
  const [chatKey, setChatKey] = useState<ChatKey | null>(null);
  // Snaps that go with the next message.
  const [snaps, setSnaps] = useState<Snap[]>([]);
  // Set while a new capture is being added to the open chat: Esc goes back to it.
  const [adding, setAdding] = useState<Before | null>(null);
  const pixelRect = useRef<PixelRect | null>(null);
  // The current selection's snap. A new drag replaces it while it's unsent.
  const selectionSnap = useRef<string | null>(null);
  const latest = useRef({ capture, selection, crop, chatKey, watch, adding });
  latest.current = { capture, selection, crop, chatKey, watch, adding };
  const view = useViewSize();
  useTheme(settings.theme);

  const agents = settings.agents;
  const agent =
    agents.find((a) => a.id === (agentId ?? settings.defaultAgentId)) ?? agents[0];
  const chat = useAgentChat({
    agent,
    chat: chatKey,
    driver: isTauri ? acpDriver : mockDriver,
    liveFrame: watch === "on" && crop ? () => lookLive(crop) : null,
  });
  const notice = chat.notice;
  useChatSaver({
    chat: chatKey,
    agent,
    items: chat.items,
    itemsChatId: chat.itemsChatId,
    sessionId: chat.sessionId,
  });
  // Snaps already sent in this chat, carried into a new chat when the agent changes.
  const sentSnaps = useRef<Crop[]>([]);

  useEffect(() => {
    if (layout === "window") document.documentElement.dataset.layout = "window";
    else delete document.documentElement.dataset.layout;
  }, [layout]);

  // Tells the page-wide Esc handler not to close the overlay while adding.
  useEffect(() => {
    if (adding) document.documentElement.dataset.adding = "";
    else delete document.documentElement.dataset.adding;
  }, [adding]);

  // Bumped whenever a selection, capture or the overlay itself goes away, so a
  // crop that finishes late can't replace a newer one or start a hidden chat.
  const selectionGen = useRef(0);

  const reset = useCallback(() => {
    selectionGen.current++;
    setDrag(null);
    setSelection(null);
    setCrop(null);
    setError(null);
    setWatch("off");
    setLayout("floating");
    setChatKey(null);
    setSnaps([]);
    sentSnaps.current = [];
    setAdding(null);
    selectionSnap.current = null;
    void stopLive();
  }, []);

  useEffect(() => onOverlayDismissed(reset), [reset]);

  useEffect(
    () =>
      onLiveStopped((reason) => {
        setWatch("off");
        if (reason) notice(`Live view ended. ${reason}`, "info");
      }),
    [notice],
  );

  const startWatching = async () => {
    if (!capture || !pixelRect.current) return;
    setWatch("starting");
    try {
      await startLive(capture, pixelRect.current);
      await overlayAsWindow();
      setLayout("window");
      setWatch("on");
      // Each message now carries the region live, so its snap isn't needed.
      const watched = selectionSnap.current;
      setSnaps((prev) => prev.filter((s) => s.id !== watched));
    } catch (err) {
      setWatch("off");
      notice(`Couldn't start live view. ${String(err)}`, "error");
    }
  };

  const stopWatching = async () => {
    await stopLive();
    setWatch("off");
    notice("Stopped watching. The agent now only sees what you send.", "info");
  };

  useEffect(
    () =>
      watchCaptures(
        (c) => {
          const now = latest.current;
          if (!now.chatKey || !now.capture) {
            reset();
            setAgentId(null);
            setCapture(c);
            return;
          }
          // A chat is open: this capture is for adding another snap to it.
          if (now.watch !== "off") notice("Stopped watching to take a new snap.", "info");
          if (!now.adding) {
            setAdding({
              capture: now.capture,
              selection: now.selection,
              crop: now.crop,
              pixelRect: pixelRect.current,
              selectionSnap: selectionSnap.current,
            });
          }
          selectionGen.current++;
          selectionSnap.current = null;
          setDrag(null);
          setSelection(null);
          setCrop(null);
          setError(null);
          setWatch("off");
          setLayout("floating");
          setCapture(c);
        },
        (message) => setError(message),
      ),
    [reset, notice],
  );

  /** Leaves adding a snap and goes back to the chat as it was. */
  const goBack = useCallback(() => {
    const before = latest.current.adding;
    if (!before) return;
    selectionGen.current++;
    pixelRect.current = before.pixelRect;
    selectionSnap.current = before.selectionSnap;
    setDrag(null);
    setCapture(before.capture);
    setSelection(before.selection);
    setCrop(before.crop);
    setAdding(null);
  }, []);

  const close = useCallback(() => {
    reset();
    void closeOverlay();
    // In a browser preview, bring the mock screen back so there is something to try.
    if (!isTauri) window.setTimeout(() => setCapture((c) => c && { ...c }), 400);
  }, [reset]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // In its own window the chat stays open while you work elsewhere.
      if (e.key !== "Escape" || layout !== "floating") return;
      if (latest.current.adding) goBack();
      else close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close, goBack, layout]);

  const toPoint = (e: ReactPointerEvent): Point => ({ x: e.clientX, y: e.clientY });

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !capture) return;
    if ((e.target as HTMLElement).closest("[data-no-select]")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    selectionGen.current++;
    setSelection(null);
    setCrop(null);
    setDrag({ start: toPoint(e), current: toPoint(e) });
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    setDrag({ ...drag, current: toPoint(e) });
  };

  const onPointerUp = async () => {
    if (!drag || !capture || !rootRef.current) return;
    const rect = rectFromDrag(drag.start, drag.current);
    setDrag(null);
    if (!isUsableSelection(rect)) return;
    setSelection(rect);
    const gen = selectionGen.current;
    const sx = capture.width / rootRef.current.clientWidth;
    const sy = capture.height / rootRef.current.clientHeight;
    const px = {
      x: Math.round(rect.x * sx),
      y: Math.round(rect.y * sy),
      width: Math.round(rect.w * sx),
      height: Math.round(rect.h * sy),
    };
    pixelRect.current = px;
    try {
      const result = await cropCapture(capture, px);
      if (gen !== selectionGen.current) return;
      // The first snap starts a chat in a folder of its own; later ones join it.
      const created = latest.current.chatKey ? null : await createChat();
      if (gen !== selectionGen.current) return;
      setCrop(result);
      if (created) setChatKey((k) => k ?? { id: created.id, cwd: created.dir });
      const snap = { id: `snap${++snapCount}`, crop: result };
      const replaced = selectionSnap.current;
      selectionSnap.current = snap.id;
      setSnaps((prev) => [...prev.filter((s) => s.id !== replaced), snap]);
      setAdding(null);
    } catch (err) {
      if (gen === selectionGen.current) setError(`Couldn't save the selection. ${String(err)}`);
    }
  };

  const active = drag ? rectFromDrag(drag.start, drag.current) : selection;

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
    const carried = sentSnaps.current.map((crop) => ({ id: `snap${++snapCount}`, crop }));
    void createChat()
      .then((next) => {
        sentSnaps.current = [];
        setChatKey({ id: next.id, cwd: next.dir });
        setSnaps((prev) => [...carried, ...prev]);
        setAgentId(id);
      })
      .catch(() => setAgentId(id));
  };

  const bubbleProps = {
    agents,
    agentId: agent.id,
    items: chat.items,
    status: chat.status,
    watch,
    onWatch: () => void startWatching(),
    onStopWatching: () => void stopWatching(),
    onSwitchAgent: switchAgent,
    onOpenSettings: () => void openSettingsWindow(),
    onSend: send,
    onStop: chat.stop,
    onAnswer: chat.answer,
    onClose: close,
    snaps: snaps.map((s) => ({ id: s.id, src: cropDataUrl(s.crop) })),
    onSnap: () => void takeSnap(),
    onRemoveSnap: (id: string) => setSnaps((prev) => prev.filter((s) => s.id !== id)),
  };

  if (layout === "window") {
    return <ChatBubble layout="window" {...bubbleProps} />;
  }

  return (
    <div
      ref={rootRef}
      className="overlay"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      {capture && (
        <img
          className="overlay-shot"
          src={capture.src}
          alt=""
          draggable={false}
          onLoad={() => void revealOverlay()}
        />
      )}

      {active ? (
        <div
          className="overlay-selection"
          data-dragging={drag ? "" : undefined}
          style={{ left: active.x, top: active.y, width: active.w, height: active.h }}
        >
          {drag && (
            <span className="overlay-size">
              {Math.round(active.w)} × {Math.round(active.h)}
            </span>
          )}
        </div>
      ) : (
        <div className="overlay-scrim" />
      )}

      {!active && capture && (
        <div className="overlay-hint" data-no-select>
          <Squint size={24} />
          <span>
            {adding ? "Drag over anything to add it to the chat" : "Drag over anything to ask about it"}
          </span>
          <kbd>Esc</kbd>
          <span className="overlay-hint-soft">{adding ? "to go back" : "to close"}</span>
        </div>
      )}

      {error && (
        <div className="overlay-error" role="alert" data-no-select>
          {error}
        </div>
      )}

      {selection && !drag && <Chat selection={selection} view={view} bubble={bubbleProps} />}
    </div>
  );
}

type ChatProps = {
  selection: Rect;
  view: Size;
  bubble: Omit<ComponentProps<typeof ChatBubble>, "layout" | "style" | "origin">;
};

/** The chat bubble placed beside the selection, joined to it by thought dots. */
function Chat({ selection, view, bubble: bubbleProps }: ChatProps) {
  const maxHeight = Math.min(560, Math.round(view.h * 0.7));
  const bubble = { w: BUBBLE_WIDTH, h: maxHeight };
  const p = placeBubble(selection, view, bubble);
  const dots = tailDots(selection, p, bubble);

  return (
    <>
      <svg className="tail" aria-hidden="true">
        {dots.map((d, i) => (
          <circle key={i} cx={d.x} cy={d.y} r={d.r} />
        ))}
      </svg>
      <ChatBubble
        layout="floating"
        style={bubbleStyle(p, maxHeight, view)}
        origin={ORIGINS[p.side]}
        {...bubbleProps}
      />
    </>
  );
}

const ORIGINS: Record<Placement["side"], string> = {
  right: "left top",
  bottom: "left top",
  left: "right top",
  top: "left bottom",
  inside: "center",
};

/** Bubbles above the selection grow upward, so they are pinned by their bottom. */
function bubbleStyle(p: Placement, maxHeight: number, view: Size) {
  return p.side === "top"
    ? { left: p.x, bottom: view.h - (p.y + maxHeight), maxHeight }
    : { left: p.x, top: p.y, maxHeight };
}

function useViewSize(): Size {
  const read = () => ({ w: window.innerWidth, h: window.innerHeight });
  const [size, setSize] = useState(read);
  useEffect(() => {
    const onResize = () => setSize(read());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return size;
}
