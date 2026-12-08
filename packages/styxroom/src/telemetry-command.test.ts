import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordCliTelemetry, telemetryCommand } from "./telemetry-command.js";
import {
  appendTelemetryEvents,
  hourOf,
  readTelemetryQueue,
  readTelemetryState,
  writeTelemetryState,
  type TelemetryRunMode,
} from "./telemetry-core.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "styx-telemetry-cli-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function run(
  args: string[],
  env: NodeJS.ProcessEnv = {},
  dir = tempDir(),
  runMode: TelemetryRunMode = "source",
) {
  const output: string[] = [];
  telemetryCommand(args, { env, dir, runMode, write: (text) => output.push(text) });
  return { text: output.join("\n"), dir };
}

const queued = (dir: string) =>
  appendTelemetryEvents(dir, [
    {
      event: "feature_first_used",
      time: hourOf(Date.now()),
      context: { version: "0.4.9", runMode: "npm", os: "linux", arch: "x64", locale: "en" },
      props: { feature: "room_create" },
    },
  ]);

describe("styx telemetry", () => {
  it("is on by default and, installed from npm or the desktop app, reports to the built-in Umami", () => {
    for (const runMode of ["npm", "desktop"] as const) {
      const { text } = run(["status"], {}, tempDir(), runMode);
      expect(text).toContain("Anonymous usage stats: on\n");
      expect(text).toContain(
        "Reporting to: https://60.205.92.58 (self-hosted Umami, at most once a day)",
      );
      expect(text).toContain("styx telemetry off");
    }
  });

  it("running from source only records locally unless STYXROOM_TELEMETRY_URL is set", () => {
    const { text } = run(["status"]);
    expect(text).toContain(
      "Anonymous usage stats: on (running from source does not report by default: only recorded locally, nothing is sent; to send, set STYXROOM_TELEMETRY_URL)",
    );
    expect(text).not.toContain("Reporting to");
    expect(run(["status"], { STYXROOM_TELEMETRY_URL: "https://stats.example.com" }).text).toContain(
      "Reporting to: https://stats.example.com (self-hosted Umami, at most once a day)",
    );
    // 设错了不退回内置地址
    expect(
      run(["status"], { STYXROOM_TELEMETRY_URL: "stats.example.com" }, tempDir(), "npm").text,
    ).toContain(
      "STYXROOM_TELEMETRY_URL is not an http(s) address: only recorded locally, nothing is sent",
    );
  });

  it("works out the run mode from where this copy of styxroom lives", () => {
    // 跑测试时就在仓库里：按源码运行算
    const output: string[] = [];
    telemetryCommand(["status"], { env: {}, dir: tempDir(), write: (text) => output.push(text) });
    expect(output.join("\n")).toContain("running from source does not report by default");
  });

  it("explains why it is off when the environment blocks it", () => {
    expect(run(["status"], { DO_NOT_TRACK: "1" }).text).toContain(
      "off (environment variable DO_NOT_TRACK is set)",
    );
    expect(run(["status"], { CI: "true" }).text).toContain("off (running in a CI environment)");
    expect(run([], { STYXROOM_TELEMETRY: "0" }).text).toContain("STYXROOM_TELEMETRY=0");
  });

  it("turns off, deletes unsent data, and turns back on", () => {
    const dir = tempDir();
    writeTelemetryState(dir, readTelemetryState(dir).state);
    queued(dir);
    expect(run(["off"], {}, dir).text).toContain("turned off");
    expect(readTelemetryState(dir).state.enabled).toBe(false);
    expect(readTelemetryQueue(dir)).toEqual([]);
    expect(run(["status"], {}, dir).text).toContain("off (you turned it off");
    expect(run(["preview"], {}, dir).text).toBe("Anonymous usage stats is off, nothing to send.");
    run(["on"], {}, dir);
    expect(readTelemetryState(dir).state.enabled).toBe(true);
  });

  it("prints the same Umami request body the Server would send", () => {
    const dir = tempDir();
    const { state } = readTelemetryState(dir);
    writeTelemetryState(dir, state);
    expect(run(["preview"], {}, dir).text).toBe("No data waiting to be sent.");
    queued(dir);
    const payload = JSON.parse(run(["preview"], {}, dir).text);
    expect(payload).toEqual([
      {
        type: "event",
        payload: {
          website: "b2d13ec6-3fa6-47bf-9cbd-7317357517fc",
          hostname: "DarthSandD.github.io",
          url: "/feature_first_used",
          name: "feature_first_used",
          language: "en",
          timestamp: expect.any(Number),
          id: state.installId,
          data: {
            schema: 1,
            version: "0.4.9",
            runMode: "npm",
            os: "linux",
            arch: "x64",
            locale: "en",
            feature: "room_create",
          },
        },
      },
      // 最后一条把公共字段写成会话属性
      {
        type: "identify",
        payload: {
          website: "b2d13ec6-3fa6-47bf-9cbd-7317357517fc",
          timestamp: expect.any(Number),
          id: state.installId,
          data: { version: "0.4.9", runMode: "npm", os: "linux", arch: "x64", locale: "en" },
        },
      },
    ]);
    const site = "0f8c2a4e-1b3d-4e5f-8a9b-0c1d2e3f4a5b";
    const custom = JSON.parse(run(["preview"], { STYXROOM_TELEMETRY_SITE: site }, dir).text);
    expect(custom[0].payload.website).toBe(site);
  });

  it("includes today's heartbeat that is still waiting for someone to send a message", () => {
    const dir = tempDir();
    const time = hourOf(Date.now());
    const pendingHeartbeat = {
      event: "heartbeat" as const,
      time,
      context: {
        version: "0.4.9",
        runMode: "npm",
        os: "linux",
        arch: "x64",
        locale: "en",
      } as const,
      props: { agents: { claude: 1 }, rooms: "1", active: "no" },
    };
    writeTelemetryState(dir, { ...readTelemetryState(dir).state, pendingHeartbeat });
    const preview = () =>
      JSON.parse(run(["preview"], {}, dir).text) as Array<{ payload: { data: object } }>;
    // 心跳是一条 pageview 加一条同名自定义事件，带一样的字段；最后是 identify
    expect(preview().map((item) => item.payload.data)).toEqual([
      expect.objectContaining({ agents_claude: 1, rooms: "1", active: "no" }),
      expect.objectContaining({ agents_claude: 1, rooms: "1", active: "no" }),
      { version: "0.4.9", runMode: "npm", os: "linux", arch: "x64", locale: "en" },
    ]);
    expect(run(["status"], {}, dir).text).toContain("Data waiting to send: 1 items");
    // 当天有人发过消息：发出去时是 active=yes
    writeTelemetryState(dir, {
      ...readTelemetryState(dir).state,
      activeDay: time.slice(0, 10),
    });
    expect(preview()[0]!.payload.data).toMatchObject({ active: "yes" });
    expect(preview()[1]!.payload.data).toMatchObject({ active: "yes" });
    // 关掉时待定的心跳也一起删掉
    run(["off"], {}, dir);
    expect(readTelemetryState(dir).state).not.toHaveProperty("pendingHeartbeat");
  });

  it("resets the install ID", () => {
    const dir = tempDir();
    const { state } = readTelemetryState(dir);
    writeTelemetryState(dir, state);
    const { text } = run(["reset"], {}, dir);
    const next = readTelemetryState(dir).state.installId;
    expect(next).not.toBe(state.installId);
    expect(text).toContain(next);
  });

  it("rejects unknown subcommands", () => {
    expect(() => run(["maybe"])).toThrow(/telemetry maybe/);
  });
});

describe("recordCliTelemetry", () => {
  const record = (dir: string, env: NodeJS.ProcessEnv = {}) =>
    recordCliTelemetry(
      "update_result",
      { kind: "npm", outcome: "failure", reason: "install_failed", error: "npm ERR! 403" },
      { version: "0.4.9", env, dir },
    );

  it("appends to the local queue only (never sends), without free text", () => {
    const dir = tempDir();
    writeTelemetryState(dir, readTelemetryState(dir).state);
    record(dir);
    expect(readTelemetryQueue(dir).map((event) => event.props)).toEqual([
      { kind: "npm", outcome: "failure", reason: "install_failed" },
    ]);
  });

  it("does nothing when turned off, blocked, or before any Server has set it up", () => {
    const fresh = tempDir();
    record(fresh);
    expect(existsSync(path.join(fresh, "queue.jsonl"))).toBe(false);

    const blocked = tempDir();
    writeTelemetryState(blocked, readTelemetryState(blocked).state);
    record(blocked, { DO_NOT_TRACK: "1" });
    expect(readTelemetryQueue(blocked)).toEqual([]);

    const off = tempDir();
    writeTelemetryState(off, { ...readTelemetryState(off).state, enabled: false });
    record(off);
    expect(readTelemetryQueue(off)).toEqual([]);
  });
});
