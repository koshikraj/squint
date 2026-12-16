import { useEffect, useState } from "react";
import { AgentLogo } from "../agents/AgentLogo";
import { ChatTitle } from "../chat/ChatBubble";
import { MessageList } from "../chat/MessageList";
import type { ChatItem } from "../chat/types";
import { fromSavedItems, startedLabel, type ChatSummary } from "../chats/saved";
import { loadChat, onChatsChanged, snapUrl } from "../chats/store";
import "../chat/chat.css";
import "./home.css";

const ignore = () => {};

/** A saved chat, laid out like the open chat. Read-only for now. */
export function ChatView({ chat }: { chat: ChatSummary }) {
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
    <section className="bubble" data-layout="window" aria-labelledby="chat-view-title">
      <header className="bubble-header">
        <ChatTitle id="chat-view-title" title={chat.title} subtitle={startedLabel(chat.createdAt)} />
        <div className="bubble-header-actions">
          <span className="chat-view-agent">
            <AgentLogo agent={{ id: chat.agentId, name: chat.agentName }} size={18} />
            {chat.agentName}
          </span>
        </div>
      </header>
      {error && <p className="settings-banner chat-view-error">Couldn't open this chat. {error}</p>}
      {items && (
        <MessageList items={items} status="ready" agentName={chat.agentName} onAnswer={ignore} />
      )}
      <p className="bubble-readonly">Saved chats are read-only for now.</p>
    </section>
  );
}
