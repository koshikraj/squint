import { useEffect, useState } from "react";
import type { AgentIdentity } from "../agents/AgentLogo";
import { ChatBubble } from "../chat/ChatBubble";
import type { ChatItem } from "../chat/types";
import { fromSavedItems, startedLabel, type ChatSummary, type SavedChat } from "../chats/saved";
import { loadChat, onChatsChanged, snapUrl } from "../chats/store";
import "../chat/chat.css";
import "./home.css";

const ignore = () => {};

type Props = {
  chat: ChatSummary;
  agents: AgentIdentity[];
  /** Picks the chat up again with its agent, sending `message`. */
  onContinue: (saved: SavedChat, message: string) => void;
  /** Picks the chat up again to add a snap to it. */
  onSnap: (saved: SavedChat) => void;
  /** Carries the chat's snaps into a new chat with another agent. */
  onSwitchAgent: (saved: SavedChat, agentId: string) => void;
  onOpenSettings: () => void;
};

/**
 * A saved chat, laid out like the open chat. Nothing runs until you send
 * something or take a snap; then it becomes the open chat and its agent
 * picks it up.
 */
export function ChatView({ chat, agents, onContinue, onSnap, onSwitchAgent, onOpenSettings }: Props) {
  const [saved, setSaved] = useState<SavedChat | null>(null);
  const [items, setItems] = useState<ChatItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const refresh = () =>
      loadChat(chat.id)
        .then((loaded) => {
          if (!alive) return;
          setSaved(loaded);
          setItems(fromSavedItems(loaded.items, chat.dir, snapUrl));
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

  if (error) {
    return <p className="settings-banner chat-view-error">Couldn't open this chat. {error}</p>;
  }
  if (!saved || !items) return null;

  // An agent that was removed from Settings can't pick the chat up.
  const known = agents.some((a) => a.id === saved.agentId);
  const listed = known ? agents : [...agents, { id: saved.agentId, name: saved.agentName }];

  return (
    <ChatBubble
      layout="window"
      title={saved.title}
      subtitle={startedLabel(saved.createdAt)}
      agents={listed}
      agentId={saved.agentId}
      items={items}
      status="ready"
      watch="off"
      onStopWatching={ignore}
      onSwitchAgent={(id) => onSwitchAgent(saved, id)}
      onOpenSettings={onOpenSettings}
      onSend={(text) => onContinue(saved, text)}
      readOnly={!known}
      onStop={ignore}
      onAnswer={ignore}
      onClose={ignore}
      onSnap={known ? () => onSnap(saved) : undefined}
      placeholder={
        known
          ? `Carry on with ${saved.agentName}`
          : `${saved.agentName} isn't one of your agents now. Pick another above to carry on.`
      }
    />
  );
}
