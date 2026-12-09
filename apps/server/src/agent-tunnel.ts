/**
 * Remote agent onboarding: Styx stays on a machine with no public address and dials out to a
 * public machine where `styx join --listen` opened a port, forwarding that machine's Bridge and
 * agent CLI requests to Styx over this one long-lived connection. This is the protocol half
 * shared by both ends:
 *
 * - Connection string: the line the remote machine prints and the owner pastes into the Styx
 *   web UI (address, TLS certificate fingerprint, one-time pairing code, agent name)
 * - Control messages: JSON in WebSocket text frames (pairing, auth, room assignment, status)
 * - Multiplexing: WebSocket binary frames, one stream per TCP connection on the remote
 *   loopback interface; each stream has its own flow control, so one large attachment cannot
 *   stall the other streams (e.g. the agent's room connection) or pile up in memory
 *
 * Identical to packages/styxroom/src/agent-tunnel.ts (each package ships its own copy; agent-tunnel.test.ts verifies the two copies match).
 * Uses only Node built-ins and zod, no other code from either package.
 */
import { createHash, randomBytes } from "node:crypto";
import { Duplex } from "node:stream";
import { z } from "zod";

export const TUNNEL_PROTOCOL = 1;
/** WebSocket path the remote side listens on */
export const TUNNEL_PATH = "/styxroom/agent-tunnel";
export const CONNECTION_SCHEME = "styxroom-agent:";

/** WebSocket close codes (4000-4999 are reserved for the app) */
export const CLOSE = {
  /** Protocol error (bad frame format or stream id) */
  protocol: 4400,
  /** Auth failed: wrong or expired pairing code, or Styx's key doesn't match */
  unauthorized: 4401,
  /** The same Styx connected again; the old connection yields */
  replaced: 4409,
  /** Styx unpaired */
  unpaired: 4410,
  /** Remote side is shutting down */
  shutdown: 4503,
} as const;

/* ---------- Connection string ---------- */

export type ConnectionInfo = {
  host: string;
  port: number;
  /** TLS certificate fingerprint: SHA-256 of the certificate DER, base64url; when omitted, normal certificate verification applies (domain + real certificate) */
  fingerprint?: string;
  /** One-time pairing code */
  code?: string;
  /** Remote agent's name and runtime (only for showing early and checking name clashes; what the remote reports after connecting wins) */
  name?: string;
  provider?: string;
};

export class ConnectionStringError extends Error {
  constructor(
    readonly code: "format" | "address" | "fingerprint" | "code",
    message: string,
  ) {
    super(message);
    this.name = "ConnectionStringError";
  }
}

const FINGERPRINT_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const CODE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
const HOST_PATTERN =
  /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$|^\d{1,3}(?:\.\d{1,3}){3}$/;
const NAME_PATTERN = /^[\p{L}\p{N}_.-]{1,64}$/u;

/** Certificate fingerprint: SHA-256 of the certificate DER, base64url (43 characters) */
export function certFingerprint(der: Buffer): string {
  return createHash("sha256").update(der).digest("base64url");
}

/** A fresh one-time pairing code (128 random bits) */
export function newPairCode(): string {
  return randomBytes(16).toString("base64url");
}

/** Key Styx generates when pairing and presents on every later connection (256 random bits) */
export function newHiveKey(): string {
  return randomBytes(32).toString("base64url");
}

export function hashHiveKey(key: string): string {
  return createHash("sha256").update(`styxroom-agent-tunnel\0${key}`).digest("hex");
}

function hostForUrl(host: string): string {
  return host.includes(":") ? `[${host}]` : host;
}

export function formatAddress(host: string, port: number): string {
  return `${hostForUrl(host)}:${port}`;
}

export function formatConnectionString(info: ConnectionInfo): string {
  const params = new URLSearchParams();
  if (info.fingerprint) params.set("fp", info.fingerprint);
  if (info.code) params.set("code", info.code);
  if (info.name) params.set("name", info.name);
  if (info.provider) params.set("provider", info.provider);
  const query = params.toString();
  return `styxroom-agent://${formatAddress(info.host, info.port)}${query ? `?${query}` : ""}`;
}

/** Parse "host:port"; IPv6 needs square brackets */
export function parseAddress(text: string): { host: string; port: number } {
  const value = text.trim();
  const match =
    /^\[([0-9A-Fa-f:.]+)\]:(\d{1,5})$/.exec(value) ?? /^([^:\s/]+):(\d{1,5})$/.exec(value);
  const port = match ? Number(match[2]) : NaN;
  const host = match?.[1]?.toLowerCase() ?? "";
  const ipv6 = value.startsWith("[");
  if (
    !match ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    (!ipv6 && !HOST_PATTERN.test(host)) ||
    (!ipv6 && /^\d+(\.\d+){3}$/.test(host) && host.split(".").some((part) => Number(part) > 255))
  ) {
    throw new ConnectionStringError(
      "address",
      `Invalid address format: ${value} (expected host:port, e.g. 203.0.113.5:7443)`,
    );
  }
  return { host, port };
}

export function parseConnectionString(text: string): ConnectionInfo {
  const value = text.trim();
  if (!value.toLowerCase().startsWith(`${CONNECTION_SCHEME}//`)) {
    throw new ConnectionStringError(
      "format",
      "The connection string should start with styxroom-agent://. Paste the line printed by styx join --listen on the remote machine",
    );
  }
  const rest = value.slice(CONNECTION_SCHEME.length + 2);
  const queryAt = rest.indexOf("?");
  const authority = (queryAt === -1 ? rest : rest.slice(0, queryAt)).replace(/\/+$/, "");
  const params = new URLSearchParams(queryAt === -1 ? "" : rest.slice(queryAt + 1));
  const { host, port } = parseAddress(authority);
  const info: ConnectionInfo = { host, port };
  const fingerprint = params.get("fp");
  if (fingerprint !== null) {
    if (!FINGERPRINT_PATTERN.test(fingerprint)) {
      throw new ConnectionStringError(
        "fingerprint",
        "Invalid certificate fingerprint format: the connection string may have been copied incompletely",
      );
    }
    info.fingerprint = fingerprint;
  }
  const code = params.get("code");
  if (code !== null) {
    if (!CODE_PATTERN.test(code)) {
      throw new ConnectionStringError(
        "code",
        "Invalid pairing code format: the connection string may have been copied incompletely",
      );
    }
    info.code = code;
  }
  const name = params.get("name");
  if (name !== null && NAME_PATTERN.test(name)) info.name = name;
  const provider = params.get("provider");
  if (provider !== null && /^[a-z0-9-]{1,32}$/.test(provider)) info.provider = provider;
  return info;
}

/* ---------- Control messages (WebSocket text frames) ---------- */

const agentNameSchema = z.string().regex(NAME_PATTERN);

export const tunnelAgentSchema = z.object({
  name: agentNameSchema,
  provider: z.string().max(32),
  access: z.string().max(16),
  model: z.string().max(200).nullable(),
  /** Version of styxroom on the remote machine */
  version: z.string().max(64),
  /** Remote machine's name (hostname), shown in the UI to tell machines apart */
  host: z.string().max(255),
});
export type TunnelAgent = z.infer<typeof tunnelAgentSchema>;

/** Remote agent process (Bridge) state: waiting = no room assigned yet; running = process is running (whether it reached its room is for Styx to judge) */
export const tunnelBridgeSchema = z.object({
  state: z.enum(["waiting", "starting", "running", "restarting", "stopped"]),
  pid: z.number().int().positive().optional(),
  /** Why it last exited abnormally (last lines of the log) */
  error: z.string().max(4000).optional(),
});
export type TunnelBridge = z.infer<typeof tunnelBridgeSchema>;

/** Styx -> remote */
export const dialerMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("hello"),
    protocol: z.number().int(),
    /** Generated fresh when pairing; the same key is presented on every later connection */
    key: z.string().min(32).max(128),
    /** One-time pairing code: only sent on the pairing attempt */
    pair: z.string().max(128).optional(),
    styx: z.object({ name: z.string().max(200), version: z.string().max(64) }),
  }),
  /** Let the agent join this room with this name and token; a no-op when it already matches */
  z.object({
    type: z.literal("grant"),
    roomId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    name: agentNameSchema,
    token: z.string().min(16).max(256),
  }),
  /** Stop keeping it in the room: stop the agent process, keep the pairing */
  z.object({ type: z.literal("revoke") }),
  /** Unpair: stop the agent process and forget this Styx's key; pairing again is required afterwards */
  z.object({ type: z.literal("unpair") }),
]);
export type DialerMessage = z.infer<typeof dialerMessageSchema>;

/** Remote -> Styx */
export const listenerMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("welcome"),
    protocol: z.number().int(),
    agent: tunnelAgentSchema,
    /** This connection completed pairing (the pairing code is spent) */
    paired: z.boolean(),
    bridge: tunnelBridgeSchema,
  }),
  z.object({ type: z.literal("status"), bridge: tunnelBridgeSchema }),
  z.object({
    type: z.literal("error"),
    code: z.enum(["unauthorized", "pair_expired", "paired_elsewhere", "protocol", "version"]),
    message: z.string().max(2000),
  }),
]);
export type ListenerMessage = z.infer<typeof listenerMessageSchema>;

export function parseControl<T>(schema: z.ZodType<T>, raw: string): T | undefined {
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/* ---------- Multiplexing (WebSocket binary frames) ---------- */

/**
 * Frame: 1 byte type + 4 byte stream id (big-endian) + payload.
 * Only the remote side opens streams (one per connection arriving on its loopback interface);
 * stream ids are odd and strictly increasing.
 */
export const FRAME = { open: 1, data: 2, end: 3, reset: 4, window: 5 } as const;
type FrameType = (typeof FRAME)[keyof typeof FRAME];
const HEADER_BYTES = 5;
/** Initial window per stream: the most data the peer may buffer for this stream before it is read */
export const STREAM_WINDOW = 256 * 1024;
/** Maximum payload per frame */
export const MAX_FRAME_DATA = 32 * 1024;
/** Maximum concurrent streams (agent room connections, Styx tools and attachment transfers together use far fewer) */
export const MAX_STREAMS = 128;
/** WebSocket single-message limit: a data frame plus header; control messages are far smaller */
export const MAX_MESSAGE_BYTES = MAX_FRAME_DATA + 1024;

export function encodeFrame(type: FrameType, id: number, payload?: Buffer): Buffer {
  const frame = Buffer.allocUnsafe(HEADER_BYTES + (payload?.length ?? 0));
  frame.writeUInt8(type, 0);
  frame.writeUInt32BE(id, 1);
  if (payload) payload.copy(frame, HEADER_BYTES);
  return frame;
}

export function decodeFrame(
  frame: Buffer,
): { type: number; id: number; payload: Buffer } | undefined {
  if (frame.length < HEADER_BYTES) return undefined;
  return {
    type: frame.readUInt8(0),
    id: frame.readUInt32BE(1),
    payload: frame.subarray(HEADER_BYTES),
  };
}

function u32(value: number): Buffer {
  const buffer = Buffer.allocUnsafe(4);
  buffer.writeUInt32BE(value, 0);
  return buffer;
}

export type FrameSender = (frame: Buffer, done?: (error?: Error) => void) => void;

type MuxLink = {
  readonly alive: boolean;
  send: FrameSender;
  forget(id: number): void;
  protocolError(message: string): void;
};

/**
 * One stream inside the tunnel: one end is a TCP connection on the remote loopback interface,
 * the other end is handed to Styx's HTTP service. Outgoing data is limited by the window the
 * peer grants; when the window runs out, wait for the peer to read and return credit. Credit
 * for received data is only returned once it has been read.
 */
export class TunnelStream extends Duplex {
  /** The HTTP service judges where a request came from by socket.remoteAddress: tunnel connections have no address, so they never count as local */
  readonly remoteAddress = undefined;
  /** Marks this as a tunnel connection (local-request checks reject on this flag directly, not just on the missing address) */
  readonly agentTunnel = true;
  private sendWindow = STREAM_WINDOW;
  private receiveWindow = STREAM_WINDOW;
  /** Credit for data already read but not yet returned to the peer */
  private credit = 0;
  private pending: { data: Buffer; done: (error?: Error | null) => void }[] = [];
  private finalCallback: ((error?: Error | null) => void) | undefined;
  private endSent = false;
  private endReceived = false;
  private resetByPeer = false;
  private idleMs = 0;
  private idleTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly link: MuxLink,
    readonly id: number,
  ) {
    super({ allowHalfOpen: false });
  }

  /**
   * Same as net.Socket: emit a timeout event after this long without traffic (the HTTP
   * service uses it to close idle keep-alive connections); 0 disables it.
   * There is no TCP layer to configure, so setNoDelay and setKeepAlive do nothing
   */
  setTimeout(ms: number, callback?: () => void): this {
    this.idleMs = Math.max(0, ms);
    if (callback) {
      if (this.idleMs === 0) this.off("timeout", callback);
      else this.once("timeout", callback);
    }
    this.touch();
    return this;
  }

  setNoDelay(): this {
    return this;
  }

  setKeepAlive(): this {
    return this;
  }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    if (this.idleMs > 0 && !this.destroyed) {
      this.idleTimer = setTimeout(() => this.emit("timeout"), this.idleMs);
      this.idleTimer.unref();
    }
  }

  override _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void) {
    if (chunk.length === 0) return done();
    this.touch();
    this.pending.push({ data: chunk, done });
    this.flush();
  }

  override _final(done: (error?: Error | null) => void) {
    if (this.pending.length === 0) {
      this.sendEnd();
      done();
      return;
    }
    this.finalCallback = done;
  }

  override _read() {
    if (this.credit >= STREAM_WINDOW / 4) this.returnCredit();
  }

  override _destroy(error: Error | null, done: (error?: Error | null) => void) {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    this.link.forget(this.id);
    const clean = this.endSent && this.endReceived;
    if (!clean && !this.resetByPeer && this.link.alive) {
      this.link.send(encodeFrame(FRAME.reset, this.id));
    }
    this.pending = [];
    this.finalCallback = undefined;
    done(error);
  }

  /** @internal Received data from the peer */
  receiveData(payload: Buffer): void {
    if (this.endReceived) return;
    if (payload.length > this.receiveWindow) {
      this.link.protocolError(`stream ${this.id} exceeded its window`);
      return;
    }
    this.receiveWindow -= payload.length;
    this.credit += payload.length;
    this.touch();
    // Reading keeps up: return credit in batches of a quarter window (no need to answer every frame); when reads stall, _read returns it later and the peer stops once its window is spent.
    // At most a quarter window is ever unreturned, so the peer always has most of a window left and never stalls on this
    if (this.push(payload) && this.credit >= STREAM_WINDOW / 4) this.returnCredit();
  }

  /** @internal The peer read data and returned credit */
  receiveWindowUpdate(increment: number): void {
    this.sendWindow += increment;
    // The peer cannot return more than was sent: a window above its initial size means the peer is misbehaving
    if (increment === 0 || this.sendWindow > STREAM_WINDOW) {
      this.link.protocolError(`stream ${this.id} window overflow`);
      return;
    }
    this.flush();
  }

  /** @internal The peer finished writing */
  receiveEnd(): void {
    if (this.endReceived) return;
    this.endReceived = true;
    this.push(null);
  }

  /** @internal The peer abandoned this stream (connection dropped or errored) */
  receiveReset(): void {
    this.resetByPeer = true;
    this.destroy();
  }

  private flush(): void {
    while (this.pending.length > 0 && this.sendWindow > 0 && this.link.alive) {
      const head = this.pending[0]!;
      const size = Math.min(head.data.length, this.sendWindow, MAX_FRAME_DATA);
      const part = head.data.subarray(0, size);
      head.data = head.data.subarray(size);
      this.sendWindow -= size;
      const last = head.data.length === 0;
      if (last) this.pending.shift();
      this.link.send(encodeFrame(FRAME.data, this.id, part), last ? head.done : undefined);
    }
    if (this.pending.length === 0 && this.finalCallback) {
      const done = this.finalCallback;
      this.finalCallback = undefined;
      this.sendEnd();
      done();
    }
  }

  private sendEnd(): void {
    if (this.endSent) return;
    this.endSent = true;
    this.link.send(encodeFrame(FRAME.end, this.id));
  }

  private returnCredit(): void {
    const credit = this.credit;
    this.credit = 0;
    this.receiveWindow += credit;
    if (this.link.alive) this.link.send(encodeFrame(FRAME.window, this.id, u32(credit)));
  }
}

export class TunnelBusyError extends Error {
  constructor() {
    super(`too many concurrent streams (max ${MAX_STREAMS})`);
    this.name = "TunnelBusyError";
  }
}

/**
 * Multiplexing over one WebSocket. The opener side (remote) opens streams; the other side
 * (Styx) takes each OPEN via onStream. When the connection drops, close() ends every stream
 * in place and sends no more frames.
 */
export class TunnelMux {
  private readonly streams = new Map<number, TunnelStream>();
  private nextId = 1;
  private lastPeerId = 0;
  private closed = false;
  private readonly link: MuxLink;

  constructor(
    private readonly options: {
      send: FrameSender;
      /** This side opens streams (remote) */
      opener: boolean;
      /** The peer opened a stream (Styx side) */
      onStream?: (stream: TunnelStream) => void;
      /** The peer sent a frame that breaks the protocol: the caller should drop the whole connection */
      onProtocolError?: (message: string) => void;
      maxStreams?: number;
    },
  ) {
    const closed = () => this.closed;
    this.link = {
      get alive() {
        return !closed();
      },
      send: (frame, done) => {
        if (this.closed) {
          done?.(new Error("tunnel closed"));
          return;
        }
        options.send(frame, done);
      },
      forget: (id) => {
        this.streams.delete(id);
      },
      protocolError: (message) => this.fail(message),
    };
  }

  get size(): number {
    return this.streams.size;
  }

  /** Open a new stream (only the opener side can) */
  open(): TunnelStream {
    if (!this.options.opener) throw new Error("only the opener side can open streams");
    if (this.closed) throw new Error("tunnel closed");
    if (this.streams.size >= (this.options.maxStreams ?? MAX_STREAMS)) throw new TunnelBusyError();
    const id = this.nextId;
    this.nextId += 2;
    const stream = new TunnelStream(this.link, id);
    this.streams.set(id, stream);
    this.options.send(encodeFrame(FRAME.open, id));
    return stream;
  }

  /** Received a binary frame */
  receive(raw: Buffer): void {
    if (this.closed) return;
    const frame = decodeFrame(raw);
    if (!frame) return this.fail("short frame");
    const { type, id, payload } = frame;
    if (type === FRAME.open) {
      if (this.options.opener || id % 2 !== 1 || id <= this.lastPeerId) {
        return this.fail(`unexpected open for stream ${id}`);
      }
      this.lastPeerId = id;
      if (!this.options.onStream || this.streams.size >= (this.options.maxStreams ?? MAX_STREAMS)) {
        this.options.send(encodeFrame(FRAME.reset, id));
        return;
      }
      const stream = new TunnelStream(this.link, id);
      this.streams.set(id, stream);
      this.options.onStream(stream);
      return;
    }
    const stream = this.streams.get(id);
    switch (type) {
      case FRAME.data:
        stream?.receiveData(payload);
        return;
      case FRAME.end:
        stream?.receiveEnd();
        return;
      case FRAME.reset:
        stream?.receiveReset();
        return;
      case FRAME.window:
        if (payload.length !== 4) return this.fail("bad window frame");
        stream?.receiveWindowUpdate(payload.readUInt32BE(0));
        return;
      default:
        return this.fail(`unknown frame type ${type}`);
    }
  }

  /** Connection dropped: end all streams in place */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const stream of [...this.streams.values()]) stream.destroy();
    this.streams.clear();
  }

  private fail(message: string): void {
    if (this.closed) return;
    this.options.onProtocolError?.(message);
    this.close();
  }
}

/* ---------- Keep-alive ---------- */

type PingSocket = {
  ping(): void;
  terminate(): void;
  on(event: "pong", listener: () => void): unknown;
  off(event: "pong", listener: () => void): unknown;
};

/**
 * Send a ping every intervalMs; drop the connection after two rounds without a pong (the
 * caller then reconnects). If two checks are much further apart than the interval, the machine
 * just woke from sleep: the connection is most likely already gone, so drop and reconnect
 * immediately instead of waiting out two timeouts.
 */
export function keepAlive(
  socket: PingSocket,
  options: { intervalMs?: number; now?: () => number } = {},
): () => void {
  const interval = options.intervalMs ?? 20_000;
  const now = options.now ?? Date.now;
  let lastPong = now();
  let lastTick = now();
  const onPong = () => {
    lastPong = now();
  };
  socket.on("pong", onPong);
  const timer = setInterval(() => {
    const at = now();
    const slept = at - lastTick > interval * 3;
    lastTick = at;
    if (slept || at - lastPong > interval * 2 + 5_000) {
      socket.terminate();
      return;
    }
    try {
      socket.ping();
    } catch {
      socket.terminate();
    }
  }, interval);
  timer.unref?.();
  return () => {
    clearInterval(timer);
    socket.off("pong", onPong);
  };
}
