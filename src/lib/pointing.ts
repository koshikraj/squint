import { listen } from "@tauri-apps/api/event";
import type { Crop } from "./capture";
import { isTauri } from "./platform";

/**
 * Snaps picked by pointing at the live screen (`onPick`), pointing that ended
 * without one (`onStop`, with what went wrong, if anything), and a new snap
 * of the pick after the person resized it with its handles (`onReshape`).
 * Returns a function that stops listening.
 */
export function watchPointing(
  onPick: (crop: Crop) => void,
  onStop: (error: string | null) => void,
  onReshape: (crop: Crop) => void,
): () => void {
  if (!isTauri) return () => {};
  const offs = [
    listen<Crop>("pointing:picked", (e) => onPick(e.payload)),
    listen<string | null>("pointing:stopped", (e) => onStop(e.payload)),
    listen<Crop>("pointing:reshaped", (e) => onReshape(e.payload)),
  ];
  return () => offs.forEach((off) => void off.then((f) => f()));
}
