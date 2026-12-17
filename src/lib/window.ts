import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "./platform";

/**
 * Squint has one window. It shows either the capture, fullscreen over
 * everything, or the app, an ordinary window with the sidebar.
 */

/** Shows the capture fullscreen, once its screenshot has loaded. */
export async function revealCapture(): Promise<void> {
  if (isTauri) await invoke("show_overlay");
}

/** Shows the app as an ordinary window you can move and resize. */
export async function showApp(): Promise<void> {
  if (isTauri) await invoke("show_app");
}

export async function hideWindow(): Promise<void> {
  if (isTauri) await invoke("hide_window");
}

type OpenRequest = { screen: string | null };

/**
 * Calls `handler` when Squint is opened from the app grid or the tray, with
 * the screen asked for (such as `settings`), or null to let the page choose.
 * The window is already showing the app by then.
 */
export function onAppOpen(handler: (screen: string | null) => void): () => void {
  if (!isTauri) return () => {};
  let stopped = false;
  const take = () =>
    void invoke<OpenRequest | null>("take_open_request").then((r) => {
      if (r && !stopped) handler(r.screen);
    });
  const off = listen("app:open", take);
  // Squint may have been opened before this page loaded.
  take();
  return () => {
    stopped = true;
    void off.then((f) => f());
  };
}

/** The window was closed from its title bar. */
export function onWindowClosed(handler: () => void): () => void {
  if (!isTauri) return () => {};
  const off = listen("window:closed", () => handler());
  return () => void off.then((f) => f());
}
