import type { AgentOption } from "./options";
import { NotSignedIn } from "./signIn";
import type { AgentConfig, AgentDriver, AgentSession, StopReason } from "./types";

const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

const ANSWER = `This is a failing test in **checkout.ts**. \`applyCoupon\` subtracts \`total * coupon.percent\`, but \`percent\` is stored as \`10\`, not \`0.1\`, so a 10% coupon takes off ten times the total.

Fix it by dividing by 100:

\`\`\`ts
return total - total * (coupon.percent / 100);
\`\`\`

With that change the test gets **90** as expected.`;

// Add `?fail-start` to the preview URL to see the error state: the first start fails.
let failuresLeft = new URLSearchParams(window.location.search).has("fail-start") ? 1 : 0;

/**
 * A pretend agent for previewing the UI in a browser. It reads the selection,
 * asks permission to run a command when the prompt mentions running or fixing,
 * then streams a canned answer.
 */
export const mockDriver: AgentDriver = async (_agent, _cwd, handlers, resumeId) => {
  await sleep(700);
  if (failuresLeft > 0) {
    failuresLeft--;
    throw new Error("The pretend agent failed on purpose (preview of the error state).");
  }
  let cancelled = false;

  const session: AgentSession = {
    // The pretend agent remembers every chat it had.
    id: resumeId ?? `preview-${Date.now()}`,
    opened: resumeId ? "resumed" : "new",
    supportsImages: true,
    notes: [],
    async prompt(parts): Promise<StopReason> {
      cancelled = false;
      const text = parts.map((p) => (p.type === "text" ? p.text : "")).join(" ");

      handlers.onUpdate({
        type: "tool",
        id: "look",
        title: "Looking at the selection",
        status: "in_progress",
        toolKind: "read",
      });
      await sleep(900);
      handlers.onUpdate({ type: "tool", id: "look", status: "completed" });

      if (/run|fix|test/i.test(text)) {
        const choice = await handlers.onPermission({
          title: "Run npm test",
          choices: [
            { optionId: "once", name: "Allow once", kind: "allow_once" },
            { optionId: "always", name: "Always allow", kind: "allow_always" },
            { optionId: "deny", name: "Deny", kind: "reject_once" },
          ],
        });
        if (cancelled || choice === null) return "cancelled";
        if (choice !== "deny") {
          handlers.onUpdate({
            type: "tool",
            id: "test",
            title: "Running npm test",
            status: "in_progress",
            toolKind: "execute",
          });
          await sleep(1200);
          handlers.onUpdate({ type: "tool", id: "test", status: "completed" });
        }
      }

      for (const word of ANSWER.split(/(?<=\s)/)) {
        if (cancelled) return "cancelled";
        handlers.onUpdate({ type: "text", text: word });
        await sleep(28);
      }
      return "end_turn";
    },
    async cancel() {
      cancelled = true;
    },
    close() {
      cancelled = true;
    },
  };
  return session;
};

const pick = (id: string, name: string, current: string, values: string[], category?: string): AgentOption => ({
  id,
  name,
  category,
  type: "select",
  current,
  choices: values.map((value) => ({ value, name: value })),
});

/** Pretend options for the browser preview, shaped like what the real adapters offer. */
export async function mockOptions(agent: AgentConfig): Promise<AgentOption[]> {
  await sleep(900);
  if (agent.id === "claude-code") {
    return [
      pick("model", "Model", "opus", ["default", "opus", "sonnet", "haiku"], "model"),
      pick("effort", "Effort", "high", ["default", "low", "medium", "high", "xhigh", "max"], "thought_level"),
      { id: "fast", name: "Fast mode", category: "speed", type: "boolean", current: false },
      pick("mode", "Mode", "default", ["default", "acceptEdits", "plan", "auto", "bypassPermissions"], "mode"),
    ];
  }
  if (agent.id === "codex") {
    return [
      pick("model", "Model", "gpt-6-astra", ["gpt-6.2-sol", "gpt-6-astra", "gpt-6-luna"], "model"),
      pick("reasoning_effort", "Reasoning effort", "medium", ["low", "medium", "high", "xhigh"], "thought_level"),
      pick("mode", "Mode", "agent", ["read-only", "workspace-write", "agent", "agent-full-access"], "mode"),
    ];
  }
  if (agent.id === "antigravity") {
    return [
      pick("model", "Model", "gemini-4-neon", ["gemini-4-neon", "gemini-4-carbon", "claude-sonnet-5-5"], "model"),
      pick("thought_level", "Thinking Level", "high", ["low", "medium", "high", "xhigh"], "thought_level"),
      pick("mode", "Mode", "default", ["default", "accept-edits", "auto", "plan"], "mode"),
    ];
  }
  if (agent.id === "grok") {
    // Shows how settings looks for an agent that needs signing in.
    throw new NotSignedIn("Grok isn't signed in. Run `grok login` in a terminal, then try again.");
  }
  return [];
}
