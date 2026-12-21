import { useCallback, useEffect, useRef, useState } from "react";
import { ChatBubble } from "../chat/ChatBubble";
import { chatTitle, startedLabel, type ChatSummary, type SavedChat } from "../chats/saved";
import { useChatList } from "../chats/useChatList";
import { useLiveChat } from "../chats/useLiveChat";
import { cropCapture, cropDataUrl, startCapture, watchCaptures, type Crop, type PixelRect } from "../lib/capture";
import { areaText, pickedText } from "../lib/elements";
import { isTauri } from "../lib/platform";
import { capturePermission, shortcutState, watchCaptureErrors } from "../lib/system";
import { watchPointing } from "../lib/pointing";
import { hideWindow, onAppOpen, onWindowClosed, revealCapture, showApp } from "../lib/window";
import { CaptureView, type BubbleProps, type Shot } from "../overlay/CaptureView";
import type { Rect } from "../overlay/geometry";
import type { Target } from "../overlay/useElementHover";
import { ChatView } from "../home/ChatView";
import type { CaptureError } from "../settings/Settings";
import { useSettings, useTheme } from "../settings/settings";
import { AppShell } from "./AppShell";
import { FloatingChat } from "./FloatingChat";
import { captureKind, openingScreen, returnScreen, type Intent, type Mode } from "./flow";
import type { Screen } from "./screens";

/** A snap being added to the open chat: where it came from, to go back on Esc. */
type Adding = { before: Shot | null; from: "capture" | "app" };

/**
 * Squint's one window. A capture shows the frozen screen with the chat
 * floating beside the selection; the app shows the sidebar with chats and
 * settings. The open chat lives here, so it keeps its agent in both.
 */
export function Main() {
  const [settings] = useSettings();
  useTheme(settings.theme);
  const live = useLiveChat(settings.agents, settings.defaultAgentId);
  const chats = useChatList();
  const [mode, setMode] = useState<Mode>("app");
  const [screen, setScreen] = useState<Screen>(initialScreen);
  const [shot, setShot] = useState<Shot | null>(null);
  const [adding, setAdding] = useState<Adding | null>(null);
  const [selectError, setSelectError] = useState<string | null>(null);
  const [captureError, setCaptureError] = useState<CaptureError | null>(null);
  // The app screen a capture goes back to when it closes. Null hides the window.
  const returnTo = useRef<Screen | null>(null);
  // Set by New capture (a new chat) and the chat's camera (a snap for the open
  // chat). The shortcut sets neither: it adds to a chat that's on screen.
  const intent = useRef<Intent>(null);
  // Bumped whenever a selection or capture goes away, so a crop that finishes
  // late can't replace a newer one.
  const selectionGen = useRef(0);
  const latest = useRef({ mode, screen, shot, adding, live });
  latest.current = { mode, screen, shot, adding, live };

  // Bumped for each thing picked on the live screen, so its bubble is shown afresh.
  const [picks, setPicks] = useState(0);
  // The last thing picked on the live screen, to watch it live from the bubble.
  const lastPick = useRef<{ crop: Crop; snapId: string } | null>(null);

  useEffect(() => {
    document.documentElement.dataset.mode = mode === "hidden" ? "app" : mode;
  }, [mode]);

  /** Shows the app on `next`, leaving the capture behind. */
  const toApp = useCallback((next: Screen) => {
    returnTo.current = null;
    setAdding(null);
    setScreen(next);
    setMode("app");
    void showApp();
  }, []);

  useEffect(
    () =>
      watchCaptures((capture) => {
        const now = latest.current;
        const kind = captureKind(intent.current, now.mode, now.screen, now.live.chatKey !== null);
        intent.current = null;
        selectionGen.current++;
        setSelectError(null);
        const fresh: Shot = { capture, selection: null, pixelRect: null, crop: null, snapId: null };
        if (kind === "add") {
          // Another snap for the open chat; Esc goes back to it.
          now.live.pauseWatching();
          if (!now.adding) {
            setAdding({ before: now.shot, from: now.mode === "capture" ? "capture" : "app" });
          }
        } else {
          // A new chat. The open one closes and stays saved.
          const back = returnScreen(now.mode, now.screen);
          if (back !== undefined) returnTo.current = back;
          now.live.end();
          setAdding(null);
        }
        setShot(fresh);
        setMode("capture");
      }),
    [],
  );

  // A thing picked on the live screen opens a chat bubble beside it, and the
  // apps stay usable.
  useEffect(
    () =>
      watchPointing(
        (crop) => {
          const now = latest.current;
          const kind = captureKind(intent.current, now.mode, now.screen, now.live.chatKey !== null);
          intent.current = null;
          selectionGen.current++;
          setSelectError(null);
          setAdding(null);
          if (kind === "add") {
            now.live.pauseWatching();
          } else {
            // A new chat. The open one closes and stays saved.
            now.live.end();
            setShot(null);
          }
          void now.live.begin().then(() => {
            const snapId = latest.current.live.addSnap(crop, null);
            lastPick.current = { crop, snapId };
            returnTo.current = null;
            setScreen({ name: "live" });
            setPicks((n) => n + 1);
            setMode("bubble");
          });
        },
        (error) => {
          intent.current = null;
          if (error) console.warn(`squint: pointing ended: ${error}`);
        },
        (crop) => {
          // The pick was resized: its new snap takes the old one's place
          // while that's unsent, and otherwise waits for the next message.
          const now = latest.current;
          if (now.mode !== "bubble" || !now.live.chatKey) return;
          const snapId = now.live.addSnap(crop, lastPick.current?.snapId ?? null);
          lastPick.current = { crop, snapId };
        },
      ),
    [toApp],
  );

  // A capture failed: Squint opens Settings, where it can be fixed.
  useEffect(
    () =>
      watchCaptureErrors((message) => {
        intent.current = null;
        setCaptureError({ message, at: Date.now() });
        setScreen({ name: "settings", tab: "capture" });
        setMode("app");
      }),
    [],
  );

  // Opened from the app grid or the tray.
  useEffect(
    () =>
      onAppOpen((requested) => {
        const now = latest.current;
        const next = openingScreen(requested, now.screen, now.live.chatKey !== null);
        selectionGen.current++;
        if (now.adding) setShot(now.adding.before);
        else if (!now.live.chatKey) setShot(null);
        setAdding(null);
        returnTo.current = null;
        setScreen(next);
        setMode("app");
      }),
    [],
  );

  // Closing the window closes the open chat too.
  useEffect(
    () =>
      onWindowClosed(() => {
        selectionGen.current++;
        returnTo.current = null;
        latest.current.live.end();
        setShot(null);
        setAdding(null);
        setScreen((s) => (s.name === "live" ? { name: "home" } : s));
        setMode("hidden");
      }),
    [],
  );

  // The first time, open on whatever still needs setting up.
  useEffect(() => {
    if (!isTauri) return;
    void Promise.all([capturePermission(), shortcutState()])
      .then(([permission, shortcut]) => {
        const tab =
          permission.state !== "granted"
            ? "capture"
            : shortcut.supported && !shortcut.binding
              ? "shortcut"
              : null;
        if (tab) setScreen((s) => (s.name === "home" ? { name: "settings", tab } : s));
      })
      .catch(() => {});
  }, []);

  const startSelecting = () => {
    selectionGen.current++;
    setSelectError(null);
    setShot((s) => s && { ...s, selection: null, pixelRect: null, crop: null });
  };

  /**
   * Snaps an area dragged over (a picture only), a thing picked by clicking
   * it, with its text, or a selection resized with its handles, with the text
   * inside it.
   */
  const select = async (rect: Rect, pixels: PixelRect, picked?: Target | "area") => {
    const now = latest.current;
    if (!now.shot) return;
    const gen = selectionGen.current;
    setShot((s) => s && { ...s, selection: rect, pixelRect: pixels, crop: null });
    try {
      const [image, element] = await Promise.all([
        cropCapture(now.shot.capture, pixels),
        picked === "area"
          ? areaText(now.shot.capture.id, rect, { x: rect.w / pixels.width, y: rect.h / pixels.height })
          : picked
            ? pickedText(picked.hit, picked.level)
            : undefined,
      ]);
      const crop = element ? { ...image, element } : image;
      if (gen !== selectionGen.current) return;
      // The first snap starts a chat in a folder of its own; later ones join it.
      await now.live.begin();
      if (gen !== selectionGen.current) return;
      const snapId = now.live.addSnap(crop, latest.current.shot?.snapId ?? null);
      setShot((s) => s && { ...s, crop, snapId });
      const from = latest.current.adding?.from;
      setAdding(null);
      // A snap taken from the app goes back there.
      if (from === "app") toApp({ name: "live" });
    } catch (err) {
      if (gen === selectionGen.current) setSelectError(`Couldn't save the selection. ${String(err)}`);
    }
  };

  /** Leaves adding a snap and goes back to the chat as it was. */
  const goBack = useCallback(() => {
    const now = latest.current.adding;
    if (!now) return;
    selectionGen.current++;
    setShot(now.before);
    setAdding(null);
    if (now.from === "app") toApp({ name: "live" });
  }, [toApp]);

  /** Closes the capture and its chat, and goes back to where it started. */
  const closeCapture = useCallback(() => {
    selectionGen.current++;
    const back = returnTo.current;
    latest.current.live.end();
    setShot(null);
    setAdding(null);
    setSelectError(null);
    if (back) return toApp(back);
    returnTo.current = null;
    setMode("hidden");
    void hideWindow();
  }, [toApp]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // In the app the chat stays open while you work elsewhere; Esc closes
      // a capture or a bubble.
      if (e.key !== "Escape") return;
      if (latest.current.mode === "bubble") return closeCapture();
      if (latest.current.mode !== "capture") return;
      if (latest.current.adding) goBack();
      else closeCapture();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goBack, closeCapture]);

  const startWatching = async () => {
    const s = latest.current.shot;
    if (!s?.pixelRect || !s.crop) return;
    const started = await live.startWatching(s.capture, s.pixelRect, s.crop, s.snapId);
    // Watching, the chat moves into the window so the screen can be used.
    if (started && latest.current.mode === "capture") toApp({ name: "live" });
  };

  const newCapture = () => {
    intent.current = "new";
    void startCapture();
  };

  /** Makes a saved chat the open one; its agent picks it up. */
  const pickUp = (saved: SavedChat, dir: string, message?: string) => {
    selectionGen.current++;
    // The open chat's region, if any, belongs to that chat.
    setShot(null);
    live.resume(saved, dir, message);
    setScreen({ name: "live" });
  };

  const savedChat = (chat: ChatSummary) => (
    <ChatView
      key={chat.id}
      chat={chat}
      agents={settings.agents}
      onContinue={(saved, message) => pickUp(saved, chat.dir, message)}
      onSnap={(saved) => {
        pickUp(saved, chat.dir);
        intent.current = "add";
        void startCapture();
      }}
      onSwitchAgent={(saved, agentId) => {
        selectionGen.current++;
        setShot(null);
        void live.startFrom(saved, chat.dir, agentId).then(() => setScreen({ name: "live" }));
      }}
      onOpenSettings={() => setScreen({ name: "settings" })}
    />
  );

  const bubble: BubbleProps = {
    agents: settings.agents,
    agentId: live.agent.id,
    items: live.items,
    status: live.status,
    watch: live.watch,
    // Watching needs a region selected in this session: a thing picked on the
    // live screen, or an area of a frozen capture.
    onWatch:
      mode === "bubble" && lastPick.current
        ? () => {
            const pick = lastPick.current;
            if (pick) void live.startWatchingPick(pick.crop, pick.snapId);
          }
        : shot?.pixelRect
          ? () => void startWatching()
          : undefined,
    onStopWatching: () => void live.stopWatching(),
    onSwitchAgent: live.switchAgent,
    onOpenSettings: () => toApp({ name: "settings" }),
    onSend: live.send,
    onStop: live.stop,
    onAnswer: live.answer,
    onClose: closeCapture,
    snaps: live.snaps.map((s) => ({
      id: s.id,
      src: cropDataUrl(s.crop),
      text: s.crop.element && {
        label: `${s.crop.element.app} · ${s.crop.element.label}`,
        text: s.crop.element.text,
      },
    })),
    onSnap: () => {
      intent.current = "add";
      void startCapture();
    },
    onRemoveSnap: live.removeSnap,
    onDropSnapText: live.dropSnapText,
  };

  if (mode === "bubble") {
    return (
      <FloatingChat
        key={picks}
        bubble={{ ...bubble, onOpenInWindow: () => toApp({ name: "live" }) }}
        onFallback={() => toApp({ name: "live" })}
      />
    );
  }

  if (mode === "capture" && shot) {
    return (
      <CaptureView
        shot={shot}
        adding={adding !== null}
        error={selectError}
        onSelectStart={startSelecting}
        onSelect={(rect, pixels, picked) => void select(rect, pixels, picked)}
        onLoaded={() => void revealCapture()}
        bubble={{ ...bubble, onOpenInWindow: () => toApp({ name: "live" }) }}
      />
    );
  }

  const title = chatTitle(live.items);
  return (
    <AppShell
      screen={screen}
      onScreen={setScreen}
      chats={chats}
      open={
        live.chatKey && {
          id: live.chatKey.id,
          title: title === "Untitled chat" ? "New chat" : title,
          agent: live.agent,
        }
      }
      openChat={
        <ChatBubble
          layout="window"
          title={title === "Untitled chat" ? "New chat" : title}
          subtitle={live.startedAt ? startedLabel(live.startedAt) : undefined}
          {...bubble}
        />
      }
      savedChat={savedChat}
      onNewCapture={newCapture}
      captureError={captureError}
    />
  );
}

/** In a browser preview, `#settings` opens on Settings. */
function initialScreen(): Screen {
  return !isTauri && window.location.hash === "#settings" ? { name: "settings" } : { name: "home" };
}
