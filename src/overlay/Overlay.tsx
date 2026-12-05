import { useCallback, useEffect, useRef, useState } from "react";
import type { ComponentProps, PointerEvent as ReactPointerEvent } from "react";
import {
  closeOverlay,
  cropCapture,
  revealOverlay,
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
import { Squint } from "../mascot/Squint";
import { ChatBubble, type WatchState } from "../chat/ChatBubble";
import { acpDriver } from "../agents/acpDriver";
import { mockDriver } from "../agents/mockAgent";
import { useAgentChat } from "../agents/useAgentChat";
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
  const pixelRect = useRef<PixelRect | null>(null);
  const view = useViewSize();
  useTheme(settings.theme);

  const agents = settings.agents;
  const agent =
    agents.find((a) => a.id === (agentId ?? settings.defaultAgentId)) ?? agents[0];
  const chat = useAgentChat({
    agent,
    crop,
    driver: isTauri ? acpDriver : mockDriver,
    liveFrame: watch === "on" && crop ? () => lookLive(crop) : null,
  });
  const notice = chat.notice;

  useEffect(() => {
    if (layout === "window") document.documentElement.dataset.layout = "window";
    else delete document.documentElement.dataset.layout;
  }, [layout]);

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
          reset();
          setAgentId(null);
          setCapture(c);
        },
        (message) => setError(message),
      ),
    [reset],
  );

  const close = useCallback(() => {
    reset();
    void closeOverlay();
    // In a browser preview, bring the mock screen back so there is something to try.
    if (!isTauri) window.setTimeout(() => setCapture((c) => c && { ...c }), 400);
  }, [reset]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // In its own window the chat stays open while you work elsewhere.
      if (e.key === "Escape" && layout === "floating") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close, layout]);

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
      if (gen === selectionGen.current) setCrop(result);
    } catch (err) {
      if (gen === selectionGen.current) setError(`Couldn't save the selection. ${String(err)}`);
    }
  };

  const active = drag ? rectFromDrag(drag.start, drag.current) : selection;

  const bubbleProps = {
    agents,
    agentId: agent.id,
    items: chat.items,
    status: chat.status,
    watch,
    onWatch: () => void startWatching(),
    onStopWatching: () => void stopWatching(),
    onSwitchAgent: setAgentId,
    onSend: chat.send,
    onStop: chat.stop,
    onAnswer: chat.answer,
    onClose: close,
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
          <span>Drag over anything to ask about it</span>
          <kbd>Esc</kbd>
          <span className="overlay-hint-soft">to close</span>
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
