import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import {
  DEV_MARKER_STALE_MS,
  DevPortMarker,
  devMarkerActive,
  devMarkerDir,
  readDevMarker,
} from "./dev-marker.mjs";

function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "styx-dev-marker-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

test("marker dir follows the legacy ~/.ai-styx only when it is the one that exists", (t) => {
  const home = tempHome(t);
  assert.equal(devMarkerDir(home), path.join(home, ".styxroom", "dev-supervisors"));
  fs.mkdirSync(path.join(home, ".ai-styx"));
  assert.equal(devMarkerDir(home), path.join(home, ".ai-styx", "dev-supervisors"));
  fs.mkdirSync(path.join(home, ".styxroom"));
  assert.equal(devMarkerDir(home), path.join(home, ".styxroom", "dev-supervisors"));
});

test("writing the marker never creates ~/.styxroom next to a not-yet-migrated ~/.ai-styx", (t) => {
  const home = tempHome(t);
  fs.mkdirSync(path.join(home, ".ai-styx"));
  const file = path.join(devMarkerDir(home), "8787.json");
  const marker = new DevPortMarker({ port: 8787, repoRoot: "/repo", file });
  marker.start();
  t.after(() => marker.remove());
  assert.equal(fs.existsSync(path.join(home, ".styxroom")), false);
  assert.equal(readDevMarker(file).port, 8787);
});

test("marker records the launcher, follows supervisor state and refreshes its heartbeat", async (t) => {
  const home = tempHome(t);
  const file = path.join(home, "8787.json");
  const marker = new DevPortMarker({
    port: 8787,
    repoRoot: "/repo",
    dataDir: "/tmp/styx-data",
    pid: 4242,
    supervisorPid: process.pid,
    file,
    heartbeatMs: 20,
  });
  marker.update({ state: "building", generation: 7 });
  assert.equal(fs.existsSync(file), false, "nothing is written before start()");
  marker.start();
  t.after(() => marker.remove());
  let record = readDevMarker(file);
  assert.deepEqual(
    {
      pid: record.pid,
      supervisorPid: record.supervisorPid,
      port: record.port,
      repo: record.repo,
      dataDir: record.dataDir,
    },
    {
      pid: 4242,
      supervisorPid: process.pid,
      port: 8787,
      repo: "/repo",
      dataDir: "/tmp/styx-data",
    },
  );
  assert.equal(record.state, "building");
  assert.equal(record.generation, 7);
  marker.update({ state: "restarting", generation: 8 });
  record = readDevMarker(file);
  assert.equal(record.state, "restarting");
  assert.equal(record.generation, 8);
  const before = record.updatedAt;
  await delay(60);
  assert.notEqual(readDevMarker(file).updatedAt, before, "heartbeat refreshed updatedAt");
  assert.equal(fs.readdirSync(home).length, 1, "no temporary files left behind");
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("a supervisor self-reload keeps the marker; a real stop removes only its own", (t) => {
  const home = tempHome(t);
  const file = path.join(home, "8787.json");
  const first = new DevPortMarker({
    port: 8787,
    repoRoot: "/repo",
    pid: 4242,
    supervisorPid: 1,
    file,
  });
  first.start();
  first.hold();
  assert.equal(readDevMarker(file).state, "reloading");
  // 下一代 supervisor（同一个启动器）接手：不算别人
  const next = new DevPortMarker({
    port: 8787,
    repoRoot: "/repo",
    pid: 4242,
    supervisorPid: 2,
    file,
  });
  assert.equal(next.heldByOther({ isAlive: () => true }), undefined);
  next.start();
  t.after(() => next.remove());
  // 上一代晚到的清理不能删掉下一代写的
  first.remove();
  assert.equal(readDevMarker(file).supervisorPid, 2);
  next.remove();
  assert.equal(fs.existsSync(file), false);
});

test("another live pnpm dev on the same port is detected; dead or silent ones are not", (t) => {
  const home = tempHome(t);
  const file = path.join(home, "8787.json");
  const write = (record) => fs.writeFileSync(file, JSON.stringify(record));
  const mine = new DevPortMarker({ port: 8787, repoRoot: "/mine", pid: 1111, file });
  const now = Date.now();
  write({ pid: 2222, port: 8787, repo: "/other", updatedAt: new Date(now).toISOString() });
  assert.equal(mine.heldByOther({ isAlive: () => true, now }).repo, "/other");
  assert.equal(mine.heldByOther({ isAlive: () => false, now }), undefined, "dead launcher");
  assert.equal(
    mine.heldByOther({ isAlive: () => true, now: now + DEV_MARKER_STALE_MS + 1 }),
    undefined,
    "heartbeat stopped (supervisor killed)",
  );
});

test("marker activity needs a live pid and a fresh heartbeat", () => {
  const now = Date.now();
  const marker = { pid: 1, port: 8787, updatedAt: new Date(now).toISOString() };
  assert.equal(devMarkerActive(marker, { isAlive: () => true, now }), true);
  assert.equal(devMarkerActive(marker, { isAlive: () => false, now }), false);
  assert.equal(
    devMarkerActive({ ...marker, updatedAt: "garbage" }, { isAlive: () => true, now }),
    false,
  );
  assert.equal(devMarkerActive(undefined, { isAlive: () => true, now }), false);
});
