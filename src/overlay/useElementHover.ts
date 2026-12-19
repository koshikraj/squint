import { useCallback, useEffect, useRef, useState } from "react";
import { elementAt, type ElementHit, type Scale } from "../lib/elements";
import type { Point, Rect } from "./geometry";

/** A thing on screen and how far out from it the person has widened. */
export type Target = { hit: ElementHit; level: number };

const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/**
 * The target for a new hit: the thing itself, unless the person widened and
 * that level is still there, so widening holds while the pointer moves inside
 * what was widened to.
 */
export function nextTarget(prev: Target | null, hit: ElementHit | null): Target | null {
  if (!hit || hit.levels.length === 0) return null;
  const kept = prev && prev.level > 0 ? prev.hit.levels[prev.level] : undefined;
  const level = kept ? hit.levels.findIndex((l) => sameRect(l.rect, kept.rect)) : -1;
  return { hit, level: Math.max(0, level) };
}

/** Moves a target one level out (`+1`) or in (`-1`), within its levels. */
export function widen(t: Target, by: number): Target {
  const level = Math.min(t.hit.levels.length - 1, Math.max(0, t.level + by));
  return level === t.level ? t : { ...t, level };
}

/**
 * Finds the thing under the pointer as it moves over a capture. One lookup
 * runs at a time, always for the latest point. `ready` turns on once a lookup
 * works; if one fails (no extension, say), lookups stop for this capture.
 */
export function useElementHover(captureId: string, scale: () => Scale) {
  const [target, setTarget] = useState<Target | null>(null);
  const [ready, setReady] = useState(false);
  const off = useRef(false);
  const busy = useRef(false);
  const wanted = useRef<Point | null>(null);
  // Bumped when the capture changes or the pointer leaves, so late answers are dropped.
  const gen = useRef(0);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const idRef = useRef(captureId);
  idRef.current = captureId;

  useEffect(() => {
    gen.current++;
    off.current = false;
    wanted.current = null;
    setTarget(null);
    setReady(false);
  }, [captureId]);

  const run = useCallback(async () => {
    if (busy.current || off.current) return;
    busy.current = true;
    try {
      while (wanted.current && !off.current) {
        const p = wanted.current;
        wanted.current = null;
        const g = gen.current;
        try {
          const hit = await elementAt(idRef.current, p.x, p.y, scaleRef.current());
          if (g !== gen.current) continue;
          setReady(true);
          setTarget((prev) => nextTarget(prev, hit));
        } catch (err) {
          if (g !== gen.current) continue;
          off.current = true;
          setTarget(null);
          console.info(`squint: click to snap is off for this capture: ${String(err)}`);
        }
      }
    } finally {
      busy.current = false;
    }
  }, []);

  /** The pointer moved to `p` over the screen. */
  const move = useCallback(
    (p: Point) => {
      wanted.current = p;
      void run();
    },
    [run],
  );

  /** The pointer left the screen, or went over Squint's own controls. */
  const hide = useCallback(() => {
    gen.current++;
    wanted.current = null;
    setTarget(null);
  }, []);

  const step = useCallback((by: number) => setTarget((t) => t && widen(t, by)), []);

  return { target, ready, move, hide, widen: step };
}
