import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./platform";

/** Where Squint runs, as far as pointing cares. */
export type Desktop =
  | { kind: "gnome"; version: string }
  | { kind: "oldGnome"; version: string }
  | { kind: "other"; name: string | null };

export type ExtensionState =
  /** Not installed. */
  | "missing"
  /** GNOME's switch for all extensions is off. */
  | "extensionsOff"
  /** Installed and turned off. */
  | "off"
  /** Installed and on; GNOME starts it at the next log in. */
  | "loginNeeded"
  /** Running, and a newer version starts at the next log in. */
  | "updateWaiting"
  /** Running, and Squint carries a newer version. */
  | "outdated"
  /** GNOME couldn't start it. */
  | "failed"
  /** Running and up to date. */
  | "on";

export type PointingSetup = {
  desktop: Desktop;
  extension: {
    state: ExtensionState;
    /** The version GNOME Shell runs now. */
    running: number | null;
    /** The version that runs after the next log in. */
    installed: number | null;
    /** The version Squint carries. */
    bundled: number | null;
    error: string | null;
  };
  /** GNOME's accessibility setting, which Chrome and Electron apps follow. */
  accessibility: boolean;
};

/** Whether pointing is ready, or needs nothing more from Squint. */
export function pointingReady(setup: PointingSetup): boolean {
  return setup.desktop.kind !== "gnome" || setup.extension.state !== "missing";
}

// A browser preview acts out the setup, so every state can be seen.
const preview: PointingSetup = {
  desktop: { kind: "gnome", version: "46.0" },
  extension: { state: "missing", running: null, installed: null, bundled: 6, error: null },
  accessibility: false,
};

// `?pointing=<state>` starts the preview in that state; "other" and "old" show other desktops.
let previewStarted = false;

function previewSetup(): PointingSetup {
  const shown = new URLSearchParams(window.location.search).get("pointing");
  if (shown === "other") return { ...preview, desktop: { kind: "other", name: "KDE Plasma" } };
  if (shown === "old") return { ...preview, desktop: { kind: "oldGnome", version: "45.2" } };
  if (shown && !previewStarted) {
    preview.extension = { ...preview.extension, ...previewFor(shown as ExtensionState) };
  }
  previewStarted = true;
  return structuredClone(preview);
}

function previewFor(state: ExtensionState): Partial<PointingSetup["extension"]> {
  switch (state) {
    case "updateWaiting":
      return { state, running: 5, installed: 6 };
    case "outdated":
      return { state, running: 5, installed: 5 };
    case "loginNeeded":
      return { state, installed: 6 };
    case "on":
      return { state, running: 6, installed: 6 };
    case "failed":
      return { state, installed: 6, error: "TypeError: this._bubble is undefined" };
    default:
      return { state, installed: 6 };
  }
}

function act(change: (setup: PointingSetup) => void): PointingSetup {
  change(preview);
  return previewSetup();
}

export async function pointingSetup(): Promise<PointingSetup> {
  if (!isTauri) return previewSetup();
  return invoke<PointingSetup>("pointing_setup");
}

/** Puts the extension Squint carries in place and turns it on. */
export async function installExtension(): Promise<PointingSetup> {
  if (!isTauri) {
    return act(
      (s) => (s.extension = { ...s.extension, state: "loginNeeded", installed: s.extension.bundled }),
    );
  }
  return invoke<PointingSetup>("pointing_install");
}

export async function switchExtension(on: boolean): Promise<PointingSetup> {
  if (!isTauri) {
    return act((s) => {
      const running = on ? s.extension.installed : null;
      s.extension = { ...s.extension, state: on ? "on" : "off", running };
    });
  }
  return invoke<PointingSetup>("pointing_extension", { on });
}

/** Turns GNOME's switch for all extensions back on. */
export async function turnExtensionsOn(): Promise<PointingSetup> {
  if (!isTauri) return act((s) => (s.extension = { ...s.extension, state: "loginNeeded" }));
  return invoke<PointingSetup>("pointing_extensions_on");
}

export async function switchAccessibility(on: boolean): Promise<PointingSetup> {
  if (!isTauri) return act((s) => (s.accessibility = on));
  return invoke<PointingSetup>("pointing_accessibility", { on });
}

/** Opens GNOME's log out dialog, which asks first. */
export async function logOut(): Promise<void> {
  if (!isTauri) return;
  await invoke("log_out");
}
