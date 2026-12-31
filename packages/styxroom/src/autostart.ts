import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { styxroomHome } from "./home-dir.js";
import {
  autostartFileContent,
  runCommands,
  systemdQuote,
  windowsHiddenRunScript,
  windowsStartupDir,
  xml,
  type AutostartPlan,
} from "./login-items.js";
import { savedStartArgs } from "./service.js";

export { autostartFileContent, type AutostartPlan };

const usage = `
Usage:
  styx autostart on [options]              Start the Styx Server automatically in the background after logging in to this computer
  styx autostart off                    Turn off
  styx autostart status                 Show whether it is on

Options (on):
  --host / --port / --public-url / --no-local-agents / --trust-loopback  Same as styx start; when none are given, reuses
                     the launch config of the currently running Server
  --data-dir PATH    Data directory (default ~/.styxroom)

Notes:
  Does not open the browser.
  After the Server is up, local Agents started on the web page that were not stopped manually come back one by one.
  Saves the path of this styxroom copy: install it globally first with npm i -g styxroom, and run on again after upgrading.
`;

export type AutostartInput = {
  platform: NodeJS.Platform;
  home: string;
  /** Windows 的 %APPDATA% */
  appData?: string | undefined;
  node: string;
  cli: string;
  startArgs: string[];
  /** 写进服务环境的 PATH：开机时的环境里通常找不到 claude、codex 这些 CLI */
  pathEnv: string;
  logFile: string;
};

const LAUNCHD_LABEL = "dev.styxroom.server";

/** 生成各平台的自启动文件；只生成，不碰系统 */
export function autostartPlan(input: AutostartInput): AutostartPlan {
  // macOS / Linux 由系统服务管着进程，用前台模式；Windows 的启动文件夹只负责拉起，用后台模式
  const foregroundArgs = [
    input.node,
    input.cli,
    "start",
    "--foreground",
    "--no-open",
    ...input.startArgs,
  ];
  if (input.platform === "darwin") {
    const args = foregroundArgs.map((arg) => `    <string>${xml(arg)}</string>`).join("\n");
    return {
      file: path.join(input.home, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`),
      content: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>WorkingDirectory</key>
  <string>${xml(input.home)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xml(input.pathEnv)}</string>
  </dict>
  <key>StandardOutPath</key>
  <string>${xml(input.logFile)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(input.logFile)}</string>
</dict>
</plist>
`,
      // 下次登录时 launchd 自动加载 ~/Library/LaunchAgents，不在这里立即启动
      afterWrite: [],
      beforeRemove: [],
    };
  }
  if (input.platform === "win32") {
    const startup = windowsStartupDir(input.home, input.appData);
    return {
      file: path.join(startup, "StyxRoom.vbs"),
      content: windowsHiddenRunScript(
        "start Styx Server at login (remove with: styx autostart off)",
        [input.node, input.cli, "start", "--no-open", ...input.startArgs],
        input.logFile,
      ),
      // WSH 只认 ANSI 和带 BOM 的 UTF-16：路径里有中文时 ANSI 会乱码
      encoding: "utf16le",
      legacyFiles: [path.join(startup, "StyxRoom.cmd")],
      afterWrite: [],
      beforeRemove: [],
    };
  }
  const unit = path.join(input.home, ".config", "systemd", "user", "styxroom.service");
  return {
    file: unit,
    content: `[Unit]
Description=StyxRoom server
After=network-online.target

[Service]
Type=simple
WorkingDirectory=%h
ExecStart=${foregroundArgs.map(systemdQuote).join(" ")}
Environment=${systemdQuote(`PATH=${input.pathEnv}`)}
StandardOutput=append:${input.logFile}
StandardError=append:${input.logFile}

[Install]
WantedBy=default.target
`,
    afterWrite: [
      ["systemctl", "--user", "daemon-reload"],
      ["systemctl", "--user", "enable", "styxroom.service"],
    ],
    beforeRemove: [["systemctl", "--user", "disable", "styxroom.service"]],
  };
}

/** 当前运行的 CLI 脚本路径；从仓库用 tsx 跑源码时没法给开机自启用 */
function currentCli(): string {
  const self = fileURLToPath(import.meta.url);
  return realpathSync(path.join(path.dirname(self), self.endsWith(".ts") ? "cli.ts" : "cli.js"));
}

export async function autostartCommand(argv: string[]): Promise<void> {
  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      "data-dir": { type: "string" },
      host: { type: "string" },
      port: { type: "string" },
      "public-url": { type: "string" },
      "no-local-agents": { type: "boolean" },
      "trust-loopback": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const action = parsed.positionals[0];
  if (parsed.values.help || !action || !["on", "off", "status"].includes(action)) {
    console.log(usage);
    if (!parsed.values.help && action) process.exitCode = 1;
    return;
  }
  const dataDir = parsed.values["data-dir"];
  const explicit = [
    ...(parsed.values.host ? ["--host", parsed.values.host] : []),
    ...(parsed.values.port ? ["--port", parsed.values.port] : []),
    ...(parsed.values["public-url"] ? ["--public-url", parsed.values["public-url"]] : []),
    ...(parsed.values["no-local-agents"] ? ["--no-local-agents"] : []),
    ...(parsed.values["trust-loopback"] ? ["--trust-loopback"] : []),
  ];
  const startArgs = explicit.length
    ? [...explicit, ...(dataDir ? ["--data-dir", path.resolve(dataDir)] : [])]
    : savedStartArgs(dataDir);
  const cli = currentCli();
  const plan = autostartPlan({
    platform: process.platform,
    home: homedir(),
    appData: process.env.APPDATA,
    node: process.execPath,
    cli,
    startArgs,
    pathEnv: process.env.PATH ?? "/usr/bin:/bin",
    logFile: path.join(dataDir ? path.resolve(dataDir) : styxroomHome(), "autostart.log"),
  });
  const installed = [plan.file, ...(plan.legacyFiles ?? [])].filter((file) => existsSync(file));
  if (action === "status") {
    console.log(
      installed.length
        ? `[styx] 开机自启已开启：${installed.join("、")}`
        : "[styx] 开机自启未开启（styx autostart on 开启）。",
    );
    return;
  }
  if (action === "off") {
    if (!installed.length) {
      console.log("[styx] 开机自启本来就没有开启。");
      return;
    }
    if (existsSync(plan.file)) runCommands(plan.beforeRemove);
    for (const file of installed) rmSync(file, { force: true });
    console.log(`[styx] 已关闭开机自启，删除了 ${installed.join("、")}`);
    return;
  }
  if (cli.endsWith(".ts")) {
    throw new Error(
      "从仓库源码运行时不支持开机自启，请用发布的 styxroom 包（npm i -g styxroom）。",
    );
  }
  mkdirSync(path.dirname(plan.file), { recursive: true });
  writeFileSync(plan.file, autostartFileContent(plan), { mode: 0o644 });
  for (const file of plan.legacyFiles ?? []) rmSync(file, { force: true });
  runCommands(plan.afterWrite);
  console.log(`[styx] 已开启开机自启：${plan.file}`);
  console.log(`[styx] 登录后会运行：${[process.execPath, cli, "start", ...startArgs].join(" ")}`);
  if (cli.split(path.sep).includes("_npx")) {
    console.log(
      "[styx] 注意：当前是 npx 临时缓存里的 styxroom，清理 npm 缓存后自启会失效；建议 npm i -g styxroom 后重新运行 styx autostart on。",
    );
  }
}
