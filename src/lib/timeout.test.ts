import { afterEach, describe, expect, it, vi } from "vitest";
import { withTimeout } from "./timeout";

describe("withTimeout", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("settles like the promise when it's in time", async () => {
    await expect(withTimeout(Promise.resolve(3), 1000, "Too slow")).resolves.toBe(3);
    await expect(withTimeout(Promise.reject(new Error("No")), 1000, "Too slow")).rejects.toThrow("No");
  });

  it("rejects with the message when time runs out", async () => {
    vi.useFakeTimers();
    const result = withTimeout(new Promise(() => {}), 1000, "Too slow");
    vi.advanceTimersByTime(1000);
    await expect(result).rejects.toThrow("Too slow");
  });

  it("clears its timer once the promise settles", async () => {
    vi.useFakeTimers();
    await withTimeout(Promise.resolve(1), 1000, "Too slow");
    expect(vi.getTimerCount()).toBe(0);
  });
});
