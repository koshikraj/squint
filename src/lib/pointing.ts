import { listen } from "@tauri-apps/api/event";
import type { Crop } from "./capture";
import { isTauri } from "./platform";

/**
 * Snaps picked by pointing at the live screen (`onPick`), and pointing that
 * ended without one (`onStop`, with what went wrong, if anything). Returns a
 * function that stops listening.
 */
export function watchPointing(onPick: (crop: Crop) => void, onStop: (error: string | null) => void): () => void {
  if (!isTauri) return () => {};
  const offs = [
    listen<Crop>("pointing:picked", (e) => onPick(e.payload)),
    listen<string | null>("pointing:stopped", (e) => onStop(e.payload)),
  ];
  return () => offs.forEach((off) => void off.then((f) => f()));
}
