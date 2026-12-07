import { PRESET_AGENTS } from "./presets";
import type { AgentConfig } from "./types";

/** ACP's error code for "sign in first". */
const AUTH_REQUIRED = -32000;

/** The agent needs signing in first. The message says how. */
export class NotSignedIn extends Error {
  override name = "NotSignedIn";
}

/**
 * If `err` is the agent saying it needs signing in, a message that says how;
 * otherwise null.
 */
export function signInMessage(agent: AgentConfig, err: unknown): string | null {
  const code = typeof err === "object" && err !== null && "code" in err ? err.code : undefined;
  if (code !== AUTH_REQUIRED) return null;
  const how = agent.signIn ?? PRESET_AGENTS.find((p) => p.id === agent.id)?.signIn;
  return how
    ? `${agent.name} isn't signed in. Run \`${how}\` in a terminal, then try again.`
    : `${agent.name} isn't signed in. Sign in with its own app or command line, then try again.`;
}
