import type { PermissionChoice, ToolStatus } from "../chat/types";
import type { Opened } from "./openSession";
import type { SavedOptions } from "./options";

/** An agent the person has set up, started with `command args…`. */
export type AgentConfig = {
  id: string;
  name: string;
  command: string;
  args: string[];
  /** Model, effort and other options picked in settings, set on every new session. */
  options?: SavedOptions;
  /** The command that signs in to the agent, shown when it says it needs signing in. */
  signIn?: string;
};

/** Something the agent reported while working on a prompt. */
export type AgentUpdate =
  | { type: "text"; text: string }
  | {
      type: "tool";
      id: string;
      title?: string;
      status?: ToolStatus;
      toolKind?: string;
    };

export type PermissionRequest = {
  title: string;
  choices: PermissionChoice[];
};

export type AgentHandlers = {
  onUpdate: (update: AgentUpdate) => void;
  /** Resolves with the picked option id, or null if the request was cancelled. */
  onPermission: (request: PermissionRequest) => Promise<string | null>;
  /** The agent process went away. */
  onExit: (message: string) => void;
};

export type PromptPart =
  | { type: "text"; text: string }
  | { type: "image"; base64: string; mimeType: string }
  | { type: "file"; path: string; name: string; mimeType: string };

export type StopReason = "end_turn" | "cancelled" | "max_tokens" | "refusal" | string;

export interface AgentSession {
  /** The agent's own id for the session, used to pick the chat up again later. */
  readonly id: string;
  /** Whether the agent picked up the session asked for, or started a new one. */
  readonly opened: Opened;
  /** Whether the agent accepts images directly in prompts. */
  readonly supportsImages: boolean;
  /** Things to tell the person about starting the session, such as a saved option that no longer applies. */
  readonly notes: string[];
  prompt(parts: PromptPart[]): Promise<StopReason>;
  cancel(): Promise<void>;
  close(): void;
}

/**
 * Starts an agent and opens a session in `cwd`: the session `resumeId` if the
 * agent can pick it up, otherwise a new one.
 */
export type AgentDriver = (
  agent: AgentConfig,
  cwd: string,
  handlers: AgentHandlers,
  resumeId?: string | null,
) => Promise<AgentSession>;
