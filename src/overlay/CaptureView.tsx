import { useEffect, useRef, useState } from "react";
import type { ComponentProps, PointerEvent as ReactPointerEvent, WheelEvent as ReactWheelEvent } from "react";
import type { Capture, Crop, PixelRect } from "../lib/capture";
import { levelName } from "../lib/elements";
import { Squint } from "../mascot/Squint";
import { ChatBubble } from "../chat/ChatBubble";
import {
  HANDLES,
  isUsableSelection,
  placeBubble,
  rectFromDrag,
  resizeRect,
  tailDots,
  type Handle,
  type Placement,
  type Point,
  type Rect,
  type Size,
} from "./geometry";
import { useElementHover, type Target } from "./useElementHover";
import "./overlay.css";

const BUBBLE_WIDTH = 380;
/** A press that moves less than this is a click, not a drag. */
const DRAG_START = 5;
/** Wheel travel for one step out or in. */
const WHEEL_STEP = 40;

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
  /**
   * An area was dragged over, a thing picked by clicking it (`picked`), or the
   * selection resized with its handles (`"area"`).
   */
  onSelect: (rect: Rect, pixels: PixelRect, picked?: Target | "area") => void;
  /** The screenshot has loaded and can be shown. */
  onLoaded: () => void;
  bubble: BubbleProps;
};

type Drag = { start: Point; current: Point };
/** A selection being resized by one of its handles. */
type Resize = { handle: Handle; from: Rect; start: Point; current: Point };

/**
 * The frozen screen: click a thing or drag over an area, and the chat opens
 * beside it. The thing under the pointer is outlined; scrolling widens the
 * outline to what holds it.
 */
export function CaptureView({ shot, adding, error, onSelectStart, onSelect, onLoaded, bubble }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [resize, setResize] = useState<Resize | null>(null);
  // Where the left button went down, until it's a drag or a click.
  const press = useRef<Point | null>(null);
  const wheel = useRef(0);
  const view = useViewSize();
  const { capture, selection } = shot;
  const hover = useElementHover(capture.id, () => {
    const el = rootRef.current;
    return el
      ? { x: el.clientWidth / capture.width, y: el.clientHeight / capture.height }
      : { x: 1, y: 1 };
  });

  const toPoint = (e: { clientX: number; clientY: number }): Point => ({ x: e.clientX, y: e.clientY });
  const overControls = (e: { target: EventTarget }) =>
    (e.target as HTMLElement).closest("[data-no-select]") !== null;

  /** Page pixels to screenshot pixels. */
  const toPixels = (rect: Rect): PixelRect => {
    const el = rootRef.current;
    const sx = el ? capture.width / el.clientWidth : 1;
    const sy = el ? capture.height / el.clientHeight : 1;
    return {
      x: Math.round(rect.x * sx),
      y: Math.round(rect.y * sy),
      width: Math.round(rect.w * sx),
      height: Math.round(rect.h * sy),
    };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || overControls(e)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    press.current = toPoint(e);
  };

  /** A handle grabbed: the selection resizes until it's let go. */
  const onHandleDown = (handle: Handle) => (e: ReactPointerEvent<HTMLSpanElement>) => {
    if (e.button !== 0 || !selection) return;
    e.stopPropagation();
    rootRef.current?.setPointerCapture(e.pointerId);
    const p = toPoint(e);
    setResize({ handle, from: selection, start: p, current: p });
  };

  const resized = (r: Resize): Rect =>
    resizeRect(r.from, r.handle, r.current.x - r.start.x, r.current.y - r.start.y);

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = toPoint(e);
    if (resize) {
      setResize({ ...resize, current: p });
      return;
    }
    if (drag) {
      setDrag({ ...drag, current: p });
      return;
    }
    const start = press.current;
    if (start) {
      if (Math.hypot(p.x - start.x, p.y - start.y) >= DRAG_START) {
        hover.hide();
        onSelectStart();
        setDrag({ start, current: p });
      }
      return;
    }
    // Things are outlined while picking; once the chat is open, the camera
    // button or the shortcut picks again.
    if (overControls(e) || selection) hover.hide();
    else hover.move(p);
  };

  const onPointerUp = () => {
    if (resize) {
      const rect = resized(resize);
      setResize(null);
      if (rect.x === resize.from.x && rect.y === resize.from.y && rect.w === resize.from.w && rect.h === resize.from.h) return;
      onSelectStart();
      onSelect(rect, toPixels(rect), "area");
      return;
    }
    const pressed = press.current;
    press.current = null;
    if (drag) {
      const rect = rectFromDrag(drag.start, drag.current);
      setDrag(null);
      if (isUsableSelection(rect)) onSelect(rect, toPixels(rect));
      return;
    }
    // A click picks the outlined thing.
    const t = hover.target;
    if (!pressed || !t || selection) return;
    const rect = t.hit.levels[t.level].rect;
    onSelectStart();
    onSelect(rect, toPixels(rect), t);
  };

  const onWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    if (drag || !hover.target || overControls(e)) return;
    wheel.current += e.deltaY;
    if (Math.abs(wheel.current) < WHEEL_STEP) return;
    // Scrolling up widens, down narrows.
    hover.widen(wheel.current < 0 ? 1 : -1);
    wheel.current = 0;
  };

  // ↑ and ↓ widen and narrow too, unless the chat's message box has the keys.
  const { widen } = hover;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      const el = document.activeElement as HTMLElement | null;
      if (el?.closest("input, textarea, [contenteditable]")) return;
      e.preventDefault();
      widen(e.key === "ArrowUp" ? 1 : -1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [widen]);

  const active = drag ? rectFromDrag(drag.start, drag.current) : resize ? resized(resize) : selection;
  const target = active ? null : hover.target;
  const outlined = target?.hit.levels[target.level];

  return (
    <div
      ref={rootRef}
      className="overlay"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={() => hover.hide()}
      onWheel={onWheel}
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
          {(drag || resize) && (
            <span className="overlay-size">
              {Math.round(active.w)} × {Math.round(active.h)}
            </span>
          )}
          {!drag &&
            HANDLES.map((h) => (
              <span
                key={h}
                className="overlay-handle"
                data-handle={h}
                data-active={resize?.handle === h ? "" : undefined}
                data-no-select
                onPointerDown={onHandleDown(h)}
              />
            ))}
        </div>
      ) : (
        !outlined && <div className="overlay-scrim" />
      )}

      {target && outlined && <TargetOutline target={target} rect={outlined.rect} view={view} />}

      {!active && (
        <div className="overlay-hint" data-no-select>
          <Squint size={24} />
          <span>{hintText(hover.ready, adding)}</span>
          {target && target.hit.levels.length > 1 && (
            <>
              <kbd>Scroll</kbd>
              <span className="overlay-hint-soft">to widen</span>
            </>
          )}
          <kbd>Esc</kbd>
          <span className="overlay-hint-soft">{adding ? "to go back" : "to close"}</span>
        </div>
      )}

      {error && (
        <div className="overlay-error" role="alert" data-no-select>
          {error}
        </div>
      )}

      {selection && !drag && !resize && <Chat selection={selection} view={view} bubble={bubble} />}
    </div>
  );
}

function hintText(canClick: boolean, adding: boolean): string {
  if (canClick) return adding ? "Click or drag over anything to add it" : "Click or drag over anything to ask about it";
  return adding ? "Drag over anything to add it to the chat" : "Drag over anything to ask about it";
}

const TAG_HEIGHT = 30;

/**
 * The outline around the thing under the pointer, which lifts the dimming
 * like a selection does, and a tag saying what the thing is.
 */
function TargetOutline({ target, rect, view }: { target: Target; rect: Rect; view: Size }) {
  const level = target.hit.levels[target.level];
  // The tag sits above the outline, else below it, else inside its top.
  const above = rect.y - TAG_HEIGHT - 6;
  const below = rect.y + rect.h + 6;
  const top = above >= 8 ? above : below + TAG_HEIGHT <= view.h - 8 ? below : rect.y + 8;
  const left = Math.max(8, Math.min(rect.x, view.w - 240));
  return (
    <>
      <div className="overlay-target" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }} />
      <div className="overlay-tag" style={{ left, top }}>
        <span className="overlay-tag-app">{target.hit.app}</span>
        {target.hit.bare ? (
          <>
            <span className="overlay-tag-name">Whole window</span>
            <span className="overlay-tag-soft">drag to pick part of it</span>
          </>
        ) : (
          <span className="overlay-tag-name">{levelName(level)}</span>
        )}
      </div>
    </>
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
