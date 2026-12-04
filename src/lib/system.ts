import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "./platform";

export type CapturePermission = {
  state: "granted" | "denied" | "unset" | "unknown";
  /** The app id the desktop's screenshot service sees Squint as. */
  appId: string | null;
};

const PREVIEW_PERMISSION: CapturePermission = { state: "unset", appId: "dev.squint.app" };

export async function capturePermission(): Promise<CapturePermission> {
  if (!isTauri) return PREVIEW_PERMISSION;
  return invoke<CapturePermission>("capture_permission");
}

/** Triggers the desktop's one-time "Allow screenshots" dialog. */
export async function requestCapturePermission(): Promise<CapturePermission> {
  if (!isTauri) {
    PREVIEW_PERMISSION.state = "granted";
    return PREVIEW_PERMISSION;
  }
  return invoke<CapturePermission>("request_capture_permission");
}

/** Calls `onError` when a hotkey capture fails. Returns a function that stops listening. */
export function watchCaptureErrors(onError: (message: string) => void): () => void {
  if (!isTauri) return () => {};
  const off = listen<string>("capture:error", (e) => onError(e.payload));
  return () => void off.then((f) => f());
}

/** Whether `command` can be found on PATH (the login shell's PATH). */
export async function commandExists(command: string): Promise<boolean> {
  if (!isTauri) return true;
  return invoke<boolean>("command_exists", { command });
}

export type ShortcutState = {
  /** False when the desktop has no way for Squint to add a shortcut. */
  supported: boolean;
  /** The current binding in GNOME accelerator form, e.g. `<Super><Shift>s`. */
  binding: string | null;
};

let previewBinding: string | null = null;

export async function shortcutState(): Promise<ShortcutState> {
  if (!isTauri) return { supported: true, binding: previewBinding };
  return invoke<ShortcutState>("shortcut_status");
}

/** Adds or updates the desktop shortcut that runs `squint --capture`. */
export async function installShortcut(binding: string): Promise<void> {
  if (!isTauri) {
    previewBinding = binding;
    return;
  }
  await invoke("install_shortcut", { binding });
}

export async function openSettingsWindow(): Promise<void> {
  if (isTauri) await invoke("open_settings");
}
