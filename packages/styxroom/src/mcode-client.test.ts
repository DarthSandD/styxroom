import { describe, expect, it } from "vitest";
import { createMcodeResponder } from "./mcode-client.js";
import { fakeTransport, promptWith, reply, testHive } from "./test-acp-agent.js";
import { AgentNonRetryableError } from "./responder.js";
import { acpHiveMcpServer } from "./styx-mcp-config.js";

const input = { instructions: "rules", prompt: "hi" };
const base = { command: "/bin/mcode", cwd: "/repo", styx: testHive, access: "workspace" as const };
const permission = (currentValue: string) => ({
  configOptions: [
    {
      id: "permissionMode",
      currentValue,
      options: ["default", "auto", "bypassPermissions"].map((value) => ({ value })),
    },
  ],
});
const init = reply({
  protocolVersion: 1,
  agentCapabilities: { sessionCapabilities: { resume: {} } },
});
describe("MiniMax Code ACP", () => {
  it.each(["workspace", "full"] as const)(
    "confirms %s permissions on a resumed session before prompting",
    async (access) => {
      const expected = access === "full" ? "bypassPermissions" : "default";
      const { agents, createTransport } = fakeTransport({
        initialize: init,
        "session/resume": reply(permission("auto")),
        "session/set_config_option": reply(permission(expected)),
        "session/prompt": promptWith([]),
      });
      const agent = createMcodeResponder({ ...base, access }, { createTransport });
      expect(await agent.reply({ ...input, threadId: "old" })).toMatchObject({
        text: "ok",
        threadId: "old",
      });
      const proc = agents[0]!;
      expect([proc.command, proc.args]).toEqual(["/bin/mcode", ["acp"]]);
      expect(proc.request("session/resume")?.params).toMatchObject({
        cwd: "/repo",
        mcpServers: [acpHiveMcpServer(testHive)],
      });
      expect(proc.request("session/set_config_option")?.params).toEqual({
        sessionId: "old",
        configId: "permissionMode",
        value: expected,
      });
    },
  );
  it.each([{}, permission("auto")])(
    "stops when the CLI cannot confirm Ask mode",
    async (result) => {
      const { agents, createTransport } = fakeTransport({
        initialize: init,
        "session/new": reply({ sessionId: "a", ...result }),
        "session/set_config_option": reply(permission("auto")),
        "session/prompt": promptWith([]),
      });
      await expect(createMcodeResponder(base, { createTransport }).reply(input)).rejects.toThrow(
        AgentNonRetryableError,
      );
      expect(agents[0]!.request("session/prompt")).toBeUndefined();
    },
  );
  it("rejects read-only access because Ask allows writes to the workspace", () => {
    expect(() => createMcodeResponder({ ...base, access: "read-only" })).toThrow(/只读/);
  });
  it("denies unscoped edits but permits Styx MCP tools", async () => {
    const { agents, createTransport } = fakeTransport({
      initialize: init,
      "session/new": reply({ sessionId: "a", ...permission("default") }),
      "session/prompt": promptWith(
        ["edit", "mcp__styx__styx_message_send", "mcp__styx__styx_message_send"].map(
          (name, id) => ({
            id: "p" + id,
            method: "session/request_permission",
            params: {
              sessionId: "a",
              toolCall: { toolCallId: name, name, kind: ["edit", "other", "execute"][id] },
              options: [
                { optionId: "yes", kind: "allow_once" },
                { optionId: "no", kind: "reject_once" },
              ],
            },
          }),
        ),
      ),
    });
    await createMcodeResponder(base, { createTransport }).reply(input);
    expect(agents[0]!.responseTo("p0")?.result.outcome.optionId).toBe("no");
    expect(agents[0]!.responseTo("p1")?.result.outcome.optionId).toBe("yes");
    // 命令就算和 Styx 工具同名也不能自动放行。
    expect(agents[0]!.responseTo("p2")?.result.outcome.optionId).toBe("no");
  });
  it("explains how to sign in", async () => {
    const { createTransport } = fakeTransport({
      initialize: init,
      "session/new": (message, agent) =>
        agent.emit({
          id: message.id,
          jsonrpc: "2.0",
          error: { code: -32000, message: "Authentication required" },
        }),
    });
    await expect(createMcodeResponder(base, { createTransport }).reply(input)).rejects.toThrow(
      /mcode login/,
    );
  });
});
