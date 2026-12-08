/**
 * styx telemetry status|on|off|preview|reset：查看和改匿名使用统计。
 * 开关和数据在 ~/.styxroom/telemetry（同一台电脑上的 Server、桌面端共用），Server 没在跑也能改；
 * 跑着的 Server 下次用到时按文件重新读，不用重启。CLI 自己从不往外发，只往本机队列里追加，由 Server
 * 每天跟心跳一起上报。
 */
import {
  TELEMETRY_DOCS_URL,
  appendTelemetryEvents,
  hourOf,
  readTelemetryState,
  resetTelemetryId,
  setTelemetryEnabled,
  telemetryBlocker,
  telemetryContext,
  telemetryDir,
  telemetryEndpoint,
  telemetryOutbox,
  telemetryRequestBody,
  telemetryRunMode,
  telemetrySite,
  type TelemetryBlocker,
  type TelemetryEventName,
  type TelemetryRunMode,
} from "./telemetry-core.js";

const BLOCKER_TEXT: Record<TelemetryBlocker, string> = {
  env: "environment variable STYXROOM_TELEMETRY=0 is set",
  do_not_track: "environment variable DO_NOT_TRACK is set",
  ci: "running in a CI environment",
  sandbox: "running in a sandbox preview",
  test: "running in a test environment",
};

const usage = `Usage:
  styx telemetry status   Show whether anonymous usage stats are on, and why
  styx telemetry on       Turn on
  styx telemetry off      Turn off, and delete data not yet sent
  styx telemetry preview  Print the data waiting to be sent (the raw JSON sent to the stats service, at most once a day)
  styx telemetry reset    Switch to a new random install ID, and delete data not yet sent

You can also set the environment variable STYXROOM_TELEMETRY=0 or DO_NOT_TRACK=1 to turn it off entirely.
Docs: ${TELEMETRY_DOCS_URL}`;

export type TelemetryCommandOptions = {
  env?: NodeJS.ProcessEnv;
  dir?: string;
  /** 这份 styxroom 的运行方式，决定用不用内置上报地址；默认按代码所在位置认 */
  runMode?: TelemetryRunMode;
  write?: (text: string) => void;
};

export function telemetryStatusText(
  env: NodeJS.ProcessEnv,
  dir: string,
  runMode: TelemetryRunMode = telemetryRunMode(import.meta.dirname, env),
): string {
  const blocker = telemetryBlocker(env);
  const { state, stored } = readTelemetryState(dir);
  const enabled = state.enabled !== false;
  const lines: string[] = [];
  if (blocker) {
    lines.push(`Anonymous usage stats: off (${BLOCKER_TEXT[blocker]})`);
    if (!enabled) lines.push("另外你也选了关闭。");
  } else if (!enabled) {
    lines.push("Anonymous usage stats: off (you turned it off, turn it on with styx telemetry on)");
  } else {
    const endpoint = telemetryEndpoint(env, runMode);
    lines.push(
      endpoint
        ? "Anonymous usage stats: on"
        : env.STYXROOM_TELEMETRY_URL?.trim()
          ? "Anonymous usage stats: on (STYXROOM_TELEMETRY_URL is not an http(s) address: only recorded locally, nothing is sent)"
          : "Anonymous usage stats: on (running from source does not report by default: only recorded locally, nothing is sent; to send, set STYXROOM_TELEMETRY_URL)",
    );
    if (endpoint)
      lines.push(
        `  Reporting to: ${endpoint.replace(/\/api\/batch$/, "")} (self-hosted Umami, at most once a day)`,
      );
    lines.push(
      `  Data waiting to send: ${telemetryOutbox(dir, state).length} items (view with styx telemetry preview)`,
    );
    lines.push(
      "  Turn off: styx telemetry off, or set the environment variable STYXROOM_TELEMETRY=0",
    );
  }
  if (stored)
    lines.push(
      `  Install ID: ${state.installId} (randomly generated, styx telemetry reset changes it)`,
    );
  lines.push(`  What is and is not collected: ${TELEMETRY_DOCS_URL}`);
  return lines.join("\n");
}

export function telemetryCommand(args: string[], options: TelemetryCommandOptions = {}): void {
  const env = options.env ?? process.env;
  const dir = options.dir ?? telemetryDir(env);
  const write = options.write ?? ((text: string) => console.log(text));
  const sub = args[0] ?? "status";
  if (sub === "--help" || sub === "-h" || sub === "help") {
    write(usage);
    return;
  }
  if (sub === "status") {
    write(telemetryStatusText(env, dir, options.runMode));
    return;
  }
  if (sub === "on" || sub === "off") {
    setTelemetryEnabled(dir, sub === "on");
    write(
      sub === "on"
        ? "Anonymous usage stats turned on. What is and is not collected: " + TELEMETRY_DOCS_URL
        : "Anonymous usage stats turned off, and data not yet sent has been deleted.",
    );
    const blocker = telemetryBlocker(env);
    if (sub === "on" && blocker)
      write(`But ${BLOCKER_TEXT[blocker]}, so nothing is recorded right now.`);
    return;
  }
  if (sub === "preview") {
    const blocker = telemetryBlocker(env);
    const { state, stored } = readTelemetryState(dir);
    if (blocker || state.enabled === false || !stored) {
      write(
        blocker
          ? `Anonymous usage stats is not recording (${BLOCKER_TEXT[blocker]}), nothing to send.`
          : state.enabled === false
            ? "Anonymous usage stats is off, nothing to send."
            : "No data waiting to be sent.",
      );
      return;
    }
    const queue = telemetryOutbox(dir, state);
    write(
      queue.length
        ? JSON.stringify(telemetryRequestBody(telemetrySite(env), state.installId, queue), null, 2)
        : "No data waiting to be sent.",
    );
    return;
  }
  if (sub === "reset") {
    const state = resetTelemetryId(dir);
    write(
      `Switched to a new install ID: ${state.installId}, and data not yet sent has been deleted.`,
    );
    return;
  }
  throw new Error(`未知的子命令：“telemetry ${sub}”。\n${usage}`);
}

/**
 * CLI 自己记一条事件（比如网页里点的 npm 更新，由 web-update 子进程完成）：只追加到本机队列，由 Server
 * 跟下一次心跳一起发。
 * 没开、被挡住时什么都不做；出任何错都吞掉，不影响命令本身。
 */
export function recordCliTelemetry(
  event: TelemetryEventName,
  props: Record<string, unknown>,
  options: { version: string; env?: NodeJS.ProcessEnv; dir?: string; now?: number },
): void {
  try {
    const env = options.env ?? process.env;
    if (telemetryBlocker(env)) return;
    const dir = options.dir ?? telemetryDir(env);
    const { state, stored } = readTelemetryState(dir);
    if (!stored || state.enabled === false) return;
    appendTelemetryEvents(dir, [
      {
        event,
        time: hourOf(options.now ?? Date.now()),
        context: telemetryContext({
          version: options.version,
          runMode: "npm",
          locale: state.uiLocale,
        }),
        props,
      },
    ]);
  } catch {
    // 统计出错不影响更新
  }
}
