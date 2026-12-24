import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import {
  AgentListener,
  guessPublicHost,
  listenId,
  listenViewOf,
  newPair,
  parseListenAddress,
  parseListenArgs,
  prepareListenRecord,
  readListenRecord,
  readPair,
  requestListenStop,
  type ListenGrant,
} from "./agent-listen.js";
import {
  CLOSE,
  TUNNEL_PATH,
  TUNNEL_PROTOCOL,
  TunnelMux,
  newHiveKey,
  parseConnectionString,
  type DialerMessage,
  type ListenerMessage,
} from "./agent-tunnel.js";
import { listenConnectionString } from "./agent-listen.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "styx-listen-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function until<T>(check: () => T | undefined | false, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Stand-in for the agent child process: requests Styx with the token every 50ms and prints the result; with FAIL=1 it prints a line first, then exits */
const AGENT_SCRIPT = `
const url = process.argv[1];
if (process.env.FAIL === "1") { console.error("boom: cannot start"); process.exit(3); }
const tick = async () => {
  try {
    const response = await fetch(url + "/ping", { headers: { authorization: "Bearer " + process.env.STYXROOM_AGENT_TOKEN } });
    console.log("status " + response.status);
  } catch (error) { console.log("fail " + error.message); }
};
setInterval(tick, 50);
process.on("SIGTERM", () => { console.log("bye"); process.exit(0); });
`;

type Setup = {
  dir: string;
  listener: AgentListener;
  launches: ListenGrant[];
  serverUrls: string[];
  failNext: { value: boolean };
};

async function setup(): Promise<Setup> {
  const dir = tempDir();
  const args = parseListenArgs([
    "join",
    "--listen",
    "127.0.0.1:0",
    "--name",
    "cloud-echo",
    "--provider",
    "echo",
  ]);
  const record = prepareListenRecord(
    dir,
    args,
    { command: process.execPath, args: [], cwd: dir, env: {} },
    { background: false, logFile: null, log: () => undefined },
  );
  newPair(dir, record.id);
  const launches: ListenGrant[] = [];
  const serverUrls: string[] = [];
  const failNext = { value: false };
  const listener = new AgentListener({
    dir,
    record,
    agent: {
      name: "cloud-echo",
      provider: "echo",
      access: "read-only",
      model: null,
      version: "9.9.9",
      host: "cloud-box",
    },
    launch: (grant, serverUrl) => {
      launches.push(grant);
      serverUrls.push(serverUrl);
      const fail = failNext.value;
      failNext.value = false;
      return spawn(process.execPath, ["-e", AGENT_SCRIPT, serverUrl], {
        env: { ...process.env, STYXROOM_AGENT_TOKEN: grant.token, FAIL: fail ? "1" : "0" },
        stdio: ["ignore", "pipe", "pipe"],
      });
    },
    log: () => undefined,
    output: () => undefined,
    restart: { minMs: 30, maxMs: 120 },
    stopPollMs: 50,
    stopTimeoutMs: 2_000,
  });
  await listener.start();
  cleanups.push(() => listener.stop("user"));
  return { dir, listener, launches, serverUrls, failNext };
}

/** Fake Styx: connects, presents the key (with the pairing code the first time), and hands requests arriving through the tunnel to an HTTP service */
class FakeHive {
  readonly controls: ListenerMessage[] = [];
  readonly requests: { url: string; authorization: string | undefined }[] = [];
  closed: { code: number } | undefined;
  private constructor(
    readonly socket: WebSocket,
    readonly http: Server,
    readonly mux: TunnelMux,
  ) {}

  static async connect(
    listener: AgentListener,
    hello: { key: string; pair?: string; protocol?: number },
  ): Promise<FakeHive> {
    const requests: FakeHive["requests"] = [];
    const http = createServer((request: IncomingMessage, response) => {
      requests.push({ url: request.url ?? "", authorization: request.headers.authorization });
      response.end("pong");
    });
    const socket = new WebSocket(`wss://127.0.0.1:${listener.port}${TUNNEL_PATH}`, {
      rejectUnauthorized: false,
    });
    const mux = new TunnelMux({
      opener: false,
      send: (frame, done) => socket.send(frame, { binary: true }, done),
      onStream: (stream) => http.emit("connection", stream),
    });
    const styx = new FakeHive(socket, http, mux);
    (styx as { requests: FakeHive["requests"] }).requests = requests;
    socket.on("message", (data, isBinary) => {
      if (isBinary) mux.receive(data as Buffer);
      else styx.controls.push(JSON.parse(data.toString()) as ListenerMessage);
    });
    socket.on("close", (code) => {
      styx.closed = { code };
      mux.close();
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    styx.send({
      type: "hello",
      protocol: hello.protocol ?? TUNNEL_PROTOCOL,
      key: hello.key,
      ...(hello.pair ? { pair: hello.pair } : {}),
      styx: { name: "rd-mac", version: "1.0.0" },
    });
    cleanups.push(() => {
      socket.terminate();
      http.close();
    });
    return styx;
  }

  send(message: DialerMessage) {
    this.socket.send(JSON.stringify(message));
  }

  welcome() {
    return until(() => this.controls.find((item) => item.type === "welcome"));
  }

  lastBridge() {
    for (let index = this.controls.length - 1; index >= 0; index -= 1) {
      const item = this.controls[index]!;
      if (item.type === "status" || item.type === "welcome") return item.bridge;
    }
    return undefined;
  }
}

describe("styx join --listen arguments", () => {
  it.each(["mcode", "hermes"])(
    "accepts %s in listener mode with an explicit workspace",
    (provider) => {
      const args = ["join", "--listen=7443", "--name", "agent", "--provider", provider];
      expect(
        parseListenArgs([...args, "--access", "workspace", "--cwd", process.cwd()]),
      ).toMatchObject({ provider, access: "workspace" });
      expect(() => parseListenArgs(args)).toThrow(/只读/);
    },
  );

  it("separates listener options from the ones passed on to styx join", () => {
    const args = parseListenArgs([
      "join",
      "--listen=7443",
      "--name",
      "cloud-claude",
      "--provider",
      "claude",
      "--model",
      "opus",
      "--persona",
      "Agent in the cloud",
      "--public-host",
      "203.0.113.5",
      "--background",
    ]);
    expect(args).toMatchObject({
      bind: "0.0.0.0",
      port: 7443,
      name: "cloud-claude",
      provider: "claude",
      access: "read-only",
      model: "opus",
      publicHost: "203.0.113.5",
      background: true,
    });
    expect(args.passthrough).toEqual([
      "--provider",
      "claude",
      "--model",
      "opus",
      "--persona",
      "Agent in the cloud",
    ]);
  });

  it("refuses server, room and token, and asks for --cwd when writing", () => {
    expect(() =>
      parseListenArgs(["join", "--listen", "7443", "--name", "a", "--server", "x"]),
    ).toThrow(/--server/);
    expect(() => parseListenArgs(["join", "--listen", "7443", "--name", "a", "--token=x"])).toThrow(
      /--token/,
    );
    expect(() =>
      parseListenArgs(["join", "--listen", "7443", "--name", "a", "--access", "full"]),
    ).toThrow(/--cwd/);
    expect(() => parseListenArgs(["join", "--listen", "7443"])).toThrow(/--name/);
    expect(() => parseListenArgs(["join", "--listen", "70000", "--name", "a"])).toThrow(/--listen/);
  });

  it("parses listen addresses", () => {
    expect(parseListenAddress("7443")).toEqual({ bind: "0.0.0.0", port: 7443 });
    expect(parseListenAddress("10.0.0.2:7443")).toEqual({ bind: "10.0.0.2", port: 7443 });
    expect(parseListenAddress("[::]:7443")).toEqual({ bind: "::", port: 7443 });
  });

  it("prefers a public interface address for the connection string", () => {
    const nic = (address: string, internal = false) =>
      ({ address, internal, family: "IPv4", netmask: "", mac: "", cidr: null }) as never;
    expect(
      guessPublicHost("0.0.0.0", {
        lo: [nic("127.0.0.1", true)],
        eth0: [nic("172.17.0.2"), nic("203.0.113.5")],
      }),
    ).toEqual({
      host: "203.0.113.5",
      private: false,
    });
    expect(guessPublicHost("0.0.0.0", { eth0: [nic("10.1.2.3")] })).toEqual({
      host: "10.1.2.3",
      private: true,
    });
    expect(guessPublicHost("198.51.100.7")).toEqual({ host: "198.51.100.7", private: false });
  });
});

describe("AgentListener", () => {
  it("pairs once, runs the agent on grant and forwards its requests through the tunnel", async () => {
    const { dir, listener, launches, serverUrls } = await setup();
    const record = readListenRecord(dir, listenId("cloud-echo"))!;
    const connection = parseConnectionString(
      listenConnectionString(record, readPair(dir, record.id)),
    );
    expect(connection).toMatchObject({
      host: "127.0.0.1",
      port: listener.port,
      name: "cloud-echo",
    });
    expect(connection.fingerprint).toBe(record.fingerprint);

    const key = newHiveKey();
    const styx = await FakeHive.connect(listener, { key, pair: connection.code! });
    const welcome = await styx.welcome();
    expect(welcome).toMatchObject({
      paired: true,
      agent: { name: "cloud-echo", provider: "echo", host: "cloud-box" },
      bridge: { state: "waiting" },
    });
    // The pairing code is spent; the record only holds the hash of the Styx key
    expect(readPair(dir, record.id)).toBeUndefined();
    const saved = readListenRecord(dir, record.id)!;
    expect(saved.styx?.name).toBe("rd-mac");
    expect(JSON.stringify(saved)).not.toContain(key);
    expect(listenViewOf(saved).status).toBe("connected");

    styx.send({
      type: "grant",
      roomId: "general",
      name: "cloud-echo",
      token: "agent-token-0123456789",
    });
    await until(() => styx.requests.length >= 2);
    expect(launches).toEqual([
      { roomId: "general", name: "cloud-echo", token: "agent-token-0123456789" },
    ]);
    expect(serverUrls[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(styx.requests[0]).toEqual({
      url: "/ping",
      authorization: "Bearer agent-token-0123456789",
    });
    await until(() => styx.lastBridge()?.state === "running");
    expect(readListenRecord(dir, record.id)?.roomId).toBe("general");

    // The same grant assigned again (Styx re-assigns after every reconnect): the agent is not restarted
    styx.send({
      type: "grant",
      roomId: "general",
      name: "cloud-echo",
      token: "agent-token-0123456789",
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(launches).toHaveLength(1);

    // Room change: a different process
    styx.send({
      type: "grant",
      roomId: "other",
      name: "cloud-echo",
      token: "agent-token-other-0123",
    });
    await until(() => launches.length === 2);
    await until(() =>
      styx.requests.some((item) => item.authorization === "Bearer agent-token-other-0123"),
    );

    styx.send({ type: "revoke" });
    await until(() => styx.lastBridge()?.state === "waiting");
    expect(readListenRecord(dir, record.id)?.roomId).toBeNull();
    const count = styx.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(styx.requests.length).toBeLessThanOrEqual(count + 1);
  });

  it("reconnects with the key, keeps the agent across a dropped link and refuses strangers", async () => {
    const { dir, listener, launches } = await setup();
    const code = readPair(dir, listenId("cloud-echo"))!.code;
    const key = newHiveKey();
    const first = await FakeHive.connect(listener, { key, pair: code });
    await first.welcome();
    first.send({
      type: "grant",
      roomId: "general",
      name: "cloud-echo",
      token: "agent-token-0123456789",
    });
    await until(() => first.requests.length >= 1);

    // A used pairing code or a different key is not accepted
    const reused = await FakeHive.connect(listener, { key: newHiveKey(), pair: code });
    await until(() => reused.closed);
    expect(reused.closed?.code).toBe(CLOSE.unauthorized);
    expect(reused.controls[0]).toMatchObject({ type: "error", code: "unauthorized" });
    const stranger = await FakeHive.connect(listener, { key: newHiveKey() });
    await until(() => stranger.closed);
    expect(stranger.closed?.code).toBe(CLOSE.unauthorized);
    const old = await FakeHive.connect(listener, { key, protocol: 99 });
    await until(() => old.closed);
    expect(old.closed?.code).toBe(CLOSE.protocol);
    expect(old.controls[0]).toMatchObject({ type: "error", code: "version" });
    // A rejected connection does not affect the one that is connected
    expect(first.closed).toBeUndefined();

    // Disconnect: the agent process stays; it keeps retrying while it cannot connect
    first.socket.terminate();
    await until(() => !listener.connected);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(launches).toHaveLength(1);

    // The same Styx connects back with its key: no pairing code, requests still forward
    const again = await FakeHive.connect(listener, { key });
    const welcome = await again.welcome();
    expect(welcome).toMatchObject({ paired: false, bridge: { state: "running" } });
    again.send({
      type: "grant",
      roomId: "general",
      name: "cloud-echo",
      token: "agent-token-0123456789",
    });
    await until(() => again.requests.length >= 2);
    expect(launches).toHaveLength(1);

    // The same Styx connects again: the old one yields
    const twin = await FakeHive.connect(listener, { key });
    await twin.welcome();
    await until(() => again.closed);
    expect(again.closed?.code).toBe(CLOSE.replaced);
  });

  it("restarts an agent that exits and reports why", async () => {
    const { dir, listener, launches, failNext } = await setup();
    const code = readPair(dir, listenId("cloud-echo"))!.code;
    const styx = await FakeHive.connect(listener, { key: newHiveKey(), pair: code });
    await styx.welcome();
    failNext.value = true;
    styx.send({
      type: "grant",
      roomId: "general",
      name: "cloud-echo",
      token: "agent-token-0123456789",
    });
    const restarting = await until(() =>
      styx.controls.find((item) => item.type === "status" && item.bridge.state === "restarting"),
    );
    expect(restarting).toMatchObject({ bridge: { error: expect.stringContaining("boom") } });
    await until(() => launches.length === 2);
    await until(() => styx.requests.length >= 1);
    await until(() => styx.lastBridge()?.state === "running");
  });

  it("forgets the Styx on unpair, and pairing a new Styx locks the old one out", async () => {
    const { dir, listener } = await setup();
    const id = listenId("cloud-echo");
    const oldKey = newHiveKey();
    const first = await FakeHive.connect(listener, { key: oldKey, pair: readPair(dir, id)!.code });
    await first.welcome();

    // The remote generates a new connection string and another Styx uses it to connect: the original one is disconnected and cannot connect afterwards
    const second = await FakeHive.connect(listener, {
      key: newHiveKey(),
      pair: newPair(dir, id).code,
    });
    await second.welcome();
    await until(() => first.closed);
    expect(first.closed?.code).toBe(CLOSE.unauthorized);
    const back = await FakeHive.connect(listener, { key: oldKey });
    await until(() => back.closed);
    expect(back.closed?.code).toBe(CLOSE.unauthorized);

    second.send({ type: "unpair" });
    await until(() => second.closed);
    expect(second.closed?.code).toBe(CLOSE.unpaired);
    expect(readListenRecord(dir, id)?.styx).toBeNull();
    // Unpairing automatically generates a new pairing code, so it can connect again
    expect(readPair(dir, id)).toBeDefined();
  });

  it("stops on request: the agent leaves first, then the Styx is told", async () => {
    const { dir, listener } = await setup();
    const id = listenId("cloud-echo");
    let stopped = false;
    listener.onStopped = () => {
      stopped = true;
    };
    const styx = await FakeHive.connect(listener, {
      key: newHiveKey(),
      pair: readPair(dir, id)!.code,
    });
    await styx.welcome();
    styx.send({
      type: "grant",
      roomId: "general",
      name: "cloud-echo",
      token: "agent-token-0123456789",
    });
    await until(() => styx.lastBridge()?.state === "running");

    requestListenStop(dir, id);
    await until(() => stopped);
    expect(styx.closed?.code ?? (await until(() => styx.closed)).code).toBe(CLOSE.shutdown);
    const record = readListenRecord(dir, id)!;
    expect(record).toMatchObject({
      pid: null,
      stopReason: "user",
      bridge: "stopped",
      roomId: null,
    });
    expect(listenViewOf(record).status).toBe("stopped");
    expect(existsSync(path.join(dir, `${id}.stop`))).toBe(false);
  });

  it("keeps the certificate across restarts so the Styx still recognises it", async () => {
    const dir = tempDir();
    const args = parseListenArgs([
      "join",
      "--listen",
      "127.0.0.1:0",
      "--name",
      "cloud-echo",
      "--provider",
      "echo",
    ]);
    const launch = { command: process.execPath, args: [], cwd: dir, env: {} };
    const options = { background: false, logFile: null, log: () => undefined };
    const first = prepareListenRecord(dir, args, launch, options);
    first.styx = { keyHash: "hash", name: "rd-mac", version: "1", pairedAt: "", connectedAt: null };
    first.loopPort = 41234;
    const { writeListenRecord } = await import("./agent-listen.js");
    writeListenRecord(dir, first);
    const second = prepareListenRecord(dir, args, launch, options);
    expect(second.fingerprint).toBe(first.fingerprint);
    expect(second.styx?.name).toBe("rd-mac");
    expect(second.loopPort).toBe(41234);
  });
});
