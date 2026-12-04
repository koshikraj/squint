import { Channel, invoke } from "@tauri-apps/api/core";

/** Messages the Rust side sends about a running agent process. */
type ProcessEvent =
  | { event: "stdout"; data: { line: string } }
  | { event: "stderr"; data: { line: string } }
  | { event: "exit"; data: { code: number | null } };

export type AgentProcess = {
  /** Bytes written here go to the process's stdin. */
  input: WritableStream<Uint8Array>;
  /** The process's stdout, one JSON message per line. */
  output: ReadableStream<Uint8Array>;
  /** The last lines the process wrote to stderr, for error messages. */
  stderrTail: () => string;
  /** Resolves with the exit code when the process ends. */
  exited: Promise<number | null>;
  kill: () => Promise<void>;
};

/**
 * Starts an agent through the Rust process bridge and exposes its stdio as
 * web streams, which is what the ACP SDK's `ndJsonStream` expects.
 */
export async function spawnAgentProcess(
  command: string,
  args: string[],
  cwd: string,
): Promise<AgentProcess> {
  const id = crypto.randomUUID();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const stderr: string[] = [];

  let out!: ReadableStreamDefaultController<Uint8Array>;
  const output = new ReadableStream<Uint8Array>({
    start(controller) {
      out = controller;
    },
  });

  let resolveExit!: (code: number | null) => void;
  const exited = new Promise<number | null>((r) => (resolveExit = r));

  const channel = new Channel<ProcessEvent>();
  channel.onmessage = (msg) => {
    switch (msg.event) {
      case "stdout":
        out.enqueue(encoder.encode(`${msg.data.line}\n`));
        break;
      case "stderr":
        stderr.push(msg.data.line);
        if (stderr.length > 40) stderr.shift();
        break;
      case "exit":
        try {
          out.close();
        } catch {
          // Already closed.
        }
        resolveExit(msg.data.code);
        break;
    }
  };

  await invoke("agent_spawn", { id, command, args, cwd, onEvent: channel });

  const input = new WritableStream<Uint8Array>({
    async write(chunk) {
      await invoke("agent_write", { id, data: decoder.decode(chunk, { stream: true }) });
    },
  });

  return {
    input,
    output,
    stderrTail: () => stderr.slice(-6).join("\n"),
    exited,
    kill: () => invoke("agent_kill", { id }),
  };
}
