import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import {
  closeOverlay,
  cropCapture,
  watchCaptures,
  type Capture,
  type Crop,
} from "../lib/capture";
import { isTauri } from "../lib/platform";
import { Squint } from "../mascot/Squint";
import {
  isUsableSelection,
  rectFromDrag,
  type Point,
  type Rect,
} from "./geometry";
import "./overlay.css";

type Drag = { start: Point; current: Point };

export function Overlay() {
  const rootRef = useRef<HTMLDivElement>(null);
  const [capture, setCapture] = useState<Capture | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [selection, setSelection] = useState<Rect | null>(null);
  const [crop, setCrop] = useState<Crop | null>(null);

  const reset = useCallback(() => {
    setDrag(null);
    setSelection(null);
    setCrop(null);
    setError(null);
  }, []);

  useEffect(
    () =>
      watchCaptures(
        (c) => {
          reset();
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
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  const toPoint = (e: ReactPointerEvent): Point => ({ x: e.clientX, y: e.clientY });

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !capture) return;
    if ((e.target as HTMLElement).closest("[data-no-select]")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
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
    const sx = capture.width / rootRef.current.clientWidth;
    const sy = capture.height / rootRef.current.clientHeight;
    try {
      setCrop(
        await cropCapture(capture, {
          x: Math.round(rect.x * sx),
          y: Math.round(rect.y * sy),
          width: Math.round(rect.w * sx),
          height: Math.round(rect.h * sy),
        }),
      );
    } catch (err) {
      setError(`Couldn't save the selection. ${String(err)}`);
    }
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
      {capture && (
        <img className="overlay-shot" src={capture.src} alt="" draggable={false} />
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

      {crop && selection && (
        <div className="overlay-debug" data-no-select>
          Saved {crop.width} × {crop.height}
        </div>
      )}
    </div>
  );
}
