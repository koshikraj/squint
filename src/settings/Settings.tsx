import { useEffect, useRef, useState } from "react";
import { AgentLogo } from "../agents/AgentLogo";
import {
  shownValue,
  type AgentCatalog,
  type AgentOption,
  type AgentOptionChoice,
  type SavedOptions,
} from "../agents/options";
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
import { CloseIcon, RefreshIcon } from "../ui/icons";
import { readOptions } from "./agentOptions";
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

  const changeAgent = (next: AgentConfig) =>
    update((s) => {
      const prev = s.agents.find((a) => a.id === next.id);
      const catalogs = { ...s.catalogs };
      // A different command may be a different agent: read its options again.
      if (prev && formatCommandLine(prev.command, prev.args) !== formatCommandLine(next.command, next.args)) {
        delete catalogs[next.id];
      }
      return { ...s, catalogs, agents: s.agents.map((a) => (a.id === next.id ? next : a)) };
    });

  const setCatalog = (id: string, catalog: AgentCatalog) =>
    update((s) => ({ ...s, catalogs: { ...s.catalogs, [id]: catalog } }));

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
              onChange={changeAgent}
              catalog={settings.catalogs[agent.id]}
              onCatalog={(c) => setCatalog(agent.id, c)}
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
  catalog?: AgentCatalog;
  onCatalog: (catalog: AgentCatalog) => void;
  onRemove?: () => void;
};

function AgentRow({
  agent,
  isDefault,
  onMakeDefault,
  onChange,
  catalog,
  onCatalog,
  onRemove,
}: RowProps) {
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
      <AgentOptions
        key={saved}
        agent={agent}
        installed={found}
        catalog={catalog}
        onCatalog={onCatalog}
        onSave={(options) => onChange({ ...agent, options })}
      />
    </li>
  );
}

type ReadState = { status: "idle" } | { status: "reading" } | { status: "failed"; message: string };

type OptionsProps = {
  agent: AgentConfig;
  installed: boolean | null;
  catalog?: AgentCatalog;
  onCatalog: (catalog: AgentCatalog) => void;
  onSave: (options: SavedOptions | undefined) => void;
};

/**
 * The model, effort and other options an agent offers, each showing the
 * agent's own default until changed. The list comes from the agent itself,
 * read once when settings is on screen and again on refresh.
 */
function AgentOptions({ agent, installed, catalog, onCatalog, onSave }: OptionsProps) {
  const [read, setRead] = useState<ReadState>({ status: "idle" });
  const visible = usePageVisible();
  const tried = useRef(false);

  const refresh = async () => {
    setRead({ status: "reading" });
    try {
      onCatalog({ options: await readOptions(agent), readAt: Date.now() });
      setRead({ status: "idle" });
    } catch (err) {
      setRead({ status: "failed", message: err instanceof Error ? err.message : String(err) });
    }
  };

  useEffect(() => {
    if (catalog || !installed || !visible || tried.current) return;
    tried.current = true;
    void refresh();
    // Reads at most once per command; the refresh button reads again.
  }, [catalog, installed, visible]);

  const save = (option: AgentOption, value: string | boolean) => {
    const next = { ...agent.options };
    // Picking the agent's own default means "use the agent's setting".
    if (value === option.current) delete next[option.id];
    else next[option.id] = value;
    onSave(Object.keys(next).length > 0 ? next : undefined);
  };

  const changed = catalog?.options.some((o) => shownValue(o, agent.options) !== o.current) ?? false;
  const reading = read.status === "reading";

  let status: string;
  if (reading) status = `Reading options from ${agent.name}…`;
  else if (installed === false && !catalog) status = `Install ${agent.command} to see its options.`;
  else if (catalog && catalog.options.length > 0) status = "Used for new chats.";
  else status = "";

  return (
    <div className="agent-options" aria-busy={reading}>
      <div className="agent-options-head">
        <span className="agent-options-title">Options</span>
        <span className="agent-options-status">{status}</span>
        {changed && (
          <button type="button" className="agent-options-reset" onClick={() => onSave(undefined)}>
            Use {agent.name}'s defaults
          </button>
        )}
        <button
          type="button"
          className="icon-button"
          onClick={() => void refresh()}
          disabled={reading || installed === false}
          aria-label={`Read ${agent.name}'s options again`}
          title="Read the options again"
        >
          <RefreshIcon size={16} />
        </button>
      </div>
      {read.status === "failed" && (
        <p className="agent-options-note" data-tone="error">
          Couldn't read the options. {read.message}
        </p>
      )}
      {catalog && catalog.options.length === 0 && (
        <p className="agent-options-note">{agent.name} doesn't offer any options.</p>
      )}
      {catalog && catalog.options.length > 0 && (
        <div className="option-grid">
          {catalog.options.map((option) => (
            <OptionField
              key={option.id}
              option={option}
              value={shownValue(option, agent.options)}
              onChange={(v) => save(option, v)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function OptionField({
  option,
  value,
  onChange,
}: {
  option: AgentOption;
  value: string | boolean;
  onChange: (value: string | boolean) => void;
}) {
  if (option.type === "boolean") {
    return (
      <label className="option-field option-switch" title={option.description}>
        <span>{option.name}</span>
        <input
          type="checkbox"
          role="switch"
          checked={value === true}
          onChange={(e) => onChange(e.target.checked)}
        />
      </label>
    );
  }
  // Mark the agent's own default, unless the name already says so.
  const label = (c: AgentOptionChoice) =>
    c.value === option.current && !/default/i.test(c.name) ? `${c.name} (default)` : c.name;
  const groups = groupChoices(option.choices);
  return (
    <label className="option-field" title={option.description}>
      <span>{option.name}</span>
      <select value={String(value)} onChange={(e) => onChange(e.target.value)}>
        {groups.map(([group, choices]) =>
          group ? (
            <optgroup key={group} label={group}>
              {choices.map((c) => (
                <option key={c.value} value={c.value} title={c.description}>
                  {label(c)}
                </option>
              ))}
            </optgroup>
          ) : (
            choices.map((c) => (
              <option key={c.value} value={c.value} title={c.description}>
                {label(c)}
              </option>
            ))
          ),
        )}
      </select>
    </label>
  );
}

/** Choices in the agent's order, gathered under their group headings. */
function groupChoices(choices: AgentOptionChoice[]): [string | undefined, AgentOptionChoice[]][] {
  const groups: [string | undefined, AgentOptionChoice[]][] = [];
  for (const c of choices) {
    const last = groups[groups.length - 1];
    if (last && last[0] === c.group) last[1].push(c);
    else groups.push([c.group, [c]]);
  }
  return groups;
}

/** Whether this window is on screen. */
function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return visible;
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
