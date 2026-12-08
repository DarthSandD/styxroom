import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { measureMcpServer, type McpMeasurement } from "./mcp-measure.js";
import { checkSignIn, type SignInProvider } from "./mcp-signin.js";
import { beeMcpStatus } from "./pi-mcp.js";
import { commandFor } from "./windows-command.js";
import {
  type DiscoveredMcpServer,
  discoverClaudeMcpServers,
  discoverCodexMcpServers,
  readAgentSettings,
  type McpServerScope,
  type McpTransport,
} from "./mcp-servers.js";

const usage = `
Usage:
  styx mcp list --provider claude|codex [--cwd PATH] [--agent-settings FILE] [--measure] [--json]
  styx mcp check [--timeout seconds] < server.json
  styx mcp signin --provider claude|codex|opencode|omp|copilot|bee --name NAME
  styx mcp status --provider bee

list: Lists the MCPs this Agent CLI will load on this computer, and whether they are enabled per the Agent settings file.
--measure connects to each MCP in turn and reads its tool list, estimating the tokens it takes at the start of each session (Claude Code only).

check: Reads one MCP config from standard input ({"transport":"stdio|http|sse","config":{command,args,env,url,headers}}),
connects and reads its tool list once, outputs one JSON line: {"measurement":{ok,tools,tokens} | {ok:false,error,problem}}.
Config comes from standard input, so secrets never appear on the command line or in the process list. stdio really runs the command (it may download on first run).

signin: For remote MCPs that need browser sign-in, asks whether this CLI is signed in (Claude Code, Codex, opencode can answer;
the built-in Bee reads mcp-auth.json in its data directory; omp and Copilot can only be checked in their own UI, returns unknown). Outputs one JSON line: {"signIn":{state,reason?}},
state is ok / needed / failed / unknown. Read-only status, does not open a browser or sign in.

status: Whether each service in the built-in Bee's mcp.json is reachable, using the same code Bee uses to connect to MCPs each round (stdio really starts it once).
Outputs one JSON line: {"status":{servers:[{name,state,tools,error?}],errors:[...]}}, or {"error":"reason"} when it cannot check.
`;

const SIGN_IN_PROVIDERS: SignInProvider[] = [
  "claude",
  "codex",
  "opencode",
  "omp",
  "copilot",
  "openclaw",
  "bee",
];

/** check 默认等多久：第一次运行 npx / uvx 要先下载包，比列表里的测量宽一些 */
const CHECK_TIMEOUT_SECONDS = 60;

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

/** 解析 check 的输入；不合格时返回 undefined */
export function parseCheckInput(text: string): DiscoveredMcpServer | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object") return undefined;
  const { transport, config } = parsed as { transport?: unknown; config?: unknown };
  if (transport !== "stdio" && transport !== "http" && transport !== "sse") return undefined;
  if (!config || typeof config !== "object" || Array.isArray(config)) return undefined;
  return {
    name: "check",
    scope: "user",
    transport,
    config: config as Record<string, unknown>,
  };
}

async function checkCommand(timeoutSeconds: number): Promise<void> {
  const server = parseCheckInput(await readStdin());
  if (!server) throw new Error("mcp check 需要从标准输入读一个 {transport, config} JSON。");
  const measurement = await measureMcpServer(server, timeoutSeconds * 1000);
  process.stdout.write(`${JSON.stringify({ measurement })}\n`);
}

export type McpListEntry = {
  name: string;
  scope: McpServerScope | "plugin";
  transport: McpTransport;
  enabled: boolean;
  /** false：由插件提供或已在 CLI 自己的配置里关闭，不能在 Styx 里开关 */
  configurable: boolean;
  /** CLI 自己的配置里就是关闭的 */
  disabledByCli?: boolean;
  measurement?: McpMeasurement;
};

type CodexListedServer = { name?: unknown; enabled?: unknown; transport?: { type?: unknown } };

/** Codex 自己列出的全部 MCP（含插件提供的）；读不到时返回 undefined */
function codexListed(command: string): CodexListedServer[] | undefined {
  const list = commandFor(command, ["mcp", "list", "--json"]);
  const result = spawnSync(list.command, list.args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 20_000,
  });
  if (result.status !== 0) return undefined;
  try {
    const parsed = JSON.parse(result.stdout) as unknown;
    return Array.isArray(parsed) ? (parsed as CodexListedServer[]) : undefined;
  } catch {
    return undefined;
  }
}

export async function listMcp(options: {
  provider: "claude" | "codex";
  cwd: string;
  settingsFile?: string | undefined;
  measure?: boolean;
  codexCommand?: string;
}): Promise<McpListEntry[]> {
  const disabled = new Set(readAgentSettings(options.settingsFile).mcpDisabled);
  if (options.provider === "codex") {
    // -c mcp_servers.名称.enabled=false 只对 config.toml 里写的生效；插件提供的改不了
    const configured = new Map(discoverCodexMcpServers().map((server) => [server.name, server]));
    const listed = codexListed(options.codexCommand ?? "codex");
    const entries: McpListEntry[] = (listed ?? [...configured.values()])
      .filter((item) => typeof item.name === "string" && item.name !== "styx")
      .map((item) => {
        const name = item.name as string;
        const disabledByCli = "enabled" in item && item.enabled === false;
        const configurable = configured.has(name) && !disabledByCli;
        const type = "transport" in item ? (item as CodexListedServer).transport?.type : undefined;
        return {
          name,
          scope: configured.has(name) ? "user" : "plugin",
          transport:
            type === "stdio" || type === undefined
              ? (configured.get(name)?.transport ?? "stdio")
              : "http",
          enabled: !disabledByCli && !(configurable && disabled.has(name)),
          configurable,
          ...(disabledByCli ? { disabledByCli } : {}),
        };
      });
    return entries.sort((a, b) => a.name.localeCompare(b.name));
  }
  const servers = discoverClaudeMcpServers({ cwd: options.cwd });
  return Promise.all(
    servers.map(async (server) => ({
      name: server.name,
      scope: server.scope,
      transport: server.transport,
      enabled: !disabled.has(server.name),
      configurable: true,
      ...(options.measure ? { measurement: await measureMcpServer(server) } : {}),
    })),
  );
}

export async function mcpCommand(argv: string[]): Promise<void> {
  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      provider: { type: "string", default: "claude" },
      cwd: { type: "string" },
      "agent-settings": { type: "string" },
      measure: { type: "boolean" },
      codex: { type: "string", default: "codex" },
      json: { type: "boolean" },
      timeout: { type: "string" },
      name: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (!parsed.values.help && parsed.positionals[0] === "check") {
    const seconds = Number(parsed.values.timeout ?? CHECK_TIMEOUT_SECONDS);
    return checkCommand(
      Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 300) : CHECK_TIMEOUT_SECONDS,
    );
  }
  if (!parsed.values.help && parsed.positionals[0] === "status") {
    if (parsed.values.provider !== "bee") throw new Error("mcp status 目前只支持 --provider bee。");
    try {
      process.stdout.write(`${JSON.stringify({ status: await beeMcpStatus() })}\n`);
    } catch (error) {
      process.stdout.write(
        `${JSON.stringify({ error: error instanceof Error ? error.message : String(error) })}\n`,
      );
    }
    return;
  }
  if (!parsed.values.help && parsed.positionals[0] === "signin") {
    const provider = parsed.values.provider as SignInProvider;
    const name = parsed.values.name?.trim();
    if (!SIGN_IN_PROVIDERS.includes(provider) || !name) {
      throw new Error("mcp signin 需要 --provider 和 --name。");
    }
    const signIn = await checkSignIn(provider, name);
    process.stdout.write(`${JSON.stringify({ signIn })}\n`);
    return;
  }
  if (parsed.values.help || parsed.positionals[0] !== "list") {
    console.log(usage);
    return;
  }
  const provider = parsed.values.provider;
  if (provider !== "claude" && provider !== "codex") {
    throw new Error(`mcp list 目前支持 claude 与 codex，收到 “${provider}”。`);
  }
  const entries = await listMcp({
    provider,
    cwd: path.resolve(parsed.values.cwd ?? homedir()),
    settingsFile: parsed.values["agent-settings"],
    measure: parsed.values.measure ?? false,
    codexCommand: parsed.values.codex,
  });
  if (parsed.values.json) {
    process.stdout.write(`${JSON.stringify({ provider, servers: entries })}\n`);
    return;
  }
  if (entries.length === 0) console.log("没有找到本机 MCP 配置。");
  for (const entry of entries) {
    const size = entry.measurement
      ? entry.measurement.ok
        ? `  ${entry.measurement.tools} 个工具，约 ${entry.measurement.tokens} token`
        : `  无法读取：${entry.measurement.error}`
      : "";
    console.log(
      `${entry.enabled ? "[开]" : "[关]"} ${entry.name}（${entry.scope} · ${entry.transport}）${entry.configurable ? "" : "  不能在 Styx 里开关"}${size}`,
    );
  }
}
