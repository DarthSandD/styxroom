import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DevMarker } from "./dev-marker.js";
import {
  discover,
  displayPath,
  loopbackOrigin,
  serverEnv,
  startServer,
  statePathFor,
  styxroomHome,
  type ServiceState,
} from "./styx-server.js";

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function state(overrides: Partial<ServiceState> = {}): ServiceState {
  return {
    pid: 123,
    instanceId: "abc",
    healthUrl: "http://127.0.0.1:8787/health",
    publicUrl: "http://192.168.1.2:8787",
    dataDir: dir!,
    logPath: path.join(dir!, "server.log"),
    startedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("discover", () => {
  it("connects to the Styx that styx start already runs", async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "styx-discover-"));
    writeFileSync(
      statePathFor(dir),
      JSON.stringify(state({ healthUrl: "http://0.0.0.0:9000/health" })),
    );
    const result = await discover({
      dataDir: dir,
      preferredPort: 8787,
      devMarker: () => undefined,
      alive: () => true,
      health: async () => ({ status: "ok", instanceId: "abc" }),
      isPortFree: async () => true,
    });
    expect(result).toMatchObject({
      kind: "existing",
      origin: "http://127.0.0.1:9000",
      source: "state",
    });
  });

  it("drops a stale state file and starts its own", async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "styx-discover-"));
    writeFileSync(statePathFor(dir), JSON.stringify(state()));
    const result = await discover({
      dataDir: dir,
      preferredPort: 8787,
      devMarker: () => undefined,
      alive: () => false,
      health: async () => undefined,
      isPortFree: async () => true,
    });
    expect(result).toEqual({ kind: "start", port: 8787 });
    expect(() => readFileSync(statePathFor(dir!))).toThrow();
  });

  it("does not trust a recorded pid whose instance id changed (pid reused)", async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "styx-discover-"));
    writeFileSync(statePathFor(dir), JSON.stringify(state()));
    const result = await discover({
      dataDir: dir,
      preferredPort: 8787,
      devMarker: () => undefined,
      alive: () => true,
      health: async () => ({ status: "ok", instanceId: "someone-else" }),
      isPortFree: async (port) => port !== 8787,
    });
    // 8787 被一个「别的 Styx」占着：首选端口上的 Styx 照样直接连
    expect(result).toMatchObject({
      kind: "existing",
      origin: "http://127.0.0.1:8787",
      source: "port",
    });
  });

  it("moves to the next free port when something else holds the preferred one", async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "styx-discover-"));
    const result = await discover({
      dataDir: dir,
      preferredPort: 8787,
      devMarker: () => undefined,
      alive: () => false,
      health: async () => undefined,
      isPortFree: async (port) => port >= 8789,
    });
    expect(result).toEqual({ kind: "start", port: 8789 });
  });
});

describe("discover while pnpm dev owns the preferred port", () => {
  const marker = (overrides: Partial<DevMarker> = {}): DevMarker => ({
    pid: 4242,
    port: 8787,
    repo: "/Users/me/ai-styx",
    state: "restarting",
    updatedAt: new Date().toISOString(),
    ...overrides,
  });

  it("waits through the swap gap instead of taking the free port, then connects", async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "styx-discover-"));
    let probes = 0;
    const waits: DevMarker[] = [];
    const result = await discover({
      dataDir: dir,
      preferredPort: 8787,
      alive: () => true,
      devMarker: () => marker(),
      // 前两次健康检查时端口还空着（旧一代停了、新一代没起来）
      health: async () => (++probes > 2 ? { status: "ok", instanceId: "dev" } : undefined),
      isPortFree: async () => true,
      devPollMs: 1,
      onDevWait: (value) => waits.push(value),
    });
    expect(result).toMatchObject({
      kind: "existing",
      origin: "http://127.0.0.1:8787",
      source: "dev",
      dev: { repo: "/Users/me/ai-styx" },
    });
    expect(waits).toHaveLength(1);
  });

  it("connects right away when the dev Styx is already up", async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "styx-discover-"));
    const waits: DevMarker[] = [];
    const result = await discover({
      dataDir: dir,
      preferredPort: 8787,
      alive: () => true,
      devMarker: () => marker({ state: "ready" }),
      health: async () => ({ status: "ok", instanceId: "dev" }),
      isPortFree: async () => false,
      onDevWait: (value) => waits.push(value),
    });
    expect(result).toMatchObject({ kind: "existing", source: "dev" });
    expect(waits).toEqual([]);
  });

  it("after the wait times out, starts its own on another port and leaves the dev port alone", async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "styx-discover-"));
    const checked: number[] = [];
    const result = await discover({
      dataDir: dir,
      preferredPort: 8787,
      alive: () => true,
      devMarker: () => marker({ state: "failed" }),
      health: async () => undefined,
      isPortFree: async (port) => {
        checked.push(port);
        return true;
      },
      devWaitMs: 20,
      devPollMs: 1,
    });
    expect(result).toMatchObject({
      kind: "start",
      port: 8788,
      devFallback: { port: 8787, repo: "/Users/me/ai-styx", state: "failed" },
    });
    expect(checked).not.toContain(8787);
  });

  it("stops waiting when pnpm dev quits, and may then use the port", async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "styx-discover-"));
    let reads = 0;
    const result = await discover({
      dataDir: dir,
      preferredPort: 8787,
      alive: () => true,
      // 第二次读时 pnpm dev 已经停了、标记删了
      devMarker: () => (++reads === 1 ? marker() : undefined),
      health: async () => undefined,
      isPortFree: async () => true,
      devPollMs: 1,
    });
    expect(result).toEqual({ kind: "start", port: 8787 });
  });

  it("ignores a marker whose pnpm dev is gone or whose heartbeat stopped", async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "styx-discover-"));
    const waits: DevMarker[] = [];
    for (const [stale, alive] of [
      [marker(), () => false],
      [marker({ updatedAt: new Date(Date.now() - 60_000).toISOString() }), () => true],
    ] as const) {
      const result = await discover({
        dataDir: dir,
        preferredPort: 8787,
        alive,
        devMarker: () => stale,
        health: async () => undefined,
        isPortFree: async () => true,
        onDevWait: (value) => waits.push(value),
      });
      expect(result).toEqual({ kind: "start", port: 8787 });
    }
    expect(waits).toEqual([]);
  });
});

describe("paths and origins", () => {
  it("shows paths under the home directory with ~", () => {
    const home = path.join(path.sep, "Users", "me");
    expect(displayPath(path.join(home, ".styxroom"), home)).toBe(`~${path.sep}.styxroom`);
    expect(displayPath(home, home)).toBe("~");
    expect(displayPath(path.join(path.sep, "Users", "meow", "x"), home)).toBe(
      path.join(path.sep, "Users", "meow", "x"),
    );
  });

  it("uses ~/.styxroom, the legacy ~/.ai-styx only when it is the one that exists", () => {
    const exists = (set: string[]) => (file: string) => set.includes(file);
    expect(styxroomHome({}, "/h", exists([]))).toBe("/h/.styxroom");
    expect(styxroomHome({}, "/h", exists(["/h/.ai-styx"]))).toBe("/h/.ai-styx");
    expect(styxroomHome({}, "/h", exists(["/h/.ai-styx", "/h/.styxroom"]))).toBe("/h/.styxroom");
    expect(styxroomHome({ STYXROOM_DESKTOP_DATA_DIR: "/tmp/x" }, "/h", exists([]))).toBe("/tmp/x");
  });

  it("always opens the window on loopback", () => {
    expect(loopbackOrigin("http://0.0.0.0:8787/health")).toBe("http://127.0.0.1:8787");
    expect(loopbackOrigin("http://localhost:8787/health")).toBe("http://127.0.0.1:8787");
    expect(loopbackOrigin("http://192.168.1.2:8787/health")).toBe("http://127.0.0.1:8787");
  });
});

describe("server environment", () => {
  it("defaults new agents and workspaces to the home directory, not the install directory", () => {
    const env = serverEnv(
      {
        PATH: "/usr/bin",
        ELECTRON_RUN_AS_NODE: "1",
        UNSET: undefined,
      },
      "/Users/rd",
      { STYXROOM_PORT: "8787" },
    );
    expect(env).toEqual({
      PATH: "/usr/bin",
      STYXROOM_LAUNCH_DIR: "/Users/rd",
      STYXROOM_PORT: "8787",
    });
  });

  it("keeps a STYXROOM_LAUNCH_DIR the user set, and ignores a blank one", () => {
    expect(serverEnv({ STYXROOM_LAUNCH_DIR: "/srv/work" }, "/Users/rd").STYXROOM_LAUNCH_DIR).toBe(
      "/srv/work",
    );
    expect(serverEnv({ STYXROOM_LAUNCH_DIR: "  " }, "/Users/rd").STYXROOM_LAUNCH_DIR).toBe(
      "/Users/rd",
    );
  });

  it("forks the server in the home directory with STYXROOM_LAUNCH_DIR set", async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "styxroom-desktop-env-"));
    const forked: Array<{ env: Record<string, string>; cwd: string }> = [];
    await expect(
      startServer({
        fork: async (_entry, env, cwd) => {
          forked.push({ env, cwd });
          throw new Error("stop here");
        },
        serverEntry: "/app/server/index.js",
        staticDir: "/app/web",
        dataDir: dir,
        port: 1,
        env: { PATH: "/usr/bin" },
        agentCli: ["/app/StyxRoom", "--styxroom-cli"],
        launcher: "test",
        home: "/Users/rd",
        packaged: true,
      }),
    ).rejects.toThrow("stop here");
    expect(forked).toHaveLength(1);
    expect(forked[0]!.cwd).toBe("/Users/rd");
    expect(forked[0]!.env.STYXROOM_LAUNCH_DIR).toBe("/Users/rd");
    // 没传 host 时只听本机（桌面端按「允许局域网设备访问」显式传，默认开启时传 0.0.0.0）
    expect(forked[0]!.env.STYXROOM_HOST).toBe("127.0.0.1");
    // 安装包：匿名使用统计按桌面版算
    expect(forked[0]!.env.STYXROOM_DESKTOP_PACKAGED).toBe("1");
  });

  it("marks only the packaged app, so development builds count as running from source", async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "styxroom-desktop-env-"));
    const forked: Array<Record<string, string>> = [];
    await expect(
      startServer({
        fork: async (_entry, env) => {
          forked.push(env);
          throw new Error("stop here");
        },
        serverEntry: "/app/server/index.js",
        staticDir: "/app/web",
        dataDir: dir,
        port: 1,
        // 从安装包里的终端又起了开发版：外面带进来的也去掉
        env: { PATH: "/usr/bin", STYXROOM_DESKTOP_PACKAGED: "1" },
        agentCli: ["/app/StyxRoom", "--styxroom-cli"],
        launcher: "test",
        home: "/Users/rd",
        packaged: false,
      }),
    ).rejects.toThrow("stop here");
    expect(forked[0]).not.toHaveProperty("STYXROOM_DESKTOP_PACKAGED");
  });

  it("passes the 对外访问地址 setting as STYXROOM_PUBLIC_URL, and leaves it out when not set", async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "styxroom-desktop-env-"));
    const forked: Array<Record<string, string>> = [];
    const start = (publicUrl?: string) =>
      startServer({
        fork: async (_entry, env) => {
          forked.push(env);
          throw new Error("stop here");
        },
        serverEntry: "/app/server/index.js",
        staticDir: "/app/web",
        dataDir: dir!,
        port: 1,
        host: "0.0.0.0",
        publicUrl,
        env: { PATH: "/usr/bin" },
        agentCli: ["/app/StyxRoom", "--styxroom-cli"],
        launcher: "test",
        home: "/Users/rd",
        packaged: true,
      });
    await expect(start("https://rd-mac.tail1234.ts.net")).rejects.toThrow("stop here");
    await expect(start()).rejects.toThrow("stop here");
    expect(forked[0]!.STYXROOM_PUBLIC_URL).toBe("https://rd-mac.tail1234.ts.net");
    expect(forked[1]).not.toHaveProperty("STYXROOM_PUBLIC_URL");
    // 对外访问地址归桌面端管：Server 不读 npm 版在设置里存的 public-url.json，网页上不给第二个输入框
    expect(forked[0]!.STYXROOM_PUBLIC_URL_MANAGED).toBe("1");
    expect(forked[1]!.STYXROOM_PUBLIC_URL_MANAGED).toBe("1");
  });
});
