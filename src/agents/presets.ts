import type { AgentConfig } from "./types";

/**
 * Agents Squint knows how to start. Each runs an Agent Client Protocol (ACP)
 * adapter on top of the agent the person already has installed and signed in to.
 */
export const PRESET_AGENTS: AgentConfig[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    command: "npx",
    args: ["-y", "@agentclientprotocol/claude-agent-acp"],
  },
  {
    id: "codex",
    name: "Codex",
    command: "npx",
    args: ["-y", "@agentclientprotocol/codex-acp"],
  },
  {
    id: "antigravity",
    name: "Antigravity",
    command: "agy",
    args: ["acp"],
  },
  {
    id: "grok",
    name: "Grok",
    command: "grok",
    args: ["agent", "stdio"],
    signIn: "grok login",
  },
];

/**
 * Presets Squint used to ship. Saved settings drop them while they are
 * unchanged, so they don't linger next to their replacements.
 */
export const RETIRED_AGENTS: AgentConfig[] = [
  {
    id: "gemini",
    name: "Gemini CLI",
    command: "gemini",
    args: ["--experimental-acp"],
  },
];

export const DEFAULT_AGENT_ID = "claude-code";
