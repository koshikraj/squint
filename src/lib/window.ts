import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "./platform";

/**
 * Squint has one window. It shows the capture, fullscreen over everything;
 * the chat as a bubble beside the thing it's about; or the app, an ordinary
 * window with the sidebar.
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

/**
 * Shows the chat as a small bubble, `width` by `height`, which GNOME Shell's
 * extension places beside the thing just picked. Fails when there is nothing
 * to place it beside or the extension can't, so the chat opens in the app.
 */
export async function showBubble(width: number, height: number, maxHeight: number): Promise<void> {
  if (!isTauri) throw new Error("Bubbles need Squint's window");
  await invoke("show_bubble", { width, height, maxHeight });
}

/** The bubble grew or shrank: the window follows, still beside its thing. */
export async function resizeBubble(width: number, height: number, maxHeight: number): Promise<void> {
  if (isTauri) await invoke("resize_bubble", { width, height, maxHeight });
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
