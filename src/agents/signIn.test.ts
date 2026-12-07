import { describe, expect, it } from "vitest";
import { PRESET_AGENTS } from "./presets";
import { signInMessage } from "./signIn";

const grok = PRESET_AGENTS.find((a) => a.id === "grok")!;
const authRequired = { code: -32000, message: "Authentication required" };

describe("signInMessage", () => {
  it("says which command signs in to a preset agent", () => {
    expect(signInMessage(grok, authRequired)).toBe(
      "Grok isn't signed in. Run `grok login` in a terminal, then try again.",
    );
  });

  it("finds the command for a preset saved before it had one", () => {
    expect(signInMessage({ ...grok, signIn: undefined }, authRequired)).toContain("grok login");
  });

  it("gives general advice for agents without a known command", () => {
    const mine = { id: "mine", name: "Mine", command: "my-acp", args: [] };
    expect(signInMessage(mine, authRequired)).toBe(
      "Mine isn't signed in. Sign in with its own app or command line, then try again.",
    );
  });

  it("leaves other errors alone", () => {
    expect(signInMessage(grok, new Error("boom"))).toBeNull();
    expect(signInMessage(grok, { code: -32603, message: "Internal error" })).toBeNull();
  });
});
