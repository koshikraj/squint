import { useEffect, useRef, useState } from "react";
import { AgentLogo } from "../agents/AgentLogo";
import {
  isChanged,
  optionSummary,
  shownValue,
  type AgentCatalog,
  type AgentOption,
  type AgentOptionChoice,
  type SavedOptions,
} from "../agents/options";
import { PRESET_AGENTS } from "../agents/presets";
import { NotSignedIn } from "../agents/signIn";
import type { AgentConfig } from "../agents/types";
import {
  capturePermission,
  commandExists,
  installShortcut,
  requestCapturePermission,
  shortcutState,
  type CapturePermission,
  type ShortcutState,
} from "../lib/system";
import { ChevronIcon, RefreshIcon } from "../ui/icons";
import { readOptions } from "./agentOptions";
import { formatCommandLine, parseCommandLine } from "./commandLine";
import {
  removeAgent,
  useSettings,
  type Settings as SettingsShape,
  type Theme,
} from "./settings";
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

export type SettingsTab = "agents" | "shortcut" | "capture" | "appearance";

const TABS: { id: SettingsTab; label: string }[] = [
  { id: "agents", label: "Agents" },
  { id: "shortcut", label: "Shortcut" },
  { id: "capture", label: "Screen capture" },
  { id: "appearance", label: "Appearance" },
];

/** A capture that failed. `at` tells two failures with the same message apart. */
export type CaptureError = { message: string; at: number };

type Props = {
  tab: SettingsTab;
  onTab: (tab: SettingsTab) => void;
  captureError: CaptureError | null;
};

export function Settings({ tab, onTab, captureError }: Props) {
  const [settings, update] = useSettings();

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

  // One agent open at a time keeps the list short.
  const [openId, setOpenId] = useState<string | null>(null);

  return (
    <main className="settings">
      <h1 className="settings-title">Settings</h1>
      <div className="segmented settings-tabs" role="tablist" aria-label="Settings">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`settings-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls="settings-panel"
            onClick={() => onTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <section
        className="settings-section"
        role="tabpanel"
        id="settings-panel"
        aria-labelledby={`settings-tab-${tab}`}
      >
        {tab === "agents" && (
          <>
            <p className="settings-note">
              The default agent answers when you capture, and you can switch agents from the chat.
              Open an agent to change its model and other options.
            </p>
            <ul className="agent-list">
              {settings.agents.map((agent) => (
                <AgentRow
                  key={agent.id}
                  agent={agent}
                  isDefault={agent.id === settings.defaultAgentId}
                  open={openId === agent.id}
                  onToggle={() => setOpenId((id) => (id === agent.id ? null : agent.id))}
                  onMakeDefault={() => update((s) => ({ ...s, defaultAgentId: agent.id }))}
                  onChange={changeAgent}
                  catalog={settings.catalogs[agent.id]}
                  onCatalog={(c) => setCatalog(agent.id, c)}
                  onRemove={
                    isPreset(agent.id)
                      ? undefined
                      : () => update((s) => removeAgent(s, agent.id))
                  }
                />
              ))}
            </ul>
            <AddAgent settings={settings} onAdd={(a) => setAgents([...settings.agents, a])} />
          </>
        )}

        {tab === "shortcut" && <ShortcutSection />}

        {tab === "capture" && <CaptureSection failure={captureError} />}

        {tab === "appearance" && (
          <>
            <p className="settings-note" id="theme-title">
              Squint follows your desktop's light or dark style unless you pick one here.
            </p>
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
          </>
        )}
      </section>
    </main>
  );
}

type RowProps = {
  agent: AgentConfig;
  isDefault: boolean;
  open: boolean;
  onToggle: () => void;
  onMakeDefault: () => void;
  onChange: (agent: AgentConfig) => void;
  catalog?: AgentCatalog;
  onCatalog: (catalog: AgentCatalog) => void;
  onRemove?: () => void;
};

/**
 * One agent on one line: its logo, its name, and either a summary of its
 * settings or what stops it working. Opening it shows its options and command.
 */
function AgentRow({
  agent,
  isDefault,
  open,
  onToggle,
  onMakeDefault,
  onChange,
  catalog,
  onCatalog,
  onRemove,
}: RowProps) {
  const found = useCommandExists(agent.command);
  const [read, refresh] = useAgentCatalog(agent, found, catalog, onCatalog);
  const status = rowStatus(agent, found, read, catalog);
  const panelId = `agent-panel-${agent.id}`;

  return (
    <li className="agent-row" data-open={open ? "" : undefined}>
      <button
        type="button"
        className="agent-head"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={onToggle}
      >
        <AgentLogo agent={agent} size={26} />
        <span className="agent-name">{agent.name}</span>
        {isDefault && <span className="agent-badge">Default</span>}
        <span className="agent-summary" data-tone={status.tone}>
          <span className="agent-summary-text">{status.text}</span>
        </span>
        <ChevronIcon className="agent-chevron" size={18} />
      </button>
      {open && (
        <div className="agent-panel" id={panelId}>
          <AgentOptions
            agent={agent}
            installed={found}
            catalog={catalog}
            read={read}
            onRefresh={() => void refresh()}
            onSave={(options) => onChange({ ...agent, options })}
          />
          <div className="agent-foot">
            <AgentCommand agent={agent} onChange={onChange} />
            {!isDefault && (
              <button type="button" className="pill-button" data-tone="quiet" onClick={onMakeDefault}>
                Make default
              </button>
            )}
            {onRemove && (
              <button type="button" className="pill-button" data-tone="quiet" onClick={onRemove}>
                Remove
              </button>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

type Tone = "ok" | "busy" | "warn";

/** What a closed row says about an agent. */
function rowStatus(
  agent: AgentConfig,
  found: boolean | null,
  read: ReadState,
  catalog: AgentCatalog | undefined,
): { text: string; tone: Tone } {
  if (found === false) return { text: `${agent.command} not found`, tone: "warn" };
  if (read.status === "failed") {
    return { text: read.signIn ? "Not signed in" : "Couldn't read options", tone: "warn" };
  }
  if (read.status === "reading" && !catalog) return { text: "Reading options…", tone: "busy" };
  if (catalog) return { text: optionSummary(catalog.options, agent.options) || "Ready", tone: "ok" };
  if (found === null) return { text: "Checking…", tone: "busy" };
  return { text: "Ready", tone: "ok" };
}

type ReadState =
  | { status: "idle" }
  | { status: "reading" }
  | { status: "failed"; message: string; signIn: boolean };

/**
 * Reads the options an agent offers: once per command, when settings is on
 * screen and none are saved yet, and again on refresh or, after a failure,
 * when settings gets focus back. It runs whether or not the agent's row is
 * open, so closed rows can sum up its settings.
 */
function useAgentCatalog(
  agent: AgentConfig,
  installed: boolean | null,
  catalog: AgentCatalog | undefined,
  onCatalog: (catalog: AgentCatalog) => void,
): [ReadState, () => Promise<void>] {
  const [read, setRead] = useState<ReadState>({ status: "idle" });
  const visible = usePageVisible();
  const commandLine = formatCommandLine(agent.command, agent.args);
  const latest = useRef(commandLine);
  latest.current = commandLine;
  const tried = useRef<string | null>(null);

  const refresh = async () => {
    const asked = commandLine;
    setRead({ status: "reading" });
    try {
      const options = await readOptions(agent);
      // The command changed while reading: these options belong to the old one.
      if (latest.current !== asked) return;
      onCatalog({ options, readAt: Date.now() });
      setRead({ status: "idle" });
    } catch (err) {
      if (latest.current !== asked) return;
      setRead({
        status: "failed",
        message: err instanceof Error ? err.message : String(err),
        signIn: err instanceof NotSignedIn,
      });
    }
  };

  useEffect(() => setRead({ status: "idle" }), [commandLine]);

  useEffect(() => {
    if (catalog || !installed || !visible || tried.current === commandLine) return;
    tried.current = commandLine;
    void refresh();
    // Reads at most once per command; the refresh button reads again.
  }, [catalog, installed, visible, commandLine]);

  // After a failed read, read again when settings gets focus back, say after
  // signing in to the agent in a terminal.
  const failed = read.status === "failed";
  useEffect(() => {
    if (!failed) return;
    const retry = () => void refresh();
    window.addEventListener("focus", retry);
    return () => window.removeEventListener("focus", retry);
  }, [failed, commandLine]);

  return [read, refresh];
}

type OptionsProps = {
  agent: AgentConfig;
  installed: boolean | null;
  catalog?: AgentCatalog;
  read: ReadState;
  onRefresh: () => void;
  onSave: (options: SavedOptions | undefined) => void;
};

/**
 * The model, effort and other options an agent offers, each showing the
 * agent's own default until changed.
 */
function AgentOptions({ agent, installed, catalog, read, onRefresh, onSave }: OptionsProps) {
  const save = (option: AgentOption, value: string | boolean) => {
    const next = { ...agent.options };
    // Picking the agent's own default means "use the agent's setting".
    if (value === option.current) delete next[option.id];
    else next[option.id] = value;
    onSave(Object.keys(next).length > 0 ? next : undefined);
  };

  const changed = catalog?.options.some((o) => isChanged(o, agent.options)) ?? false;
  const reading = read.status === "reading";

  let status: string;
  if (reading) status = `Reading options from ${agent.name}…`;
  else if (installed === false && !catalog) status = `Install ${agent.command} to see its options.`;
  else if (read.status === "failed" && !catalog?.options.length) status = "";
  else if (catalog && catalog.options.length === 0) status = `${agent.name} doesn't offer any options.`;
  else if (catalog) status = "Changes apply to new chats.";
  else status = "";

  return (
    <div className="agent-options" aria-busy={reading}>
      {catalog && catalog.options.length > 0 && (
        <div className="option-pills">
          {catalog.options.map((option) => (
            <OptionPill
              key={option.id}
              option={option}
              value={shownValue(option, agent.options)}
              changed={isChanged(option, agent.options)}
              onChange={(v) => save(option, v)}
            />
          ))}
        </div>
      )}
      {read.status === "failed" && (
        <p className="agent-options-note" data-tone="error">
          <WithCode text={read.signIn ? read.message : `Couldn't read the options. ${read.message}`} />
        </p>
      )}
      <div className="agent-options-head">
        <span className="agent-options-status">{status}</span>
        {changed && (
          <button type="button" className="agent-options-reset" onClick={() => onSave(undefined)}>
            Use {agent.name}'s defaults
          </button>
        )}
        <button
          type="button"
          className="icon-button"
          onClick={onRefresh}
          disabled={reading || installed === false}
          aria-label={`Read ${agent.name}'s options again`}
          title="Read the options again"
        >
          <RefreshIcon size={16} />
        </button>
      </div>
    </div>
  );
}

/** Text with its `backticked` parts shown as code. */
function WithCode({ text }: { text: string }) {
  return <>{text.split("`").map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : part))}</>;
}

/** The command that starts the agent's ACP adapter, edited in place. */
function AgentCommand({ agent, onChange }: { agent: AgentConfig; onChange: (agent: AgentConfig) => void }) {
  const saved = formatCommandLine(agent.command, agent.args);
  const [line, setLine] = useState(saved);

  useEffect(() => setLine(saved), [saved]);

  const commit = () => {
    const [command, ...args] = parseCommandLine(line);
    if (!command) return setLine(saved);
    if (command !== agent.command || args.join("\0") !== agent.args.join("\0")) {
      onChange({ ...agent, command, args });
    }
  };

  return (
    <label className="agent-command">
      <span>Command</span>
      <input
        value={line}
        spellCheck={false}
        onChange={(e) => setLine(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
    </label>
  );
}

/**
 * One option as a pill, such as "Model  Opus ▾". A pick-one option keeps a
 * real select laid over the pill, so the keyboard and the system's own list
 * still work; the pill shows the choice at its natural width. Pills tinted
 * pink differ from the agent's default.
 */
function OptionPill({
  option,
  value,
  changed,
  onChange,
}: {
  option: AgentOption;
  value: string | boolean;
  changed: boolean;
  onChange: (value: string | boolean) => void;
}) {
  if (option.type === "boolean") {
    return (
      <label className="option-pill" data-changed={changed ? "" : undefined} title={option.description}>
        <span className="option-pill-name">{option.name}</span>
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
  const shown = option.choices.find((c) => c.value === value)?.name ?? String(value);
  return (
    <label className="option-pill" data-changed={changed ? "" : undefined} title={option.description}>
      <span className="option-pill-name">{option.name}</span>
      <span className="option-pill-value">{shown}</span>
      <ChevronIcon size={14} />
      <select value={String(value)} onChange={(e) => onChange(e.target.value)} aria-label={option.name}>
        {groupChoices(option.choices).map(([group, choices]) =>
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
    <>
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
    </>
  );
}

function CaptureSection({ failure }: { failure: CaptureError | null }) {
  const [permission, setPermission] = useState<CapturePermission | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  const refresh = () =>
    capturePermission()
      .then(setPermission)
      .catch((err) => setError(String(err)));

  useEffect(() => {
    void refresh();
  }, []);

  // A capture that just failed: say why, and check the permission again.
  useEffect(() => {
    if (!failure) return;
    setError(failure.message);
    void refresh();
  }, [failure]);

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
    <>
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
    </>
  );
}
