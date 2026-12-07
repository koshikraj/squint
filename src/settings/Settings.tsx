import { useEffect, useState } from "react";
import { AgentLogo } from "../agents/AgentLogo";
import { PRESET_AGENTS } from "../agents/presets";
import type { AgentConfig } from "../agents/types";
import {
  capturePermission,
  commandExists,
  installShortcut,
  requestCapturePermission,
  shortcutState,
  watchCaptureErrors,
  type CapturePermission,
  type ShortcutState,
} from "../lib/system";
import { Squint } from "../mascot/Squint";
import { CloseIcon } from "../ui/icons";
import { formatCommandLine, parseCommandLine } from "./commandLine";
import { useSettings, useTheme, type Settings as SettingsShape, type Theme } from "./settings";
import "./settings.css";

const SHORTCUTS = [
  { binding: "<Super><Shift>s", label: "Super + Shift + S" },
  { binding: "<Control><Alt>s", label: "Ctrl + Alt + S" },
  { binding: "<Control><Shift>space", label: "Ctrl + Shift + Space" },
];

const THEMES: { value: Theme; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const isPreset = (id: string) => PRESET_AGENTS.some((p) => p.id === id);

export function Settings() {
  const [settings, update] = useSettings();
  useTheme(settings.theme);

  const setAgents = (agents: AgentConfig[]) => update({ ...settings, agents });

  return (
    <main className="settings">
      <header className="settings-head">
        <Squint size={52} label="Squint" />
        <div>
          <h1>Squint</h1>
          <p>Ask your local agents about anything on your screen.</p>
        </div>
      </header>

      <CaptureSection />

      <section className="settings-section" aria-labelledby="agents-title">
        <h2 id="agents-title">Agents</h2>
        <p className="settings-note">
          The default agent answers when you capture. You can switch agents from the chat.
        </p>
        <ul className="agent-list">
          {settings.agents.map((agent) => (
            <AgentRow
              key={agent.id}
              agent={agent}
              isDefault={agent.id === settings.defaultAgentId}
              onMakeDefault={() => update({ ...settings, defaultAgentId: agent.id })}
              onChange={(next) =>
                setAgents(settings.agents.map((a) => (a.id === agent.id ? next : a)))
              }
              onRemove={
                isPreset(agent.id)
                  ? undefined
                  : () => setAgents(settings.agents.filter((a) => a.id !== agent.id))
              }
            />
          ))}
        </ul>
        <AddAgent settings={settings} onAdd={(a) => setAgents([...settings.agents, a])} />
      </section>

      <ShortcutSection />

      <section className="settings-section" aria-labelledby="theme-title">
        <h2 id="theme-title">Appearance</h2>
        <div className="segmented" role="radiogroup" aria-labelledby="theme-title">
          {THEMES.map((t) => (
            <button
              key={t.value}
              type="button"
              role="radio"
              aria-checked={settings.theme === t.value}
              onClick={() => update({ ...settings, theme: t.value })}
            >
              {t.label}
            </button>
          ))}
        </div>
      </section>
    </main>
  );
}

type RowProps = {
  agent: AgentConfig;
  isDefault: boolean;
  onMakeDefault: () => void;
  onChange: (agent: AgentConfig) => void;
  onRemove?: () => void;
};

function AgentRow({ agent, isDefault, onMakeDefault, onChange, onRemove }: RowProps) {
  const saved = formatCommandLine(agent.command, agent.args);
  const [line, setLine] = useState(saved);
  const found = useCommandExists(agent.command);

  useEffect(() => setLine(saved), [saved]);

  const commit = () => {
    const [command, ...args] = parseCommandLine(line);
    if (!command) return setLine(saved);
    if (command !== agent.command || args.join("\0") !== agent.args.join("\0")) {
      onChange({ ...agent, command, args });
    }
  };

  return (
    <li className="agent-row" data-default={isDefault ? "" : undefined}>
      <label className="agent-pick">
        <input
          type="radio"
          name="default-agent"
          checked={isDefault}
          onChange={onMakeDefault}
        />
        <AgentLogo agent={agent} size={22} />
        <span className="agent-name">{agent.name}</span>
        {isDefault && <span className="agent-badge">Default</span>}
      </label>
      <input
        className="agent-command"
        value={line}
        spellCheck={false}
        aria-label={`Command for ${agent.name}`}
        onChange={(e) => setLine(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
      <span className="agent-status" data-found={found === false ? "no" : found ? "yes" : undefined}>
        {found === null ? "Checking" : found ? "Installed" : `${agent.command} not found`}
      </span>
      {onRemove && (
        <button
          type="button"
          className="icon-button agent-remove"
          onClick={onRemove}
          aria-label={`Remove ${agent.name}`}
        >
          <CloseIcon size={16} />
        </button>
      )}
    </li>
  );
}

function useCommandExists(command: string): boolean | null {
  const [found, setFound] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    setFound(null);
    commandExists(command)
      .then((ok) => alive && setFound(ok))
      .catch(() => alive && setFound(false));
    return () => {
      alive = false;
    };
  }, [command]);
  return found;
}

function AddAgent({ settings, onAdd }: { settings: SettingsShape; onAdd: (a: AgentConfig) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [line, setLine] = useState("");

  if (!open) {
    return (
      <button type="button" className="pill-button" data-tone="quiet" onClick={() => setOpen(true)}>
        Add an agent
      </button>
    );
  }

  const [command, ...args] = parseCommandLine(line);
  const canAdd = name.trim() !== "" && Boolean(command);

  return (
    <form
      className="add-agent"
      onSubmit={(e) => {
        e.preventDefault();
        if (!canAdd) return;
        let id = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-") || "agent";
        while (settings.agents.some((a) => a.id === id)) id += "-2";
        onAdd({ id, name: name.trim(), command, args });
        setName("");
        setLine("");
        setOpen(false);
      }}
    >
      <label>
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="My agent" autoFocus />
      </label>
      <label>
        Command that starts its ACP adapter
        <input
          value={line}
          onChange={(e) => setLine(e.target.value)}
          placeholder="npx -y some-agent-acp"
          spellCheck={false}
        />
      </label>
      <div className="add-agent-actions">
        <button type="submit" className="pill-button" data-tone="primary" disabled={!canAdd}>
          Add agent
        </button>
        <button type="button" className="pill-button" data-tone="quiet" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function ShortcutSection() {
  const [state, setState] = useState<ShortcutState | null>(null);
  const [choice, setChoice] = useState(SHORTCUTS[0].binding);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    shortcutState()
      .then((s) => {
        setState(s);
        if (s.binding) setChoice(s.binding);
      })
      .catch((err) => setMessage(String(err)));
  }, []);

  const current = SHORTCUTS.find((s) => s.binding === state?.binding);

  const apply = async () => {
    try {
      await installShortcut(choice);
      setState({ supported: true, binding: choice });
      setMessage("Shortcut saved. Press it anywhere to capture.");
    } catch (err) {
      setMessage(`Couldn't save the shortcut. ${String(err)}`);
    }
  };

  return (
    <section className="settings-section" aria-labelledby="shortcut-title">
      <h2 id="shortcut-title">Shortcut</h2>
      <p className="settings-note">
        {state?.binding
          ? `Squint captures when you press ${current?.label ?? state.binding}.`
          : "Pick a shortcut to capture your screen from anywhere."}
      </p>
      {state && !state.supported ? (
        <p className="settings-note">
          Add a keyboard shortcut in your desktop settings that runs <code>squint --capture</code>.
        </p>
      ) : (
        <div className="shortcut-row">
          <select value={choice} onChange={(e) => setChoice(e.target.value)} aria-label="Shortcut">
            {SHORTCUTS.map((s) => (
              <option key={s.binding} value={s.binding}>
                {s.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="pill-button"
            data-tone="primary"
            onClick={apply}
            disabled={choice === state?.binding}
          >
            {state?.binding ? "Change shortcut" : "Set shortcut"}
          </button>
        </div>
      )}
      {message && <p className="settings-message">{message}</p>}
    </section>
  );
}

function CaptureSection() {
  const [permission, setPermission] = useState<CapturePermission | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  const refresh = () =>
    capturePermission()
      .then(setPermission)
      .catch((err) => setError(String(err)));

  useEffect(() => {
    void refresh();
    return watchCaptureErrors((message) => {
      setError(message);
      void refresh();
    });
  }, []);

  const allow = async () => {
    setAsking(true);
    setError(null);
    try {
      setPermission(await requestCapturePermission());
    } catch (err) {
      setError(String(err));
    } finally {
      setAsking(false);
    }
  };

  const granted = permission?.state === "granted";
  const foreignId =
    permission?.appId && permission.appId !== "dev.squint.app" ? permission.appId : null;

  return (
    <section className="settings-section" aria-labelledby="capture-title">
      <h2 id="capture-title">Screen capture</h2>
      {error && (
        <p className="settings-banner" role="alert">
          {error}
        </p>
      )}
      {granted && permission?.method === "silent" ? (
        <p className="settings-note capture-ok">
          Squint captures silently. GNOME shows its screen-sharing icon for a moment each time.
        </p>
      ) : (
        <>
          <p className="settings-note">
            {granted
              ? "Squint can capture, but GNOME plays a shutter sound and flashes each time. Silent capture uses screen sharing instead."
              : "GNOME asks once which screen Squint may capture. Pick your screen and choose Share. After that, Squint grabs a single frame only when you press the shortcut."}
          </p>
          <button
            type="button"
            className="pill-button"
            data-tone="primary"
            onClick={allow}
            disabled={asking}
          >
            {asking ? "Waiting for GNOME" : granted ? "Turn on silent capture" : "Allow screen capture"}
          </button>
        </>
      )}
      {foreignId && (
        <p className="settings-note capture-foreign">
          Squint is running inside {foreignId}, so GNOME treats screenshots as coming from that
          app. Start Squint from its own launcher to give it its own permission.
        </p>
      )}
    </section>
  );
}
