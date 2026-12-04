import { describe, expect, it } from "vitest";
import { formatCommandLine, parseCommandLine } from "./commandLine";

describe("parseCommandLine", () => {
  it("splits on whitespace", () => {
    expect(parseCommandLine("npx -y  @agentclientprotocol/claude-agent-acp")).toEqual([
      "npx",
      "-y",
      "@agentclientprotocol/claude-agent-acp",
    ]);
  });

  it("keeps quoted words together", () => {
    expect(parseCommandLine(`node "/opt/my agent/index.js" --name 'a b'`)).toEqual([
      "node",
      "/opt/my agent/index.js",
      "--name",
      "a b",
    ]);
  });

  it("handles escapes and empty quotes", () => {
    expect(parseCommandLine(`run a\\ b ""`)).toEqual(["run", "a b", ""]);
  });
});

describe("formatCommandLine", () => {
  it("round-trips through the parser", () => {
    const words = ["node", "/opt/my agent/index.js", 'say "hi"', ""];
    const line = formatCommandLine(words[0], words.slice(1));
    expect(parseCommandLine(line)).toEqual(words);
  });
});
