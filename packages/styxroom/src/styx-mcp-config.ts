import { createHash } from "node:crypto";
import { readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export type StyxMcpConnection = {
  serverUrl: string;
  roomId: string;
  username: string;
  /** agy / Gemini 只认 OpenAPI 子集。带上后 Server 在 tools/list 里去掉它们会拒收的字段。 */
  toolSchema?: "gemini";
  token: string;
};

export function styxMcpUrl(connection: StyxMcpConnection): string {
  return `${connection.serverUrl.replace(/\/$/, "")}/mcp`;
}

/**
 * HTTP 头的值只能是 Latin-1（Node 的 fetch 遇到「菜包-claude」这种中文名会直接抛错，
 * Claude Code 等 CLI 连 Styx MCP 时也一样），所以房间和名字一律按 URI 编码，Server 再解码。
 * 纯字母数字和 -_. 的名字编码前后一样，老版本 Server 照常认。
 */
export function encodeHiveHeaderValue(value: string): string {
  return encodeURIComponent(value);
}

/** 只标明房间和身份、不含 token 的请求头 */
function styxMcpIdentityHeaders(connection: StyxMcpConnection): Record<string, string> {
  return {
    "X-Styx-Room": encodeHiveHeaderValue(connection.roomId),
    "X-Styx-Agent-Name": encodeHiveHeaderValue(connection.username),
  };
}

export function styxMcpHeaders(connection: StyxMcpConnection): Record<string, string> {
  return {
    Authorization: `Bearer ${connection.token}`,
    ...styxMcpIdentityHeaders(connection),
  };
}

export function claudeHiveMcpConfig(connection: StyxMcpConnection): string {
  return JSON.stringify({
    mcpServers: {
      styx: {
        type: "http",
        url: styxMcpUrl(connection),
        headers: styxMcpHeaders(connection),
      },
    },
  });
}

export function copilotHiveMcpConfig(connection: StyxMcpConnection): string {
  return JSON.stringify({
    mcpServers: {
      styx: {
        type: "http",
        url: styxMcpUrl(connection),
        headers: styxMcpHeaders(connection),
        tools: ["*"],
      },
    },
  });
}

/** ACP `session/new` / `session/load` 里的 mcpServers 条目（HTTP 传输，headers 为名值对数组） */
export type AcpMcpServer = {
  type: "http";
  name: string;
  url: string;
  headers: Array<{ name: string; value: string }>;
};

export function acpHiveMcpServer(connection: StyxMcpConnection): AcpMcpServer {
  return {
    type: "http",
    name: "styx",
    url: styxMcpUrl(connection),
    headers: Object.entries({
      ...styxMcpHeaders(connection),
      ...(connection.toolSchema === "gemini" ? { "X-Styx-Schema": "gemini" } : {}),
    }).map(([name, value]) => ({ name, value })),
  };
}

/** Codex 读取 Styx token 的环境变量名 */
export const CODEX_STYXROOM_TOKEN_ENV = "STYXROOM_MCP_TOKEN";

/**
 * codex 的 `-c` 配置覆盖。token 不放进参数（同机其他用户用 ps 就能看到命令行），
 * 改用 bearer_token_env_var 让 Codex 从环境变量读；启动 Codex 时要带上 {@link codexHiveMcpEnv}。
 * Codex 默认把自己的环境变量原样传给模型执行的命令，所以再用 shell_environment_policy.set 把它清空：
 * 只改这一个键，用户自己配的 set / exclude 不受影响。
 */
export function codexHiveMcpOverrides(connection: StyxMcpConnection): string[] {
  const headerTable = Object.entries(styxMcpIdentityHeaders(connection))
    .map(([name, value]) => `${JSON.stringify(name)}=${JSON.stringify(value)}`)
    .join(",");
  return [
    `mcp_servers.styx.url=${JSON.stringify(styxMcpUrl(connection))}`,
    `mcp_servers.styx.bearer_token_env_var=${JSON.stringify(CODEX_STYXROOM_TOKEN_ENV)}`,
    `mcp_servers.styx.http_headers={${headerTable}}`,
    `shell_environment_policy.set.${CODEX_STYXROOM_TOKEN_ENV}=""`,
  ];
}

export function codexHiveMcpEnv(connection: StyxMcpConnection): Record<string, string> {
  return { [CODEX_STYXROOM_TOKEN_ENV]: connection.token };
}

/**
 * Styx 工具只作用于聊天室本身（服务端另有预算与权限限制），预先批准它们，
 * 否则只读档会把 styx_message_send / styx_board_update 的审批请求一并拒绝。
 * 仅用于 app-server 路径：更老的 codex 不认识这个字段。
 */
export const CODEX_STYXROOM_TOOLS_APPROVAL_OVERRIDE = `mcp_servers.styx.default_tools_approval_mode="approve"`;

/** `openclaw config set --batch-file` 的内容：把 Styx MCP 写到 mcp.servers 下（与 `openclaw mcp set` 同一位置） */
export function openClawHiveMcpBatch(connection: StyxMcpConnection): string {
  return JSON.stringify([
    {
      path: `mcp.servers.${openClawHiveMcpName(connection)}`,
      value: {
        url: styxMcpUrl(connection),
        transport: "streamable-http",
        headers: styxMcpHeaders(connection),
      },
    },
  ]);
}

export function openClawHiveMcpName(connection: StyxMcpConnection): string {
  const key = createHash("sha256")
    .update(`${connection.serverUrl}\0${connection.roomId}\0${connection.username}`)
    .digest("hex")
    .slice(0, 12);
  return `styxroom-${key}`;
}

/** 带 Styx token 的临时 MCP 配置目录的名字前缀（mkdtemp 用） */
export const STYXROOM_MCP_TEMP_PREFIXES = [
  "styx-claude-mcp-",
  "styx-copilot-mcp-",
  "styx-openclaw-mcp-",
];

/**
 * 清掉之前遗留的临时 MCP 配置：进程被强行结束时来不及删，里面的 token 会一直留在磁盘上。
 * 只删一天前的，正在跑的回合（含同机其他 Agent 的）不受影响。
 */
export function sweepStaleHiveMcpConfigs(
  dir = tmpdir(),
  now = Date.now(),
  maxAgeMs = 24 * 60 * 60 * 1000,
): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!STYXROOM_MCP_TEMP_PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
    const target = path.join(dir, name);
    try {
      if (now - statSync(target).mtimeMs > maxAgeMs)
        rmSync(target, { recursive: true, force: true });
    } catch {
      // 别的进程刚删掉、或没有权限：跳过
    }
  }
}
