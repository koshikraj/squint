import type { AgentDriver, AgentSession, StopReason } from "./types";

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
export const mockDriver: AgentDriver = async (_agent, _cwd, handlers) => {
  await sleep(700);
  if (failuresLeft > 0) {
    failuresLeft--;
    throw new Error("The pretend agent failed on purpose (preview of the error state).");
  }
  let cancelled = false;

  const session: AgentSession = {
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
