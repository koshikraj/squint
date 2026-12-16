import { useState } from "react";
import type { ChatSummary } from "../chats/saved";
import { ChatList } from "../home/ChatList";
import { ChatView } from "../home/ChatView";
import { Settings } from "./Settings";
import { useSettings, useTheme } from "./settings";

type Page = { name: "settings" } | { name: "chats" } | { name: "chat"; chat: ChatSummary };

/**
 * The settings window, which also lists saved chats until Squint has its own
 * app window with a sidebar.
 */
export function SettingsWindow() {
  const [settings] = useSettings();
  useTheme(settings.theme);
  const [page, setPage] = useState<Page>({ name: "settings" });
  const onChats = page.name !== "settings";

  return (
    <>
      <nav className="window-nav" aria-label="Squint">
        <div className="segmented" role="radiogroup" aria-label="Show">
          <button
            type="button"
            role="radio"
            aria-checked={onChats}
            onClick={() => setPage({ name: "chats" })}
          >
            Chats
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={!onChats}
            onClick={() => setPage({ name: "settings" })}
          >
            Settings
          </button>
        </div>
      </nav>
      {page.name === "settings" && <Settings />}
      {page.name === "chats" && (
        <main className="chats">
          <header className="chats-head">
            <h1>Chats</h1>
          </header>
          <ChatList onOpen={(chat) => setPage({ name: "chat", chat })} />
        </main>
      )}
      {page.name === "chat" && (
        <main className="chats">
          <ChatView chat={page.chat} onBack={() => setPage({ name: "chats" })} />
        </main>
      )}
    </>
  );
}
