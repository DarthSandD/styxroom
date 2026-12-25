import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindGitProject } from "./git-handoff.js";

let root: string;
afterEach(async () => {
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
});
function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    [
      "-c",
      "user.email=styx@example.invalid",
      "-c",
      "user.name=Test",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}
async function commit(cwd: string, value: string) {
  await writeFile(path.join(cwd, "version"), value);
  git(cwd, "add", "version");
  git(cwd, "commit", "-m", value);
  return git(cwd, "rev-parse", "HEAD");
}
async function clones() {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "styx-handoff-")));
  const remote = path.join(root, "shared.git");
  const a = path.join(root, "one"),
    b = path.join(root, "two");
  git(root, "init", "--bare", "-b", "main", remote);
  git(root, "clone", remote, a);
  const base = await commit(a, "base");
  git(a, "push", "origin", "main");
  git(root, "clone", remote, b);
  const x = await commit(a, "X");
  const options = {
    remote: "origin",
    project: "demo",
    stateDir: path.join(root, "state"),
    push: true,
    warn: vi.fn(),
  };
  const sender = await bindGitProject({ ...options, cwd: a, identity: "a" });
  const receiver = () => bindGitProject({ ...options, cwd: b, identity: "b" });
  return { remote, a, b, base, x, options, sender, receiver };
}

describe("Git handoff with two independent clones", () => {
  it("pins X after Y, reuses verified worktrees and hands back a commit without touching either checkout", async () => {
    const { a, b, base, x, options, sender, receiver, remote } = await clones();
    await writeFile(path.join(a, "untracked"), "secret");
    await writeFile(path.join(b, "version"), "local");
    git(b, "add", "version");
    const task = await sender.publish(a, "first");
    expect(task).toMatchObject({ sha: x, excluded: 1 });
    expect(options.warn).toHaveBeenCalledWith(["untracked"]);
    expect(JSON.stringify(task)).not.toContain("untracked");
    const y = await commit(a, "Y");
    git(a, "push", "origin", y + ":refs/heads/" + task.branch);
    const client = await receiver();
    const selected = await client.checkout(task, "id");
    expect(selected.actual).toBe(x);
    expect(await readFile(path.join(selected.directory, "version"), "utf8")).toBe("X");
    expect(await (await receiver()).checkout(task, "id")).toEqual(selected);
    const fix = await commit(selected.directory, "fix");
    const back = await client.publish(selected.directory, "second");
    expect((await sender.checkout(back, "other-id")).actual).toBe(fix);
    await expect(client.checkout(task, "id")).rejects.toThrow(/改变/);
    expect(git(remote, "rev-parse", "main")).toBe(base);
    expect(git(a, "rev-parse", "HEAD")).toBe(y);
    expect(git(b, "rev-parse", "HEAD")).toBe(base);
    expect(git(a, "status", "--porcelain")).toBe("?? untracked");
    expect(git(b, "show", ":version")).toBe("local");
  }, 15000);

  it("requires local permission for new pushes and never force-pushes a divergent branch", async () => {
    const { options, a, remote, x } = await clones();
    const confirm = vi.fn(async () => false);
    const sender = await bindGitProject({
      ...options,
      cwd: a,
      identity: "a",
      push: false,
      confirm,
    });
    await expect(sender.publish(a, "task")).rejects.toThrow(/确认/);
    expect(git(remote, "branch", "--list", "styx/*")).toBe("");
    confirm.mockResolvedValue(true);
    await expect(sender.publish(a, "cancelled", AbortSignal.abort())).rejects.toThrow();
    expect(git(remote, "branch", "--list", "styx/*")).toBe("");
    const task = await sender.publish(a, "task");
    confirm.mockResolvedValue(false);
    expect(await sender.publish(a, "task")).toEqual(task);
    expect(confirm).toHaveBeenCalledTimes(3);
    git(a, "switch", "-c", "other", "HEAD~1");
    await commit(a, "diverged");
    confirm.mockResolvedValue(true);
    await expect(sender.publish(a, "task")).rejects.toThrow(/非快进/);
    expect(git(remote, "rev-parse", task.branch)).toBe(x);
  }, 10000);

  it("rejects untrusted refs, missing branches, unrelated SHAs, remote changes and dirty or replaced worktrees", async () => {
    const { a, b, sender, receiver } = await clones();
    const task = await sender.publish(a, "task");
    // 子进程不能继承外层 git -c 注入的 remote 配置。
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "remote.origin.url");
    vi.stubEnv("GIT_CONFIG_VALUE_0", a);
    const client = await receiver();
    for (const bad of [
      { project: "other" },
      { branch: "main" },
      { branch: "styx/demo/../../main" },
      { sha: "HEAD" },
    ])
      await expect(client.checkout({ ...task, ...bad }, "id")).rejects.toThrow(/未授权/);
    await expect(
      client.checkout({ ...task, branch: "styx/demo/" + "0".repeat(32) }, "id"),
    ).rejects.toThrow(/拉取/);
    await expect(
      client.checkout({ ...task, sha: await commit(b, "elsewhere") }, "id"),
    ).rejects.toThrow(/不可达/);
    const { directory } = await client.checkout(task, "id");
    await writeFile(path.join(directory, "untracked"), "keep");
    await expect(client.checkout(task, "id")).rejects.toThrow(/未提交/);
    expect(await readFile(path.join(directory, "untracked"), "utf8")).toBe("keep");
    await rm(directory, { recursive: true });
    await symlink(a, directory, "junction");
    await expect(client.checkout(task, "id")).rejects.toThrow(/替换/);
    await expect(sender.publish(b, "wrong")).rejects.toThrow(/授权不符/);
    vi.unstubAllEnvs();
    git(b, "remote", "set-url", "origin", a);
    await expect(client.checkout(task, "other")).rejects.toThrow(/授权不符/);
    await expect(receiver()).rejects.toThrow(/授权不符/);
  }, 15000);
});
