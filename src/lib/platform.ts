/** True inside the Tauri app, false in a plain browser (used for UI previews). */
export const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
