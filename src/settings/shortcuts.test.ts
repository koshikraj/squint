import { describe, expect, it } from "vitest";
import { shortcutLabel } from "./shortcuts";

describe("shortcutLabel", () => {
  it("uses the offered shortcut's own label", () => {
    expect(shortcutLabel("<Super><Shift>s")).toBe("Super + Shift + S");
  });

  it("spells out other shortcuts", () => {
    expect(shortcutLabel("<Primary><Alt>p")).toBe("Ctrl + Alt + P");
    expect(shortcutLabel("<Super>Print")).toBe("Super + Print");
  });
});
