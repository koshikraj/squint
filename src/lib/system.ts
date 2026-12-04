import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./platform";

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
