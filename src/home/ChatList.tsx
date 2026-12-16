import { AgentLogo } from "../agents/AgentLogo";
import { groupByDay, whenLabel, type ChatSummary } from "../chats/saved";
import { snapUrl } from "../chats/store";
import type { ChatListState } from "../chats/useChatList";
import { Squint } from "../mascot/Squint";
import "./home.css";

type Props = {
  load: ChatListState;
  onOpen: (chat: ChatSummary) => void;
};

/** Every saved chat as a card with its first snap, newest first, split into today and earlier. */
export function ChatList({ load, onOpen }: Props) {
  if (load.status === "loading") return null;
  if (load.status === "failed") {
    return <p className="settings-banner">Couldn't read your chats. {load.message}</p>;
  }
  if (load.chats.length === 0) {
    return (
      <div className="chats-empty">
        <Squint size={56} />
        <p>
          No chats yet. Press your shortcut, or New capture, drag over something and ask about it.
          Every chat is saved here.
        </p>
      </div>
    );
  }

  const { today, earlier } = groupByDay(load.chats);
  return (
    <>
      {today.length > 0 && <ChatGroup title="Today" chats={today} onOpen={onOpen} />}
      {earlier.length > 0 && <ChatGroup title="Earlier" chats={earlier} onOpen={onOpen} />}
    </>
  );
}

function ChatGroup({
  title,
  chats,
  onOpen,
}: {
  title: string;
  chats: ChatSummary[];
  onOpen: (chat: ChatSummary) => void;
}) {
  return (
    <section className="chat-group" aria-label={title}>
      <h2>{title}</h2>
      <ul className="chat-grid">
        {chats.map((chat) => (
          <li key={chat.id}>
            <ChatCard chat={chat} onOpen={() => onOpen(chat)} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function ChatCard({ chat, onOpen }: { chat: ChatSummary; onOpen: () => void }) {
  const first = chat.snaps[0];
  return (
    <button type="button" className="chat-card" onClick={onOpen}>
      <span className="chat-card-shot">
        {first ? <img src={snapUrl(chat.dir, first)} alt="" /> : <Squint size={40} />}
      </span>
      <span className="chat-card-title">{chat.title}</span>
      <span className="chat-card-meta">
        <AgentLogo agent={{ id: chat.agentId, name: chat.agentName }} size={18} />
        <span>
          {chat.agentName} · {whenLabel(chat.updatedAt)}
        </span>
      </span>
    </button>
  );
}
