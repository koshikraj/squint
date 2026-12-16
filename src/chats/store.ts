import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { cropDataUrl, type Crop } from "../lib/capture";
import { isTauri } from "../lib/platform";
import type { ChatSummary, SavedChat } from "./saved";

/** A new chat's id and folder. */
export type NewChat = { id: string; dir: string };

/** Makes a folder for a new chat. The agent runs in it. */
export async function createChat(): Promise<NewChat> {
  if (isTauri) return invoke<NewChat>("chat_create");
  const id = String(Date.now());
  return { id, dir: `${PREVIEW_DIR}/${id}` };
}

/** Copies a snap into the chat's folder, so it outlasts the capture it came from. */
export async function keepSnap(chatId: string, crop: Crop): Promise<Crop> {
  if (isTauri) {
    const path = await invoke<string>("chat_keep_snap", { id: chatId, path: crop.path });
    return { ...crop, path };
  }
  const snaps = readPreview<Record<string, string>>(PREVIEW_SNAPS, {});
  const dir = `${PREVIEW_DIR}/${chatId}`;
  let n = 1;
  while (snaps[`${dir}/snap-${n}.png`]) n++;
  const path = `${dir}/snap-${n}.png`;
  writePreview(PREVIEW_SNAPS, { ...snaps, [path]: cropDataUrl(crop) });
  return { ...crop, path };
}

/** Saves the chat to its folder. Every window hears that chats changed. */
export async function saveChat(chat: SavedChat): Promise<void> {
  if (isTauri) return invoke("chat_save", { id: chat.id, json: JSON.stringify(chat) });
  const chats = readPreview<Record<string, SavedChat>>(PREVIEW_CHATS, {});
  writePreview(PREVIEW_CHATS, { ...chats, [chat.id]: chat });
  window.dispatchEvent(new Event(PREVIEW_EVENT));
}

/** Every saved chat, most recently active first. */
export async function listChats(): Promise<ChatSummary[]> {
  if (isTauri) return invoke<ChatSummary[]>("chats_list");
  return Object.values(readPreview<Record<string, SavedChat>>(PREVIEW_CHATS, {}))
    .map(({ id, title, agentId, agentName, createdAt, updatedAt, snaps }) => ({
      id,
      title,
      agentId,
      agentName,
      createdAt,
      updatedAt,
      snaps,
      dir: `${PREVIEW_DIR}/${id}`,
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function loadChat(id: string): Promise<SavedChat> {
  if (isTauri) return JSON.parse(await invoke<string>("chat_load", { id })) as SavedChat;
  const chat = readPreview<Record<string, SavedChat>>(PREVIEW_CHATS, {})[id];
  if (!chat) throw new Error("That chat isn't saved any more.");
  return chat;
}

/** A URL the page can show a chat's snap from. */
export function snapUrl(dir: string, name: string): string {
  const path = `${dir}/${name}`;
  if (isTauri) return convertFileSrc(path);
  return readPreview<Record<string, string>>(PREVIEW_SNAPS, {})[path] ?? "";
}

/** A snap saved in a chat's folder, read back so it can go to another agent. */
export async function loadSnap(dir: string, name: string): Promise<Crop> {
  const blob = await (await fetch(snapUrl(dir, name))).blob();
  const [base64, size] = await Promise.all([
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    }),
    createImageBitmap(blob).then(
      (b) => ({ width: b.width, height: b.height }),
      () => ({ width: 0, height: 0 }),
    ),
  ]);
  return { path: `${dir}/${name}`, base64, ...size };
}

/** Calls `handler` whenever a chat is saved, in any window. */
export function onChatsChanged(handler: () => void): () => void {
  if (isTauri) {
    const off = listen(CHANGED_EVENT, () => handler());
    return () => void off.then((f) => f());
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === PREVIEW_CHATS) handler();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(PREVIEW_EVENT, handler);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(PREVIEW_EVENT, handler);
  };
}

const CHANGED_EVENT = "chats:changed";

// In a browser preview, chats and their snaps live in localStorage, which the
// overlay and settings pages share.
const PREVIEW_DIR = "/preview/chats";
const PREVIEW_CHATS = "squint:chats";
const PREVIEW_SNAPS = "squint:chat-snaps";
const PREVIEW_EVENT = "squint:chats";

function readPreview<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writePreview(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage is full or unavailable; the preview just won't keep this.
  }
}
