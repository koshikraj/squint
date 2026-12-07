import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "./platform";
import mockScreen from "../dev/mock-screen.svg";

/** A full-screen screenshot taken when the hotkey was pressed. */
export type Capture = {
  id: string;
  /** Absolute path of the screenshot file. */
  path: string;
  /** URL the overlay can load the screenshot from. */
  src: string;
  /** Screenshot size in image pixels. */
  width: number;
  height: number;
};

/** The selected part of a capture, saved as its own PNG. */
export type Crop = {
  path: string;
  /** PNG bytes as base64, sent to the agent as an image. */
  base64: string;
  width: number;
  height: number;
};

/** Selection in image pixels. */
export type PixelRect = { x: number; y: number; width: number; height: number };

type CapturePayload = Omit<Capture, "src">;

const withSrc = (p: CapturePayload): Capture => ({
  ...p,
  src: convertFileSrc(p.path),
});

const MOCK: Capture = {
  id: "preview",
  path: "/tmp/squint-preview/screen.png",
  src: mockScreen,
  width: 1920,
  height: 1080,
};

// Browser preview: who to hand the sample screen to when a snap is taken.
const previewListeners = new Set<(c: Capture) => void>();
let previewSnaps = 0;

/**
 * Calls `onReady` with the latest capture and every new one.
 * Returns a function that stops listening.
 */
export function watchCaptures(
  onReady: (c: Capture) => void,
  onError: (message: string) => void,
): () => void {
  if (!isTauri) {
    previewListeners.add(onReady);
    const t = window.setTimeout(() => onReady(MOCK), 50);
    return () => {
      window.clearTimeout(t);
      previewListeners.delete(onReady);
    };
  }
  let stopped = false;
  const unlisten = Promise.all([
    listen<CapturePayload>("capture:ready", (e) => onReady(withSrc(e.payload))),
    listen<string>("capture:error", (e) => onError(e.payload)),
  ]);
  // The first capture can land before this window has loaded.
  invoke<CapturePayload | null>("current_capture").then((c) => {
    if (c && !stopped) onReady(withSrc(c));
  });
  return () => {
    stopped = true;
    unlisten.then((fns) => fns.forEach((f) => f()));
  };
}

export async function cropCapture(
  capture: Capture,
  rect: PixelRect,
): Promise<Crop> {
  if (isTauri) {
    return invoke<Crop>("crop_capture", { id: capture.id, ...rect });
  }
  return cropInBrowser(capture, rect);
}

/**
 * Captures the screen again, to add another part of it to the open chat. The
 * new capture arrives through `watchCaptures`.
 */
export async function takeSnap(): Promise<void> {
  if (isTauri) return invoke("take_snap");
  window.setTimeout(() => {
    const c = { ...MOCK, id: `preview-${++previewSnaps}` };
    previewListeners.forEach((f) => f(c));
  }, 300);
}

/** A crop as an image URL, for thumbnails. */
export const cropDataUrl = (crop: Crop) => `data:image/png;base64,${crop.base64}`;

/** Shows the overlay window once its screenshot has loaded. */
export async function revealOverlay(): Promise<void> {
  if (isTauri) await invoke("show_overlay");
}

export async function closeOverlay(): Promise<void> {
  if (isTauri) await invoke("hide_overlay");
}

async function cropInBrowser(capture: Capture, r: PixelRect): Promise<Crop> {
  const img = new Image();
  img.src = capture.src;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(r.width);
  canvas.height = Math.round(r.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available");
  ctx.drawImage(img, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
  const base64 = canvas.toDataURL("image/png").split(",")[1] ?? "";
  return {
    path: "/tmp/squint-preview/selection.png",
    base64,
    width: canvas.width,
    height: canvas.height,
  };
}
