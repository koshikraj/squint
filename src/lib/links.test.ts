import { describe, expect, it } from "vitest";
import { isOpenable } from "./links";

describe("isOpenable", () => {
  it("opens web pages and email", () => {
    expect(isOpenable("https://github.com/koshikraj/squint/pull/6")).toBe(true);
    expect(isOpenable("http://localhost:1420/")).toBe(true);
    expect(isOpenable("mailto:someone@example.com")).toBe(true);
  });

  it("leaves other links alone", () => {
    expect(isOpenable("javascript:alert(1)")).toBe(false);
    expect(isOpenable("file:///etc/passwd")).toBe(false);
    expect(isOpenable("src/chat/MessageList.tsx")).toBe(false);
    expect(isOpenable("#top")).toBe(false);
  });
});
