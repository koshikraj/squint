import { describe, expect, it } from "vitest";
import type { ChatItem } from "../chat/types";
import { applyUpdate } from "./useAgentChat";

describe("applyUpdate", () => {
  it("joins streamed text into one agent message", () => {
    let items: ChatItem[] = [{ kind: "user", id: "u1", text: "hi" }];
    items = applyUpdate(items, { type: "text", text: "Hel" });
    items = applyUpdate(items, { type: "text", text: "lo" });
    expect(items).toHaveLength(2);
    expect(items[1]).toMatchObject({ kind: "agent", text: "Hello" });
  });

  it("starts a new agent message after a tool call", () => {
    let items: ChatItem[] = [];
    items = applyUpdate(items, { type: "text", text: "Checking." });
    items = applyUpdate(items, { type: "tool", id: "t1", title: "Read a.ts" });
    items = applyUpdate(items, { type: "text", text: "Done." });
    expect(items.map((i) => i.kind)).toEqual(["agent", "tool", "agent"]);
  });

  it("updates a tool call in place", () => {
    let items: ChatItem[] = [];
    items = applyUpdate(items, {
      type: "tool",
      id: "t1",
      title: "Run tests",
      status: "in_progress",
      toolKind: "execute",
    });
    items = applyUpdate(items, { type: "tool", id: "t1", status: "completed" });
    expect(items).toEqual([
      {
        kind: "tool",
        id: "tool:t1",
        title: "Run tests",
        status: "completed",
        toolKind: "execute",
      },
    ]);
  });
});
