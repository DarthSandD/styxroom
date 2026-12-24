/**
 * styx join --listen: the agent runs on a machine with a public address while Styx runs on a
 * machine without one (home, office LAN), so Styx connects in instead. This is the remote end
 * (the Styx end is in apps/server/src/agent-tunnels.ts, the protocol in agent-tunnel.ts):
 *
 * - Opens TLS + WebSocket on the --listen port (self-signed certificate, which Styx verifies
 *   against the fingerprint in the connection string) and waits for Styx to connect;
 * - Pairs the first time with a one-time pairing code, records the key Styx presents (hash
 *   only), and only accepts that Styx afterwards;
 * - When Styx assigns a room (grant), starts an ordinary styx join child process on this
 *   machine, with --server pointing at the forwarding port on the local loopback interface;
 *   every connection arriving on the forwarding port opens a stream in the tunnel to Styx. The
 *   agent itself is exactly like one that joined with styx join normally;
 * - State, certificate and pairing are stored under ~/.styxroom/remote-joins/listen/ (only
 *   readable by this user): visible in styx agents, stopped with styx leave NAME, and the
 *   connection string is regenerated with styx agents pair NAME.
 *
 * When Styx disconnects the agent process keeps running: it retries on its own while it cannot
 * connect, and works normally again once Styx reconnects, without losing sessions in progress.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import {
  createServer as createNetServer,
  isIP,
  type AddressInfo,
  type Server as NetServer,
  type Socket,
} from "node:net";
import { homedir, hostname, networkInterfaces } from "node:os";
import path from "node:path";
import WebSocket, { WebSocketServer, type RawData } from "ws";
import { assertRuntimeAccess } from "./responder.js";
import {
  CLOSE,
  MAX_MESSAGE_BYTES,
  TUNNEL_PATH,
  TUNNEL_PROTOCOL,
  TunnelMux,
  dialerMessageSchema,
  formatConnectionString,
  hashHiveKey,
  keepAlive,
  newPairCode,
  parseControl,
  type DialerMessage,
  type ListenerMessage,
  type TunnelAgent,
  type TunnelBridge,
  type TunnelStream,
} from "./agent-tunnel.js";
import { spawnBackground } from "./background-process.js";
import { runningCodeVersion } from "./code-version.js";
import { canonicalProvider } from "./pi-runtime.js";
import { ensureLoginRestore } from "./remote-join-autostart.js";
import { launchEnv, relaunchCommand } from "./remote-join-tracker.js";
import {
  HEARTBEAT_MS,
  STALE_MS,
  killTree,
  logTail,
  processAlive,
  remoteJoinsDir,
} from "./remote-joins.js";
import { generateSelfSignedCert, loadCert } from "./self-signed-cert.js";

/* ---------- Records (one per listener) ---------- */

export type ListenStopReason = "user" | "system" | "error";

export type ListenRecord = {
  version: 1;
  id: string;
  name: string;
  provider: string;
  access: string;
  model: string | null;
  cwd: string | null;
  /** Address and port being listened on */
  bind: string;
  port: number;
  /** Address written in the connection string */
  publicHost: string;
  /** Forwarding port on the local loopback interface: reused every time (agent session state is stored per server address, so a different port cannot resume earlier sessions) */
  loopPort: number;
  cert: string;
  key: string;
  fingerprint: string;
  /** The paired Styx: only the hash of the key it presented is stored */
  styx: {
    keyHash: string;
    name: string;
    version: string;
    pairedAt: string;
    /** When currently connected, the time it connected */
    connectedAt: string | null;
  } | null;
  /** Room Styx assigned (the token is never written to disk: Styx re-assigns it on every connection) */
  roomId: string | null;
  bridge: TunnelBridge["state"];
  pid: number | null;
  background: boolean;
  logFile: string | null;
  startedAt: string | null;
  updatedAt: string;
  stoppedAt: string | null;
  stopReason: ListenStopReason | null;
  /** Command used to restart it (styx agents start, or auto-restore after login) */
  launch: { command: string; args: string[]; cwd: string; env: Record<string, string> };
};

export type ListenView = {
  id: string;
  name: string;
  provider: string;
  access: string;
  address: string;
  status: "connected" | "listening" | "stopped";
  styx: string | null;
  roomId: string | null;
  bridge: TunnelBridge["state"];
  pid: number | null;
  background: boolean;
  logFile: string | null;
};

const ID_PATTERN = /^[0-9a-f]{16}$/;
export const LISTEN_NAME_PATTERN = /^[\p{L}\p{N}_.-]{1,32}$/u;
/** How long a pairing code stays valid */
export const PAIR_TTL_MS = 24 * 3600_000;

/** Records directory: listen/ under remote-joins (follows STYXROOM_REMOTE_JOINS_DIR when it is set) */
export function agentListenDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  return path.join(remoteJoinsDir(env, home), "listen");
}

export function listenId(name: string): string {
  return createHash("sha256")
    .update(`listen\n${name.toLocaleLowerCase()}`)
    .digest("hex")
    .slice(0, 16);
}

function file(dir: string, id: string, ext: "json" | "pair" | "stop" | "log"): string {
  if (!ID_PATTERN.test(id)) throw new Error(`Invalid id: ${id}`);
  return path.join(dir, `${id}.${ext}`);
}

export function listenLogFile(dir: string, id: string): string {
  return file(dir, id, "log");
}

function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}

function writeAtomic(target: string, content: string): void {
  const temp = `${target}.${process.pid}.tmp`;
  writeFileSync(temp, content, { mode: 0o600 });
  renameSync(temp, target);
}

export function readListenRecord(dir: string, id: string): ListenRecord | undefined {
  try {
    const value = JSON.parse(readFileSync(file(dir, id, "json"), "utf8")) as ListenRecord;
    return value && value.version === 1 && value.id === id ? value : undefined;
  } catch {
    return undefined;
  }
}

export function readListenRecords(dir: string): ListenRecord[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".json") && ID_PATTERN.test(name.slice(0, -5)))
    .map((name) => readListenRecord(dir, name.slice(0, -5)))
    .filter((record): record is ListenRecord => Boolean(record))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function writeListenRecord(dir: string, record: ListenRecord): void {
  ensureDir(dir);
  writeAtomic(file(dir, record.id, "json"), `${JSON.stringify(record, null, 2)}\n`);
}

export function findListenRecord(dir: string, query: string): ListenRecord | undefined {
  const value = query.trim();
  if (ID_PATTERN.test(value)) {
    const byId = readListenRecord(dir, value);
    if (byId) return byId;
  }
  return readListenRecord(dir, listenId(value));
}

/** The process is still alive and its heartbeat has not expired */
export function listenRunning(
  record: ListenRecord,
  options: { isAlive?: (pid: number) => boolean; now?: number } = {},
): boolean {
  if (!record.pid || record.stoppedAt) return false;
  const beat = Date.parse(record.updatedAt);
  if (!Number.isFinite(beat) || (options.now ?? Date.now()) - beat > STALE_MS) return false;
  return (options.isAlive ?? processAlive)(record.pid);
}

export function listenViewOf(
  record: ListenRecord,
  options: { isAlive?: (pid: number) => boolean; now?: number } = {},
): ListenView {
  const running = listenRunning(record, options);
  return {
    id: record.id,
    name: record.name,
    provider: record.provider,
    access: record.access,
    address: `${record.publicHost}:${record.port}`,
    status: !running ? "stopped" : record.styx?.connectedAt ? "connected" : "listening",
    styx: record.styx?.name ?? null,
    roomId: record.roomId,
    bridge: running ? record.bridge : "stopped",
    pid: running ? record.pid : null,
    background: record.background,
    logFile: record.logFile,
  };
}

/* ---------- Pairing code (its own file: styx agents pair writes it from another process, so it never races the listener writing records) ---------- */

type PairFile = { code: string; expiresAt: string };

export function readPair(dir: string, id: string, now = Date.now()): PairFile | undefined {
  try {
    const value = JSON.parse(readFileSync(file(dir, id, "pair"), "utf8")) as PairFile;
    if (typeof value?.code !== "string" || typeof value.expiresAt !== "string") return undefined;
    return Date.parse(value.expiresAt) > now ? value : undefined;
  } catch {
    return undefined;
  }
}

export function newPair(dir: string, id: string, ttlMs = PAIR_TTL_MS, now = Date.now()): PairFile {
  ensureDir(dir);
  const pair = { code: newPairCode(), expiresAt: new Date(now + ttlMs).toISOString() };
  writeAtomic(file(dir, id, "pair"), `${JSON.stringify(pair)}\n`);
  return pair;
}

function clearPair(dir: string, id: string): void {
  rmSync(file(dir, id, "pair"), { force: true });
}

/** Connection string: the line pasted into the Styx web UI; without a valid pairing code it carries no code (only good for checking the address and certificate, not for connecting) */
export function listenConnectionString(record: ListenRecord, pair: PairFile | undefined): string {
  return formatConnectionString({
    host: record.publicHost,
    port: record.port,
    fingerprint: record.fingerprint,
    ...(pair ? { code: pair.code } : {}),
    name: record.name,
    provider: record.provider,
  });
}

/* ---------- Stop requests ---------- */

export function requestListenStop(dir: string, id: string): void {
  ensureDir(dir);
  writeFileSync(file(dir, id, "stop"), String(Date.now()), { mode: 0o600 });
}

function listenStopRequested(dir: string, id: string): boolean {
  return existsSync(file(dir, id, "stop"));
}

function clearListenStop(dir: string, id: string): void {
  rmSync(file(dir, id, "stop"), { force: true });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Ask it to stop: write a stop request and wait for it to exit on its own (the agent goes offline cleanly first); force-kill on timeout */
export async function stopListener(
  dir: string,
  id: string,
  options: { timeoutMs?: number; isAlive?: (pid: number) => boolean } = {},
): Promise<ListenRecord | undefined> {
  const record = readListenRecord(dir, id);
  if (!record) return undefined;
  const isAlive = options.isAlive ?? processAlive;
  const pid = record.pid;
  if (pid && !record.stoppedAt && isAlive(pid)) {
    requestListenStop(dir, id);
    const deadline = Date.now() + (options.timeoutMs ?? 15_000);
    while (isAlive(pid) && Date.now() < deadline) await sleep(200);
    if (isAlive(pid)) {
      killTree(pid);
      const killDeadline = Date.now() + 3_000;
      while (isAlive(pid) && Date.now() < killDeadline) await sleep(100);
    }
  }
  clearListenStop(dir, id);
  const current = readListenRecord(dir, id);
  if (current && (!current.pid || current.pid === pid)) {
    current.pid = null;
    current.stoppedAt ??= new Date().toISOString();
    current.stopReason = "user";
    if (current.styx) current.styx.connectedAt = null;
    current.bridge = "stopped";
    writeListenRecord(dir, current);
  }
  return current;
}

/** Remove it from the records (certificate and pairing deleted too: listening again afterwards is a new remote, and Styx has to connect again) */
export function forgetListener(dir: string, id: string): void {
  for (const ext of ["json", "pair", "stop", "log"] as const)
    rmSync(file(dir, id, ext), { force: true });
}

/* ---------- Agent child process ---------- */

export type ListenGrant = { roomId: string; name: string; token: string };

type BridgeOptions = {
  launch: (grant: ListenGrant) => ChildProcess;
  onChange: (bridge: TunnelBridge) => void;
  log: (line: string) => void;
  restart: { minMs: number; maxMs: number };
  stopTimeoutMs: number;
  /** Child process output: by default written as-is to this process's stdout / stderr (which is the log file when running in the background) */
  output?: (chunk: Buffer, stream: "stdout" | "stderr") => void;
};

/** An exit after running this long does not count as a startup failure; the restart backoff starts over */
const HEALTHY_RUN_MS = 60_000;

/**
 * Watches the styx join child process started after Styx assigns a room: if the assigned room,
 * name or token changes, replace it; if it exits, restart with backoff; on revoke, unpair or
 * listener stop, shut it down cleanly (SIGTERM first so it goes offline, force-kill on timeout).
 */
export class BridgeSupervisor {
  private state: TunnelBridge["state"] = "waiting";
  private grant: ListenGrant | undefined;
  private child: ChildProcess | undefined;
  private readonly exited = new WeakSet<ChildProcess>();
  private error: string | undefined;
  private timer: NodeJS.Timeout | undefined;
  private attempts = 0;
  private startedAt = 0;
  private tail: string[] = [];
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly options: BridgeOptions) {}

  view(): TunnelBridge {
    return {
      state: this.state,
      ...(this.child?.pid && this.state === "running" ? { pid: this.child.pid } : {}),
      ...(this.error ? { error: this.error } : {}),
    };
  }

  /** Run with this grant; leave it alone when it matches the current one (Styx re-assigns on every connection) */
  ensure(grant: ListenGrant): Promise<void> {
    const current = this.grant;
    this.grant = grant;
    if (
      current &&
      current.roomId === grant.roomId &&
      current.name === grant.name &&
      current.token === grant.token
    ) {
      return this.queue;
    }
    return this.serial(async () => {
      await this.kill();
      this.attempts = 0;
      this.error = undefined;
      if (this.grant === grant) this.startChild();
    });
  }

  /** Stop the agent; with final the state is recorded as stopped (the listener itself is exiting), otherwise it goes back to waiting for Styx to assign again */
  stop(final = false): Promise<void> {
    this.grant = undefined;
    return this.serial(async () => {
      await this.kill();
      this.error = undefined;
      this.attempts = 0;
      this.set(final ? "stopped" : "waiting");
    });
  }

  private serial(task: () => Promise<void>): Promise<void> {
    const next = this.queue.then(task, task);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private set(state: TunnelBridge["state"]): void {
    this.state = state;
    this.options.onChange(this.view());
  }

  private remember(chunk: Buffer | string): void {
    const lines = chunk
      .toString()
      .split(/\r?\n/)
      .filter((line) => line.trim());
    this.tail.push(...lines);
    if (this.tail.length > 40) this.tail.splice(0, this.tail.length - 40);
  }

  private startChild(): void {
    const grant = this.grant;
    if (!grant) return;
    this.tail = [];
    let child: ChildProcess;
    try {
      child = this.options.launch(grant);
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      this.scheduleRestart();
      return;
    }
    this.child = child;
    this.startedAt = Date.now();
    const output =
      this.options.output ??
      ((chunk: Buffer, stream: "stdout" | "stderr") =>
        (stream === "stdout" ? process.stdout : process.stderr).write(chunk));
    child.stdout?.on("data", (chunk: Buffer) => {
      output(chunk, "stdout");
      this.remember(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      output(chunk, "stderr");
      this.remember(chunk);
    });
    child.once("spawn", () => {
      if (this.child === child && this.state === "starting") this.set("running");
    });
    child.once("error", (error) => {
      this.remember(error.message);
      this.onExit(child, null, null);
    });
    child.once("exit", (code, signal) => this.onExit(child, code, signal));
    this.set("starting");
  }

  private onExit(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exited.has(child)) return;
    this.exited.add(child);
    if (this.child !== child) return;
    this.child = undefined;
    // The grant was cleared: it was asked to stop (stop / grant-change kill already took over), it did not exit on its own
    if (!this.grant) return;
    if (Date.now() - this.startedAt > HEALTHY_RUN_MS) this.attempts = 0;
    const how = signal ? `ended by signal ${signal}` : `exit code ${code ?? "unknown"}`;
    this.error = this.tail.slice(-20).join("\n").slice(-4000) || `Agent process exited (${how})`;
    this.options.log(`[styx] Agent process exited (${how}); restarting shortly.`);
    this.scheduleRestart();
  }

  private scheduleRestart(): void {
    const { minMs, maxMs } = this.options.restart;
    const delay = Math.min(maxMs, minMs * 2 ** this.attempts);
    this.attempts += 1;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.serial(async () => {
        if (this.grant && !this.child) this.startChild();
      });
    }, delay);
    this.set("restarting");
  }

  private async kill(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const child = this.child;
    this.child = undefined;
    if (!child || this.exited.has(child) || child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    const gone = new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
      child.once("error", () => resolve());
    });
    // POSIX: SIGTERM lets styx join go offline cleanly (it leaves the room and ends the agent CLI first); Windows has no signals, so kill the whole process tree directly
    if (process.platform === "win32" && child.pid) killTree(child.pid);
    else child.kill("SIGTERM");
    const late = await Promise.race([
      gone.then(() => false),
      sleep(this.options.stopTimeoutMs).then(() => true),
    ]);
    if (late) {
      child.kill("SIGKILL");
      await Promise.race([gone, sleep(3_000)]);
    }
  }
}

/* ---------- Listening ---------- */

export type AgentListenerOptions = {
  dir: string;
  record: ListenRecord;
  agent: TunnelAgent;
  /** Start the agent: styx join --server <serverUrl> --room ... --name ..., token passed via environment variable */
  launch: (grant: ListenGrant, serverUrl: string) => ChildProcess;
  log?: (line: string) => void;
  output?: BridgeOptions["output"];
  restart?: { minMs: number; maxMs: number };
  helloTimeoutMs?: number;
  keepAliveMs?: number;
  stopPollMs?: number;
  heartbeatMs?: number;
  stopTimeoutMs?: number;
  pairTtlMs?: number;
};

type Active = { socket: WebSocket; mux: TunnelMux; stopKeepAlive: () => void };

function asBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

/** Whether a and b are identical (constant-time comparison, no early return by position) */
function sameSecret(a: string, b: string): boolean {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

function listen(server: NetServer | HttpsServer, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

function listenError(error: unknown, address: string): Error {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "EADDRINUSE")
    return new Error(`${address} is already in use by another program: pick another port`);
  if (code === "EACCES") {
    return new Error(
      `No permission to listen on ${address} (ports below 1024 need admin rights): pick a port above 1024`,
    );
  }
  if (code === "EADDRNOTAVAIL")
    return new Error(
      `This machine has no address ${address}: drop the address from --listen, or use one of this machine's network cards`,
    );
  return error instanceof Error ? error : new Error(String(error));
}

export class AgentListener {
  private server: HttpsServer | undefined;
  private wss: WebSocketServer | undefined;
  private loop: NetServer | undefined;
  private active: Active | undefined;
  private readonly bridge: BridgeSupervisor;
  private readonly timers: NodeJS.Timeout[] = [];
  private closing: Promise<void> | undefined;
  private readonly record: ListenRecord;
  private readonly log: (line: string) => void;
  /** A stop request from styx leave was received (called after it stops) */
  onStopped: ((reason: ListenStopReason) => void) | undefined;

  constructor(private readonly options: AgentListenerOptions) {
    this.record = options.record;
    this.log = options.log ?? ((line) => console.log(line));
    this.bridge = new BridgeSupervisor({
      launch: (grant) => options.launch(grant, this.serverUrl),
      log: this.log,
      restart: options.restart ?? { minMs: 1_000, maxMs: 60_000 },
      stopTimeoutMs: options.stopTimeoutMs ?? 8_000,
      ...(options.output ? { output: options.output } : {}),
      onChange: (bridge) => {
        this.record.bridge = bridge.state;
        this.save();
        this.send({ type: "status", bridge });
      },
    });
  }

  get port(): number {
    return (this.server?.address() as AddressInfo | null)?.port ?? this.record.port;
  }

  get serverUrl(): string {
    return `http://127.0.0.1:${this.record.loopPort}`;
  }

  get connected(): boolean {
    return Boolean(this.active);
  }

  async start(): Promise<void> {
    const { record } = this;
    // Forwarding port on the loopback interface: reuse the last one, pick another when taken (the agent cannot resume earlier sessions, but still works)
    const loop = createNetServer({ allowHalfOpen: true }, (socket) => this.forward(socket));
    try {
      await listen(loop, record.loopPort, "127.0.0.1");
    } catch (error) {
      if (record.loopPort === 0 || (error as NodeJS.ErrnoException).code !== "EADDRINUSE")
        throw error;
      await listen(loop, 0, "127.0.0.1");
    }
    this.loop = loop;
    record.loopPort = (loop.address() as AddressInfo).port;

    const server = createHttpsServer(
      { cert: record.cert, key: record.key },
      (_request, response) => {
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        response.end("StyxRoom agent listener\n");
      },
    );
    const wss = new WebSocketServer({ server, path: TUNNEL_PATH, maxPayload: MAX_MESSAGE_BYTES });
    wss.on("connection", (socket, request) => this.accept(socket, request.socket.remoteAddress));
    // TLS / HTTP errors before the handshake (port scans, wrong certificates) are ignored
    server.on("tlsClientError", () => undefined);
    try {
      await listen(server, record.port, record.bind);
    } catch (error) {
      await new Promise<void>((resolve) => loop.close(() => resolve()));
      throw listenError(error, `${record.bind}:${record.port}`);
    }
    this.server = server;
    this.wss = wss;
    record.port = this.port;

    const at = new Date().toISOString();
    record.pid = process.pid;
    record.startedAt = at;
    record.stoppedAt = null;
    record.stopReason = null;
    record.roomId = null;
    record.bridge = "waiting";
    if (record.styx) record.styx.connectedAt = null;
    clearListenStop(this.options.dir, record.id);
    this.save();

    const heartbeat = setInterval(() => this.save(), this.options.heartbeatMs ?? HEARTBEAT_MS);
    const stopPoll = setInterval(() => {
      if (!this.closing && listenStopRequested(this.options.dir, record.id)) {
        this.log(
          "[styx] Stop request received (styx leave); exiting after the agent goes offline cleanly.",
        );
        void this.stop("user").then(() => this.onStopped?.("user"));
      }
    }, this.options.stopPollMs ?? 1_000);
    this.timers.push(heartbeat, stopPoll);
  }

  /** Stop: the agent goes offline cleanly first, then Styx is told this side is exiting (Styx reconnects later), then the ports close */
  stop(reason: ListenStopReason): Promise<void> {
    this.closing ??= (async () => {
      for (const timer of this.timers) clearInterval(timer);
      await this.bridge.stop(true);
      const active = this.active;
      this.detach(false);
      if (active) {
        // Wait for the close handshake (at most 1 second) so Styx knows this was a clean exit and reconnects later, rather than a network drop
        const closed = new Promise<void>((resolve) => active.socket.once("close", () => resolve()));
        active.socket.close(CLOSE.shutdown, "shutdown");
        await Promise.race([closed, sleep(1_000)]);
      }
      for (const client of this.wss?.clients ?? []) client.terminate();
      await Promise.all([
        new Promise<void>((resolve) => (this.wss ? this.wss.close(() => resolve()) : resolve())),
        new Promise<void>((resolve) => {
          if (!this.server) return resolve();
          this.server.close(() => resolve());
          this.server.closeAllConnections?.();
        }),
        new Promise<void>((resolve) => (this.loop ? this.loop.close(() => resolve()) : resolve())),
      ]);
      const { record } = this;
      record.pid = null;
      record.stoppedAt = new Date().toISOString();
      record.stopReason = reason;
      record.roomId = null;
      if (record.styx) record.styx.connectedAt = null;
      this.save();
      clearListenStop(this.options.dir, record.id);
    })();
    return this.closing;
  }

  private save(): void {
    this.record.updatedAt = new Date().toISOString();
    try {
      writeListenRecord(this.options.dir, this.record);
    } catch (error) {
      this.log(
        `[styx] Cannot write the state file: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private send(message: ListenerMessage): void {
    if (this.active) this.sendTo(this.active.socket, message);
  }

  private sendTo(socket: WebSocket, message: ListenerMessage): void {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }

  private accept(socket: WebSocket, address: string | undefined): void {
    if (this.closing) {
      socket.close(CLOSE.shutdown, "shutdown");
      return;
    }
    let greeted = false;
    const timer = setTimeout(() => {
      if (!greeted) socket.close(CLOSE.protocol, "hello timeout");
    }, this.options.helloTimeoutMs ?? 15_000);
    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        if (this.active?.socket === socket) this.active.mux.receive(asBuffer(data));
        else socket.close(CLOSE.protocol, "not ready");
        return;
      }
      const message = parseControl(dialerMessageSchema, asBuffer(data).toString("utf8"));
      if (!message) {
        socket.close(CLOSE.protocol, "bad message");
        return;
      }
      if (message.type === "hello") {
        if (greeted) {
          socket.close(CLOSE.protocol, "duplicate hello");
          return;
        }
        greeted = true;
        clearTimeout(timer);
        this.hello(socket, message, address);
        return;
      }
      if (this.active?.socket !== socket) {
        socket.close(CLOSE.protocol, "not ready");
        return;
      }
      this.control(message);
    });
    socket.on("close", () => {
      clearTimeout(timer);
      if (this.active?.socket === socket) this.detach(true);
    });
    socket.on("error", () => undefined);
  }

  private hello(
    socket: WebSocket,
    message: Extract<DialerMessage, { type: "hello" }>,
    address: string | undefined,
  ): void {
    const { dir } = this.options;
    const { record } = this;
    const from = address ?? "unknown address";
    const reject = (
      code: "unauthorized" | "pair_expired" | "version",
      text: string,
      close: number,
    ) => {
      this.sendTo(socket, { type: "error", code, message: text });
      socket.close(close, code);
      this.log(`[styx] Rejected a connection from ${from}: ${text}`);
    };
    if (message.protocol !== TUNNEL_PROTOCOL) {
      return reject(
        "version",
        `styxroom versions do not match (protocol ${message.protocol}, this machine ${TUNNEL_PROTOCOL}): update both sides to the latest version`,
        CLOSE.protocol,
      );
    }
    const keyHash = hashHiveKey(message.key);
    const at = new Date().toISOString();
    let paired = false;
    if (message.pair !== undefined) {
      const pair = readPair(dir, record.id);
      if (!pair || !sameSecret(pair.code, message.pair)) {
        return reject(
          "unauthorized",
          `Pairing code is wrong, already used or expired: run styx agents pair ${record.name} on the remote machine to generate a new connection string`,
          CLOSE.unauthorized,
        );
      }
      clearPair(dir, record.id);
      const previous = record.styx;
      if (previous && !sameSecret(previous.keyHash, keyHash)) {
        // Pairing with a new Styx instead: disconnect the old one if connected, stop the agent running for it, and it can no longer connect
        const old = this.active;
        this.detach(false);
        old?.socket.close(CLOSE.unauthorized, "paired elsewhere");
        record.roomId = null;
        void this.bridge.stop();
        this.log(
          `[styx] Now paired with Styx "${message.styx.name}"; the previous "${previous.name}" can no longer connect.`,
        );
      }
      record.styx = {
        keyHash,
        name: message.styx.name,
        version: message.styx.version,
        pairedAt: at,
        connectedAt: null,
      };
      paired = true;
    } else if (!record.styx || !sameSecret(record.styx.keyHash, keyHash)) {
      return reject(
        "unauthorized",
        `This Styx is not paired with this machine (or the pairing was taken over by another Styx): run styx agents pair ${record.name} on the remote machine to generate a new connection string and connect again`,
        CLOSE.unauthorized,
      );
    }
    // The same Styx connected again (the previous connection is half-dead and not yet closed, or this pairing was copied elsewhere): the new one replaces the old
    if (this.active) {
      const old = this.active;
      this.detach(false);
      old.socket.close(CLOSE.replaced, "replaced");
    }
    const mux = new TunnelMux({
      opener: true,
      send: (frame, done) => {
        if (socket.readyState !== WebSocket.OPEN) {
          done?.(new Error("tunnel closed"));
          return;
        }
        socket.send(frame, { binary: true }, done);
      },
      onProtocolError: () => socket.close(CLOSE.protocol, "protocol error"),
    });
    this.active = {
      socket,
      mux,
      stopKeepAlive: keepAlive(socket, { intervalMs: this.options.keepAliveMs ?? 20_000 }),
    };
    record.styx = {
      ...record.styx!,
      name: message.styx.name,
      version: message.styx.version,
      connectedAt: at,
    };
    this.save();
    this.sendTo(socket, {
      type: "welcome",
      protocol: TUNNEL_PROTOCOL,
      agent: this.options.agent,
      paired,
      bridge: this.bridge.view(),
    });
    this.log(
      `[styx] Styx "${message.styx.name}" ${paired ? "paired and " : ""}connected (from ${from}).`,
    );
  }

  private control(message: DialerMessage): void {
    const { record } = this;
    switch (message.type) {
      case "grant":
        if (record.roomId !== message.roomId) {
          this.log(`[styx] Styx sent the agent into room #${message.roomId} as "${message.name}".`);
        }
        record.roomId = message.roomId;
        this.save();
        void this.bridge.ensure({
          roomId: message.roomId,
          name: message.name,
          token: message.token,
        });
        return;
      case "revoke":
        if (record.roomId)
          this.log(
            "[styx] Styx removed the agent from the room; waiting for it to assign another.",
          );
        record.roomId = null;
        this.save();
        void this.bridge.stop();
        return;
      case "unpair": {
        const active = this.active;
        this.detach(false);
        record.styx = null;
        record.roomId = null;
        this.save();
        void this.bridge.stop();
        active?.socket.close(CLOSE.unpaired, "unpaired");
        const pair = newPair(this.options.dir, record.id, this.options.pairTtlMs);
        this.log(
          `[styx] Styx unpaired; the agent is offline. To connect again, paste this line into the Styx web UI:\n${listenConnectionString(record, pair)}`,
        );
        return;
      }
      case "hello":
        return;
    }
  }

  private detach(log: boolean): void {
    const active = this.active;
    if (!active) return;
    this.active = undefined;
    active.stopKeepAlive();
    active.mux.close();
    if (this.record.styx) this.record.styx.connectedAt = null;
    this.save();
    if (log && !this.closing) {
      this.log(
        "[styx] Styx disconnected; waiting for it to reconnect (the agent process is kept and works normally once it is back).",
      );
    }
  }

  /** A connection arrived on the loopback forwarding port (an agent request for Styx): open a stream in the tunnel for it; drop it directly when Styx is not connected */
  private forward(socket: Socket): void {
    const mux = this.active?.mux;
    if (!mux) {
      socket.destroy();
      return;
    }
    let stream: TunnelStream;
    try {
      stream = mux.open();
    } catch {
      socket.destroy();
      return;
    }
    socket.on("error", () => stream.destroy());
    stream.on("error", () => socket.destroy());
    socket.on("close", () => stream.destroy());
    stream.on("close", () => socket.destroy());
    socket.pipe(stream);
    stream.pipe(socket);
  }
}

/* ---------- CLI: styx join --listen ---------- */

export const listenUsage = `
Usage (run on this machine, which has a public address, when Styx runs on a machine without one, so Styx can connect in):
  styx join --listen [address:]PORT --name NAME [--provider …] [--access …] [--cwd …] [other styx join options]

  --listen [address:]PORT  Wait for Styx to connect on this port (TLS, self-signed certificate); address defaults to 0.0.0.0 (all interfaces)
  --public-host HOST    Address written in the connection string (public IP or domain); defaults to this machine's network address.
                        A cloud server's public IP is not on its network card, so write it here
  --background          Run in the background: stays online after the terminal closes, logs go to ~/.styxroom/remote-joins/listen/

After starting it prints one connection string (styxroom-agent://…): paste it into the Styx web UI under "Settings → This computer → Remote agents" and pick a room.
Do not use --server, --room or --token: Styx decides the room and credentials. On a cloud server, open this port (TCP) in the security group.
  styx agents pair NAME   Generate a new connection string (pairing code valid 24 hours, single use; once the new string is used, the previously paired Styx can no longer connect)
  styx leave NAME         Stop listening, agent goes offline
`;

const SUPPORTED_PROVIDERS = new Set([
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
]);

/** Options only for the listener itself, not passed to the styx join child process */
const LISTEN_ONLY = new Set(["--listen", "--public-host", "--name"]);
/** Not allowed in --listen mode: Styx decides the room and credentials */
const FORBIDDEN = new Set(["--server", "--room", "--token"]);
/** Options read for validation and still passed to the child process */
const READ = new Set(["--provider", "--access", "--model", "--cwd"]);

export type ListenArgs = {
  bind: string;
  port: number;
  name: string;
  publicHost: string | undefined;
  background: boolean;
  provider: string;
  access: string;
  model: string | null;
  cwd: string | null;
  /** Arguments passed as-is to the styx join child process (excluding join itself, --server, --room and --name) */
  passthrough: string[];
};

/** Parse "PORT", "address:PORT" or "[IPv6]:PORT" */
export function parseListenAddress(value: string): { bind: string; port: number } {
  const text = value.trim();
  const match =
    /^(\d{1,5})$/.exec(text) ??
    /^\[([0-9A-Fa-f:.]+)\]:(\d{1,5})$/.exec(text) ??
    /^([^:\s]+):(\d{1,5})$/.exec(text);
  const port = Number(match?.[match.length === 2 ? 1 : 2]);
  const bind = match && match.length === 3 ? match[1]! : "0.0.0.0";
  if (!match || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(
      `Invalid --listen format: ${text} (write a port, e.g. --listen 7443, or address:port)`,
    );
  }
  return { bind, port };
}

export function parseListenArgs(args: readonly string[]): ListenArgs {
  const values = new Map<string, string>();
  const passthrough: string[] = [];
  let background = false;
  const rest = args[0] === "join" ? args.slice(1) : [...args];
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]!;
    if (arg === "--background" || arg === "--background=true") {
      background = true;
      continue;
    }
    const eq = arg.indexOf("=");
    const option = arg.startsWith("--") && eq > 0 ? arg.slice(0, eq) : arg;
    if (FORBIDDEN.has(option)) {
      throw new Error(
        `styx join --listen does not use ${option}: Styx decides the room and credentials. ${listenUsage}`,
      );
    }
    if (LISTEN_ONLY.has(option) || READ.has(option)) {
      const value = option === arg ? rest[index + 1] : arg.slice(eq + 1);
      if (value === undefined || (option === arg && value.startsWith("--"))) {
        throw new Error(`${option} needs a value after it. ${listenUsage}`);
      }
      if (option === arg) index += 1;
      values.set(option, value);
      if (READ.has(option)) passthrough.push(option, value);
      continue;
    }
    passthrough.push(arg);
  }
  const listenValue = values.get("--listen");
  if (!listenValue) throw new Error(`Missing --listen port. ${listenUsage}`);
  const { bind, port } = parseListenAddress(listenValue);
  const name = values.get("--name")?.trim();
  if (!name)
    throw new Error(
      `Missing --name: the agent's name in the room (Styx can change it when connecting). ${listenUsage}`,
    );
  if (!LISTEN_NAME_PATTERN.test(name)) {
    throw new Error(
      "name may only use letters, digits, underscore, dot and hyphen, up to 32 characters.",
    );
  }
  const provider = canonicalProvider(values.get("--provider") ?? "codex");
  if (!SUPPORTED_PROVIDERS.has(provider)) throw new Error(`Unsupported provider "${provider}".`);
  const access = values.get("--access") ?? "read-only";
  if (!["read-only", "workspace", "full"].includes(access)) {
    throw new Error(`Unsupported access "${access}"; available now: read-only, workspace, full.`);
  }
  assertRuntimeAccess(provider, access);
  const cwdValue = values.get("--cwd");
  if (access !== "read-only" && !cwdValue) {
    throw new Error(
      `--access ${access} also needs an explicit --cwd, so the wrong directory is never authorized.`,
    );
  }
  const cwd = cwdValue ? path.resolve(cwdValue) : null;
  if (cwd && (!existsSync(cwd) || !statSync(cwd).isDirectory())) {
    throw new Error(`cwd is not an accessible directory: ${cwd}`);
  }
  const publicHost = values.get("--public-host")?.trim() || undefined;
  if (
    publicHost !== undefined &&
    !/^[A-Za-z0-9.-]{1,253}$/.test(publicHost) &&
    isIP(publicHost) !== 6
  ) {
    throw new Error(
      `Invalid --public-host format: ${publicHost} (write a public IP or domain, no port)`,
    );
  }
  return {
    bind,
    port,
    name,
    publicHost,
    background,
    provider,
    access,
    model: values.get("--model") ?? null,
    cwd,
    passthrough,
  };
}

const PRIVATE_V4 = [
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^169\.254\./,
];

/** Default address in the connection string: when listening on a specific address, use it; otherwise take an IPv4 from the network cards, preferring a public one */
export function guessPublicHost(
  bind: string,
  interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces(),
): { host: string; private: boolean } {
  if (bind !== "0.0.0.0" && bind !== "::" && bind !== "") {
    return {
      host: bind,
      private: PRIVATE_V4.some((pattern) => pattern.test(bind)) || bind === "127.0.0.1",
    };
  }
  const addresses = Object.values(interfaces)
    .flat()
    .filter((item) => item && !item.internal && item.family === "IPv4")
    .map((item) => item!.address);
  const open = addresses.find((address) => !PRIVATE_V4.some((pattern) => pattern.test(address)));
  if (open) return { host: open, private: false };
  return { host: addresses[0] ?? hostname(), private: true };
}

function currentEntry(): { command: string; args: string[] } {
  return relaunchCommand({
    electron: Boolean(process.versions.electron),
    desktopCli: process.env.STYXROOM_LOCAL_AGENT_CLI,
    execPath: process.execPath,
    execArgv: process.execArgv,
    entry: process.argv[1],
  });
}

/** Marker for the background child process: it does not move itself to the background again */
const BACKGROUND_ENV = "STYXROOM_AGENT_LISTEN_BACKGROUND";

/** Read or create the record: certificate, pairing and forwarding port carry over from last time (if the certificate changes, Styx no longer recognizes it) */
export function prepareListenRecord(
  dir: string,
  args: ListenArgs,
  launch: ListenRecord["launch"],
  options: { background: boolean; logFile: string | null; log: (line: string) => void },
): ListenRecord {
  const id = listenId(args.name);
  const existing = readListenRecord(dir, id);
  let cert = existing ? { cert: existing.cert, key: existing.key, fingerprint: "" } : undefined;
  const fingerprint = cert ? loadCert(cert.cert, cert.key) : undefined;
  if (cert && fingerprint) cert.fingerprint = fingerprint;
  else {
    if (existing)
      options.log(
        "[styx] The stored certificate cannot be read or has expired; using a new one: Styx has to connect again.",
      );
    cert = generateSelfSignedCert({ commonName: `styxroom agent ${args.name}` });
  }
  const guessed = guessPublicHost(args.bind);
  const at = new Date().toISOString();
  return {
    version: 1,
    id,
    name: args.name,
    provider: args.provider,
    access: args.access,
    model: args.model,
    cwd: args.cwd,
    bind: args.bind,
    port: args.port,
    publicHost: args.publicHost ?? guessed.host,
    loopPort: existing?.loopPort ?? 0,
    cert: cert.cert,
    key: cert.key,
    fingerprint: cert.fingerprint,
    styx: existing && existing.fingerprint === cert.fingerprint ? existing.styx : null,
    roomId: null,
    bridge: "waiting",
    pid: null,
    background: options.background,
    logFile: options.logFile,
    startedAt: null,
    updatedAt: at,
    stoppedAt: null,
    stopReason: null,
    launch,
  };
}

/** Start the styx join --listen child process: styx join --server to the loopback forwarding port, token passed via environment variable, never in process arguments */
export function bridgeLauncher(input: {
  entry: { command: string; args: string[] };
  passthrough: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
}): (grant: ListenGrant, serverUrl: string) => ChildProcess {
  return (grant, serverUrl) => {
    const env: NodeJS.ProcessEnv = { ...(input.env ?? process.env) };
    for (const key of [
      BACKGROUND_ENV,
      "STYXROOM_REMOTE_JOIN_BACKGROUND",
      "STYXROOM_REMOTE_JOIN_LOG",
      "STYXROOM_REMOTE_JOIN_SELF_LOG",
    ]) {
      delete env[key];
    }
    return spawn(
      input.entry.command,
      [
        ...input.entry.args,
        "join",
        "--server",
        serverUrl,
        "--room",
        grant.roomId,
        "--name",
        grant.name,
        ...input.passthrough,
      ],
      {
        cwd: input.cwd,
        env: {
          ...env,
          STYXROOM_AGENT_TOKEN: grant.token,
          // Watched by this listener process: when it exits, the agent goes offline with it (it cannot connect once the forwarding port is gone), never left as an orphan
          STYXROOM_SUPERVISOR_PID: String(process.pid),
          STYXROOM_ORPHAN_GRACE_MS: "0",
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
  };
}

/** styx join --listen ... --background: start another copy with the same arguments in the background, and print the connection string once it starts listening */
async function startListenInBackground(
  dir: string,
  args: ListenArgs,
  argv: readonly string[],
): Promise<void> {
  const id = listenId(args.name);
  const existing = readListenRecord(dir, id);
  if (existing && listenRunning(existing)) {
    throw new Error(
      `${args.name} is already listening (process ${existing.pid}). Stop it first with styx leave ${args.name}, or check with styx agents.`,
    );
  }
  ensureDir(dir);
  const logFile = listenLogFile(dir, id);
  const entry = currentEntry();
  const childArgs = [
    ...entry.args,
    ...argv.filter((arg) => arg !== "--background" && arg !== "--background=true"),
  ];
  const pid = await launchListenProcess(dir, id, {
    command: entry.command,
    args: childArgs,
    cwd: process.cwd(),
  });
  const deadline = Date.now() + 20_000;
  let record: ListenRecord | undefined;
  while (Date.now() < deadline) {
    record = readListenRecord(dir, id);
    if (record?.pid === pid && record.startedAt) break;
    if (!processAlive(pid)) {
      const tail = logTail(logFile);
      throw new Error(
        `${args.name} exited after starting in the background. Log: ${logFile}${tail ? `\n${tail}` : ""}`,
      );
    }
    await sleep(200);
  }
  if (!record || record.pid !== pid) {
    console.log(
      `[styx] ${args.name} started in the background (process ${pid}) and is not listening yet; check later with styx agents. Log: ${logFile}`,
    );
    return;
  }
  const guessed = args.publicHost === undefined ? guessPublicHost(args.bind) : undefined;
  printBanner(dir, record, { background: true, privateHost: guessed?.private ?? false });
}

async function launchListenProcess(
  dir: string,
  id: string,
  launch: { command: string; args: string[]; cwd: string; env?: NodeJS.ProcessEnv },
): Promise<number> {
  const logFile = listenLogFile(dir, id);
  clearListenStop(dir, id);
  const logFd = openSync(logFile, "a", 0o600);
  try {
    writeFileSync(logFd, `\n[styx] ${new Date().toISOString()} started in background\n`);
    const launched = spawnBackground(launch.command, launch.args, {
      cwd: existsSync(launch.cwd) ? launch.cwd : homedir(),
      env: {
        ...(launch.env ?? process.env),
        [BACKGROUND_ENV]: "1",
        STYXROOM_REMOTE_JOIN_LOG: logFile,
        // On Windows it runs in its own hidden console, writing its own log output (see self-log.ts)
        ...(process.platform === "win32" ? { STYXROOM_REMOTE_JOIN_SELF_LOG: "1" } : {}),
      },
      logFd,
      windowsOwnConsole: true,
    });
    return await launched.pid;
  } finally {
    closeSync(logFd);
  }
}

/** Restart a stopped listener (styx agents start, or auto-restore after login): reuse the original command, run in the background */
export async function restartListener(dir: string, record: ListenRecord): Promise<number> {
  if (listenRunning(record))
    throw new Error(`${record.name} is already listening (process ${record.pid}).`);
  const launch = record.launch;
  const args = launch.args.filter((arg) => arg !== "--background" && arg !== "--background=true");
  return launchListenProcess(dir, record.id, {
    command: launch.command,
    args,
    cwd: launch.cwd,
    env: { ...process.env, ...launch.env },
  });
}

/** Auto-restore after login: running in the background, not stopped manually by a person */
export async function restoreListeners(
  dir: string,
  log: (line: string) => void = (line) => console.log(line),
): Promise<{ restored: string[]; failed: { name: string; error: string }[] }> {
  const result = { restored: [] as string[], failed: [] as { name: string; error: string }[] };
  for (const record of readListenRecords(dir)) {
    if (!record.background || record.stopReason === "user" || listenRunning(record)) continue;
    try {
      const pid = await restartListener(dir, record);
      result.restored.push(record.name);
      log(`[styx] ${record.name}: listening again (background process ${pid}).`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result.failed.push({ name: record.name, error: message });
      log(`[styx] ${record.name}: could not start listening again: ${message}`);
    }
  }
  return result;
}

function printBanner(
  dir: string,
  record: ListenRecord,
  options: { background: boolean; privateHost?: boolean },
): void {
  const pair = readPair(dir, record.id);
  const where = `port ${record.port} on ${record.bind === "0.0.0.0" ? "all interfaces" : record.bind}`;
  console.log(
    `[styx] ${record.name} (${record.provider}, ${record.access}) ${options.background ? `is running in the background (process ${record.pid}), ` : ""}waiting for Styx to connect on ${where}.`,
  );
  if (pair) {
    console.log(
      '[styx] Paste the line below into the Styx web UI under "Settings → This computer → Remote agents" and pick a room:',
    );
    console.log(`\n  ${listenConnectionString(record, pair)}\n`);
    console.log(
      `[styx] The pairing code in the connection string is single use, valid until ${new Date(pair.expiresAt).toLocaleString()}; after it expires or is used, run styx agents pair ${record.name} to generate a new one.`,
    );
    if (record.styx) {
      console.log(
        `[styx] Currently paired with Styx "${record.styx.name}"; once this connection string is used, it can no longer connect.`,
      );
    }
  } else if (record.styx) {
    console.log(
      `[styx] Paired with Styx "${record.styx.name}"; waiting for it to connect. To switch to another Styx: styx agents pair ${record.name}`,
    );
  }
  if (options.privateHost) {
    console.log(
      `[styx] ${record.publicHost} in the connection string is a private address: when Styx is not on the same private network, add --public-host with this machine's public IP or domain.`,
    );
  }
  console.log(
    `[styx] On a cloud server, remember to allow TCP ${record.port} in the security group / firewall.`,
  );
  if (options.background) {
    console.log(`[styx] Log: ${record.logFile ?? listenLogFile(dir, record.id)}`);
    console.log(`[styx] View: styx agents; stop: styx leave ${record.name}`);
  } else {
    console.log(
      "[styx] Press Ctrl+C to stop; to stay online after closing the terminal, add --background to run in the background.",
    );
  }
}

/** styx join --listen … */
export async function listenCommand(
  argv: readonly string[],
  dir = agentListenDir(),
): Promise<void> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(listenUsage);
    return;
  }
  const args = parseListenArgs(argv);
  const backgroundChild = process.env[BACKGROUND_ENV] === "1";
  delete process.env[BACKGROUND_ENV];
  if (args.background && !backgroundChild) return startListenInBackground(dir, args, argv);

  const id = listenId(args.name);
  const existing = readListenRecord(dir, id);
  if (existing && existing.pid !== process.pid && listenRunning(existing)) {
    throw new Error(
      `${args.name} is already listening (process ${existing.pid}). Stop it first with styx leave ${args.name}, or check with styx agents.`,
    );
  }
  const entry = currentEntry();
  const launch: ListenRecord["launch"] = {
    command: entry.command,
    args: [
      ...entry.args,
      ...argv.filter((arg) => arg !== "--background" && arg !== "--background=true"),
    ],
    cwd: process.cwd(),
    env: launchEnv(process.env),
  };
  const logFile = backgroundChild
    ? (process.env.STYXROOM_REMOTE_JOIN_LOG ?? listenLogFile(dir, id))
    : null;
  delete process.env.STYXROOM_REMOTE_JOIN_LOG;
  const record = prepareListenRecord(dir, args, launch, {
    background: backgroundChild || args.background,
    logFile,
    log: (line) => console.log(line),
  });
  if (!record.styx && !readPair(dir, id)) newPair(dir, id);
  const version = runningCodeVersion().package;
  const listener = new AgentListener({
    dir,
    record,
    agent: {
      name: args.name,
      provider: args.provider,
      access: args.access,
      model: args.model,
      version: version.slice(0, 64),
      host: hostname().slice(0, 255),
    },
    launch: bridgeLauncher({
      entry,
      passthrough: args.passthrough,
      cwd: process.cwd(),
    }),
  });
  await listener.start();
  const exit = (code: number) => {
    // Wait for earlier output to flush before exiting
    process.stderr.write("", () => process.stdout.write("", () => process.exit(code)));
  };
  listener.onStopped = () => exit(0);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      console.log("[styx] Stopping: exiting after the agent goes offline cleanly.");
      void listener.stop(signal === "SIGINT" ? "user" : "system").finally(() => exit(0));
    });
  }
  if (backgroundChild) {
    // Running in the background: register a login item, so styx agents restore restarts listening after the computer reboots
    const login = ensureLoginRestore(remoteJoinsDir(), [entry.command, ...entry.args]);
    if (login.status === "registered")
      console.log(
        `[styx] Login item registered; listening restarts automatically after the computer reboots: ${login.file}`,
      );
    else if (login.status === "failed")
      console.warn(`[styx] Could not register a login item (${login.file}): ${login.error}`);
  }
  if (!backgroundChild) {
    const guessed = args.publicHost === undefined ? guessPublicHost(args.bind) : undefined;
    printBanner(dir, record, { background: false, privateHost: guessed?.private ?? false });
  } else {
    // The background process's output goes to the log: the foreground command that started it prints the connection string, so only one line is logged here
    console.log(
      `[styx] ${new Date().toISOString()} started listening on ${record.bind}:${record.port} (process ${process.pid}).`,
    );
  }
}

/** Whether this is styx join --listen (cli.ts routes on this) */
export function isListenJoin(argv: readonly string[]): boolean {
  return argv.some((arg) => arg === "--listen" || arg.startsWith("--listen="));
}
