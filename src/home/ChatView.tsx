import { useEffect, useState } from "react";
import { AgentLogo } from "../agents/AgentLogo";
import { MessageList } from "../chat/MessageList";
import type { ChatItem } from "../chat/types";
import { fromSavedItems, whenLabel, type ChatSummary } from "../chats/saved";
import { loadChat, onChatsChanged, snapUrl } from "../chats/store";
import { ChevronIcon } from "../ui/icons";
import "../chat/chat.css";
import "./home.css";

const ignore = () => {};

/** A saved chat, read-only for now. */
export function ChatView({ chat, onBack }: { chat: ChatSummary; onBack: () => void }) {
  const [items, setItems] = useState<ChatItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const refresh = () =>
      loadChat(chat.id)
        .then((saved) => {
          if (!alive) return;
          setItems(fromSavedItems(saved.items, (name) => snapUrl(chat.dir, name)));
          setError(null);
        })
        .catch((err) => alive && setError(String(err)));
    void refresh();
    const stop = onChatsChanged(() => void refresh());
    return () => {
      alive = false;
      stop();
    };
  }, [chat.id, chat.dir]);

  return (
    <article className="chat-view" aria-labelledby="chat-view-title">
      <button type="button" className="pill-button chat-view-back" data-tone="quiet" onClick={onBack}>
        <ChevronIcon size={16} className="chat-view-back-icon" />
        All chats
      </button>
      <header className="chat-view-head">
        <h1 id="chat-view-title">{chat.title}</h1>
        <p>
          <AgentLogo agent={{ id: chat.agentId, name: chat.agentName }} size={18} />
          {chat.agentName} · {whenLabel(chat.updatedAt)}
        </p>
      </header>
      <p className="settings-note">Saved chats are read-only for now.</p>
      {error && <p className="settings-banner">Couldn't open this chat. {error}</p>}
      {items && (
        <MessageList items={items} status="ready" agentName={chat.agentName} onAnswer={ignore} />
      )}
    </article>
  );
}
