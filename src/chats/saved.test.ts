import { describe, expect, it } from "vitest";
import type { ChatItem } from "../chat/types";
import {
  chatTitle,
  fromSavedItems,
  groupByDay,
  snapNames,
  startedLabel,
  toSavedItems,
  whenLabel,
  type ChatSummary,
} from "./saved";

const items: ChatItem[] = [
  {
    kind: "user",
    id: "u1",
    text: "  Why is   this test\nfailing?  ",
    images: ["data:image/png;base64,AAA"],
    snapPaths: ["/data/chats/42/snap-1.png"],
  },
  { kind: "tool", id: "tool:1", title: "Looking at the selection", status: "completed" },
  { kind: "agent", id: "a1", text: "The percent is stored as 10." },
  {
    kind: "permission",
    id: "p1",
    title: "Run npm test",
    choices: [{ optionId: "once", name: "Allow once", kind: "allow_once" }],
  },
  { kind: "user", id: "u2", text: "Thanks" },
];

describe("chatTitle", () => {
  it("uses the first message on one line", () => {
    expect(chatTitle(items)).toBe("Why is this test failing?");
  });

  it("shortens long messages", () => {
    const title = chatTitle([{ kind: "user", id: "u", text: "word ".repeat(30) }]);
    expect(title.length).toBeLessThanOrEqual(60);
    expect(title.endsWith("…")).toBe(true);
  });

  it("falls back when nothing was typed", () => {
    expect(chatTitle([{ kind: "user", id: "u", text: "  " }])).toBe("Untitled chat");
    expect(chatTitle([])).toBe("Untitled chat");
  });
});

describe("saving items", () => {
  it("keeps snaps as file names and drops the images", () => {
    const saved = toSavedItems(items);
    expect(saved[0]).toEqual({
      kind: "user",
      id: "u1",
      text: "  Why is   this test\nfailing?  ",
      snaps: ["snap-1.png"],
    });
    expect(saved[4]).toEqual({ kind: "user", id: "u2", text: "Thanks" });
    expect(saved[2]).toBe(items[2]);
    expect(snapNames(saved)).toEqual(["snap-1.png"]);
  });

  it("shows saved snaps as images and unanswered requests as notes", () => {
    const shown = fromSavedItems(toSavedItems(items), "/data/chats/42", (_, name) => `asset://chat/${name}`);
    expect(shown[0]).toMatchObject({ kind: "user", id: "u1", images: ["asset://chat/snap-1.png"] });
    expect(shown[3]).toEqual({
      kind: "notice",
      id: "p1",
      text: "Run npm test: not answered.",
      tone: "info",
    });
    expect(shown[4]).toEqual({
      kind: "user",
      id: "u2",
      text: "Thanks",
      images: undefined,
      snapPaths: undefined,
    });
  });

  it("keeps a picked-up chat's snaps when it's saved again", () => {
    const saved = toSavedItems(items);
    const again = toSavedItems(fromSavedItems(saved, "/data/chats/42", (_, name) => name));
    expect(snapNames(again)).toEqual(["snap-1.png"]);
    expect(again.filter((it) => it.kind === "user")).toEqual(saved.filter((it) => it.kind === "user"));
  });

  it("keeps answered permission requests", () => {
    const answered: ChatItem = { ...items[3], answer: "once" } as ChatItem;
    expect(fromSavedItems(toSavedItems([answered]), "/data", (_, n) => n)[0]).toEqual(answered);
  });
});

describe("grouping chats", () => {
  const now = new Date(2026, 11, 16, 15, 0);
  const chat = (id: string, at: Date): ChatSummary => ({
    id,
    title: id,
    agentId: "claude-code",
    agentName: "Claude Code",
    createdAt: at.getTime(),
    updatedAt: at.getTime(),
    snaps: [],
    dir: `/chats/${id}`,
  });

  it("splits today from earlier, most recent first", () => {
    const groups = groupByDay(
      [
        chat("morning", new Date(2026, 11, 16, 9, 0)),
        chat("yesterday", new Date(2026, 11, 15, 23, 59)),
        chat("lunch", new Date(2026, 11, 16, 12, 30)),
      ],
      now,
    );
    expect(groups.today.map((c) => c.id)).toEqual(["lunch", "morning"]);
    expect(groups.earlier.map((c) => c.id)).toEqual(["yesterday"]);
  });

  it("says Yesterday for yesterday", () => {
    expect(whenLabel(new Date(2026, 11, 15, 8, 0).getTime(), now)).toBe("Yesterday");
  });
});

describe("startedLabel", () => {
  const now = new Date(2026, 11, 16, 15, 0);
  const time = (d: Date) => d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

  it("says today or yesterday with the time", () => {
    const today = new Date(2026, 11, 16, 14, 14);
    const yesterday = new Date(2026, 11, 15, 9, 5);
    expect(startedLabel(today.getTime(), now)).toBe(`Started today at ${time(today)}`);
    expect(startedLabel(yesterday.getTime(), now)).toBe(`Started yesterday at ${time(yesterday)}`);
  });

  it("gives the date for older chats", () => {
    const old = new Date(2026, 10, 2, 9, 5);
    expect(startedLabel(old.getTime(), now)).toBe(
      `Started ${old.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`,
    );
  });
});
