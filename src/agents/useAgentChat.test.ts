import { describe, expect, it } from "vitest";
import type { ChatItem } from "../chat/types";
import type { Crop } from "../lib/capture";
import { applyUpdate, beforeQueued, buildPrompt, elementNote } from "./useAgentChat";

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

const snap = (name: string): Crop => ({
  path: `/cache/captures/1/${name}.png`,
  base64: name,
  width: 10,
  height: 10,
});

const live = { path: "/cache/live/latest.png", base64: "live", takenAt: 0 };

describe("buildPrompt", () => {
  it("sends just the text when nothing is attached", () => {
    const parts = buildPrompt("hi", { live: null, snaps: [], followUp: false, images: true });
    expect(parts).toEqual([{ type: "text", text: "hi" }]);
  });

  it("attaches the first snap with a note on what it is", () => {
    const parts = buildPrompt("what is this?", {
      live: null,
      snaps: [snap("a")],
      followUp: false,
      images: true,
    });
    expect(parts.map((p) => p.type)).toEqual(["image", "file", "text"]);
    const text = parts[2].type === "text" ? parts[2].text : "";
    expect(text).toMatch(/^what is this\?\n\n\(Context: This is about the part of my screen/);
    expect(text).toContain("/cache/captures/1/a.png");
  });

  it("sends a picked thing's text right after its image", () => {
    const picked = {
      ...snap("a"),
      element: { app: "Terminal", label: "Received: -900", text: "Expected: 90\nReceived: -900" },
    };
    const parts = buildPrompt("why?", { live: null, snaps: [picked], followUp: false, images: true });
    expect(parts.map((p) => p.type)).toEqual(["image", "file", "text", "text"]);
    expect(parts[2]).toEqual({
      type: "text",
      text: "The text of what the image shows (Terminal · Received: -900):\n```\nExpected: 90\nReceived: -900\n```",
    });
  });

  it("sends a watched thing's fresh text after the live picture", () => {
    const live = {
      path: "/cache/live-1.png",
      base64: "AAAA",
      takenAt: 0,
      text: { app: "Terminal", label: "tests", text: "PASS" },
    };
    const parts = buildPrompt("now?", { live, snaps: [], followUp: true, images: true });
    expect(parts.map((p) => p.type)).toEqual(["image", "file", "text", "text"]);
    const note = parts[2].type === "text" ? parts[2].text : "";
    expect(note).toMatch(/^The text of what the image shows as of .+ \(Terminal · tests\):\n```\nPASS\n```$/);
  });

  it("fences picked text past any backticks in it", () => {
    const note = elementNote({ app: "Code", label: "README.md", text: "```js\nhi\n```" }, 2);
    expect(note).toBe("The text of what image 2 shows (Code · README.md):\n````\n```js\nhi\n```\n````");
  });

  it("says later snaps are more parts of the screen, in order", () => {
    const parts = buildPrompt("and these?", {
      live: null,
      snaps: [snap("b"), snap("c")],
      followUp: true,
      images: true,
    });
    expect(parts.map((p) => p.type)).toEqual(["image", "file", "image", "file", "text"]);
    const text = parts[4].type === "text" ? parts[4].text : "";
    expect(text).toContain("I also selected 2 more parts of my screen");
    expect(text).toContain("b.png, /cache/captures/1/c.png");
  });

  it("sends only file paths to agents that don't take images", () => {
    const parts = buildPrompt("hi", { live: null, snaps: [snap("a")], followUp: false, images: false });
    expect(parts.map((p) => p.type)).toEqual(["file", "text"]);
  });

  it("puts the live region first and the snaps after it", () => {
    const parts = buildPrompt("check", {
      live,
      snaps: [snap("a")],
      followUp: false,
      images: true,
    });
    expect(parts.slice(0, 2)).toMatchObject([
      { type: "image", base64: "live" },
      { type: "file", name: "live-region.png" },
    ]);
    const text = parts[4].type === "text" ? parts[4].text : "";
    expect(text).toContain("The first attached image shows the part of my screen I'm watching");
    expect(text).toContain("I also selected another part of my screen");
  });
});

describe("beforeQueued", () => {
  const note: ChatItem = { kind: "notice", id: "n", text: "Picked up again.", tone: "info" };
  const said: ChatItem[] = [
    { kind: "user", id: "u1", text: "Why?" },
    { kind: "agent", id: "a1", text: "Because." },
    { kind: "user", id: "u2", text: "And now?" },
  ];

  it("goes before the messages the agent hasn't had yet", () => {
    expect(beforeQueued(said, note, 1).map((i) => i.id)).toEqual(["u1", "a1", "n", "u2"]);
  });

  it("goes at the end when nothing is waiting", () => {
    expect(beforeQueued(said, note, 0).map((i) => i.id)).toEqual(["u1", "a1", "u2", "n"]);
  });
});
