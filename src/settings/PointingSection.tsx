import { useEffect, useRef, useState, type ReactNode } from "react";
import { Squint } from "../mascot/Squint";
import {
  installExtension,
  logOut,
  pointingSetup,
  switchAccessibility,
  switchExtension,
  turnExtensionsOn,
  type Desktop,
  type PointingSetup,
} from "../lib/setup";
import { shortcutState } from "../lib/system";
import { CheckIcon, LogOutIcon, RefreshIcon, UpdateIcon } from "../ui/icons";
import { shortcutLabel } from "./shortcuts";

/** How often the tab checks again for changes made outside Squint. */
const RECHECK_MS = 3000;

type Tone = "todo" | "off" | "waiting" | "on";

type Action = {
  label: string;
  busyLabel?: string;
  primary: boolean;
  run: () => Promise<PointingSetup | void>;
};

type Step = {
  title: string;
  detail: string;
  status: string;
  tone: Tone;
  /** Draws the eye to the step that needs the person. */
  highlight?: boolean;
  action?: Action;
};

/**
 * Settings › Pointing: the two things pointing at the live screen needs,
 * Squint's GNOME Shell extension and GNOME's accessibility setting, each
 * with what it's doing now and one button. It checks them again every few
 * seconds while it's on screen, so changes made in GNOME's own apps show up.
 */
export function PointingSection() {
  const [setup, setSetup] = useState<PointingSetup | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shortcut, setShortcut] = useState<string | null>(null);
  // Apps that were already open only notice accessibility after a restart.
  const [a11yJustOn, setA11yJustOn] = useState(false);
  // A check that lands during a button's work would show the state before it.
  const acting = useRef(false);

  useEffect(() => {
    let alive = true;
    const read = () => {
      if (acting.current || document.visibilityState !== "visible") return;
      void pointingSetup()
        .then((s) => alive && !acting.current && setSetup(s))
        .catch((err) => alive && setError(String(err)));
    };
    read();
    shortcutState()
      .then((s) => alive && setShortcut(s.binding))
      .catch(() => {});
    const timer = window.setInterval(read, RECHECK_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const run = async (label: string, action: () => Promise<PointingSetup | void>) => {
    acting.current = true;
    setBusy(label);
    setError(null);
    try {
      const next = await action();
      if (next) setSetup(next);
    } catch (err) {
      setError(String(err));
    } finally {
      acting.current = false;
      setBusy(null);
    }
  };

  if (!setup) return <p className="settings-note">Checking what pointing needs…</p>;
  if (setup.desktop.kind !== "gnome") return <Unsupported desktop={setup.desktop} />;

  const ext = setup.extension;
  const logOutAction: Action = { label: "Log out now", primary: true, run: logOut };
  const extensionStep = stepForExtension(setup);
  // The first step that still needs the person gets the pink button.
  const extensionSettled = ["on", "loginNeeded", "updateWaiting"].includes(ext.state);
  const a11yStep: Step = setup.accessibility
    ? {
        title: "GNOME's accessibility setting",
        detail: a11yJustOn
          ? "On. Restart apps that were already open."
          : "On. Apps that follow it say what's on screen.",
        status: "On",
        tone: "on",
        action: {
          label: "Turn off",
          primary: false,
          run: async () => {
            setA11yJustOn(false);
            return switchAccessibility(false);
          },
        },
      }
    : {
        title: "GNOME's accessibility setting",
        detail: "Some apps only say what's on screen while it's on. GTK and GNOME apps already do.",
        status: "Off",
        tone: "off",
        action: {
          label: "Turn on",
          primary: extensionSettled,
          run: async () => {
            const next = await switchAccessibility(true);
            setA11yJustOn(next.accessibility);
            return next;
          },
        },
      };

  return (
    <>
      {error && (
        <p className="settings-banner" role="alert">
          {error}
        </p>
      )}

      {ext.state === "loginNeeded" && (
        <Callout
          tone="sun"
          icon={<LogOutIcon size={30} />}
          title="One more step: log out and back in"
          detail="GNOME starts a new extension when you log in. Your chats are saved, and pointing works as soon as you're back."
          action={<ActionButton action={logOutAction} busy={busy} onRun={run} />}
        />
      )}
      {ext.state === "updateWaiting" && (
        <Callout
          tone="sun"
          icon={<RefreshIcon size={28} />}
          title="A newer extension is ready"
          detail="Squint updated its extension, but GNOME keeps running the old one until you log in again."
          action={<ActionButton action={logOutAction} busy={busy} onRun={run} />}
        />
      )}
      {ext.state === "on" && (
        <Callout
          tone="mint"
          icon={<Squint size={34} mood="done" />}
          title="Pointing is on"
          detail={
            shortcut ? (
              <>
                Press <b>{shortcutLabel(shortcut)}</b> anywhere and point at what you want to ask about. Your
                apps keep running.
              </>
            ) : (
              "Set a shortcut on the Shortcut tab, then point at what you want to ask about. Your apps keep running."
            )
          }
        />
      )}

      {ext.state !== "on" && ext.state !== "updateWaiting" && (
        <p className="settings-note setup-lead">
          Point at things on the live screen, with your apps still running, instead of freezing it. Squint
          needs two things for that.
        </p>
      )}

      <ol className="setup-steps" aria-busy={busy !== null}>
        <SetupRow
          number={1}
          step={extensionStep}
          badge={ext.state === "updateWaiting" || ext.state === "outdated" ? "update" : undefined}
          busy={busy}
          onRun={run}
        />
        <SetupRow number={2} step={a11yStep} busy={busy} onRun={run} />
      </ol>

      <p className="settings-note setup-chrome">
        Chrome, Edge and apps built on Chrome, such as VS Code and Slack, only say what's on screen when they
        start with <code>--force-renderer-accessibility</code>. Without it, the tag over them says Whole window
        and you drag to pick.
      </p>

      <SetupFoot setup={setup} />
    </>
  );
}

function stepForExtension(setup: PointingSetup): Step {
  const ext = setup.extension;
  const title = "Squint's GNOME Shell extension";
  const install: Action = {
    label: "Install",
    busyLabel: "Installing…",
    primary: true,
    run: installExtension,
  };
  switch (ext.state) {
    case "missing":
      return {
        title,
        detail:
          "Draws the outline over your apps and keeps the chat beside what you picked. It answers only Squint.",
        status: "Not installed",
        tone: "todo",
        action: install,
      };
    case "extensionsOff":
      return {
        title,
        detail:
          "Installed, but GNOME's Extensions app has every extension switched off. Turning them on brings back your other extensions too.",
        status: "Extensions are off",
        tone: "todo",
        highlight: true,
        action: { label: "Turn extensions on", primary: true, run: turnExtensionsOn },
      };
    case "off":
      return {
        title,
        detail: "Installed and turned off. Until it's on, your shortcut freezes the screen.",
        status: "Off",
        tone: "off",
        action: { label: "Turn on", primary: true, run: () => switchExtension(true) },
      };
    case "loginNeeded":
      return {
        title,
        detail: "Installed and turned on. It starts the next time you log in.",
        status: "Waiting for a log out",
        tone: "waiting",
      };
    case "updateWaiting":
      return {
        title,
        detail: `Version ${ext.running} is running. Version ${ext.installed} is installed and starts when you log in.`,
        status: "Update waiting",
        tone: "waiting",
      };
    case "outdated":
      return {
        title,
        detail: `Version ${ext.running} is running. Squint carries version ${ext.bundled}, which starts after you update and log in.`,
        status: "Update ready",
        tone: "waiting",
        action: { ...install, label: "Update", busyLabel: "Updating…" },
      };
    case "failed":
      return {
        title,
        detail: ext.error
          ? `GNOME couldn't start it: ${ext.error}. Installing it again often helps.`
          : "GNOME couldn't start it. Installing it again often helps.",
        status: "Didn't start",
        tone: "todo",
        highlight: true,
        action: { ...install, label: "Install again" },
      };
    case "on":
      return {
        title,
        detail: `Running, version ${ext.running}. Turning it off brings back the frozen capture.`,
        status: "On",
        tone: "on",
        action: { label: "Turn off", primary: false, run: () => switchExtension(false) },
      };
  }
}

type RunAction = (label: string, action: () => Promise<PointingSetup | void>) => Promise<void>;

function SetupRow({
  number,
  step,
  badge,
  busy,
  onRun,
}: {
  number: number;
  step: Step;
  badge?: "update";
  busy: string | null;
  onRun: RunAction;
}) {
  const shown = step.tone === "on" ? "done" : (badge ?? "step");
  return (
    <li className="setup-row" data-highlight={step.highlight ? "" : undefined}>
      <span className="setup-badge" data-badge={shown} aria-hidden="true">
        {shown === "done" ? (
          <CheckIcon size={16} strokeWidth={3} />
        ) : shown === "update" ? (
          <UpdateIcon size={16} strokeWidth={2.6} />
        ) : (
          number
        )}
      </span>
      <div className="setup-row-text">
        <p className="setup-row-title">{step.title}</p>
        <p className="setup-row-detail">{step.detail}</p>
      </div>
      <span className="setup-status" data-tone={step.tone}>
        {step.status}
      </span>
      {step.action && <ActionButton action={step.action} busy={busy} onRun={onRun} />}
    </li>
  );
}

function ActionButton({ action, busy, onRun }: { action: Action; busy: string | null; onRun: RunAction }) {
  const running = busy === action.label;
  return (
    <button
      type="button"
      className="pill-button setup-button"
      data-tone={action.primary ? "primary" : "quiet"}
      disabled={busy !== null}
      onClick={() => void onRun(action.label, action.run)}
    >
      {running && action.busyLabel ? action.busyLabel : action.label}
    </button>
  );
}

function Callout({
  tone,
  icon,
  title,
  detail,
  action,
}: {
  tone: "sun" | "mint";
  icon: ReactNode;
  title: string;
  detail: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="setup-callout" data-tone={tone} role="status">
      <span className="setup-callout-icon">{icon}</span>
      <div className="setup-callout-text">
        <p className="setup-row-title">{title}</p>
        <p className="setup-callout-detail">{detail}</p>
      </div>
      {action}
    </div>
  );
}

function SetupFoot({ setup }: { setup: PointingSetup }) {
  const ext = setup.extension;
  let text: string | null;
  switch (ext.state) {
    case "extensionsOff":
      text =
        "Squint doesn't change anything until you press a button. It notices when you change the switch yourself.";
      break;
    case "loginNeeded":
      text = "Log out now opens GNOME's own log out dialog, so you can still cancel.";
      break;
    case "updateWaiting":
      text = `Pointing still works with version ${ext.running}. Only what's new waits for the log out.`;
      break;
    case "on":
      text = null;
      break;
    default:
      text =
        "Until the extension runs, your shortcut freezes the screen and you drag over what you want, as it does now.";
  }
  return text ? <p className="setup-foot">{text}</p> : null;
}

/** Other desktops and older GNOME: pointing can't work, and the frozen capture does. */
function Unsupported({ desktop }: { desktop: Desktop }) {
  const where =
    desktop.kind === "oldGnome"
      ? `This is GNOME ${desktop.version}. Squint's extension needs GNOME 46 or later, as in Ubuntu 24.04.`
      : `${desktop.kind === "other" && desktop.name ? `This desktop is ${desktop.name}.` : "This desktop isn't GNOME."} Pointing draws over your apps with a GNOME Shell extension, and other desktops don't run those.`;
  return (
    <div className="setup-unsupported">
      <Squint size={56} />
      <div>
        <h2>Pointing needs GNOME 46 or later</h2>
        <p>{where}</p>
        <p>
          When you press your shortcut, Squint freezes the screen and you drag over what you want. Chats,
          Watch and agents all work the same.
        </p>
      </div>
    </div>
  );
}
