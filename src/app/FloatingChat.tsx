import { useEffect, useRef } from "react";
import { ChatBubble } from "../chat/ChatBubble";
import { resizeBubble, showBubble } from "../lib/window";
import type { BubbleProps } from "../overlay/CaptureView";

/** Room around the bubble for its shadow; the window is see-through there. */
const PAD = 20;
const WIDTH = 380;
const MAX_HEIGHT = 560;
/** About how tall the small message box with a snap is, to show it before it's measured. */
const FIRST_HEIGHT = 150;

type Props = {
  bubble: BubbleProps & { onOpenInWindow: () => void };
  /** The bubble can't be shown (no extension that places windows): use the app. */
  onFallback: () => void;
};

/**
 * The chat as a bubble beside the thing it's about, over the live screen.
 * Squint's window is just this bubble: it starts as a small message box,
 * grows into the chat once something is sent, and the window follows its size.
 */
export function FloatingChat({ bubble, onFallback }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const fallback = useRef(onFallback);
  fallback.current = onFallback;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const max = MAX_HEIGHT + PAD * 2;
    // A hidden window lays nothing out, so the bubble is shown at about its
    // size first, and follows its real size once it's on screen.
    showBubble(WIDTH + PAD * 2, FIRST_HEIGHT + PAD * 2, max).catch((err) => {
      console.info(`squint: the chat opens in the window instead of a bubble: ${String(err)}`);
      fallback.current();
    });
    const observer = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      if (r.height > 0) void resizeBubble(Math.ceil(r.width) + PAD * 2, Math.ceil(r.height) + PAD * 2, max);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="floating-chat" style={{ padding: PAD }}>
      <div ref={ref} className="floating-chat-body">
        <ChatBubble
          layout="floating"
          compact
          style={{ width: WIDTH, maxHeight: MAX_HEIGHT }}
          origin="left top"
          {...bubble}
        />
      </div>
    </div>
  );
}
