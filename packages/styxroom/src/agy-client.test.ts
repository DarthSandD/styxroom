import { describe, expect, it, vi } from "vitest";
import {
  agyAccessArgs,
  agySystemPromptMeta,
  createAgyResponder,
  isAgyHiveTool,
} from "./agy-client.js";
import type { StdioTransport } from "./stdio-transport.js";

const styx = {
  serverUrl: "http://localhost:8787",
  roomId: "general",
  username: "agy-agent",
  token: "test-token",
};

describe("agy ACP profile", () => {
  it("only skips permission prompts in full access", () => {
    expect(agyAccessArgs("read-only")).toEqual([]);
    expect(agyAccessArgs("workspace")).toEqual([]);
    expect(agyAccessArgs("full")).toEqual(["--dangerously-skip-permissions"]);
  });

  it("recognises Styx MCP tools by agy's mcp_<server>_<tool> name", () => {
    expect(isAgyHiveTool({ kind: "other", name: "mcp_styx_styx_board_update" })).toBe(true);
    expect(isAgyHiveTool({ kind: "other", name: "mcp_hivex_tool" })).toBe(false);
    expect(isAgyHiveTool({ kind: "other", title: "Run mcp_styx_styx_board_update" })).toBe(false);
  });

  it("appends the Styx rules to agy's own system prompt", () => {
    expect(agySystemPromptMeta("rules")).toEqual({
      antigravity: { systemPrompt: { append: "rules" } },
    });
  });

  it("starts `agy acp` and picks the configured model per session", async () => {
    const createTransport = vi.fn((): StdioTransport => ({
      write: () => undefined,
      onLine: () => undefined,
      onExit: () => undefined,
      kill: () => undefined,
    }));
    const responder = createAgyResponder(
      { command: "agy", cwd: "/workspace", styx, access: "full", model: "gemini-3.1-pro" },
      { createTransport, requestTimeoutMs: 1 },
    );
    await expect(responder.reply({ instructions: "rules", prompt: "hi" })).rejects.toThrow();
    const [command, args, options] = createTransport.mock.calls[0] as unknown as [
      string,
      string[],
      { cwd: string; env?: Record<string, string> },
    ];
    expect(command).toBe("agy");
    expect(args).toEqual(["acp", "--dangerously-skip-permissions"]);
    expect(options.cwd).toBe("/workspace");
    expect(options.env?.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
  });

  it("enables concurrent session/prompt mid-turn steer for agy", async () => {
    type Message = { id?: number; method?: string; params?: any };
    const prompts: Message[] = [];
    const lines: Array<(line: string) => void> = [];
    const emit = (message: unknown) => {
      for (const listener of [...lines]) listener(JSON.stringify(message));
    };
    let promptStarted!: () => void;
    const firstPrompt = new Promise<void>((resolve) => {
      promptStarted = resolve;
    });
    const transport: StdioTransport = {
      write(line: string) {
        const message = JSON.parse(line) as Message;
        if (message.method === "initialize") {
          emit({
            id: message.id,
            result: { protocolVersion: 1, agentCapabilities: { loadSession: true } },
          });
        } else if (message.method === "session/new") {
          emit({ id: message.id, result: { sessionId: "ses-agy-steer" } });
        } else if (message.method === "session/prompt") {
          prompts.push(message);
          if (prompts.length === 1) {
            promptStarted();
          } else if (prompts.length === 2) {
            // agy 1.6.3 行为：收到并发 prompt 后立即返回前一个 prompt
            emit({ id: prompts[0]!.id, result: { stopReason: "end_turn" } });
          }
        }
      },
      onLine(listener) {
        lines.push(listener);
      },
      onExit() {},
      kill() {},
    };
    const responder = createAgyResponder(
      { command: "agy", cwd: "/workspace", styx, log: vi.fn() },
      { createTransport: () => transport, requestTimeoutMs: 1_000 },
    );

    const reply = responder.reply({ instructions: "rules", prompt: "first" });
    await firstPrompt;

    await expect(responder.steer("redirect")).resolves.toBe(true);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]!.params).toEqual({
      sessionId: "ses-agy-steer",
      prompt: [{ type: "text", text: "redirect" }],
    });

    emit({
      method: "session/update",
      params: {
        sessionId: "ses-agy-steer",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "steered" },
        },
      },
    });
    emit({ id: prompts[1]!.id, result: { stopReason: "end_turn" } });
    await expect(reply).resolves.toEqual({ text: "steered", threadId: "ses-agy-steer" });
  });
});
