import { AgentLogo, type AgentIdentity } from "../agents/AgentLogo";
import { groupByDay, type ChatSummary } from "../chats/saved";
import type { ChatListState } from "../chats/useChatList";
import { Squint } from "../mascot/Squint";
import { CameraIcon, ChatsIcon, PanelIcon, SettingsIcon } from "../ui/icons";
import type { Screen } from "./screens";

/** The open chat, which may not be saved yet. */
export type OpenChat = { id: string; title: string; agent: AgentIdentity };

type Props = {
  chats: ChatListState;
  open: OpenChat | null;
  screen: Screen;
  onScreen: (screen: Screen) => void;
  onOpenChat: (chat: ChatSummary) => void;
  onNewCapture: () => void;
  onHide: () => void;
  /** Drawn over the page on a narrow window. */
  floating?: boolean;
};

type Row = { id: string; title: string; agent: AgentIdentity; summary: ChatSummary | null };

/** New capture, All chats, your recent chats and Settings, on every screen. */
export function Sidebar({ chats, open, screen, onScreen, onOpenChat, onNewCapture, onHide, floating }: Props) {
  const saved = chats.status === "ready" ? chats.chats : [];
  const { today, earlier } = groupByDay(saved);
  const toRow = (c: ChatSummary): Row => ({
    id: c.id,
    title: c.title,
    agent: { id: c.agentId, name: c.agentName },
    summary: c,
  });
  const todayRows = today.map(toRow);
  // The open chat is listed before it's saved, which happens once you send something.
  if (open && !saved.some((c) => c.id === open.id)) {
    todayRows.unshift({ ...open, summary: null });
  }
  const current =
    screen.name === "live" ? open?.id : screen.name === "saved" ? screen.chat.id : undefined;

  const pick = (row: Row) => {
    if (row.id === open?.id || !row.summary) onScreen({ name: "live" });
    else onOpenChat(row.summary);
  };

  return (
    <nav className="sidebar" aria-label="Squint" data-floating={floating ? "" : undefined}>
      <div className="sidebar-brand">
        <Squint size={30} />
        <span>Squint</span>
        <button
          type="button"
          className="icon-button"
          onClick={onHide}
          aria-label="Hide the sidebar"
          title="Hide the sidebar"
        >
          <PanelIcon />
        </button>
      </div>

      <button type="button" className="sidebar-capture" onClick={onNewCapture}>
        <CameraIcon />
        New capture
      </button>

      <button
        type="button"
        className="sidebar-link"
        aria-current={screen.name === "home" ? "page" : undefined}
        onClick={() => onScreen({ name: "home" })}
      >
        <ChatsIcon />
        All chats
      </button>

      <div className="sidebar-chats">
        <ChatGroup title="Today" rows={todayRows} current={current} onPick={pick} />
        <ChatGroup title="Earlier" rows={earlier.map(toRow)} current={current} onPick={pick} />
      </div>

      <button
        type="button"
        className="sidebar-link"
        aria-current={screen.name === "settings" ? "page" : undefined}
        onClick={() => onScreen({ name: "settings" })}
      >
        <SettingsIcon />
        Settings
      </button>
    </nav>
  );
}

function ChatGroup({
  title,
  rows,
  current,
  onPick,
}: {
  title: string;
  rows: Row[];
  current: string | undefined;
  onPick: (row: Row) => void;
}) {
  if (rows.length === 0) return null;
  return (
    <section className="sidebar-group" aria-label={title}>
      <h2>{title}</h2>
      <ul>
        {rows.map((row) => (
          <li key={row.id}>
            <button
              type="button"
              className="sidebar-chat"
              aria-current={row.id === current ? "page" : undefined}
              onClick={() => onPick(row)}
              title={row.title}
            >
              <AgentLogo agent={row.agent} size={18} />
              <span>{row.title}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The sidebar folded away: a narrow strip with its main buttons. */
export function Rail({
  screen,
  onScreen,
  onNewCapture,
  onShow,
}: {
  screen: Screen;
  onScreen: (screen: Screen) => void;
  onNewCapture: () => void;
  onShow: () => void;
}) {
  return (
    <nav className="rail" aria-label="Squint">
      <button
        type="button"
        className="icon-button"
        onClick={onShow}
        aria-label="Show the sidebar"
        title="Show the sidebar"
      >
        <PanelIcon />
      </button>
      <button
        type="button"
        className="icon-button rail-capture"
        onClick={onNewCapture}
        aria-label="New capture"
        title="New capture"
      >
        <CameraIcon />
      </button>
      <button
        type="button"
        className="icon-button"
        aria-current={screen.name === "home" ? "page" : undefined}
        onClick={() => onScreen({ name: "home" })}
        aria-label="All chats"
        title="All chats"
      >
        <ChatsIcon />
      </button>
      <span className="rail-gap" />
      <button
        type="button"
        className="icon-button"
        aria-current={screen.name === "settings" ? "page" : undefined}
        onClick={() => onScreen({ name: "settings" })}
        aria-label="Settings"
        title="Settings"
      >
        <SettingsIcon />
      </button>
    </nav>
  );
}
