import type { ChatItem } from "../chat/types";

/** A chat as saved in its folder's `chat.json`. */
export type SavedChat = {
  version: 1;
  id: string;
  title: string;
  agentId: string;
  agentName: string;
  /** The agent's own id for the session, used to pick the chat up again. */
  sessionId: string | null;
  /** Where the agent ran: the chat's folder. */
  cwd: string;
  createdAt: number;
  updatedAt: number;
  /** File names of the snaps sent in the chat, oldest first. */
  snaps: string[];
  items: SavedItem[];
};

/** A chat item as saved: a message's snaps are file names in the chat's folder. */
export type SavedItem =
  | { kind: "user"; id: string; text: string; snaps?: string[] }
  | Exclude<ChatItem, { kind: "user" }>;

/** What the chat list shows of a saved chat. */
export type ChatSummary = Pick<
  SavedChat,
  "id" | "title" | "agentId" | "agentName" | "createdAt" | "updatedAt" | "snaps"
> & {
  /** The chat's folder. */
  dir: string;
};

const TITLE_LENGTH = 60;

const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The chat's first message on one line, shortened to fit a title. */
export function chatTitle(items: (ChatItem | SavedItem)[]): string {
  for (const it of items) {
    if (it.kind !== "user") continue;
    const text = it.text.trim().replace(/\s+/g, " ");
    if (!text) continue;
    return text.length > TITLE_LENGTH ? `${text.slice(0, TITLE_LENGTH - 1).trimEnd()}…` : text;
  }
  return "Untitled chat";
}

/** The chat's items as saved: each message keeps its snaps' file names, not the images. */
export function toSavedItems(items: ChatItem[]): SavedItem[] {
  return items.map((it) => {
    if (it.kind !== "user") return it;
    const saved: SavedItem = { kind: "user", id: it.id, text: it.text };
    if (it.snapPaths && it.snapPaths.length > 0) saved.snaps = it.snapPaths.map(basename);
    return saved;
  });
}

/** File names of every snap in the chat, in the order they were sent. */
export function snapNames(items: SavedItem[]): string[] {
  return items.flatMap((it) => (it.kind === "user" ? (it.snaps ?? []) : []));
}

/**
 * Saved items, ready to show and to carry on with: snaps become image URLs
 * and keep their paths in the chat's folder `dir`, and a permission request
 * nobody answered says so instead of offering buttons.
 */
export function fromSavedItems(
  items: SavedItem[],
  dir: string,
  snapUrl: (dir: string, name: string) => string,
): ChatItem[] {
  return items.map((it): ChatItem => {
    if (it.kind === "user") {
      const snaps = it.snaps && it.snaps.length > 0 ? it.snaps : undefined;
      return {
        kind: "user",
        id: it.id,
        text: it.text,
        images: snaps?.map((name) => snapUrl(dir, name)),
        snapPaths: snaps?.map((name) => `${dir}/${name}`),
      };
    }
    if (it.kind === "permission" && it.answer === undefined) {
      return { kind: "notice", id: it.id, text: `${it.title}: not answered.`, tone: "info" };
    }
    return it;
  });
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Chats active today and the ones before, most recent first. */
export function groupByDay(chats: ChatSummary[], now = new Date()) {
  const today = startOfDay(now);
  const sorted = [...chats].sort((a, b) => b.updatedAt - a.updatedAt);
  return {
    today: sorted.filter((c) => c.updatedAt >= today),
    earlier: sorted.filter((c) => c.updatedAt < today),
  };
}

const DAY = 24 * 60 * 60 * 1000;

/** When a chat was last active: the time today, "Yesterday", the weekday this week, else the date. */
export function whenLabel(at: number, now = new Date()): string {
  const day = startOfDay(new Date(at));
  const today = startOfDay(now);
  const date = new Date(at);
  if (day === today) return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (day === today - DAY) return "Yesterday";
  if (day > today - 7 * DAY) return date.toLocaleDateString(undefined, { weekday: "long" });
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/** When a chat started, for its header: "Started today at 2:14 PM", "Started yesterday at …", or the date. */
export function startedLabel(at: number, now = new Date()): string {
  const day = startOfDay(new Date(at));
  const today = startOfDay(now);
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (day === today) return `Started today at ${time}`;
  if (day === today - DAY) return `Started yesterday at ${time}`;
  return `Started ${date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`;
}
