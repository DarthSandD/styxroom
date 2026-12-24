import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  acpHiveMcpServer,
  claudeHiveMcpConfig,
  codexHiveMcpEnv,
  codexHiveMcpOverrides,
  copilotHiveMcpConfig,
  styxMcpHeaders,
  styxMcpUrl,
  openClawHiveMcpBatch,
  openClawHiveMcpName,
  sweepStaleHiveMcpConfigs,
} from "./styx-mcp-config.js";

const connection = {
  serverUrl: "https://styx.example.com/",
  roomId: "general",
  username: "小明-codex",
  token: "secret-token",
};

describe("Styx MCP provider configuration", () => {
  it("builds the MCP URL and scoped identity headers", () => {
    expect(styxMcpUrl(connection)).toBe("https://styx.example.com/mcp");
    expect(styxMcpHeaders(connection)).toEqual({
      Authorization: "Bearer secret-token",
      "X-Styx-Room": "general",
      "X-Styx-Agent-Name": encodeURIComponent("小明-codex"),
    });
  });

  it("asks the server for the Gemini tool schema only when requested", () => {
    const plain = acpHiveMcpServer(connection);
    expect(plain.headers.map((header) => header.name)).not.toContain("X-Styx-Schema");
    const gemini = acpHiveMcpServer({ ...connection, toolSchema: "gemini" });
    expect(gemini.headers).toContainEqual({ name: "X-Styx-Schema", value: "gemini" });
  });

  it("generates provider-native remote MCP configuration", () => {
    expect(JSON.parse(claudeHiveMcpConfig(connection))).toMatchObject({
      mcpServers: { styx: { type: "http", url: "https://styx.example.com/mcp" } },
    });
    expect(JSON.parse(copilotHiveMcpConfig(connection))).toMatchObject({
      mcpServers: { styx: { tools: ["*"] } },
    });
    expect(JSON.parse(openClawHiveMcpBatch(connection))).toEqual([
      {
        path: `mcp.servers.${openClawHiveMcpName(connection)}`,
        value: {
          url: "https://styx.example.com/mcp",
          transport: "streamable-http",
          headers: styxMcpHeaders(connection),
        },
      },
    ]);
    expect(openClawHiveMcpName(connection)).toMatch(/^styxroom-[a-f0-9]{12}$/);
  });

  it("keeps the codex token out of -c overrides and hands it over by environment", () => {
    const overrides = codexHiveMcpOverrides(connection);
    expect(overrides.join(" ")).not.toContain("secret-token");
    expect(overrides).toEqual([
      'mcp_servers.styx.url="https://styx.example.com/mcp"',
      'mcp_servers.styx.bearer_token_env_var="STYXROOM_MCP_TOKEN"',
      'mcp_servers.styx.http_headers={"X-Styx-Room"="general","X-Styx-Agent-Name"="%E5%B0%8F%E6%98%8E-codex"}',
      // 模型执行的命令里读不到这个变量
      'shell_environment_policy.set.STYXROOM_MCP_TOKEN=""',
    ]);
    expect(codexHiveMcpEnv(connection)).toEqual({ STYXROOM_MCP_TOKEN: "secret-token" });
  });

  it("sweeps only stale temporary MCP configs left behind by killed turns", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "styx-sweep-test-"));
    const now = Date.now();
    const make = (name: string, ageMs: number) => {
      mkdirSync(path.join(dir, name));
      writeFileSync(path.join(dir, name, "mcp.json"), "{}");
      const at = (now - ageMs) / 1000;
      utimesSync(path.join(dir, name), at, at);
    };
    const day = 24 * 60 * 60 * 1000;
    make("styx-claude-mcp-old", 2 * day);
    make("styx-copilot-mcp-old", 2 * day);
    make("styx-openclaw-mcp-old", 2 * day);
    make("styx-claude-mcp-running", 60_000);
    make("other-old", 2 * day);
    sweepStaleHiveMcpConfigs(dir, now);
    expect(existsSync(path.join(dir, "styx-claude-mcp-old"))).toBe(false);
    expect(existsSync(path.join(dir, "styx-copilot-mcp-old"))).toBe(false);
    expect(existsSync(path.join(dir, "styx-openclaw-mcp-old"))).toBe(false);
    expect(existsSync(path.join(dir, "styx-claude-mcp-running"))).toBe(true);
    expect(existsSync(path.join(dir, "other-old"))).toBe(true);
  });
});
