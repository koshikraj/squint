import { getCurrentWindow } from "@tauri-apps/api/window";

/** True inside the Tauri app, false in a plain browser (used for UI previews). */
export const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export type View = "overlay" | "settings";

/**
 * Each Tauri window loads the same page; the window label decides what it shows.
 * In a browser, `#settings` or `#overlay` picks the view.
 */
export function currentView(): View {
  const name = isTauri
    ? getCurrentWindow().label
    : window.location.hash.replace("#", "");
  return name === "settings" ? "settings" : "overlay";
}
