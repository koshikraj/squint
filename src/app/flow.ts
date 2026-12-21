import type { Screen } from "./screens";

/** What the window shows: the fullscreen capture, the chat bubble, the app, or nothing. */
export type Mode = "capture" | "bubble" | "app" | "hidden";

/** New capture starts a chat, the chat's camera adds to it, the shortcut neither. */
export type Intent = "new" | "add" | null;

/**
 * Whether a capture is another snap for the open chat or starts a new chat.
 * Without a choice, as from the shortcut, it adds to a chat that's on screen.
 */
export function captureKind(intent: Intent, mode: Mode, screen: Screen, chatOpen: boolean): "add" | "new" {
  if (!chatOpen || intent === "new") return "new";
  if (intent === "add") return "add";
  const onScreen = mode === "capture" || mode === "bubble" || (mode === "app" && screen.name === "live");
  return onScreen ? "add" : "new";
}

/**
 * Where a new chat's capture goes back to when it closes: the app screen it
 * was taken from, or nowhere (null) when the window was hidden. Undefined
 * keeps the place an earlier capture would have gone back to.
 */
export function returnScreen(mode: Mode, screen: Screen): Screen | null | undefined {
  if (mode === "hidden" || mode === "bubble") return null;
  if (mode === "capture") return undefined;
  // The chat that was open closes for the new one.
  return screen.name === "live" ? { name: "home" } : screen;
}

/** The screen to show when Squint is opened from the app grid or the tray. */
export function openingScreen(requested: string | null, current: Screen, chatOpen: boolean): Screen {
  if (requested === "settings") return current.name === "settings" ? current : { name: "settings" };
  if (chatOpen) return { name: "live" };
  return current.name === "live" ? { name: "home" } : current;
}
