import { describe, expect, it } from "vitest";
import { MIN_SELECTION, placeBubble, rectFromDrag, resizeRect, tailDots } from "./geometry";

const view = { w: 1920, h: 1080 };
const bubble = { w: 380, h: 560 };

describe("resizeRect", () => {
  const r = { x: 100, y: 100, w: 200, h: 100 };

  it("moves only the dragged corner or side", () => {
    expect(resizeRect(r, "se", 20, 30)).toEqual({ x: 100, y: 100, w: 220, h: 130 });
    expect(resizeRect(r, "nw", -10, -20)).toEqual({ x: 90, y: 80, w: 210, h: 120 });
    expect(resizeRect(r, "s", 50, 40)).toEqual({ x: 100, y: 100, w: 200, h: 140 });
    expect(resizeRect(r, "w", 30, 99)).toEqual({ x: 130, y: 100, w: 170, h: 100 });
  });

  it("never shrinks below a usable selection, even dragged past the far side", () => {
    expect(resizeRect(r, "e", -500, 0)).toEqual({ x: 100, y: 100, w: MIN_SELECTION, h: 100 });
    expect(resizeRect(r, "n", 0, 400)).toEqual({ x: 100, y: 200 - MIN_SELECTION, w: 200, h: MIN_SELECTION });
  });
});

describe("rectFromDrag", () => {
  it("normalizes drags in any direction", () => {
    expect(rectFromDrag({ x: 300, y: 200 }, { x: 100, y: 50 })).toEqual({
      x: 100,
      y: 50,
      w: 200,
      h: 150,
    });
  });
});

describe("placeBubble", () => {
  it("prefers the right side", () => {
    const p = placeBubble({ x: 100, y: 100, w: 400, h: 200 }, view, bubble);
    expect(p.side).toBe("right");
    expect(p.x).toBe(564);
    expect(p.y).toBe(100);
  });

  it("goes below when the right is too tight", () => {
    const p = placeBubble({ x: 1300, y: 100, w: 500, h: 200 }, view, bubble);
    expect(p.side).toBe("bottom");
    expect(p.x + bubble.w).toBeLessThanOrEqual(view.w - 16);
  });

  it("goes left when right and below do not fit", () => {
    const p = placeBubble({ x: 1300, y: 600, w: 500, h: 300 }, view, bubble);
    expect(p.side).toBe("left");
  });

  it("keeps the bubble on screen vertically", () => {
    const p = placeBubble({ x: 100, y: 900, w: 200, h: 100 }, view, bubble);
    expect(p.y + bubble.h).toBeLessThanOrEqual(view.h - 16);
  });

  it("falls back inside the screen for a huge selection", () => {
    const p = placeBubble({ x: 10, y: 10, w: 1900, h: 1060 }, view, bubble);
    expect(p.side).toBe("inside");
    expect(p.x).toBeGreaterThanOrEqual(16);
    expect(p.y).toBeGreaterThanOrEqual(16);
  });
});

describe("tailDots", () => {
  it("draws three growing dots between selection and bubble", () => {
    const sel = { x: 100, y: 100, w: 400, h: 200 };
    const p = placeBubble(sel, view, bubble);
    const dots = tailDots(sel, p, bubble);
    expect(dots).toHaveLength(3);
    expect(dots[0].r).toBeLessThan(dots[2].r);
    for (const d of dots) {
      expect(d.x).toBeGreaterThan(sel.x + sel.w);
      expect(d.x).toBeLessThan(p.x);
    }
  });
});
