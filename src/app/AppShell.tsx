import { useEffect, useState, type ReactNode } from "react";
import type { ChatSummary } from "../chats/saved";
import type { ChatListState } from "../chats/useChatList";
import { ChatList } from "../home/ChatList";
import { PointingNudge } from "../home/PointingNudge";
import { Settings, type CaptureError } from "../settings/Settings";
import type { Screen } from "./screens";
import { Rail, Sidebar, type OpenChat } from "./Sidebar";
import "./app.css";

/** Below this width the sidebar folds away by itself. */
const NARROW = 760;
const HIDDEN_KEY = "squint:sidebar-hidden";

type Props = {
  screen: Screen;
  onScreen: (screen: Screen) => void;
  chats: ChatListState;
  open: OpenChat | null;
  /** The open chat, drawn by the page that runs it. */
  openChat: ReactNode;
  /** A saved chat, drawn by the page, which can pick it up again. */
  savedChat: (chat: ChatSummary) => ReactNode;
  onNewCapture: () => void;
  captureError: CaptureError | null;
};

/** The app window: the sidebar and the screen it picks. */
export function AppShell({
  screen,
  onScreen,
  chats,
  open,
  openChat,
  savedChat,
  onNewCapture,
  captureError,
}: Props) {
  const narrow = useNarrow();
  const [hidden, setHidden] = useState(readHidden);
  // On a narrow window the sidebar opens over the page.
  const [drawer, setDrawer] = useState(false);

  useEffect(() => {
    if (!narrow) setDrawer(false);
  }, [narrow]);

  const go = (next: Screen) => {
    setDrawer(false);
    onScreen(next);
  };
  const openSaved = (chat: ChatSummary) =>
    go(chat.id === open?.id ? { name: "live" } : { name: "saved", chat });
  const capture = () => {
    setDrawer(false);
    onNewCapture();
  };
  const hide = () => {
    if (narrow) return setDrawer(false);
    setHidden(true);
    writeHidden(true);
  };
  const show = () => {
    if (narrow) return setDrawer(true);
    setHidden(false);
    writeHidden(false);
  };

  const sidebar = (floating: boolean) => (
    <Sidebar
      chats={chats}
      open={open}
      screen={screen}
      onScreen={go}
      onOpenChat={openSaved}
      onNewCapture={capture}
      onHide={hide}
      floating={floating}
    />
  );

  return (
    <div className="app">
      {narrow || hidden ? (
        <Rail screen={screen} onScreen={go} onNewCapture={capture} onShow={show} />
      ) : (
        sidebar(false)
      )}
      {narrow && drawer && (
        <>
          <div className="app-scrim" onClick={() => setDrawer(false)} />
          {sidebar(true)}
        </>
      )}
      <div className="app-main">
        <Content
          screen={screen}
          chats={chats}
          openChat={open ? openChat : null}
          savedChat={savedChat}
          onOpen={openSaved}
          onScreen={go}
          captureError={captureError}
        />
      </div>
    </div>
  );
}

function Content({
  screen,
  chats,
  openChat,
  savedChat,
  onOpen,
  onScreen,
  captureError,
}: {
  screen: Screen;
  chats: ChatListState;
  openChat: ReactNode;
  savedChat: (chat: ChatSummary) => ReactNode;
  onOpen: (chat: ChatSummary) => void;
  onScreen: (screen: Screen) => void;
  captureError: CaptureError | null;
}) {
  if (screen.name === "live" && openChat) return openChat;
  if (screen.name === "saved") return savedChat(screen.chat);
  if (screen.name === "settings") {
    return (
      <Settings
        tab={screen.tab ?? "agents"}
        onTab={(tab) => onScreen({ name: "settings", tab })}
        captureError={captureError}
      />
    );
  }
  return (
    <main className="chats">
      <h1 className="page-title">All chats</h1>
      <PointingNudge onSetUp={() => onScreen({ name: "settings", tab: "pointing" })} />
      <ChatList load={chats} onOpen={onOpen} />
    </main>
  );
}

function useNarrow(): boolean {
  const read = () => window.innerWidth < NARROW;
  const [narrow, setNarrow] = useState(read);
  useEffect(() => {
    const onResize = () => setNarrow(read());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return narrow;
}

function readHidden(): boolean {
  try {
    return window.localStorage.getItem(HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
}

function writeHidden(hidden: boolean) {
  try {
    if (hidden) window.localStorage.setItem(HIDDEN_KEY, "1");
    else window.localStorage.removeItem(HIDDEN_KEY);
  } catch {
    // Without storage the sidebar just comes back next time.
  }
}
