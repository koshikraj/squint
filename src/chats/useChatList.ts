import { useEffect, useState } from "react";
import type { ChatSummary } from "./saved";
import { listChats, onChatsChanged } from "./store";

export type ChatListState =
  | { status: "loading" }
  | { status: "ready"; chats: ChatSummary[] }
  | { status: "failed"; message: string };

/** Every saved chat, newest first, kept up to date as chats are saved. */
export function useChatList(): ChatListState {
  const [state, setState] = useState<ChatListState>({ status: "loading" });

  useEffect(() => {
    let alive = true;
    const refresh = () =>
      listChats()
        .then((chats) => alive && setState({ status: "ready", chats }))
        .catch((err) => alive && setState({ status: "failed", message: String(err) }));
    void refresh();
    const stop = onChatsChanged(() => void refresh());
    return () => {
      alive = false;
      stop();
    };
  }, []);

  return state;
}
