import antigravity from "./logos/antigravity.svg";
import claudeCode from "./logos/claude-code.svg";
import codex from "./logos/codex.svg";
import geminiCli from "./logos/gemini-cli.svg";
import grok from "./logos/grok.svg";
import "./agentLogo.css";

/** Enough of an agent to tell which provider it is. */
export type AgentIdentity = { id: string; name: string; command?: string; args?: string[] };

type Logo = {
  src: string;
  ids: string[];
  pattern: RegExp;
  /** Drawn in black only, so it is inverted on dark backgrounds. */
  mono?: boolean;
};

const LOGOS: Logo[] = [
  { src: claudeCode, ids: ["claude-code"], pattern: /claude/i },
  { src: codex, ids: ["codex"], pattern: /codex/i },
  { src: antigravity, ids: ["antigravity"], pattern: /antigravity|\bagy\b/i },
  { src: grok, ids: ["grok"], pattern: /grok/i, mono: true },
  { src: geminiCli, ids: ["gemini"], pattern: /gemini/i },
];

/** The logo for a preset agent, or for a custom one that starts the same CLI. */
export function logoFor(agent: AgentIdentity): Logo | null {
  const preset = LOGOS.find((l) => l.ids.includes(agent.id));
  if (preset) return preset;
  const commandLine = [agent.command ?? "", ...(agent.args ?? [])].join(" ");
  return LOGOS.find((l) => l.pattern.test(commandLine)) ?? null;
}

/** The agent's provider logo, or its first letter in a bubble for agents Squint doesn't know. */
export function AgentLogo({ agent, size = 20 }: { agent: AgentIdentity; size?: number }) {
  const logo = logoFor(agent);
  if (logo) {
    return (
      <img
        className="agent-logo"
        src={logo.src}
        width={size}
        height={size}
        alt=""
        data-mono={logo.mono ? "" : undefined}
      />
    );
  }
  return (
    <span
      className="agent-logo agent-logo-letter"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.55) }}
      aria-hidden="true"
    >
      {agent.name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}
