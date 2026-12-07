import { invoke } from "@tauri-apps/api/core";
import { readAgentOptions } from "../agents/acpDriver";
import { mockOptions } from "../agents/mockAgent";
import type { AgentOption } from "../agents/options";
import type { AgentConfig } from "../agents/types";
import { isTauri } from "../lib/platform";

let queue: Promise<unknown> = Promise.resolve();

/**
 * Reads the options an agent offers by starting it briefly. Agents are read
 * one at a time, so opening settings doesn't start them all at once.
 */
export function readOptions(agent: AgentConfig): Promise<AgentOption[]> {
  const run = async () => {
    if (!isTauri) return mockOptions(agent);
    return readAgentOptions(agent, await invoke<string>("options_workdir"));
  };
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}
