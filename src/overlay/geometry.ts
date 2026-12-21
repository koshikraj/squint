export type Point = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };
export type Size = { w: number; h: number };
export type Side = "right" | "bottom" | "left" | "top" | "inside";
export type Placement = { x: number; y: number; side: Side };

export const MIN_SELECTION = 12;

/** Turns a drag from `a` to `b` into a rect with positive width and height. */
export function rectFromDrag(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(b.x - a.x),
    h: Math.abs(b.y - a.y),
  };
}

/** A handle on a selection: a corner or a side, by compass point. */
export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/**
 * `r` with its `handle` dragged by (dx, dy). The opposite edges stay put, and
 * it never gets smaller than a usable selection.
 */
export function resizeRect(r: Rect, handle: Handle, dx: number, dy: number): Rect {
  let left = r.x;
  let top = r.y;
  let right = r.x + r.w;
  let bottom = r.y + r.h;
  if (handle.includes("w")) left = Math.min(left + dx, right - MIN_SELECTION);
  if (handle.includes("e")) right = Math.max(right + dx, left + MIN_SELECTION);
  if (handle.includes("n")) top = Math.min(top + dy, bottom - MIN_SELECTION);
  if (handle.includes("s")) bottom = Math.max(bottom + dy, top + MIN_SELECTION);
  return { x: left, y: top, w: right - left, h: bottom - top };
}

export function isUsableSelection(r: Rect): boolean {
  return r.w >= MIN_SELECTION && r.h >= MIN_SELECTION;
}

const clamp = (v: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(hi, v));

/**
 * Puts the chat bubble next to the selection: right, else below, left, above.
 * `bubble.h` should be the bubble's maximum height so it never grows off screen.
 * If nothing fits, the bubble sits in the corner farthest from the selection.
 */
export function placeBubble(
  sel: Rect,
  view: Size,
  bubble: Size,
  gap = 64,
  margin = 16,
): Placement {
  const maxX = view.w - bubble.w - margin;
  const maxY = view.h - bubble.h - margin;

  const right = sel.x + sel.w + gap;
  if (right <= maxX) {
    return { x: right, y: clamp(sel.y, margin, maxY), side: "right" };
  }
  const below = sel.y + sel.h + gap;
  if (below <= maxY) {
    return { x: clamp(sel.x, margin, maxX), y: below, side: "bottom" };
  }
  const left = sel.x - gap - bubble.w;
  if (left >= margin) {
    return { x: left, y: clamp(sel.y, margin, maxY), side: "left" };
  }
  const above = sel.y - gap - bubble.h;
  if (above >= margin) {
    return { x: clamp(sel.x, margin, maxX), y: above, side: "top" };
  }
  const selCenterX = sel.x + sel.w / 2;
  const selCenterY = sel.y + sel.h / 2;
  return {
    x: selCenterX > view.w / 2 ? margin : Math.max(margin, maxX),
    y: selCenterY > view.h / 2 ? margin : Math.max(margin, maxY),
    side: "inside",
  };
}

export type Dot = Point & { r: number };

/**
 * Three thought-bubble dots from the selection edge toward the bubble,
 * growing as they get closer to the bubble.
 */
export function tailDots(sel: Rect, p: Placement, bubble: Size): Dot[] {
  let from: Point;
  let to: Point;
  const anchorY = clamp(p.y + 44, sel.y + 8, sel.y + sel.h - 8);
  const anchorX = clamp(p.x + 44, sel.x + 8, sel.x + sel.w - 8);
  switch (p.side) {
    case "right":
      from = { x: sel.x + sel.w, y: anchorY };
      to = { x: p.x, y: clamp(anchorY, p.y + 24, p.y + bubble.h - 24) };
      break;
    case "left":
      from = { x: sel.x, y: anchorY };
      to = { x: p.x + bubble.w, y: clamp(anchorY, p.y + 24, p.y + bubble.h - 24) };
      break;
    case "bottom":
      from = { x: anchorX, y: sel.y + sel.h };
      to = { x: clamp(anchorX, p.x + 24, p.x + bubble.w - 24), y: p.y };
      break;
    case "top":
      from = { x: anchorX, y: sel.y };
      to = { x: clamp(anchorX, p.x + 24, p.x + bubble.w - 24), y: p.y + bubble.h };
      break;
    default:
      return [];
  }
  const radii = [5, 7.5, 10];
  return [0.22, 0.5, 0.78].map((t, i) => ({
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
    r: radii[i],
  }));
}
