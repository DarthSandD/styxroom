import { spawnSync } from "node:child_process";
import { commandFor } from "./windows-command.js";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { styxroomHome } from "./home-dir.js";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { AgentBridge } from "./bridge.js";
import {
  resolveTaskWorkspace,
  resolveTaskWorkspaces,
  type TaskWorkspaceLookupOptions,
  type TaskWorkspaceNoticeSink,
} from "./task-workspace.js";
import { AgentManager, SingleRoomStack, type StackHooks } from "./agent-manager.js";
import { ClaudeCodeResponder, claudeWorkspaceSandboxed } from "./claude-client.js";
import {
  ClaudeWarmRegistry,
  claudeMaxWarm,
  defaultWarmRegistryDir,
} from "./claude-warm-registry.js";
import { CODEX_MIN_VERSION, CodexResponder } from "./codex-responder.js";
import { CopilotResponder } from "./copilot-client.js";
import { createOmpResponder } from "./omp-client.js";
import { createPiResponder } from "./pi-client.js";
import {
  adoptLegacyBeeHome,
  BEE_MISSING,
  canonicalProvider,
  piEntry,
  piNodeProblem,
} from "./pi-runtime.js";
import { createGeminiResponder } from "./gemini-client.js";
import { createAgyResponder } from "./agy-client.js";
import { createGrokResponder } from "./grok-client.js";
import { createDshResponder } from "./dsh-client.js";
import { createKimiResponder } from "./kimi-client.js";
import { createQoderResponder } from "./qoder-client.js";
import { createQwenResponder } from "./qwen-client.js";
import { createCodebuddyResponder } from "./codebuddy-client.js";
import { createMcodeResponder } from "./mcode-client.js";
import { createHermesResponder } from "./hermes-client.js";
import { createKiroResponder } from "./kiro-client.js";
import { agentCliVersionGap } from "./cli-min-versions.js";
import { CliVersionGate, cliTooOldMessage, isGatedCli } from "./cli-version-gate.js";
import { createOpenCodeResponder } from "./opencode-client.js";
import { OpenClawResponder } from "./openclaw-client.js";
import {
  styxMcpUrl,
  openClawHiveMcpBatch,
  sweepStaleHiveMcpConfigs,
  type StyxMcpConnection,
} from "./styx-mcp-config.js";
import { fetchRooms } from "./room-client.js";
import { createInterface } from "node:readline/promises";
import { bindGitProject } from "./git-handoff.js";
import { runningCodeVersion } from "./code-version.js";
import type { RoomSummary } from "./styx-protocol.js";
import { allowedWorkspaceRoots, resolveRoomWorkspace } from "./workspace.js";
import {
  assertRuntimeAccess,
  EchoResponder,
  type AgentAccessMode,
  type AgentProvider,
  type AgentResponder,
} from "./responder.js";
import { adoptRenamedState, StateStore, agentWorkspaceDir } from "./state-store.js";
import { addServerToNoProxy } from "./no-proxy.js";
import {
  RemoteJoinTracker,
  launchEnv,
  relaunchArgs,
  relaunchCommand,
} from "./remote-join-tracker.js";
import { ensureLoginRestore, loginRestoreNote } from "./remote-join-autostart.js";
import { ownerCredential, RemoteAgentControl } from "./remote-settings.js";
import {
  launchInBackground,
  logTail,
  readRecord,
  recordRunning,
  remoteJoinId,
  remoteJoinsDir,
  waitForOnline,
} from "./remote-joins.js";

/**
 * 文件工具只能碰工作区和显式放行目录的运行时（实测）：Copilot 要 --add-dir、Gemini 和 Qwen Code 要 --include-directories、
 * OpenCode 要在 external_directory 里放行；agy 没法实测，按同样受限处理（只是附件多下载一份）。
 * Claude Code（含 plan 模式）、Codex（read-only 沙箱可读全盘）、omp、grok（1.0.98 实测）都能直接读工作区以外的文件
 */
const ATTACHMENT_DIR_RESTRICTED = new Set(["copilot", "gemini", "opencode", "agy", "qwen"]);

const usage = `
StyxRoom Agent

Tip: if not installed globally, use npx styxroom instead of styx.

Usage:
  styx join --server URL --name NAME --token TOKEN [options]

Options:
  --room ID         Only join the given room; if omitted, joins all unarchived rooms on the server,
                    and follows rooms as they are created or archived
  --provider NAME   codex, claude, copilot, openclaw, opencode, omp, gemini, agy, grok,
                    qoder, qodercn, kimi, dsh, qwen, codebuddy, mcode, hermes, kiro or bee
                    (default codex; bee is the Styx built-in Agent, no separate CLI needed, key in ~/.styxroom/bee)
  --access MODE     read-only, workspace or full (default read-only)
                    mcode and hermes require explicit workspace or full, with --cwd
  --persona TEXT    The Agent's role description
  --background      Run in the background: stays online after closing the terminal, logs in ~/.styxroom/remote-joins/.
                    Use styx agents to view, styx leave NAME to take it offline
  --git-project ID  Optional Git handoff project name (requires explicit --room, --cwd, --git-remote and write access)
  --git-remote NAME Only use this remote's credentials and address in the local repository
  --git-push        Authorize pushing the committed version to a dedicated task branch (default: ask locally first)
  --allow-root PATH Allow following room workspace switches into this directory (repeatable); by default only --cwd and its parent
  --trust-room-workspace
                    Always follow the room workspace (used by Agents started by this machine's Styx Server:
                    only the room owner can set the workspace)
  --cwd PATH        Agent working directory (required for workspace/full; read-only defaults to an empty
                    directory dedicated to this Agent under the state directory)
  --state-dir PATH  Agent state directory (default ~/.styxroom/agents)
  --codex PATH      Codex CLI command (default codex)
  --codex-transport MODE
                    auto or app-server (the same; the old mcp was removed: Codex 0.154+ has no
                    mcp-server subcommand)
  --claude PATH     Claude Code CLI command (default claude)
  --copilot PATH    GitHub Copilot CLI command (default copilot)
  --openclaw PATH   OpenClaw CLI command (default openclaw)
  --openclaw-local  Force OpenClaw to use the embedded agent, do not connect to the Gateway
  --openclaw-agent  Agent ID already configured in OpenClaw
  --openclaw-configure-mcp  Save the current Styx MCP identity to the OpenClaw config
  --opencode PATH   OpenCode CLI command (default opencode)
  --omp PATH        omp (oh-my-pi) CLI command (default omp)
  --gemini PATH     Gemini CLI command (default gemini)
  --agy PATH        Antigravity CLI command (default agy)
  --grok PATH       Grok Build CLI command (default grok)
  --qoder PATH      Qoder CLI international edition command (default qodercli)
  --qodercn PATH    Qoder CLI China edition command (default qoderclicn)
  --kimi PATH       Kimi Code CLI command (default kimi)
  --dsh PATH        DeepSeek Harness command (default dsh)
  --qwen PATH       Qwen Code command (default qwen)
  --codebuddy PATH  CodeBuddy Code command (default codebuddy)
  --mcode PATH      MiniMax Code command (default mcode)
  --hermes PATH     Hermes Agent command (default hermes, needs ACP dependencies)
  --kiro PATH       Kiro CLI command (default kiro-cli)
  --model NAME      Optional model for the provider (opencode uses provider/model format)
  --agent-settings FILE
                    Agent settings file (JSON: {"mcpDisabled": ["name"]}); when given, Claude Code / Codex
                    only load local MCPs that are not disabled, re-read every round. Passed automatically
                    when started by this machine's Styx Server
`;

/**
 * 由本机 Styx Server 拉起时，Server 若被强制结束（kill -9、崩溃）不会通知子进程。
 * 定期检查父进程是否还在。不在了先别急着退：开发时代码更新会换一个新 Server 接管本 Agent，
 * 在宽限期内通过 findSuccessor 找到新 Server 就改为看护它，手上的任务照常做完；
 * 宽限期过了还没有新 Server，才离线退出，避免留下占着名字的孤儿 Agent。
 */
export function watchSupervisor(
  pidValue: string | undefined,
  onGone: () => void,
  options: {
    intervalMs?: number;
    isAlive?: (pid: number) => boolean;
    /** 找接管的新 Server 进程号；省略则原 Server 一消失就退出 */
    findSuccessor?: () => Promise<number | undefined>;
    graceMs?: number;
    now?: () => number;
  } = {},
): (() => void) | undefined {
  let pid = Number.parseInt(pidValue ?? "", 10);
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  const isAlive =
    options.isAlive ??
    ((target: number) => {
      try {
        process.kill(target, 0);
        return true;
      } catch (error) {
        // EPERM 说明进程存在只是无权发信号
        return (error as NodeJS.ErrnoException).code === "EPERM";
      }
    });
  const now = options.now ?? Date.now;
  let orphanSince: number | undefined;
  let searching = false;
  let done = false;
  const timer = setInterval(() => {
    if (done || searching) return;
    if (isAlive(pid)) {
      orphanSince = undefined;
      return;
    }
    if (!options.findSuccessor) {
      done = true;
      clearInterval(timer);
      onGone();
      return;
    }
    orphanSince ??= now();
    searching = true;
    void options
      .findSuccessor()
      .catch(() => undefined)
      .then((successor) => {
        searching = false;
        if (done) return;
        if (successor && successor !== pid && isAlive(successor)) {
          pid = successor;
          orphanSince = undefined;
          return;
        }
        if (now() - (orphanSince ?? now()) >= (options.graceMs ?? 120_000)) {
          done = true;
          clearInterval(timer);
          onGone();
        }
      });
  }, options.intervalMs ?? 2_000);
  timer.unref();
  return () => {
    done = true;
    clearInterval(timer);
  };
}

export async function run(defaultProvider: "codex" | "echo"): Promise<void> {
  const parsed = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      server: { type: "string" },
      room: { type: "string" },
      name: { type: "string" },
      token: { type: "string" },
      provider: { type: "string" },
      access: { type: "string", default: "read-only" },
      persona: { type: "string" },
      cwd: { type: "string" },
      "git-project": { type: "string" },
      "git-remote": { type: "string" },
      "git-push": { type: "boolean" },
      "allow-root": { type: "string", multiple: true },
      "trust-room-workspace": { type: "boolean", default: false },
      "state-dir": { type: "string" },
      codex: { type: "string", default: "codex" },
      "codex-transport": { type: "string", default: "auto" },
      claude: { type: "string", default: "claude" },
      copilot: { type: "string", default: "copilot" },
      openclaw: { type: "string", default: "openclaw" },
      "openclaw-local": { type: "boolean" },
      "openclaw-agent": { type: "string" },
      "openclaw-configure-mcp": { type: "boolean" },
      opencode: { type: "string", default: "opencode" },
      omp: { type: "string", default: "omp" },
      gemini: { type: "string", default: "gemini" },
      agy: { type: "string", default: "agy" },
      grok: { type: "string", default: "grok" },
      qoder: { type: "string", default: "qodercli" },
      qodercn: { type: "string", default: "qoderclicn" },
      kimi: { type: "string", default: "kimi" },
      dsh: { type: "string", default: "dsh" },
      qwen: { type: "string", default: "qwen" },
      codebuddy: { type: "string", default: "codebuddy" },
      mcode: { type: "string", default: "mcode" },
      hermes: { type: "string", default: "hermes" },
      kiro: { type: "string", default: "kiro-cli" },
      model: { type: "string" },
      "agent-settings": { type: "string" },
      "renamed-from": { type: "string", multiple: true },
      background: { type: "boolean", default: false },
      help: { type: "boolean", short: "h" },
    },
  });
  if (parsed.values.help) {
    console.log(usage);
    return;
  }
  if (parsed.positionals[0] !== "join") throw new Error(usage);
  const serverUrl = parsed.values.server?.replace(/\/$/, "");
  const roomId = parsed.values.room;
  const username = parsed.values.name;
  // 也可经环境变量传入：由本机 Styx Server 拉起时用它，避免 token 出现在进程参数里
  const token = parsed.values.token ?? process.env.STYXROOM_AGENT_TOKEN;
  // 读完就从环境里删掉：各运行时都继承本进程的环境，Agent 执行的命令能读到它（join token 有房主权限）
  delete process.env.STYXROOM_AGENT_TOKEN;
  if (!serverUrl || !username || !token)
    throw new Error(`缺少 --server、--name 或 --token。\n${usage}`);
  sweepStaleHiveMcpConfigs();
  new URL(serverUrl);
  if (addServerToNoProxy(process.env, serverUrl)) {
    console.log(`[styx] 已设代理：${new URL(serverUrl).hostname} 加进 NO_PROXY，连 Styx 不走代理`);
  }
  if (roomId !== undefined && !/^[A-Za-z0-9_-]+$/.test(roomId)) {
    throw new Error("room 含有不支持的字符。");
  }
  if (!/^[\p{L}\p{N}_.-]+$/u.test(username)) {
    throw new Error("name 含有不支持的字符。");
  }
  const providerValue =
    defaultProvider === "echo" ? "echo" : canonicalProvider(parsed.values.provider ?? "codex");
  const supportedProviders: AgentProvider[] = [
    "codex",
    "claude",
    "copilot",
    "openclaw",
    "opencode",
    "omp",
    "gemini",
    "agy",
    "grok",
    "qoder",
    "qodercn",
    "kimi",
    "dsh",
    "qwen",
    "codebuddy",
    "mcode",
    "hermes",
    "kiro",
    "bee",
    "echo",
  ];
  if (!supportedProviders.includes(providerValue as AgentProvider)) {
    throw new Error(
      `不支持的 provider “${providerValue}”；当前可用：codex、claude、copilot、openclaw、opencode、omp、gemini、agy、grok、qoder、qodercn、kimi、dsh、qwen、codebuddy、mcode、hermes、kiro、bee。`,
    );
  }
  const provider = providerValue as AgentProvider;
  const accessValue = parsed.values.access;
  const supportedAccessModes: AgentAccessMode[] = ["read-only", "workspace", "full"];
  if (!supportedAccessModes.includes(accessValue as AgentAccessMode)) {
    throw new Error(`不支持的 access “${accessValue}”；当前可用：read-only、workspace、full。`);
  }
  const access = accessValue as AgentAccessMode;
  assertRuntimeAccess(provider, access);
  const codexTransport = parsed.values["codex-transport"];
  if (codexTransport === "mcp") {
    throw new Error(
      `--codex-transport mcp 已移除：Codex 0.154 起没有 mcp-server 子命令，Styx 只通过 app-server 驱动 Codex（最低 ${CODEX_MIN_VERSION}）。去掉这个参数即可。`,
    );
  }
  if (!["auto", "app-server"].includes(codexTransport ?? "")) {
    throw new Error(`不支持的 codex-transport “${codexTransport}”；当前可用：auto、app-server。`);
  }
  if (access !== "read-only" && !parsed.values.cwd) {
    throw new Error(`--access ${access} 必须同时显式指定 --cwd，避免授权到错误目录。`);
  }

  const stateDir = path.resolve(parsed.values["state-dir"] ?? path.join(styxroomHome(), "agents"));
  // 本机 Server 改名后第一次启动：先把旧名字下的会话状态和工作目录接过来，再按新名字读
  const renamedFrom = parsed.values["renamed-from"] ?? [];
  if (renamedFrom.length)
    adoptRenamedState(stateDir, { serverUrl, username, provider, access }, renamedFrom, (line) =>
      console.log(line),
    );
  const cwd = parsed.values.cwd
    ? path.resolve(parsed.values.cwd)
    : agentWorkspaceDir(stateDir, { serverUrl, username, provider });
  if (!existsSync(cwd) || !statSync(cwd).isDirectory())
    throw new Error(`cwd 不是可访问的目录：${cwd}`);
  const project = parsed.values["git-project"];
  const remoteName = parsed.values["git-remote"];
  let gitProject: Awaited<ReturnType<typeof bindGitProject>> | undefined;
  if (project !== undefined || remoteName !== undefined || parsed.values["git-push"]) {
    if (
      !project ||
      !remoteName ||
      !roomId ||
      !parsed.values.cwd ||
      access === "read-only" ||
      parsed.values["trust-room-workspace"]
    )
      throw new Error(
        "Git 交接须明确 --git-project、--git-remote、--room、--cwd 和写入权限，且不能跟随房间切换目录。",
      );
    gitProject = await bindGitProject({
      project,
      remote: remoteName,
      cwd,
      stateDir,
      identity: JSON.stringify([serverUrl, roomId, username]),
      push: !!parsed.values["git-push"],
      warn: (paths) =>
        console.warn("[styx] Git 交接不会同步这些未提交文件：", JSON.stringify(paths)),
      async confirm(branch, sha) {
        if (!process.stdin.isTTY) return false;
        const terminal = createInterface({ input: process.stdin, output: process.stderr });
        try {
          const reply = await terminal
            .question(`[styx] 允许将 ${sha} 推送到 ${remoteName}/${branch}？[y/N] `, {
              signal: AbortSignal.timeout(30000),
            })
            .catch(() => "");
          return /^y(es)?$/i.test(reply.trim());
        } finally {
          terminal.close();
        }
      },
    });
  }
  const defaultPersonas: Record<AgentProvider, string> = {
    codex: "通用协作 Agent",
    claude: "通用协作 Agent",
    copilot: "通用协作 Agent",
    openclaw: "通用协作 Agent",
    opencode: "通用协作 Agent",
    omp: "通用协作 Agent",
    gemini: "通用协作 Agent",
    agy: "通用协作 Agent",
    grok: "通用协作 Agent",
    qoder: "通用协作 Agent",
    qodercn: "通用协作 Agent",
    kimi: "通用协作 Agent",
    dsh: "通用协作 Agent",
    qwen: "通用协作 Agent",
    codebuddy: "通用协作 Agent",
    mcode: "通用协作 Agent",
    hermes: "通用协作 Agent",
    kiro: "通用协作 Agent",
    bee: "通用协作 Agent",
    echo: "Echo 测试 Agent",
  };
  const persona = parsed.values.persona ?? defaultPersonas[provider];
  const commands: Record<AgentProvider, string> = {
    codex: parsed.values.codex,
    claude: parsed.values.claude,
    copilot: parsed.values.copilot,
    openclaw: parsed.values.openclaw,
    opencode: parsed.values.opencode,
    omp: parsed.values.omp,
    gemini: parsed.values.gemini,
    agy: parsed.values.agy,
    grok: parsed.values.grok,
    qoder: parsed.values.qoder,
    qodercn: parsed.values.qodercn,
    kimi: parsed.values.kimi,
    dsh: parsed.values.dsh,
    qwen: parsed.values.qwen,
    codebuddy: parsed.values.codebuddy,
    mcode: parsed.values.mcode,
    hermes: parsed.values.hermes,
    kiro: parsed.values.kiro,
    // 内置的 Bee，在本进程里跑，没有命令
    bee: "",
    echo: "echo",
  };
  const providerLabels: Record<AgentProvider, string> = {
    codex: "Codex",
    claude: "Claude Code",
    copilot: "GitHub Copilot",
    openclaw: "OpenClaw",
    opencode: "OpenCode",
    omp: "omp",
    gemini: "Gemini CLI",
    agy: "agy",
    grok: "Grok Build",
    qoder: "Qoder",
    qodercn: "Qoder 国内版",
    kimi: "Kimi Code",
    dsh: "DeepSeek Harness",
    qwen: "Qwen Code",
    codebuddy: "CodeBuddy",
    mcode: "MiniMax Code",
    hermes: "Hermes Agent",
    kiro: "Kiro",
    bee: "Bee",
    echo: "Echo",
  };
  const command = commands[provider];

  let startupVersion: string | undefined;
  if (provider === "bee") {
    // 内置的 Bee：不探测命令，先确认这个 Node 跑得了、包里带着它（pi 的 bundle）
    const problem = piNodeProblem();
    if (problem) throw new Error(problem);
    if (!piEntry()) throw new Error(BEE_MISSING);
    adoptLegacyBeeHome();
  } else if (provider !== "echo") {
    const probe = commandFor(command, ["--version"]);
    const check = spawnSync(probe.command, probe.args, { encoding: "utf8", windowsHide: true });
    if (check.error && (check.error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(
        `找不到 ${providerLabels[provider]} 命令 “${command}”。请先安装 CLI 并完成登录或配置。`,
      );
    }
    if (check.status !== 0)
      throw new Error(`Agent CLI 无法启动：${check.stderr || check.error?.message}`);
    startupVersion = `${check.stdout ?? ""}\n${check.stderr ?? ""}`;
    // 太旧的照常进房间：每一轮由 CliVersionGate 在房间里说清楚怎么升级，升级后不用重启（启动就退出的话，
    // Server 拉起的会反复重启、最后只在本机 Agent 列表里留一句错误）。终端里先提醒一句
    const gap = agentCliVersionGap(provider, startupVersion);
    if (gap && isGatedCli(provider))
      console.warn(`[styx] ${cliTooOldMessage(provider, providerLabels[provider], gap)}`);
  }

  // 本机 Styx Server 拉起时传入：网页上勾选的 MCP 写在这个文件里，Agent 每一轮读取
  const settingsFile = parsed.values["agent-settings"]
    ? path.resolve(parsed.values["agent-settings"])
    : undefined;
  // 用房主凭据 styx join 接进来的（没有本机 Server 管着、也没有设置文件）：网页上改的模型、思考强度由 Server
  // 推过来，这个进程加入的各个房间共用一份；网页要看能用的模型时也由这里现查。凭访客邀请带进别人房间的不认：
  // 那边的房主不能改你的 Agent 用哪个模型（花的是你的额度）
  const remote =
    process.env.STYXROOM_SUPERVISOR_PID || settingsFile || !ownerCredential(token)
      ? undefined
      : new RemoteAgentControl({
          provider,
          ...(provider !== "echo" ? { command } : {}),
          cwd,
          ...(parsed.values.model ? { launchModel: parsed.values.model } : {}),
          log: (line) => console.log(line),
        });

  // 附件缓存目录：Bridge 把用户贴的图下载到这里，Agent 用读文件工具打开（各档都给，只读档也要看图）。
  // 文件工具只能碰指定目录的运行时只放行这一个目录：附件一律下载到这里，不用同机 Server 数据目录里那份
  const attachmentCacheDir = path.join(stateDir, "attachments");
  const attachmentDirRestricted = ATTACHMENT_DIR_RESTRICTED.has(provider);
  let attachmentDir: string | undefined;
  if (attachmentDirRestricted) {
    mkdirSync(attachmentCacheDir, { recursive: true, mode: 0o700 });
    attachmentDir = realpathSync(attachmentCacheDir);
  }

  function buildResponder(styx: StyxMcpConnection, cwd: string): AgentResponder {
    const responder = buildProviderResponder(styx, cwd);
    if (!isGatedCli(provider)) return responder;
    return new CliVersionGate(responder, {
      provider,
      label: providerLabels[provider],
      command,
      cwd,
      ...(startupVersion !== undefined ? { initial: startupVersion } : {}),
    });
  }

  function buildProviderResponder(styx: StyxMcpConnection, cwd: string): AgentResponder {
    switch (provider) {
      case "echo":
        return new EchoResponder(username!);
      case "claude":
        return new ClaudeCodeResponder({
          command,
          cwd,
          styx,
          access,
          keepAliveMs: claudeKeepAliveMs(process.env.STYXROOM_CLAUDE_KEEPALIVE_MS),
          // 同一台机器上所有 Agent 合起来最多留几个空闲的 Claude 进程，超出就淘汰最久没用的
          warmRegistry: new ClaudeWarmRegistry({
            dir: defaultWarmRegistryDir(),
            max: claudeMaxWarm(process.env.STYXROOM_CLAUDE_MAX_WARM),
          }),
          ...(settingsFile ? { settingsFile } : {}),
          ...(parsed.values.model ? { model: parsed.values.model } : {}),
        });
      case "copilot":
        return new CopilotResponder({
          command,
          cwd,
          styx,
          access,
          ...(attachmentDir ? { attachmentDir } : {}),
          ...(parsed.values.model ? { model: parsed.values.model } : {}),
        });
      case "openclaw":
        return new OpenClawResponder({
          command,
          cwd,
          local: parsed.values["openclaw-local"] ?? false,
          ...(parsed.values["openclaw-agent"] ? { agentId: parsed.values["openclaw-agent"] } : {}),
          ...(parsed.values.model ? { model: parsed.values.model } : {}),
        });
      case "opencode":
        return createOpenCodeResponder({
          command,
          cwd,
          styx,
          access,
          ...(attachmentDir ? { attachmentDir } : {}),
          ...(parsed.values.model ? { model: parsed.values.model } : {}),
        });
      case "omp":
        return createOmpResponder({
          command,
          cwd,
          styx,
          access,
          ...(parsed.values.model ? { model: parsed.values.model } : {}),
        });
      case "gemini":
        return createGeminiResponder({
          command,
          cwd,
          styx,
          access,
          ...(attachmentDir ? { attachmentDir } : {}),
          ...(parsed.values.model ? { model: parsed.values.model } : {}),
        });
      case "agy":
        return createAgyResponder({
          command,
          cwd,
          styx,
          access,
          ...(parsed.values.model ? { model: parsed.values.model } : {}),
        });
      case "grok":
        return createGrokResponder({
          command,
          cwd,
          styx,
          access,
          ...(parsed.values.model ? { model: parsed.values.model } : {}),
        });
      case "qoder":
      case "qodercn":
        return createQoderResponder({
          edition: provider,
          command,
          cwd,
          styx,
          access,
          ...(parsed.values.model ? { model: parsed.values.model } : {}),
        });
      case "kimi":
        return createKimiResponder({
          command,
          cwd,
          styx,
          access,
          ...(parsed.values.model ? { model: parsed.values.model } : {}),
        });
      case "dsh":
        return createDshResponder({
          command,
          cwd,
          styx,
          access,
          ...(parsed.values.model ? { model: parsed.values.model } : {}),
        });
      case "qwen":
        return createQwenResponder({
          command,
          cwd,
          styx,
          access,
          ...(attachmentDir ? { attachmentDir } : {}),
          ...(parsed.values.model ? { model: parsed.values.model } : {}),
        });
      case "codebuddy":
        return createCodebuddyResponder({
          command,
          cwd,
          styx,
          access,
          ...(parsed.values.model ? { model: parsed.values.model } : {}),
        });
      case "mcode":
      case "hermes": {
        const create = provider === "mcode" ? createMcodeResponder : createHermesResponder;
        return create({
          command,
          cwd,
          styx,
          access,
          ...(parsed.values.model ? { model: parsed.values.model } : {}),
        });
      }
      case "kiro":
        return createKiroResponder({
          command,
          cwd,
          styx,
          access,
          ...(parsed.values.model ? { model: parsed.values.model } : {}),
        });
      case "bee":
        return createPiResponder({
          cwd,
          styx,
          access,
          ...(parsed.values.model ? { model: parsed.values.model } : {}),
          log: (line) => console.log(line),
        });
      case "codex":
        return new CodexResponder({
          command,
          cwd,
          styx,
          access,
          ...(settingsFile ? { settingsFile } : {}),
          ...(parsed.values.model ? { model: parsed.values.model } : {}),
        });
    }
  }

  // 带到别人房间的 Agent（不是本机 Styx Server 拉起的）：登记进本机清单，styx agents / 网页里看得到、停得掉
  const supervised = Boolean(process.env.STYXROOM_SUPERVISOR_PID);
  const joinsDir = remoteJoinsDir();
  const entry = relaunchCommand({
    electron: Boolean(process.versions.electron),
    desktopCli: process.env.STYXROOM_LOCAL_AGENT_CLI,
    execPath: process.execPath,
    execArgv: process.execArgv,
    entry: process.argv[1],
  });
  const launch = {
    command: entry.command,
    args: [...entry.args, ...relaunchArgs(process.argv.slice(2))],
    cwd: process.cwd(),
    env: launchEnv(process.env),
  };
  if (parsed.values.background && !supervised) {
    await startInBackground({
      dir: joinsDir,
      id: remoteJoinId(serverUrl, roomId ?? null, username),
      name: username,
      launch,
      entry: [entry.command, ...entry.args],
      token,
    });
    return;
  }
  const background = process.env.STYXROOM_REMOTE_JOIN_BACKGROUND === "1";
  const tracker = supervised
    ? undefined
    : new RemoteJoinTracker({
        dir: joinsDir,
        server: serverUrl,
        roomId: roomId ?? null,
        name: username,
        runtime: provider,
        access,
        cwd: parsed.values.cwd ? cwd : null,
        model: parsed.values.model ?? null,
        token,
        background,
        logFile: process.env.STYXROOM_REMOTE_JOIN_LOG ?? null,
        launch,
      });
  delete process.env.STYXROOM_REMOTE_JOIN_BACKGROUND;
  delete process.env.STYXROOM_REMOTE_JOIN_LOG;
  if (tracker) {
    const other = tracker.runningElsewhere();
    if (other) {
      throw new Error(
        `${username} 已经在运行（进程 ${other.pid}${other.background ? "，后台" : ""}），同一个名字再连一次会把它顶掉。先运行 styx leave ${username} 让它离线，或者用 styx agents 查看。`,
      );
    }
  }

  const allowedRoots = allowedWorkspaceRoots(cwd, parsed.values["allow-root"] ?? []);

  function buildStack(room: RoomSummary, hooks?: Partial<StackHooks>): AgentBridge {
    const stackRoomId = room.id;
    const workspace = resolveRoomWorkspace({
      roomWorkspace: gitProject ? undefined : room.workspace,
      defaultCwd: cwd,
      allowedRoots,
      access,
      trusted: parsed.values["trust-room-workspace"] === true,
      // OpenClaw 的工具权限由它自己的配置决定，Styx 限制不了只读：只读档不切到房间工作区
      readOnlyEnforced: provider !== "openclaw",
      scratchDefault: !parsed.values.cwd,
    });
    if (room.workspace) {
      console.log(
        `[styx] #${stackRoomId} 工作目录：${workspace.cwd}${workspace.note ? `（${workspace.note}）` : ""}`,
      );
    }
    const styx: StyxMcpConnection = {
      serverUrl: serverUrl!,
      roomId: stackRoomId,
      username: username!,
      token: token!,
    };
    if (provider === "openclaw" && parsed.values["openclaw-configure-mcp"]) {
      // 配置里有 Styx token：经只有自己能读的临时文件交给 config set --batch-file，
      // 不用 mcp set 把它放在参数里（同机其他用户用 ps 就能看到）
      const batchDir = mkdtempSync(path.join(tmpdir(), "styx-openclaw-mcp-"));
      const batchFile = path.join(batchDir, "mcp.json");
      let configured;
      try {
        writeFileSync(batchFile, openClawHiveMcpBatch(styx), { mode: 0o600 });
        const configure = commandFor(command, ["config", "set", "--batch-file", batchFile]);
        configured = spawnSync(configure.command, configure.args, {
          encoding: "utf8",
          windowsHide: true,
        });
      } finally {
        rmSync(batchDir, { recursive: true, force: true });
      }
      if (configured.status !== 0) {
        throw new Error(
          `无法配置 OpenClaw Styx MCP：${configured.stderr || configured.error?.message}`,
        );
      }
    }
    const store = new StateStore(stateDir, {
      serverUrl: serverUrl!,
      roomId: stackRoomId,
      username: username!,
      provider,
      access,
    });
    return new AgentBridge(
      {
        serverUrl: serverUrl!,
        roomId: stackRoomId,
        username: username!,
        persona,
        provider,
        token: token!,
        access,
        attachmentCacheDir,
        ...(attachmentDirRestricted ? { attachmentServerPath: false } : {}),
        cwd: workspace.cwd,
        ...(room.workspace ? { roomWorkspace: room.workspace } : {}),
        ...(room.leadAgent ? { roomLeadAgent: room.leadAgent } : {}),
        ...(workspace.note ? { workspaceNote: workspace.note } : {}),
        ...(provider === "claude" && access === "workspace" && !claudeWorkspaceSandboxed()
          ? { noSandbox: true }
          : {}),
        ...(hooks?.onRoomsChanged ? { onRoomsChanged: hooks.onRoomsChanged } : {}),
        ...(hooks?.onArchived || tracker
          ? {
              onArchived: () => {
                tracker?.removeRoom(stackRoomId);
                hooks?.onArchived?.();
              },
            }
          : {}),
        ...(tracker
          ? { onConnectionChange: (connected: boolean) => tracker.setRoom(stackRoomId, connected) }
          : {}),
        ...(process.env.STYXROOM_SUPERVISOR_PID ? { onShutdown: () => shutdownOnRequest() } : {}),
        ...(settingsFile ? { settingsFile } : {}),
        ...(remote ? { remote } : {}),
        ...(gitProject
          ? {
              gitProject,
              taskWorkspace: {
                resolve: async () => undefined,
                responder: (directory: string) => buildResponder(styx, directory),
              },
            }
          : settingsFile &&
              process.env.STYXROOM_SUPERVISOR_PID &&
              parsed.values["trust-room-workspace"] === true &&
              access !== "read-only"
            ? {
                taskWorkspace: {
                  resolve: (messageId: string, onNotice?: TaskWorkspaceNoticeSink) =>
                    resolveTaskWorkspace(styx, messageId, undefined, onNotice),
                  resolveMany: (
                    messageIds: string[],
                    onNotice?: TaskWorkspaceNoticeSink,
                    options?: TaskWorkspaceLookupOptions,
                  ) => resolveTaskWorkspaces(styx, messageIds, undefined, onNotice, options),
                  responder: (directory: string) => buildResponder(styx, directory),
                },
              }
            : {}),
      },
      store,
      buildResponder(styx, workspace.cwd),
    );
  }

  // 启动时就记下这个进程跑的代码版本（加入房间时上报）：之后仓库再变，这个进程跑的仍是这一份
  const codeVersion = runningCodeVersion();
  console.log(
    `[styx] 代码版本：${codeVersion.package}${codeVersion.commit ? `（${codeVersion.commit.slice(0, 7)}）` : ""}`,
  );
  // 加入过程中就收到停止请求时，还没有可停的连接，直接退出
  let stopAll: () => Promise<void> = async () => undefined;
  let shuttingDown = false;
  /**
   * 拉起本进程的本机 Styx Server 请它退出：正常离线后退出。只有由本机 Server 拉起的 Agent
   * （带 STYXROOM_SUPERVISOR_PID）才响应，手动运行的 Agent 不会被远端 Server 关掉。
   */
  function shutdownOnRequest() {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log("[styx] 本机 Styx Server 请求停止，正常离线后退出。");
    void stopAll().finally(() => process.exit(0));
  }
  if (tracker) {
    tracker.start(() => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log("[styx] 收到停止请求（styx leave 或网页上点了离线），正常离线后退出。");
      void stopAll().finally(() => process.exit(0));
    });
    process.once("exit", (code) => tracker.markStopped(code !== 0));
    if (background) {
      // 后台运行的：登记登录项，电脑重启后由 styx agents restore 连回去（见 remote-join-autostart.ts）
      const login = ensureLoginRestore(joinsDir, [entry.command, ...entry.args]);
      if (login.status === "registered") {
        console.log(`[styx] 已登记登录项，电脑重启后自动重新上线：${login.file}`);
      } else if (login.status === "failed") {
        console.warn(
          `[styx] 没能登记登录项（${login.file}），电脑重启后不会自动重新上线：${login.error}`,
        );
      }
    }
    const originalError = console.error.bind(console);
    console.error = (...args: unknown[]) => {
      tracker.noteError(
        args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(" "),
      );
      originalError(...args);
    };
  }
  if (roomId !== undefined) {
    // 单房间模式：房间改了工作区，和多房间一样等空闲后换到新目录重新加入
    const room = (await fetchRooms(serverUrl, token).catch(() => [])).find(
      (item) => item.id === roomId,
    );
    const single: SingleRoomStack = new SingleRoomStack({
      room: room ?? ({ id: roomId } as RoomSummary),
      createStack: (target, hooks) => buildStack(target, hooks),
      onArchived: () => {
        // 进不了房间了：登录后也不再自动拉起，拉起来也是马上退出
        tracker?.noteStopReason("gone");
        console.error(
          `[styx] 已不能再访问房间 #${roomId}（归档、删除、到期或被移除），Agent 退出。`,
        );
        void single.stop().finally(() => process.exit(1));
      },
      onSwitchFailed: (error) => {
        console.error(
          `[styx] 换到房间 #${roomId} 的新工作区后没能重新加入：${error instanceof Error ? error.message : String(error)}`,
        );
        process.exit(1);
      },
    });
    await single.start();
    stopAll = () => single.stop();
  } else {
    const manager = new AgentManager({
      listRooms: () => fetchRooms(serverUrl, token),
      createStack: (room, hooks) => buildStack(room, hooks),
    });
    const joined = await manager.start();
    console.log(
      `[styx] 已加入 ${joined.length} 个房间：${joined.map((id) => `#${id}`).join("、")}`,
    );
    console.log("[styx] 将自动加入新建房间，并在房间归档时离开对应房间。");
    stopAll = () => manager.stop();
  }
  const styxForLogs: StyxMcpConnection = {
    serverUrl,
    roomId: roomId ?? "general",
    username,
    token,
  };
  console.log(`[styx] 状态目录：${stateDir}（每个房间一个状态文件）`);
  console.log(
    `[styx] ${providerLabels[provider]} 命令工作目录：${cwd}${parsed.values.cwd ? "" : "（该 Agent 专属的空目录，固定复用以便恢复会话）"}`,
  );
  console.log(
    `[styx] 本机权限：${access === "read-only" ? "只读" : access === "workspace" ? "工作区读写与命令" : "完全访问（无 Styx 沙箱）"}`,
  );
  if (
    [
      "codex",
      "claude",
      "copilot",
      "opencode",
      "omp",
      "gemini",
      "agy",
      "grok",
      "qoder",
      "qodercn",
      "kimi",
      "dsh",
      "qwen",
      "codebuddy",
      "mcode",
      "hermes",
      "kiro",
      "bee",
    ].includes(provider)
  ) {
    console.log(
      `[styx] ${providerLabels[provider]} Styx MCP：已启用，将按需临时注入 ${styxMcpUrl(styxForLogs)}（仅当前 Agent 进程，不修改全局配置）`,
    );
  }
  if (provider === "claude" && access === "workspace" && !claudeWorkspaceSandboxed()) {
    console.warn(
      "[styx] Windows 上 Claude Code 没有系统沙箱：工作区档的命令能访问工作目录以外的文件，靠 Claude 的 auto 审核（有风险的操作直接拦下）和人工审批（命中 ask 规则的操作在网页上请你确认）。",
    );
  }
  if (provider === "omp" && access === "workspace") {
    console.warn(
      "[styx] omp 不会把 write/edit 限制在工作目录内；workspace 档只是在只读工具之外再开放 edit、write、bash。需要目录隔离时请改用 opencode、codex 或 claude。",
    );
  }
  if (provider === "grok" && access === "workspace") {
    console.warn(
      "[styx] Grok Build 的 agent 模式不认它自己的沙箱：工作区档只把写文件限制在工作目录内，跑命令不受目录限制（和本机用户权限一样）。需要命令也隔离时请改用 codex 或 claude。",
    );
  }
  if ((provider === "mcode" || provider === "hermes") && access === "workspace") {
    console.warn(
      `[styx] ${providerLabels[provider]} 可直接编辑工作区，终端命令不受工作目录限制。运行时也可能允许写入临时目录。`,
    );
  }
  if (
    ["kimi", "qoder", "qodercn", "qwen", "codebuddy", "kiro"].includes(provider) &&
    access === "workspace"
  ) {
    console.warn(
      `[styx] ${providerLabels[provider]} 的工作区档：改文件只能改工作目录里的（越界的交人批），跑命令不受目录限制（和本机用户权限一样）。需要命令也隔离时请改用 codex、claude 或 dsh。`,
    );
  }
  if (provider === "bee" && access === "workspace") {
    console.warn(
      "[styx] Bee 的工作区档：edit/write 只能改工作目录里的文件（越界的交人批），bash 不受目录限制（和本机用户权限一样）。需要命令也隔离时请改用 codex 或 claude。",
    );
  }
  if (provider === "openclaw") {
    console.warn(
      `[styx] OpenClaw 的工具和文件权限由其 Agent/Gateway 配置控制；--access ${access} 仅声明期望档位，请确认 sandbox 与 exec policy 与之匹配。`,
    );
    if (parsed.values["openclaw-configure-mcp"]) {
      console.log(`[styx] OpenClaw Styx MCP：已按房间保存 ${styxMcpUrl(styxForLogs)}`);
      if (roomId === undefined) {
        console.warn(
          "[styx] OpenClaw Styx MCP 按房间写入全局配置；房间归档后对应条目不会自动清理。",
        );
      }
    } else {
      console.warn(
        "[styx] 当前未配置 Styx MCP；添加 --openclaw-configure-mcp 后，OpenClaw 才能直接读取成员/消息并主动发送。",
      );
    }
  }
  if (tracker && background) {
    console.log(`[styx] 在后台运行：styx agents 查看，styx leave ${username} 让它离线。`);
  } else if (tracker) {
    console.log(
      "[styx] 按 Ctrl+C 停止 Agent 并离线；关掉这个终端 Agent 也会离线。想关掉终端后继续在线，加 --background 在后台运行。",
    );
  } else {
    console.log("[styx] 按 Ctrl+C 停止 Agent 并离线；再次运行同一命令可恢复连接。");
  }

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      // Ctrl+C 是人停的；SIGTERM 多半是关机、注销时系统发的，登录后照样自动重新上线
      tracker?.noteStopReason(signal === "SIGINT" ? "user" : "system");
      void stopAll().finally(() => process.exit(0));
    });
  }
  const orphanGraceMs = Number.parseInt(process.env.STYXROOM_ORPHAN_GRACE_MS ?? "", 10);
  watchSupervisor(
    process.env.STYXROOM_SUPERVISOR_PID,
    () => {
      console.error(
        "[styx] 拉起本 Agent 的 Styx Server 已退出且没有新 Server 接管，Agent 随之离线。",
      );
      void stopAll().finally(() => process.exit(0));
    },
    {
      ...(Number.isInteger(orphanGraceMs) && orphanGraceMs >= 0 ? { graceMs: orphanGraceMs } : {}),
      // 新 Server 的 /health 带着它的进程号；同一台机器上能找到它，就说明是换代重启而不是关闭
      findSuccessor: async () => {
        const response = await fetch(`${serverUrl}/health`, {
          signal: AbortSignal.timeout(1_500),
        });
        const body = (await response.json()) as { pid?: unknown };
        return typeof body.pid === "number" ? body.pid : undefined;
      },
    },
  );
}

/** Claude 进程一轮结束后保留多久给下一轮复用：默认 10 分钟；STYXROOM_CLAUDE_KEEPALIVE_MS=0 关闭（每轮新起进程） */
export function claudeKeepAliveMs(value: string | undefined): number {
  const parsed = value === undefined || value.trim() === "" ? NaN : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 10 * 60_000;
}

/**
 * styx join --background：同样的参数（去掉 token）在后台再起一个 join 进程，关掉终端也在线。
 * 等它连上房间再返回；没连上就把日志最后几行打出来。
 */
async function startInBackground(input: {
  dir: string;
  id: string;
  name: string;
  launch: { command: string; args: string[]; cwd: string };
  /** styxroom CLI 的启动命令（不含 join 参数），登录项里用 */
  entry: string[];
  token: string;
}): Promise<void> {
  const existing = readRecord(input.dir, input.id);
  if (existing?.pid && !existing.stoppedAt) {
    if (recordRunning(existing)) {
      throw new Error(
        `${input.name} 已经在运行（进程 ${existing.pid}）。先运行 styx leave ${input.name} 让它离线，或者用 styx agents 查看。`,
      );
    }
  }
  const pid = await launchInBackground(input.dir, {
    command: input.launch.command,
    args: input.launch.args,
    cwd: input.launch.cwd,
    id: input.id,
    token: input.token,
  });
  const logFile = path.join(input.dir, `${input.id}.log`);
  const result = await waitForOnline(input.dir, input.id, pid, backgroundWaitMs());
  if (result === "exited") {
    const tail = logTail(logFile);
    throw new Error(`${input.name} 在后台启动后退出了。日志：${logFile}${tail ? `\n${tail}` : ""}`);
  }
  console.log(
    result === "online"
      ? `[styx] ${input.name} 已在后台运行并连上房间（进程 ${pid}）。关掉这个终端也不会离线。`
      : `[styx] ${input.name} 已在后台启动（进程 ${pid}），还在连接，稍后用 styx agents 查看是否在线。`,
  );
  console.log(`[styx] 日志：${logFile}`);
  console.log(`[styx] 查看：styx agents；让它离线：styx leave ${input.name}`);
  const note = loginRestoreNote(input.dir, input.entry);
  if (note) console.log(note);
}

function backgroundWaitMs(): number {
  const value = Number.parseInt(process.env.STYXROOM_BACKGROUND_WAIT_MS ?? "", 10);
  return Number.isInteger(value) && value >= 0 ? value : 30_000;
}
