import claudeCode from "./logos/claude-code.svg";
import codex from "./logos/codex.svg";
import geminiCli from "./logos/gemini-cli.svg";
import "./agentLogo.css";

/** Enough of an agent to tell which provider it is. */
export type AgentIdentity = { id: string; name: string; command?: string; args?: string[] };

const LOGOS: { src: string; ids: string[]; pattern: RegExp }[] = [
  { src: claudeCode, ids: ["claude-code"], pattern: /claude/i },
  { src: codex, ids: ["codex"], pattern: /codex/i },
  { src: geminiCli, ids: ["gemini"], pattern: /gemini/i },
];

/** The logo for a preset agent, or for a custom one that starts the same CLI. */
export function logoFor(agent: AgentIdentity): string | null {
  const preset = LOGOS.find((l) => l.ids.includes(agent.id));
  if (preset) return preset.src;
  const commandLine = [agent.command ?? "", ...(agent.args ?? [])].join(" ");
  return LOGOS.find((l) => l.pattern.test(commandLine))?.src ?? null;
}

/** The agent's provider logo, or its first letter in a bubble for agents Squint doesn't know. */
export function AgentLogo({ agent, size = 20 }: { agent: AgentIdentity; size?: number }) {
  const src = logoFor(agent);
  if (src) {
    return <img className="agent-logo" src={src} width={size} height={size} alt="" />;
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
