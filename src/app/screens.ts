import type { ChatSummary } from "../chats/saved";
import type { SettingsTab } from "../settings/Settings";

/** What the app window shows next to the sidebar. */
export type Screen =
  | { name: "home" }
  /** The open chat, whose agent is running. */
  | { name: "live" }
  /** A saved chat, read-only for now. */
  | { name: "saved"; chat: ChatSummary }
  | { name: "settings"; tab?: SettingsTab };
