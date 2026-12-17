import { describe, expect, it, vi } from "vitest";
import { openSession } from "./openSession";

const fails = () => Promise.reject(new Error("Session not found"));

describe("openSession", () => {
  it("resumes when it can", async () => {
    const load = vi.fn(() => Promise.resolve("loaded"));
    const create = vi.fn(() => Promise.resolve("new"));
    const out = await openSession({ resume: () => Promise.resolve("resumed"), load, create });
    expect(out).toEqual({ how: "resumed", session: "resumed" });
    expect(load).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("loads when resuming fails", async () => {
    const out = await openSession({
      resume: fails,
      load: () => Promise.resolve("loaded"),
      create: () => Promise.resolve("new"),
    });
    expect(out.how).toBe("loaded");
  });

  it("starts a new session when the agent no longer has the old one", async () => {
    const out = await openSession({ resume: fails, load: fails, create: () => Promise.resolve("new") });
    expect(out).toEqual({ how: "new", session: "new" });
  });

  it("starts a new session when there's nothing to pick up", async () => {
    const out = await openSession({ create: () => Promise.resolve("new") });
    expect(out.how).toBe("new");
  });

  it("fails when even a new session can't start", async () => {
    await expect(openSession({ resume: fails, create: fails })).rejects.toThrow("Session not found");
  });
});
