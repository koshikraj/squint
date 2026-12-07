import { describe, expect, it } from "vitest";
import type * as acp from "@agentclientprotocol/sdk";
import {
  applySavedOptions,
  isChanged,
  optionSummary,
  shownName,
  shownValue,
  toAgentOptions,
  type AgentOption,
} from "./options";

const fromAgent: acp.SessionConfigOption[] = [
  {
    type: "select",
    id: "model",
    name: "Model",
    category: "model",
    currentValue: "opus",
    options: [
      { value: "opus", name: "Opus" },
      { value: "sonnet", name: "Sonnet", description: "Faster" },
    ],
  },
  {
    type: "select",
    id: "effort",
    name: "Effort",
    category: "thought_level",
    currentValue: "high",
    options: [
      { group: "normal", name: "Normal", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
    ],
  },
  { type: "boolean", id: "fast", name: "Fast mode", currentValue: false },
];

const select = (id: string, current: string, values: string[]): AgentOption => ({
  id,
  name: id,
  type: "select",
  current,
  choices: values.map((value) => ({ value, name: value })),
});

describe("toAgentOptions", () => {
  it("keeps pick-one and yes/no options with the agent's own values", () => {
    const options = toAgentOptions(fromAgent);
    expect(options.map((o) => [o.id, o.type, o.current])).toEqual([
      ["model", "select", "opus"],
      ["effort", "select", "high"],
      ["fast", "boolean", false],
    ]);
  });

  it("flattens grouped values and remembers their group", () => {
    const effort = toAgentOptions(fromAgent)[1];
    expect(effort.type === "select" && effort.choices).toEqual([
      { value: "low", name: "Low", description: undefined, group: "Normal" },
      { value: "high", name: "High", description: undefined, group: "Normal" },
    ]);
  });

  it("handles an agent that offers nothing", () => {
    expect(toAgentOptions(undefined)).toEqual([]);
  });
});

describe("shownValue", () => {
  const model = select("model", "opus", ["opus", "sonnet"]);

  it("shows the saved value", () => {
    expect(shownValue(model, { model: "sonnet" })).toBe("sonnet");
  });

  it("falls back to the agent's own value when the saved one is gone", () => {
    expect(shownValue(model, { model: "retired" })).toBe("opus");
    expect(shownValue(model, undefined)).toBe("opus");
  });
});

describe("shownName and isChanged", () => {
  const [model, , fast] = toAgentOptions(fromAgent);

  it("names the value the way the agent does", () => {
    expect(shownName(model, { model: "sonnet" })).toBe("Sonnet");
    expect(shownName(fast, undefined)).toBe("Off");
  });

  it("tells a saved change from the agent's default", () => {
    expect(isChanged(model, { model: "sonnet" })).toBe(true);
    expect(isChanged(model, { model: "opus" })).toBe(false);
    expect(isChanged(model, { model: "retired" })).toBe(false);
  });
});

describe("optionSummary", () => {
  it("shows the model and effort, then the switches that are on", () => {
    const options = toAgentOptions(fromAgent);
    expect(optionSummary(options, undefined)).toBe("Opus · High");
    expect(optionSummary(options, { model: "sonnet", fast: true })).toBe("Sonnet · High · Fast mode");
  });

  it("falls back to the first two pick-one options when the agent doesn't say which is the model", () => {
    const options = [select("a", "1", ["1"]), select("b", "2", ["2"]), select("c", "3", ["3"])];
    expect(optionSummary(options, undefined)).toBe("1 · 2");
  });

  it("is empty for an agent with no options", () => {
    expect(optionSummary([], undefined)).toBe("");
  });
});

describe("applySavedOptions", () => {
  it("sets changed values in the agent's order, using the options each change returns", async () => {
    const initial = [select("model", "opus", ["opus", "sonnet"]), select("effort", "high", ["low", "high"])];
    const calls: string[] = [];
    const notes = await applySavedOptions({ effort: "max", model: "sonnet" }, initial, async (o, v) => {
      calls.push(`${o.id}=${String(v)}`);
      // Picking the faster model unlocks a higher effort.
      return [select("model", "sonnet", ["opus", "sonnet"]), select("effort", "high", ["low", "high", "max"])];
    });
    expect(calls).toEqual(["model=sonnet", "effort=max"]);
    expect(notes).toEqual([]);
  });

  it("skips values the agent already uses and notes ones it no longer offers", async () => {
    const initial = [select("model", "opus", ["opus"]), select("effort", "high", ["low", "high"])];
    const calls: string[] = [];
    const notes = await applySavedOptions({ model: "opus", effort: "ultra", gone: "x" }, initial, async (o, v) => {
      calls.push(`${o.id}=${String(v)}`);
      return initial;
    });
    expect(calls).toEqual([]);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('effort "ultra"');
  });

  it("notes an option that an earlier change took away", async () => {
    const fast: AgentOption = { id: "fast", name: "Fast mode", type: "boolean", current: false };
    const initial = [select("model", "opus", ["opus", "haiku"]), fast];
    const calls: string[] = [];
    const notes = await applySavedOptions({ model: "haiku", fast: true }, initial, async (o, v) => {
      calls.push(`${o.id}=${String(v)}`);
      return [select("model", "haiku", ["opus", "haiku"])];
    });
    expect(calls).toEqual(["model=haiku"]);
    expect(notes).toEqual([
      "Fast mode isn't available with the other options picked for this agent, so it was skipped.",
    ]);
  });

  it("notes a change the agent refused and carries on", async () => {
    const initial = [select("model", "opus", ["opus", "sonnet"]), select("effort", "high", ["low", "high"])];
    const notes = await applySavedOptions({ model: "sonnet", effort: "low" }, initial, async (o) => {
      if (o.id === "model") throw new Error("not signed in");
      return initial;
    });
    expect(notes).toEqual(["Couldn't set model: not signed in"]);
  });
});
