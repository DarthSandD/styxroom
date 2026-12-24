import { describe, expect, it, vi } from "vitest";
import { createHermesResponder } from "./hermes-client.js";
import { fakeTransport, promptWith, reply, testHive } from "./test-acp-agent.js";
import { acpHiveMcpServer } from "./styx-mcp-config.js";

const base = { command: "hermes", cwd: "/repo", styx: testHive };
const modes = {
  currentModeId: "accept_edits",
  availableModes: [{ id: "default" }, { id: "dont_ask" }],
};
describe("Hermes ACP", () => {
  it("refuses unsupported read-only access, including implicit defaults", () => {
    expect(() => createHermesResponder(base)).toThrow(/只读/);
  });
  it.each(["workspace", "full"] as const)(
    "does not answer a Hermes clarification by picking the first choice in %s mode",
    async (access) => {
      const { agents, createTransport } = fakeTransport({
        initialize: reply({ protocolVersion: 1 }),
        "session/new": reply({ sessionId: "a", modes }),
        "session/set_mode": reply({}),
        "session/prompt": promptWith([
          {
            id: "question",
            method: "session/request_permission",
            params: {
              sessionId: "a",
              toolCall: { toolCallId: "clarify-1", kind: "other", title: "Which one?" },
              options: [
                { optionId: "choice-0", kind: "allow_once" },
                { optionId: "choice-1", kind: "allow_once" },
                { optionId: "skip", kind: "reject_once" },
              ],
            },
          },
        ]),
      });
      const requestApproval = vi.fn(async () => true);
      const responder = createHermesResponder({ ...base, access }, { createTransport });
      await responder.reply({ instructions: "rules", prompt: "hi", requestApproval });
      expect(requestApproval).not.toHaveBeenCalled();
      expect(agents[0]!.responseTo("question")?.result.outcome).toEqual({ outcome: "cancelled" });
    },
  );
  it.each(["workspace", "full"] as const)(
    "sets the %s edit policy and routes dangerous commands",
    async (access) => {
      const { agents, createTransport } = fakeTransport({
        initialize: reply({ protocolVersion: 1 }),
        "session/new": reply({
          sessionId: "a",
          modes,
          configOptions: [
            {
              id: "reasoning_effort",
              category: "thought_level",
              currentValue: "default",
              options: [{ value: "default" }, { value: "high" }],
            },
          ],
        }),
        "session/set_mode": reply({}),
        "session/set_config_option": reply({}),
        "session/prompt": promptWith(
          [
            {
              id: "danger",
              method: "session/request_permission",
              params: {
                sessionId: "a",
                toolCall: { toolCallId: "cmd", kind: "execute", title: "command" },
                options: [
                  { optionId: "allow_once", kind: "allow_once" },
                  { optionId: "deny", kind: "reject_once" },
                ],
              },
            },
          ],
          "hello",
        ),
      });
      const responder = createHermesResponder({ ...base, access }, { createTransport });
      const requestApproval = vi.fn(async () => false);
      expect(
        await responder.reply({
          instructions: "rules",
          prompt: "hi",
          effort: "high",
          requestApproval,
        }),
      ).toMatchObject({ threadId: "a", text: "hello" });
      const proc = agents[0]!;
      expect([proc.command, proc.args]).toEqual(["hermes", ["acp"]]);
      expect(proc.request("session/new")?.params.mcpServers).toEqual([acpHiveMcpServer(testHive)]);
      expect(proc.request("session/set_mode")?.params.modeId).toBe(
        access === "workspace" ? "default" : "dont_ask",
      );
      expect(proc.request("session/set_config_option")?.params).toEqual({
        sessionId: "a",
        configId: "reasoning_effort",
        value: "high",
      });
      expect(requestApproval).toHaveBeenCalledTimes(access === "workspace" ? 1 : 0);
      expect(proc.responseTo("danger")?.result.outcome.optionId).toBe(
        access === "workspace" ? "deny" : "allow_once",
      );
    },
  );
});
