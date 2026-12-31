#!/usr/bin/env node
// 必须最先加载：给 Node 24 自带 fetch 的 setTypeOfService 崩溃打补丁
import "./socket-tos-guard.js";
import { createRequire } from "module";
import { fileURLToPath } from "node:url";
import { autostartCommand } from "./autostart.js";
import { stripParentAgentSession } from "./agent-session-env.js";
import { webUpdateCommand } from "./web-update.js";
import { DOCS_URL } from "./docs-url.js";
import { shouldExitAfterCommand } from "./electron-exit.js";
import { mcpCommand } from "./mcp-command.js";
import { ownerCommand } from "./owner-command.js";
import { modelsCommand } from "./models-command.js";
import { skillSearchCommand } from "./skill-search.js";
import { isListenJoin, listenCommand } from "./agent-listen.js";
import { agentsCommand, leaveCommand } from "./remote-join-command.js";
import { run } from "./run.js";
import { redirectOutputToLog } from "./self-log.js";
import {
  openService,
  restartService,
  serviceRunning,
  startService,
  stopService,
} from "./service.js";
import { readSkill } from "./skill.js";
import { skillInstallCommand, skillStatusCommand, skillUninstallCommand } from "./skill-command.js";
import { telemetryCommand } from "./telemetry-command.js";
import {
  checkLatest,
  detectInstall,
  packageRootOf,
  shouldCheckForUpdate,
  updateCommand,
  updateNotice,
} from "./update.js";

// 兜底：某个异步调用漏了 catch（比如服务端正好重启时的一次 fetch）不应该把整个 Agent 进程带走，
// 那样正在执行的回合全部变成「结果未知」。记下来继续跑；真正的同步异常仍按默认行为退出并由管家重启。
process.on("unhandledRejection", (reason) => {
  console.error("[styx] 未处理的异步错误，已记录，进程继续运行：", reason);
});

const _require = createRequire(import.meta.url);
const pkg = _require("../package.json") as { name: string; version: string };
const { version } = pkg;

const usage = `
StyxRoom (command: styx; if not installed globally, use npx styxroom instead of styx)

Usage:
  styx [options]         Same as styx start: start your Styx Server and open it in the browser (opens directly if already running)
  styx start [options]   Start your own Styx Server and Web UI
  styx open [options]    Open the running Styx in the browser with local owner credentials (--print only prints the link)
  styx stop [options]    Stop the Server started by styx start (also accepts styx off)
  styx restart [options] Restart the Server, keeping the original launch config
  styx update [--check]  Update to the latest version; if the Server is running it restarts with the new version automatically
  styx autostart on|off|status  Start the Server automatically after logging in to this computer
  styx owner password Set or change the room owner password (on a cloud server, enter the password from any address to get in)
  styx join [options]    Join this machine's Agent to Styx (joins all unarchived rooms by default; add --background to run in the background)
  styx join --listen PORT --name NAME [options]
                      When Styx runs on a machine with no public address: wait on this machine for Styx to connect in (prints a connection string)
  styx agents         List Agents this machine brought to other rooms, and whether they are online (styx agents start NAME brings one back online)
  styx leave NAME     Take an Agent this machine brought to another room offline (add --leave-room to also leave the other room)
  styx mcp list [options] List the local MCPs an Agent will load, with an opening token estimate
  styx models --provider NAME  List the models this Agent CLI can use
  styx --skill        Print the collaboration guide for Agents (SKILL.md, matching the current version)
  styx skill install [claude|codex|openclaw]
                      Install the SKILL.md above into the global skills directory of the local Agent (default = all installed ones)
  styx skill status   Show the install status and version for each Agent
  styx skill uninstall [claude|codex|openclaw]
                      Remove the installed SKILL.md (default = all)
  styx skill search <word>  Search skills shared by others on skills.sh (install from the web "MCP & Skills" page after previewing)
  styx telemetry status|on|off|preview|reset
                      Anonymous usage stats: view, enable, disable, preview the data to send, change the install ID

Run styx <command> --help for detailed options.
Docs: ${DOCS_URL}
`;

const packageRoot = packageRootOf(fileURLToPath(import.meta.url));

/**
 * 每次在终端里运行 styx 都查一下有没有新版（限时 1.5 秒、结果缓存 1 小时，查不到不影响命令），
 * 和命令同时进行，命令跑完再提示。Agent 用的 join / mcp / models、--skill 输出、styx update 自己不查。
 */
const QUIET_COMMANDS = new Set([
  "join",
  "agents",
  "leave",
  "mcp",
  "models",
  "--skill",
  "update",
  "web-update",
  "telemetry",
  "-v",
  "-V",
  "--version",
  "version",
]);

function startUpdateCheck(command: string | undefined): Promise<string | undefined> {
  if ((command && QUIET_COMMANDS.has(command)) || !shouldCheckForUpdate()) {
    return Promise.resolve(undefined);
  }
  return checkLatest(version).catch(() => undefined);
}

async function main(): Promise<void> {
  // 在 Claude Code / Codex 的终端里跑 styx 时，那个会话的印记不归这里：先删掉，之后起的 Server、Bridge、CLI 都不带
  stripParentAgentSession(process.env);
  const command = process.argv[2];
  // 什么都不带（npx styxroom）或只带选项（npx styxroom --port 9000）：直接启动并打开网页
  if (
    !command ||
    (command.startsWith("--") &&
      command !== "--help" &&
      command !== "--version" &&
      command !== "--skill")
  )
    return startService(process.argv.slice(2));
  if (command === "help" || command === "--help" || command === "-h") {
    console.log(usage);
    return;
  }
  if (command === "-v" || command === "-V" || command === "--version" || command === "version") {
    console.log(version);
    return;
  }
  if (command === "--skill") {
    process.stdout.write(readSkill());
    return;
  }
  if (command === "skill") {
    const sub = process.argv[3];
    const args = process.argv.slice(4);
    if (sub === "install") return skillInstallCommand(args, { version, skillText: readSkill() });
    if (sub === "status") return skillStatusCommand({ version, skillText: readSkill() });
    if (sub === "uninstall") return skillUninstallCommand(args);
    if (sub === "search") return skillSearchCommand(args);
    if (!sub) {
      process.stdout.write(readSkill());
      return;
    }
    throw new Error(
      `Unknown subcommand: "skill ${sub}". Available: install, status, uninstall, search.\n${usage}`,
    );
  }
  if (command === "start") return startService();
  if (command === "open") return openService();
  if (command === "stop" || command === "off") return stopService();
  if (command === "restart") return restartService();
  if (command === "autostart") return autostartCommand(process.argv.slice(3));
  if (command === "owner") return ownerCommand(process.argv.slice(3));
  if (command === "join") {
    redirectOutputToLog();
    // styx join --listen: Styx runs on a machine with no public address, so wait here for it to connect in (agent-listen.ts)
    if (isListenJoin(process.argv.slice(3))) return listenCommand(process.argv.slice(2));
    return run("codex");
  }
  if (command === "agents") return agentsCommand(process.argv.slice(3));
  if (command === "leave") return leaveCommand(process.argv.slice(3));
  if (command === "mcp") return mcpCommand(process.argv.slice(3));
  if (command === "models") return modelsCommand(process.argv.slice(3));
  if (command === "telemetry") return telemetryCommand(process.argv.slice(3));
  if (command === "web-update")
    return webUpdateCommand(process.argv.slice(3), { version, packageRoot });
  if (command === "update" || command === "upgrade") {
    return updateCommand(process.argv.slice(3), {
      version,
      packageRoot,
      serviceRunning,
    });
  }
  throw new Error(`Unknown command: "${command}".\n${usage}`);
}

const updateCheck = startUpdateCheck(process.argv[2]);

let failed = false;
main()
  .catch((error: unknown) => {
    console.error(`[styx] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    failed = true;
  })
  .then(async () => {
    // 命令跑完再提示，不打断它自己的输出；前台常驻的 styx start --foreground 不会走到这里，也就不提示
    const latest = await updateCheck;
    if (latest) console.log(updateNotice(version, latest, detectInstall(packageRoot)));
    const electron = Boolean(process.versions.electron);
    const background = process.argv.includes("--background");
    if (shouldExitAfterCommand({ command: process.argv[2], failed, electron, background })) {
      // macOS / Linux 上管道写是异步的：等前面的输出都写出去再退，不然 Server 拿到的 JSON 可能被截断
      const code = process.exitCode ?? 0;
      process.stderr.write("", () => process.stdout.write("", () => process.exit(code)));
    }
  });
