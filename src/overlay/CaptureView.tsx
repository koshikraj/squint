import { useEffect, useRef, useState } from "react";
import type { ComponentProps, PointerEvent as ReactPointerEvent } from "react";
import type { Capture, Crop, PixelRect } from "../lib/capture";
import { Squint } from "../mascot/Squint";
import { ChatBubble } from "../chat/ChatBubble";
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

/** A screenshot and what's selected on it. */
export type Shot = {
  capture: Capture;
  /** The selection in page pixels. */
  selection: Rect | null;
  /** The selection in screenshot pixels. */
  pixelRect: PixelRect | null;
  crop: Crop | null;
  /** The selection's snap. Dragging again replaces it while it's unsent. */
  snapId: string | null;
};

export type BubbleProps = Omit<ComponentProps<typeof ChatBubble>, "layout" | "style" | "origin">;

type Props = {
  shot: Shot;
  /** True while adding a snap to the open chat: the hint says so. */
  adding: boolean;
  error: string | null;
  /** A new drag began, so the old selection is gone. */
  onSelectStart: () => void;
  onSelect: (rect: Rect, pixels: PixelRect) => void;
  /** The screenshot has loaded and can be shown. */
  onLoaded: () => void;
  bubble: BubbleProps;
};

type Drag = { start: Point; current: Point };

/** The frozen screen: drag over part of it, and the chat opens beside it. */
export function CaptureView({ shot, adding, error, onSelectStart, onSelect, onLoaded, bubble }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const view = useViewSize();
  const { capture, selection } = shot;

  const toPoint = (e: ReactPointerEvent): Point => ({ x: e.clientX, y: e.clientY });

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-no-select]")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    onSelectStart();
    setDrag({ start: toPoint(e), current: toPoint(e) });
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    setDrag({ ...drag, current: toPoint(e) });
  };

  const onPointerUp = () => {
    if (!drag || !rootRef.current) return;
    const rect = rectFromDrag(drag.start, drag.current);
    setDrag(null);
    if (!isUsableSelection(rect)) return;
    const sx = capture.width / rootRef.current.clientWidth;
    const sy = capture.height / rootRef.current.clientHeight;
    onSelect(rect, {
      x: Math.round(rect.x * sx),
      y: Math.round(rect.y * sy),
      width: Math.round(rect.w * sx),
      height: Math.round(rect.h * sy),
    });
  };

  const active = drag ? rectFromDrag(drag.start, drag.current) : selection;

  return (
    <div
      ref={rootRef}
      className="overlay"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      <img
        className="overlay-shot"
        src={capture.src}
        alt=""
        draggable={false}
        onLoad={onLoaded}
      />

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

      {!active && (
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

      {selection && !drag && <Chat selection={selection} view={view} bubble={bubble} />}
    </div>
  );
}

type ChatProps = {
  selection: Rect;
  view: Size;
  bubble: BubbleProps;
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
