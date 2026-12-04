import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { Squint, type Mood } from "../mascot/Squint";
import { ChevronIcon, CloseIcon } from "../ui/icons";
import { Composer } from "./Composer";
import { MessageList } from "./MessageList";
import type { ChatItem, ChatStatus } from "./types";
import "./chat.css";

export type AgentOption = { id: string; name: string };

type Props = {
  style: CSSProperties;
  origin: string;
  agents: AgentOption[];
  agentId: string;
  items: ChatItem[];
  status: ChatStatus;
  onSwitchAgent: (id: string) => void;
  onSend: (text: string) => void;
  onStop: () => void;
  onAnswer: (permissionId: string, optionId: string) => void;
  onClose: () => void;
};

const SUGGESTIONS = ["What is this?", "Explain this", "Extract the text", "Find the bug"];

export function ChatBubble(props: Props) {
  const { agents, agentId, items, status } = props;
  const agentName = agents.find((a) => a.id === agentId)?.name ?? "Agent";
  const mood = useMood(status);

  return (
    <section
      className="bubble"
      style={{ ...props.style, transformOrigin: props.origin }}
      data-no-select
      aria-label={`Chat with ${agentName}`}
    >
      <header className="bubble-header">
        <AgentSwitcher
          agents={agents}
          agentId={agentId}
          mood={mood}
          onSwitch={props.onSwitchAgent}
        />
        <button
          type="button"
          className="icon-button"
          onClick={props.onClose}
          aria-label="Close"
        >
          <CloseIcon />
        </button>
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

      <Composer
        busy={status === "thinking"}
        placeholder={
          status === "connecting"
            ? `Starting ${agentName}…`
            : status === "error"
              ? `Send a message to start ${agentName} again`
              : `Ask ${agentName} about this`
        }
        onSend={props.onSend}
        onStop={props.onStop}
      />
    </section>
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
};

function AgentSwitcher({ agents, agentId, mood, onSwitch }: SwitcherProps) {
  const [open, setOpen] = useState(false);
  const current = agents.find((a) => a.id === agentId);

  return (
    <div className="switcher">
      <button
        type="button"
        className="switcher-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        disabled={agents.length < 2}
      >
        <Squint size={26} mood={mood} />
        <span>{current?.name ?? "Pick an agent"}</span>
        {agents.length > 1 && <ChevronIcon size={16} />}
      </button>
      {open && (
        <ul className="switcher-list" role="listbox" aria-label="Agents">
          {agents.map((a) => (
            <li key={a.id}>
              <button
                type="button"
                role="option"
                aria-selected={a.id === agentId}
                onClick={() => {
                  setOpen(false);
                  if (a.id !== agentId) onSwitch(a.id);
                }}
              >
                {a.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
