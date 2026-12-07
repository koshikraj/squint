import type * as acp from "@agentclientprotocol/sdk";

/** One value of a pick-one option, such as a model. */
export type AgentOptionChoice = {
  value: string;
  name: string;
  description?: string;
  /** Heading the agent groups this value under, if any. */
  group?: string;
};

/**
 * A setting the agent offers for its sessions, such as the model or effort,
 * as it was when Squint last asked. `current` is the agent's own default.
 */
export type AgentOption = {
  id: string;
  name: string;
  description?: string;
  /** The agent's hint about what it is: `model`, `thought_level`, `mode`… */
  category?: string;
} & (
  | { type: "select"; current: string; choices: AgentOptionChoice[] }
  | { type: "boolean"; current: boolean }
);

/** The options an agent offered, and when Squint read them. */
export type AgentCatalog = { options: AgentOption[]; readAt: number };

/** Values the person picked for an agent, by option id. */
export type SavedOptions = Record<string, string | boolean>;

/** What the client tells agents it can handle: pick-one options and yes/no ones. */
export const OPTION_CAPABILITIES = { configOptions: { boolean: {} } };

/** Turns the options an agent sends with a session into Squint's shape. */
export function toAgentOptions(options: acp.SessionConfigOption[] | null | undefined): AgentOption[] {
  const out: AgentOption[] = [];
  for (const o of options ?? []) {
    const base = {
      id: o.id,
      name: o.name,
      description: o.description ?? undefined,
      category: o.category ?? undefined,
    };
    if (o.type === "boolean") {
      out.push({ ...base, type: "boolean", current: Boolean(o.currentValue) });
    } else if (o.type === "select") {
      const choices: AgentOptionChoice[] = [];
      for (const entry of o.options) {
        if ("group" in entry) {
          for (const c of entry.options) {
            choices.push({ value: c.value, name: c.name, description: c.description ?? undefined, group: entry.name });
          }
        } else {
          choices.push({ value: entry.value, name: entry.name, description: entry.description ?? undefined });
        }
      }
      out.push({ ...base, type: "select", current: String(o.currentValue), choices });
    }
  }
  return out;
}

/** Whether `value` is something `option` accepts. */
export function accepts(option: AgentOption, value: string | boolean): boolean {
  if (option.type === "boolean") return typeof value === "boolean";
  return typeof value === "string" && option.choices.some((c) => c.value === value);
}

/** The value an option shows: the saved one if it still applies, else the agent's own. */
export function shownValue(option: AgentOption, saved: SavedOptions | undefined): string | boolean {
  const value = saved?.[option.id];
  return value !== undefined && accepts(option, value) ? value : option.current;
}

/** Whether the option shows something other than the agent's own default. */
export function isChanged(option: AgentOption, saved: SavedOptions | undefined): boolean {
  return shownValue(option, saved) !== option.current;
}

/** What the agent calls the value an option shows, such as "Opus 5.5" for `opus`. */
export function shownName(option: AgentOption, saved: SavedOptions | undefined): string {
  const value = shownValue(option, saved);
  if (option.type === "boolean") return value ? "On" : "Off";
  return option.choices.find((c) => c.value === value)?.name ?? String(value);
}

/**
 * A short line for an agent's settings, such as "Opus 5.5 · High · Fast mode":
 * its model and effort (or its first two pick-one options if it doesn't say
 * which those are), then the yes/no options that are on.
 */
export function optionSummary(options: AgentOption[], saved: SavedOptions | undefined): string {
  const selects = options.filter((o) => o.type === "select");
  const known = ["model", "thought_level"]
    .map((category) => selects.find((o) => o.category === category))
    .filter((o) => o !== undefined);
  const parts = (known.length > 0 ? known : selects.slice(0, 2)).map((o) => shownName(o, saved));
  for (const o of options) {
    if (o.type === "boolean" && shownValue(o, saved) === true) parts.push(o.name);
  }
  return parts.join(" · ");
}

/**
 * Sets the saved values on a new session, in the order the agent lists its
 * options (the model before its effort, say). Each change can alter the
 * remaining options, so `set` returns them fresh. Returns a note for each
 * saved value the agent no longer accepts or failed to set.
 */
export async function applySavedOptions(
  saved: SavedOptions | undefined,
  initial: AgentOption[],
  set: (option: AgentOption, value: string | boolean) => Promise<AgentOption[]>,
): Promise<string[]> {
  const notes: string[] = [];
  if (!saved) return notes;
  let live = initial;
  for (const id of initial.map((o) => o.id)) {
    const value = saved[id];
    if (value === undefined) continue;
    const option = live.find((o) => o.id === id);
    if (!option) {
      // An earlier change took it away, as Claude Code does with fast mode on Haiku.
      const name = initial.find((o) => o.id === id)?.name ?? id;
      notes.push(`${name} isn't available with the other options picked for this agent, so it was skipped.`);
      continue;
    }
    if (option.current === value) continue;
    if (!accepts(option, value)) {
      notes.push(`${option.name} "${String(value)}" isn't available any more, so the agent's own setting is used.`);
      continue;
    }
    try {
      live = await set(option, value);
    } catch (err) {
      notes.push(`Couldn't set ${option.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return notes;
}
