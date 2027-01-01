import { useCallback, useEffect, useRef, useState } from "react";
import { LazyStore } from "@tauri-apps/plugin-store";
import { DEFAULT_AGENT_ID, PRESET_AGENTS, RETIRED_AGENTS } from "../agents/presets";
import type { AgentCatalog } from "../agents/options";
import type { AgentConfig } from "../agents/types";
import { isTauri } from "../lib/platform";

export type Theme = "system" | "light" | "dark";

export type Settings = {
  agents: AgentConfig[];
  defaultAgentId: string;
  theme: Theme;
  /** The options each agent offered when Squint last asked, by agent id. */
  catalogs: Record<string, AgentCatalog>;
  /** The person said Not now to setting up pointing, on Home. */
  hidePointingNudge: boolean;
};

export const DEFAULT_SETTINGS: Settings = {
  agents: PRESET_AGENTS,
  defaultAgentId: DEFAULT_AGENT_ID,
  theme: "system",
  catalogs: {},
  hidePointingNudge: false,
};

const KEY = "settings";
const store = isTauri ? new LazyStore("settings.json") : null;

const sameCommand = (a: AgentConfig, b: AgentConfig) =>
  a.command === b.command && a.args.join("\0") === b.args.join("\0");

/**
 * Brings saved agents up to date with the presets: retired presets go unless
 * they were changed, and presets added since are appended.
 */
export function withCurrentPresets(agents: AgentConfig[]): AgentConfig[] {
  const kept = agents.filter(
    (a) => !RETIRED_AGENTS.some((r) => r.id === a.id && sameCommand(r, a)),
  );
  const added = PRESET_AGENTS.filter((p) => !kept.some((a) => a.id === p.id));
  return [...kept, ...added];
}

export function normalize(value: Partial<Settings> | undefined): Settings {
  const merged = { ...DEFAULT_SETTINGS, ...value };
  merged.agents = merged.agents.length ? withCurrentPresets(merged.agents) : PRESET_AGENTS;
  if (!merged.agents.some((a) => a.id === merged.defaultAgentId)) {
    merged.defaultAgentId = merged.agents[0].id;
  }
  return merged;
}

/**
 * Settings without the agent `id` or the options read from it. If it was the
 * default, the first agent left takes over, as when settings load.
 */
export function removeAgent(settings: Settings, id: string): Settings {
  const agents = settings.agents.filter((a) => a.id !== id);
  const catalogs = { ...settings.catalogs };
  delete catalogs[id];
  const defaultAgentId =
    settings.defaultAgentId === id ? (agents[0]?.id ?? DEFAULT_AGENT_ID) : settings.defaultAgentId;
  return { ...settings, agents, defaultAgentId, catalogs };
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

export type SettingsUpdate = Settings | ((current: Settings) => Settings);

/**
 * Current settings, kept in sync across windows. Pass a function to update
 * from the latest settings, for changes that finish after a wait.
 */
export function useSettings(): [Settings, (next: SettingsUpdate) => void] {
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const latest = useRef(settings);
  latest.current = settings;
  useEffect(() => {
    let alive = true;
    const take = (s: Settings) => {
      if (!alive) return;
      latest.current = s;
      setSettings(s);
    };
    void loadSettings().then(take);
    const stop = watchSettings(take);
    return () => {
      alive = false;
      stop();
    };
  }, []);
  const update = useCallback((next: SettingsUpdate) => {
    const value = typeof next === "function" ? next(latest.current) : next;
    latest.current = value;
    setSettings(value);
    void saveSettings(value);
  }, []);
  return [settings, update];
}

/** Applies the theme setting to this window. */
export function useTheme(theme: Theme) {
  useEffect(() => {
    if (theme === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
  }, [theme]);
}
