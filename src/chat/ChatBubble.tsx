import { Fragment, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { AgentLogo, type AgentIdentity } from "../agents/AgentLogo";
import { Squint, type Mood } from "../mascot/Squint";
import { CameraIcon, ChevronIcon, CloseIcon, ExpandIcon, EyeIcon, SettingsIcon } from "../ui/icons";
import { Composer } from "./Composer";
import { MessageList } from "./MessageList";
import type { ChatItem, ChatStatus, SnapThumb } from "./types";
import "./chat.css";

export type AgentOption = AgentIdentity;

/** Whether the agent sees the region live: off, being set up, or on. */
export type WatchState = "off" | "starting" | "on";

type Props = {
  /** `floating` sits beside the selection; `window` fills the chat screen of Squint's window. */
  layout: "floating" | "window";
  /** In the window, the header names the chat and says when it started. */
  title?: string;
  subtitle?: string;
  style?: CSSProperties;
  origin?: string;
  watch: WatchState;
  /** Without it, there's no region to watch and no Watch button. */
  onWatch?: () => void;
  onStopWatching: () => void;
  /** Overrides the message box's hint. */
  placeholder?: string;
  /** Turns the message box off, e.g. when no agent can answer. */
  readOnly?: boolean;
  agents: AgentOption[];
  agentId: string;
  items: ChatItem[];
  status: ChatStatus;
  onSwitchAgent: (id: string) => void;
  /** Opens Squint's settings. */
  onOpenSettings?: () => void;
  /** Moves the floating chat into Squint's window. */
  onOpenInWindow?: () => void;
  onSend: (text: string) => void;
  onStop: () => void;
  onAnswer: (permissionId: string, optionId: string) => void;
  onClose: () => void;
  /** Snaps that go with the next message. */
  snaps?: SnapThumb[];
  /** Takes another snap to add to this chat. */
  onSnap?: () => void;
  onRemoveSnap?: (id: string) => void;
  /** Sends a snap as a picture only, without its text. */
  onDropSnapText?: (id: string) => void;
  /**
   * Until something is said, just the snaps and the message box, as a small
   * box beside the picked thing; sending grows it into the chat.
   */
  compact?: boolean;
};

const SUGGESTIONS = ["What is this?", "Explain this", "Extract the text", "Find the bug"];

export function ChatBubble(props: Props) {
  const { agents, agentId, items, status } = props;
  const agentName = agents.find((a) => a.id === agentId)?.name ?? "Agent";
  const mood = useMood(status);
  const switcher = (
    <AgentSwitcher
      agents={agents}
      agentId={agentId}
      mood={mood}
      onSwitch={props.onSwitchAgent}
      onOpenSettings={props.onOpenSettings}
    />
  );

  const compact = props.compact && items.length === 0 && status !== "thinking";
  if (compact) {
    return (
      <section
        className="bubble"
        data-layout={props.layout}
        data-compact
        style={{ ...props.style, transformOrigin: props.origin }}
        data-no-select
        aria-label={`Ask ${agentName}`}
      >
        {props.snaps && props.snaps.length > 0 && (
          <SnapTray snaps={props.snaps} onRemove={props.onRemoveSnap} onDropText={props.onDropSnapText} />
        )}
        <Composer
          busy={false}
          disabled={props.readOnly}
          placeholder={props.placeholder ?? `Ask ${agentName} about this`}
          onSend={props.onSend}
          onStop={props.onStop}
        />
      </section>
    );
  }

  return (
    <section
      className="bubble"
      data-layout={props.layout}
      style={{ ...props.style, transformOrigin: props.origin }}
      data-no-select
      aria-label={`Chat with ${agentName}`}
    >
      <header className="bubble-header">
        {props.layout === "window" ? (
          <ChatTitle title={props.title ?? "New chat"} subtitle={props.subtitle} />
        ) : (
          switcher
        )}
        <div className="bubble-header-actions">
          {props.onSnap && (
            <button
              type="button"
              className="icon-button"
              onClick={props.onSnap}
              aria-label="Add a snap"
              title="Add another part of the screen to this chat"
            >
              <CameraIcon />
            </button>
          )}
          {(props.onWatch || props.watch !== "off") && (
            <WatchButton
              watch={props.watch}
              onWatch={props.onWatch ?? (() => {})}
              onStop={props.onStopWatching}
            />
          )}
          {props.layout === "floating" && props.onOpenInWindow && (
            <button
              type="button"
              className="icon-button"
              onClick={props.onOpenInWindow}
              aria-label="Open in window"
              title="Open this chat in Squint's window"
            >
              <ExpandIcon size={17} />
            </button>
          )}
          {/* In the window, the chat stays open until the window closes. */}
          {props.layout === "floating" && (
            <button
              type="button"
              className="icon-button"
              onClick={props.onClose}
              aria-label="Close"
            >
              <CloseIcon />
            </button>
          )}
          {props.layout === "window" && switcher}
        </div>
      </header>

      {items.length === 0 && status !== "thinking" ? (
        <div className="bubble-empty">
          <p className="bubble-empty-title">What should I look at?</p>
          <div className="bubble-suggestions">
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                className="pill-button"
                data-tone="quiet"
                onClick={() => props.onSend(s)}
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <MessageList
          items={items}
          status={status}
          agentName={agentName}
          onAnswer={props.onAnswer}
        />
      )}

      {props.snaps && props.snaps.length > 0 && (
        <SnapTray snaps={props.snaps} onRemove={props.onRemoveSnap} onDropText={props.onDropSnapText} />
      )}

      <Composer
        busy={status === "thinking"}
        disabled={props.readOnly}
        placeholder={
          props.placeholder ??
          (status === "connecting"
            ? `Starting ${agentName}…`
            : status === "error"
              ? `Send a message to start ${agentName} again`
              : `Ask ${agentName} about this`)
        }
        onSend={props.onSend}
        onStop={props.onStop}
      />
    </section>
  );
}

/** The chat's name and when it started, at the top of the chat screen. */
export function ChatTitle({ title, subtitle, id }: { title: string; subtitle?: string; id?: string }) {
  return (
    <div className="bubble-title">
      <h1 id={id}>{title}</h1>
      {subtitle && <p>{subtitle}</p>}
    </div>
  );
}

/**
 * The snaps that will go with the next message, each with a remove button.
 * A snap of a picked thing also brings its text: opening that chip shows
 * exactly what the agent gets, and it can be dropped.
 */
function SnapTray({
  snaps,
  onRemove,
  onDropText,
}: {
  snaps: SnapThumb[];
  onRemove?: (id: string) => void;
  onDropText?: (id: string) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const open = snaps.find((s) => s.id === openId && s.text);
  return (
    <>
      <ul className="snap-tray" aria-label="Snaps to send">
        {snaps.map((snap, i) => (
          <Fragment key={snap.id}>
            <li className="snap-chip">
              <img className="snap-thumb" src={snap.src} alt={`Snap ${i + 1}`} />
              {onRemove && (
                <button
                  type="button"
                  onClick={() => onRemove(snap.id)}
                  aria-label={`Remove snap ${i + 1}`}
                >
                  <CloseIcon size={12} />
                </button>
              )}
            </li>
            {snap.text && (
              <li className="snap-text-chip">
                <button
                  type="button"
                  aria-expanded={open?.id === snap.id}
                  onClick={() => setOpenId(open?.id === snap.id ? null : snap.id)}
                  title="The text that goes with this snap"
                >
                  <span className="snap-text-mark" aria-hidden="true">T</span>
                  <span className="snap-text-label">{snap.text.label}</span>
                </button>
              </li>
            )}
          </Fragment>
        ))}
      </ul>
      {open?.text && (
        <div className="snap-text-panel">
          <pre>{open.text.text}</pre>
          {onDropText && (
            <button
              type="button"
              className="pill-button"
              data-tone="quiet"
              onClick={() => {
                onDropText(open.id);
                setOpenId(null);
              }}
            >
              Send picture only
            </button>
          )}
        </div>
      )}
    </>
  );
}

/**
 * Starts or stops live view. While on, it says so plainly, because Squint is
 * sharing the screen with the agent.
 */
function WatchButton({
  watch,
  onWatch,
  onStop,
}: {
  watch: WatchState;
  onWatch: () => void;
  onStop: () => void;
}) {
  if (watch === "on") {
    return (
      <button
        type="button"
        className="watch-pill"
        data-on=""
        onClick={onStop}
        title="Stop sharing the region with the agent"
      >
        <span className="watch-dot" aria-hidden="true" />
        Watching
      </button>
    );
  }
  return (
    <button
      type="button"
      className="watch-pill"
      onClick={onWatch}
      disabled={watch === "starting"}
      title="Let the agent see this region live"
    >
      <EyeIcon size={16} />
      {watch === "starting" ? "Starting" : "Watch"}
    </button>
  );
}

/** Thinking while the agent works, a single blink when it finishes. */
function useMood(status: ChatStatus): Mood {
  const prev = useRef(status);
  const [mood, setMood] = useState<Mood>("idle");
  useEffect(() => {
    if (status === "thinking") setMood("thinking");
    else if (prev.current === "thinking") setMood("done");
    prev.current = status;
  }, [status]);
  return mood;
}

type SwitcherProps = {
  agents: AgentOption[];
  agentId: string;
  mood: Mood;
  onSwitch: (id: string) => void;
  onOpenSettings?: () => void;
};

/** Picks the agent, and leads to settings for adding or changing agents. */
function AgentSwitcher({ agents, agentId, mood, onSwitch, onOpenSettings }: SwitcherProps) {
  const [open, setOpen] = useState(false);
  const current = agents.find((a) => a.id === agentId);
  const hasMenu = agents.length > 1 || onOpenSettings !== undefined;

  return (
    <div className="switcher">
      <button
        type="button"
        className="switcher-button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        disabled={!hasMenu}
      >
        <span className="switcher-avatar">
          <Squint size={26} mood={mood} />
          {current && (
            <span className="switcher-badge">
              <AgentLogo agent={current} size={14} />
            </span>
          )}
        </span>
        <span className="switcher-name">{current?.name ?? "Pick an agent"}</span>
        {hasMenu && <ChevronIcon size={16} />}
      </button>
      {open && (
        <ul className="switcher-list" role="menu" aria-label="Agent">
          {agents.map((a) => (
            <li key={a.id} role="none">
              <button
                type="button"
                role="menuitemradio"
                aria-checked={a.id === agentId}
                onClick={() => {
                  setOpen(false);
                  if (a.id !== agentId) onSwitch(a.id);
                }}
              >
                <AgentLogo agent={a} size={18} />
                {a.name}
              </button>
            </li>
          ))}
          {onOpenSettings && (
            <>
              <li role="separator" className="switcher-divider" />
              <li role="none">
                <button
                  type="button"
                  role="menuitem"
                  className="switcher-settings"
                  onClick={() => {
                    setOpen(false);
                    onOpenSettings();
                  }}
                >
                  <SettingsIcon size={16} />
                  Settings
                </button>
              </li>
            </>
          )}
        </ul>
      )}
    </div>
  );
}
