import { useEffect, useState } from "react";
import { LazyStore } from "@tauri-apps/plugin-store";
import { DEFAULT_AGENT_ID, PRESET_AGENTS } from "../agents/presets";
import type { AgentConfig } from "../agents/types";
import { isTauri } from "../lib/platform";

export type Theme = "system" | "light" | "dark";

export type Settings = {
  agents: AgentConfig[];
  defaultAgentId: string;
  theme: Theme;
};

export const DEFAULT_SETTINGS: Settings = {
  agents: PRESET_AGENTS,
  defaultAgentId: DEFAULT_AGENT_ID,
  theme: "system",
};

const KEY = "settings";
const store = isTauri ? new LazyStore("settings.json") : null;

function normalize(value: Partial<Settings> | undefined): Settings {
  const merged = { ...DEFAULT_SETTINGS, ...value };
  if (!merged.agents.length) merged.agents = PRESET_AGENTS;
  if (!merged.agents.some((a) => a.id === merged.defaultAgentId)) {
    merged.defaultAgentId = merged.agents[0].id;
  }
  return merged;
}

export async function loadSettings(): Promise<Settings> {
  if (store) return normalize(await store.get<Settings>(KEY));
  try {
    const raw = window.localStorage.getItem(`squint:${KEY}`);
    return normalize(raw ? JSON.parse(raw) : undefined);
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(settings: Settings): Promise<void> {
  if (store) {
    await store.set(KEY, settings);
    await store.save();
    return;
  }
  try {
    window.localStorage.setItem(`squint:${KEY}`, JSON.stringify(settings));
    window.dispatchEvent(new Event("squint:settings"));
  } catch {
    // Storage can be unavailable in private windows; settings then last for this page only.
  }
}

/** Calls `onChange` whenever settings are saved from any window. */
function watchSettings(onChange: (s: Settings) => void): () => void {
  if (store) {
    const off = store.onKeyChange<Settings>(KEY, (v) => onChange(normalize(v)));
    return () => void off.then((f) => f());
  }
  const handler = () => void loadSettings().then(onChange);
  window.addEventListener("squint:settings", handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener("squint:settings", handler);
    window.removeEventListener("storage", handler);
  };
}

/** Current settings, kept in sync across windows. */
export function useSettings(): [Settings, (next: Settings) => void] {
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  useEffect(() => {
    let alive = true;
    void loadSettings().then((s) => alive && setSettings(s));
    const stop = watchSettings((s) => alive && setSettings(s));
    return () => {
      alive = false;
      stop();
    };
  }, []);
  const update = (next: Settings) => {
    setSettings(next);
    void saveSettings(next);
  };
  return [settings, update];
}

/** Applies the theme setting to this window. */
export function useTheme(theme: Theme) {
  useEffect(() => {
    if (theme === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
  }, [theme]);
}
