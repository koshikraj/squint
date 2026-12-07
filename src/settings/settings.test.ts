import { describe, expect, it } from "vitest";
import { PRESET_AGENTS } from "../agents/presets";
import type { AgentConfig } from "../agents/types";
import { normalize, removeAgent, withCurrentPresets } from "./settings";

const gemini: AgentConfig = {
  id: "gemini",
  name: "Gemini CLI",
  command: "gemini",
  args: ["--experimental-acp"],
};
const claude = PRESET_AGENTS[0];
const mine: AgentConfig = { id: "mine", name: "Mine", command: "my-acp", args: [] };

describe("withCurrentPresets", () => {
  it("drops the old Gemini preset and adds the new presets after the saved agents", () => {
    const ids = withCurrentPresets([claude, gemini, mine]).map((a) => a.id);
    expect(ids).toEqual(["claude-code", "mine", "codex", "antigravity", "grok"]);
  });

  it("keeps a Gemini agent whose command was changed", () => {
    const edited = { ...gemini, args: ["--experimental-acp", "-m", "gemini-pro"] };
    expect(withCurrentPresets([edited]).map((a) => a.id)).toContain("gemini");
  });

  it("keeps saved changes to presets", () => {
    const tuned = { ...claude, options: { model: "haiku" } };
    expect(withCurrentPresets([tuned])[0]).toBe(tuned);
  });
});

describe("normalize", () => {
  it("falls back to the first agent when the default was the old Gemini preset", () => {
    const s = normalize({ agents: [claude, gemini], defaultAgentId: "gemini" });
    expect(s.defaultAgentId).toBe("claude-code");
  });

  it("starts with the presets and no stored options", () => {
    const s = normalize(undefined);
    expect(s.agents.map((a) => a.id)).toEqual(["claude-code", "codex", "antigravity", "grok"]);
    expect(s.catalogs).toEqual({});
  });
});

describe("removeAgent", () => {
  const withMine = normalize({
    agents: [claude, mine],
    defaultAgentId: "mine",
    catalogs: { mine: { options: [], readAt: 1 }, "claude-code": { options: [], readAt: 2 } },
  });

  it("hands the default to the first agent left when the default is removed", () => {
    const s = removeAgent(withMine, "mine");
    expect(s.agents.map((a) => a.id)).not.toContain("mine");
    expect(s.defaultAgentId).toBe("claude-code");
  });

  it("keeps the default when another agent is removed", () => {
    const s = removeAgent({ ...withMine, defaultAgentId: "codex" }, "mine");
    expect(s.defaultAgentId).toBe("codex");
  });

  it("forgets the options read from the removed agent", () => {
    expect(Object.keys(removeAgent(withMine, "mine").catalogs)).toEqual(["claude-code"]);
  });
});
