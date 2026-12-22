import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { ChatBubble } from "../chat/ChatBubble";
import {
  bubbleSized,
  moveBubble,
  onBubbleSide,
  resizeBubble,
  resizeBubbleFrom,
  showBubble,
  type Corner,
} from "../lib/window";
import type { BubbleProps } from "../overlay/CaptureView";
import { GripIcon } from "../ui/icons";

/** Room around the bubble for its shadow; the window is see-through there. */
const PAD = 20;
const WIDTH = 380;
const MAX_HEIGHT = 560;
/** About how tall the small message box with a snap is, to show it before it's measured. */
const FIRST_HEIGHT = 150;
/** The smallest the grip makes the chat. */
const MIN_WIDTH = 320;
const MIN_HEIGHT = 260;
/** How far the pointer moves before a press on the grip or header becomes a drag. */
const DRAG_START = 4;
/** Where the size the person gave the chat is kept, so later chats open at it too. */
const KEPT_SIZE = "squint.chatSize";

/** The window's size, shadow room included. */
type Size = { width: number; height: number };

function keptSize(): Size | null {
  try {
    const s: unknown = JSON.parse(localStorage.getItem(KEPT_SIZE) ?? "null");
    if (s && typeof s === "object" && "width" in s && "height" in s) {
      const { width, height } = s as Size;
      if (Number.isFinite(width) && Number.isFinite(height)) return { width, height };
    }
  } catch {
    // Nothing kept, or storage is off: the chat fits its messages.
  }
  return null;
}

function keepSize(size: Size | null) {
  try {
    if (size) localStorage.setItem(KEPT_SIZE, JSON.stringify(size));
    else localStorage.removeItem(KEPT_SIZE);
  } catch {
    // The size then holds for this chat only.
  }
}

/** The header and the bubble's bare edges move it; its controls don't. */
function movesWindow(target: EventTarget): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest("button, a, input, textarea, select, [role='button'], [role='listbox']")) return false;
  return target.closest(".bubble-header") !== null || target.matches(".bubble");
}

/**
 * Calls `start` once the pointer pressed in `e` has moved a little. Until then
 * the page keeps the pointer, so a click or double-click stays a click.
 */
function onceDragged(e: ReactPointerEvent<HTMLElement>, start: () => void) {
  const el = e.currentTarget;
  const { pointerId, clientX, clientY } = e;
  el.setPointerCapture(pointerId);
  const move = (m: PointerEvent) => {
    if (Math.hypot(m.clientX - clientX, m.clientY - clientY) < DRAG_START) return;
    done();
    start();
  };
  const done = () => {
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", done);
    el.removeEventListener("pointercancel", done);
    if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", done);
  el.addEventListener("pointercancel", done);
}

type Props = {
  bubble: BubbleProps & { onOpenInWindow: () => void };
  /** The bubble can't be shown (no extension that places windows): use the app. */
  onFallback: () => void;
};

/**
 * The chat as a bubble beside the thing it's about, over the live screen.
 * Squint's window is just this bubble: it starts as a small message box and
 * grows into the chat once something is sent, the window following its size.
 * Its header moves it, and once you've asked, a grip in the corner away from
 * the thing resizes it; the bubble then fills the window instead.
 */
export function FloatingChat({ bubble, onFallback }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const fallback = useRef(onFallback);
  fallback.current = onFallback;

  const expanded = bubble.items.length > 0 || bubble.status === "thinking";
  const [chosen, setChosen] = useState<Size | null>(keptSize);
  const sized = expanded && chosen !== null;
  const sizedRef = useRef(sized);
  sizedRef.current = sized;
  // Which side of its thing the bubble is on, so the grip sits away from it.
  const [side, setSide] = useState("right");
  const corner: Corner = side === "left" ? "sw" : "se";

  useEffect(() => onBubbleSide(setSide), []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const max = MAX_HEIGHT + PAD * 2;
    // A hidden window lays nothing out, so the bubble is shown at about its
    // size first, and follows its real size once it's on screen.
    const first = sizedRef.current ? chosen : null;
    showBubble(first?.width ?? WIDTH + PAD * 2, first?.height ?? FIRST_HEIGHT + PAD * 2, first?.height ?? max).catch(
      (err) => {
        console.info(`squint: the chat opens in the window instead of a bubble: ${String(err)}`);
        fallback.current();
      },
    );
    const observer = new ResizeObserver(() => {
      // At a size the person gave it, the bubble fills the window instead.
      if (sizedRef.current) return;
      const r = el.getBoundingClientRect();
      if (r.height > 0) void resizeBubble(Math.ceil(r.width) + PAD * 2, Math.ceil(r.height) + PAD * 2, max);
    });
    observer.observe(el);
    return () => observer.disconnect();
    // Shown once, at the size it has when it first appears.
  }, []);

  // The chat grew into a size given earlier: the window takes it. (When the
  // grip gives it, the window already has it.)
  const wasSized = useRef(sized);
  const gripped = useRef(false);
  useEffect(() => {
    if (sized && !wasSized.current && !gripped.current && chosen) {
      void resizeBubble(chosen.width, chosen.height, chosen.height);
    }
    wasSized.current = sized;
    gripped.current = false;
  }, [sized, chosen]);

  // While it has a size of its own, the size GNOME gives the window is kept.
  useEffect(() => {
    if (!sized) return;
    let timer = 0;
    const resized = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const size = { width: window.innerWidth, height: window.innerHeight };
        setChosen(size);
        keepSize(size);
        void bubbleSized(size.width, size.height);
      }, 250);
    };
    window.addEventListener("resize", resized);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("resize", resized);
    };
  }, [sized]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !movesWindow(e.target)) return;
    e.preventDefault();
    onceDragged(e, () => void moveBubble());
  };

  const onGripDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    onceDragged(e, () => {
      if (!sizedRef.current) {
        gripped.current = true;
        setChosen({ width: window.innerWidth, height: window.innerHeight });
      }
      void resizeBubbleFrom(corner, { width: MIN_WIDTH + PAD * 2, height: MIN_HEIGHT + PAD * 2 });
    });
  };

  const fit = () => {
    setChosen(null);
    keepSize(null);
  };

  return (
    <div className="floating-chat" data-sized={sized || undefined} style={{ padding: PAD }}>
      <div ref={ref} className="floating-chat-body" onPointerDown={onPointerDown}>
        <ChatBubble
          layout="floating"
          compact
          style={sized ? { width: "100%", height: "100%" } : { width: WIDTH, maxHeight: MAX_HEIGHT }}
          origin="left top"
          {...bubble}
        />
        {expanded && (
          <button
            type="button"
            className="chat-grip"
            data-corner={corner}
            aria-label="Resize the chat"
            title="Drag to resize. Double-click to fit the messages again."
            onPointerDown={onGripDown}
            onDoubleClick={fit}
          >
            <GripIcon size={18} />
          </button>
        )}
      </div>
    </div>
  );
}
