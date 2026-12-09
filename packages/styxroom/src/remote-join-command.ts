/**
 * styx agents / styx leave：查看、停止、重新上线、移除本机带到别人房间的 Agent（清单见 remote-joins.ts）。
 */
import { parseArgs } from "node:util";
import {
  agentListenDir,
  findListenRecord,
  forgetListener,
  listenConnectionString,
  listenRunning,
  listenViewOf,
  newPair,
  readListenRecords,
  restartListener,
  restoreListeners,
  stopListener,
  type ListenRecord,
  type ListenView,
} from "./agent-listen.js";
import {
  disableLoginRestore,
  enableLoginRestore,
  loginRestoreNote,
  loginRestoreState,
  restoreRemoteJoins,
} from "./remote-join-autostart.js";
import { relaunchCommand } from "./remote-join-tracker.js";
import {
  findRecord,
  forgetRemoteJoin,
  leaveRemoteRoom,
  listRemoteJoins,
  readRecords,
  readToken,
  remoteJoinsDir,
  restartRemoteJoin,
  stopRemoteJoin,
  viewOf,
  waitForOnline,
  type RemoteJoinRecord,
  type RemoteJoinView,
} from "./remote-joins.js";

export const agentsUsage = `
Usage:
  styx agents [--json]          List Agents this machine brought to other rooms (server, room, name, runtime, process, online or not)
  styx agents start NAME|ID     Bring back online (runs in the background, reuses the original arguments)
  styx agents restore           Bring back online all that run in the background and were not stopped manually (runs automatically after logging in to this computer)
  styx agents autostart on|off|status
                                Bring back online automatically after the computer restarts: on by default when running in the background, off turns it off
  styx agents forget NAME|ID    Remove from the list (only when offline; take it offline first with styx leave)
  styx leave NAME|ID            Take it offline (process exits, stays in the list, can bring back with styx agents start)
  styx leave NAME|ID --leave-room
                                Take offline and leave the other room (an Agent brought in as a guest), removes it from the list
  styx leave --all [--leave-room]
                                Take all offline

Listeners waiting for Styx to connect (styx join --listen, for when Styx runs on a machine with no public address) are also listed in styx agents:
  styx agents pair NAME         Generate a new connection string (pairing code valid 24 hours, single use)
  styx agents start NAME        Start listening again (runs in the background)
  styx leave NAME               Stop listening, agent goes offline
  styx agents forget NAME       Remove it (certificate and pairing are deleted too; Styx has to connect again)
`;

const STATUS_LABEL: Record<RemoteJoinView["status"], string> = {
  online: "online",
  connecting: "connecting",
  stopped: "offline",
};

export function formatJoins(joins: RemoteJoinView[]): string {
  if (joins.length === 0) {
    return "This machine has not brought any Agent to another room yet. Bring one in with styx join --server … --background.";
  }
  const lines = joins.map((join) => {
    const room = join.roomId ? `#${join.roomId}` : "all rooms";
    const where = `${join.server} ${room}`;
    const process = join.pid
      ? `process ${join.pid}${join.background ? " (background)" : " (foreground terminal)"}`
      : "";
    return [
      `${STATUS_LABEL[join.status]}  ${join.name}（${join.runtime}）  ${where}`,
      `    id ${join.id}${process ? `  ${process}` : ""}${join.logFile ? `  log ${join.logFile}` : ""}`,
      ...(join.status === "stopped" && join.lastError ? [`    last exit: ${join.lastError}`] : []),
    ].join("\n");
  });
  return lines.join("\n");
}

const LISTEN_STATUS_LABEL: Record<ListenView["status"], string> = {
  connected: "Styx connected",
  listening: "waiting for Styx",
  stopped: "stopped",
};

export function formatListeners(listeners: ListenView[]): string {
  return listeners
    .map((item) => {
      const styx = item.styx ? `Styx "${item.styx}"` : "not paired yet";
      const room = item.status === "connected" && item.roomId ? ` #${item.roomId}` : "";
      const process = item.pid
        ? `process ${item.pid}${item.background ? " (background)" : " (foreground terminal)"}`
        : "";
      return [
        `${LISTEN_STATUS_LABEL[item.status]}  ${item.name} (${item.provider})  listening ${item.address}  ${styx}${room}`,
        `    id ${item.id}${process ? `  ${process}` : ""}${item.logFile ? `  log ${item.logFile}` : ""}`,
      ].join("\n");
    })
    .join("\n");
}

function requireRecord(dir: string, query: string | undefined): RemoteJoinRecord {
  if (!query) throw new Error(`Missing Agent name or id. ${agentsUsage}`);
  const record = findRecord(dir, query);
  if (!record) throw new Error(`No ${query} in the list. Use styx agents to view.`);
  return record;
}

export async function agentsCommand(
  args: string[],
  dir = remoteJoinsDir(),
  listenDir = agentListenDir(),
): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: { json: { type: "boolean", default: false }, help: { type: "boolean", short: "h" } },
  });
  if (parsed.values.help) {
    console.log(agentsUsage);
    return;
  }
  const [sub, query] = parsed.positionals;
  if (!sub || sub === "list") {
    const joins = listRemoteJoins(dir);
    const listeners = readListenRecords(listenDir).map((record) => listenViewOf(record));
    if (parsed.values.json) {
      console.log(JSON.stringify({ joins, listeners }));
      return;
    }
    console.log(
      joins.length === 0 && listeners.length > 0
        ? "This machine has not brought any Agent to another room yet."
        : formatJoins(joins),
    );
    if (listeners.length > 0) {
      console.log(
        `\nWaiting for Styx to connect (styx join --listen):\n${formatListeners(listeners)}`,
      );
    }
    return;
  }
  if (sub === "pair") {
    const record = requireListener(listenDir, query);
    const pair = newPair(listenDir, record.id);
    console.log(
      '[styx] New connection string (paste it into the Styx web UI under "Settings -> This computer -> Remote agents"):',
    );
    console.log(`\n  ${listenConnectionString(record, pair)}\n`);
    console.log(
      `[styx] The pairing code is single use, valid until ${new Date(pair.expiresAt).toLocaleString()}.` +
        (record.styx
          ? ` Once it is used, the previously paired Styx "${record.styx.name}" can no longer connect.`
          : ""),
    );
    if (!listenRunning(record)) {
      console.log(
        `[styx] ${record.name} is not listening right now: start it first with styx agents start ${record.name}.`,
      );
    }
    return;
  }
  const listener =
    query && !findRecord(dir, query) ? findListenRecord(listenDir, query) : undefined;
  if (listener && sub === "start") {
    const pid = await restartListener(listenDir, listener);
    console.log(
      `[styx] ${listener.name} is listening again in the background (process ${pid}), waiting for Styx to connect.`,
    );
    console.log(`[styx] Log: ${listener.logFile ?? "(none)"}`);
    return;
  }
  if (listener && (sub === "forget" || sub === "remove")) {
    if (listenRunning(listener)) {
      throw new Error(
        `${listener.name} is still listening; run styx leave ${listener.name} first.`,
      );
    }
    forgetListener(listenDir, listener.id);
    console.log(`[styx] Removed ${listener.name} (certificate and pairing deleted too).`);
    return;
  }
  if (sub === "start") {
    const record = requireRecord(dir, query);
    const pid = await restartRemoteJoin(dir, record.id);
    const result = await waitForOnline(dir, record.id, pid, 30_000);
    if (result === "exited") {
      throw new Error(`${record.name} 启动后退出了，日志：${record.logFile ?? "（无）"}`);
    }
    console.log(
      result === "online"
        ? `[styx] ${record.name} 已重新上线（后台进程 ${pid}）。`
        : `[styx] ${record.name} 已在后台启动（进程 ${pid}），还在连接。`,
    );
    const note = record.launch
      ? loginRestoreNote(dir, [record.launch.command, ...record.launch.args])
      : undefined;
    if (note) console.log(note);
    return;
  }
  if (sub === "restore") {
    const result = await restoreRemoteJoins({ dir });
    const listeners = await restoreListeners(listenDir);
    if (result.failed.length > 0 || listeners.failed.length > 0) process.exitCode = 1;
    return;
  }
  if (sub === "autostart") {
    autostartSub(dir, query);
    return;
  }
  if (sub === "forget" || sub === "remove") {
    const record = requireRecord(dir, query);
    if (viewOf(record).status !== "stopped") {
      throw new Error(`${record.name} 还在线，先运行 styx leave ${record.name}。`);
    }
    forgetRemoteJoin(dir, record.id);
    console.log(`[styx] 已从清单里删掉 ${record.name}。`);
    return;
  }
  throw new Error(`未知的子命令：“agents ${sub}”。${agentsUsage}`);
}

/** 当前这份 styxroom 的启动命令（不含子命令）：登录项里用 */
function currentEntry(): string[] {
  const entry = relaunchCommand({
    electron: Boolean(process.versions.electron),
    desktopCli: process.env.STYXROOM_LOCAL_AGENT_CLI,
    execPath: process.execPath,
    execArgv: process.execArgv,
    entry: process.argv[1],
  });
  return [entry.command, ...entry.args];
}

function autostartSub(dir: string, action: string | undefined): void {
  const entry = currentEntry();
  if (action === "status" || !action) {
    const state = loginRestoreState(dir, entry);
    console.log(
      state.off
        ? "[styx] 电脑重启后自动重新上线：已关闭（styx agents autostart on 重新打开）。"
        : state.installed
          ? `[styx] 电脑重启后自动重新上线：已开启（${state.file}）。登录后会把后台运行、不是手动停的 Agent 连回去。`
          : "[styx] 电脑重启后自动重新上线：还没登记。下次在后台运行 Agent（styx join --background、styx agents start）时自动登记。",
    );
    return;
  }
  if (action === "off") {
    const { removed } = disableLoginRestore(dir, entry);
    console.log(
      `[styx] 已关闭：电脑重启后不再自动重新上线${removed ? `，删除了 ${removed}` : ""}。之后在后台运行也不会再登记。`,
    );
    return;
  }
  if (action === "on") {
    const result = enableLoginRestore(dir, entry);
    if (result.status === "skipped") {
      throw new Error(
        "从仓库源码运行、或改了清单目录（STYXROOM_REMOTE_JOINS_DIR）时不支持，请用发布的 styxroom 包。",
      );
    }
    if (result.status === "failed")
      throw new Error(`没能登记登录项（${result.file}）：${result.error}`);
    console.log(
      `[styx] 已开启：登录这台电脑后自动把后台运行、不是手动停的 Agent 连回去（${"file" in result ? result.file : ""}）。`,
    );
    return;
  }
  throw new Error(`未知的子命令：“agents autostart ${action}”。${agentsUsage}`);
}

export type LeaveResult = { left: boolean; leaveError?: string };

/** 离线；leaveRoom 时再请对方 Server 把它移出房间，并从清单里删掉 */
export async function leaveOne(
  dir: string,
  record: RemoteJoinRecord,
  leaveRoom: boolean,
  fetchImpl: typeof fetch = fetch,
): Promise<LeaveResult> {
  await stopRemoteJoin(dir, record.id);
  if (!leaveRoom) return { left: false };
  const token = readToken(dir, record.id);
  const result = token
    ? await leaveRemoteRoom(record.server, token, fetchImpl)
    : ({ left: false, error: "没有记下这个 Agent 的 token" } as const);
  forgetRemoteJoin(dir, record.id);
  return result.left ? { left: true } : { left: false, leaveError: result.error };
}

function requireListener(dir: string, query: string | undefined): ListenRecord {
  if (!query) throw new Error(`Missing Agent name or id. ${agentsUsage}`);
  const record = findListenRecord(dir, query);
  if (!record)
    throw new Error(
      `No listener named ${query} (started with styx join --listen). Use styx agents to view.`,
    );
  return record;
}

export async function leaveCommand(
  args: string[],
  dir = remoteJoinsDir(),
  listenDir = agentListenDir(),
): Promise<void> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      all: { type: "boolean", default: false },
      "leave-room": { type: "boolean", default: false },
      help: { type: "boolean", short: "h" },
    },
  });
  if (parsed.values.help) {
    console.log(agentsUsage);
    return;
  }
  const leaveRoom = parsed.values["leave-room"];
  const query = parsed.positionals[0];
  const listener =
    !parsed.values.all && query && !findRecord(dir, query)
      ? findListenRecord(listenDir, query)
      : undefined;
  if (listener) {
    await stopListener(listenDir, listener.id);
    console.log(
      `[styx] ${listener.name} stopped listening, agent is offline. Start again: styx agents start ${listener.name}`,
    );
    return;
  }
  let stoppedListeners = 0;
  if (parsed.values.all) {
    for (const record of readListenRecords(listenDir).filter((item) => listenRunning(item))) {
      await stopListener(listenDir, record.id);
      stoppedListeners += 1;
      console.log(`[styx] ${record.name} stopped listening.`);
    }
  }
  const targets = parsed.values.all
    ? readRecords(dir).filter((record) => leaveRoom || viewOf(record).status !== "stopped")
    : [requireRecord(dir, parsed.positionals[0])];
  if (targets.length === 0) {
    if (stoppedListeners === 0) console.log("[styx] No Agents are online.");
    return;
  }
  for (const record of targets) {
    const result = await leaveOne(dir, record, leaveRoom);
    if (!leaveRoom) {
      console.log(`[styx] ${record.name} 已离线。重新上线：styx agents start ${record.name}`);
    } else if (result.left) {
      console.log(`[styx] ${record.name} 已离线并退出了 ${record.server} 的房间。`);
    } else {
      console.log(`[styx] ${record.name} 已离线，但没能退出房间：${result.leaveError}`);
    }
  }
}
