import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Capture, Crop, PixelRect } from "./capture";
import { isTauri } from "./platform";

/** The selected region as it looks now. */
export type LiveFrame = {
  path: string;
  base64: string;
  takenAt: number;
  /** A watched thing's text, read again with the frame. */
  text?: { app: string; label: string; text: string };
};

/** How the agent starts Squint's MCP server for the `look` tool. */
export type LookServer = { command: string; args: string[] };

/** Starts streaming `rect` (screenshot pixels) of `capture` through screen sharing. */
export async function startLive(capture: Capture, rect: PixelRect): Promise<void> {
  if (!isTauri) return;
  await invoke("live_start", { id: capture.id, ...rect });
}

/**
 * Watches the thing just picked on the live screen through Squint's GNOME
 * Shell extension, following it as it moves, with no screen sharing.
 */
export async function startLivePick(): Promise<void> {
  if (!isTauri) return;
  await invoke("live_watch_pick");
}

export async function stopLive(): Promise<void> {
  if (isTauri) await invoke("live_stop");
}

/** The newest frame of the region. In a browser preview, the selection itself. */
export async function lookLive(fallback: Crop): Promise<LiveFrame> {
  if (!isTauri) return { path: fallback.path, base64: fallback.base64, takenAt: Date.now() };
  return invoke<LiveFrame>("live_look");
}

export async function lookServer(): Promise<LookServer | null> {
  if (!isTauri) return null;
  return invoke<LookServer | null>("look_server");
}

type Unlisten = () => void;

function on<T>(event: string, handler: (payload: T) => void): Unlisten {
  if (!isTauri) return () => {};
  const off = listen<T>(event, (e) => handler(e.payload));
  return () => void off.then((f) => f());
}

/** Live view ended on its own, e.g. sharing was stopped from GNOME's menu. */
export const onLiveStopped = (handler: (reason: string | null) => void) =>
  on<{ reason: string | null }>("live:stopped", (p) => handler(p.reason));
