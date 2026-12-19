import { describe, expect, it } from "vitest";
import type { ElementHit } from "../lib/elements";
import { nextTarget, widen } from "./useElementHover";

const level = (x: number, y: number, w: number, h: number, label = "") => ({
  rect: { x, y, w, h },
  role: "panel",
  label,
});

const hit = (id: number, ...levels: ReturnType<typeof level>[]): ElementHit => ({ id, app: "Code", levels });

describe("nextTarget", () => {
  it("starts on the thing itself", () => {
    expect(nextTarget(null, hit(1, level(0, 0, 10, 10), level(0, 0, 50, 50)))?.level).toBe(0);
  });

  it("stays on a widened level while the pointer moves inside it", () => {
    const before = { hit: hit(1, level(0, 0, 10, 10), level(0, 0, 50, 50)), level: 1 };
    const after = nextTarget(before, hit(2, level(20, 20, 10, 10), level(0, 0, 50, 50)));
    expect(after?.level).toBe(1);
  });

  it("goes to a smaller thing inside the one under the pointer before", () => {
    const before = { hit: hit(1, level(0, 0, 50, 50)), level: 0 };
    expect(nextTarget(before, hit(2, level(20, 20, 10, 10), level(0, 0, 50, 50)))?.level).toBe(0);
  });

  it("starts again on the thing once the widened level is left", () => {
    const before = { hit: hit(1, level(0, 0, 10, 10), level(0, 0, 50, 50)), level: 1 };
    expect(nextTarget(before, hit(2, level(90, 90, 10, 10), level(60, 60, 50, 50)))?.level).toBe(0);
  });

  it("has nothing to show where nothing was found", () => {
    expect(nextTarget(null, null)).toBeNull();
    expect(nextTarget(null, hit(1))).toBeNull();
  });
});

describe("widen", () => {
  const t = { hit: hit(1, level(0, 0, 10, 10), level(0, 0, 50, 50)), level: 0 };

  it("steps out and back in", () => {
    expect(widen(t, 1).level).toBe(1);
    expect(widen(widen(t, 1), -1).level).toBe(0);
  });

  it("stops at the thing and at the window", () => {
    expect(widen(t, -1)).toBe(t);
    expect(widen(widen(t, 1), 1).level).toBe(1);
  });
});
