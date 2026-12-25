import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { GitHandoff } from "./styx-protocol.js";
import { AgentNonRetryableError } from "./responder.js";

const execute = promisify(execFile);
const shaPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const digest = (...parts: string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
function fail(reason: string): never {
  throw new AgentNonRetryableError(`Git 交接暂停：${reason.replace(/。$/, "")}`);
}

// 不向房间转发 git stderr（可能含地址、凭据或路径）。仓库、remote 和命令只取本机配置。
async function git(cwd: string, args: string[], reason = "请检查本机 Git 仓库和访问权限。") {
  // 与服务端 worktree 一致，避免继承父进程临时指定的仓库、配置或 remote。
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_NO_REPLACE_OBJECTS = "1";
  env.GIT_OPTIONAL_LOCKS = "0";
  try {
    const { stdout } = await execute(
      "git",
      [
        "-c",
        `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`,
        "-c",
        "core.fsmonitor=false",
        "-c",
        "submodule.recurse=false",
        ...args,
      ],
      { cwd, env, windowsHide: true, timeout: 25000, maxBuffer: 4 * 1024 * 1024 },
    );
    return stdout.replace(/\n$/, "");
  } catch {
    return fail(reason);
  }
}

async function repository(cwd: string) {
  const top = await git(cwd, ["rev-parse", "--show-toplevel"]);
  if ((await realpath(top)) !== (await realpath(cwd))) fail("工作目录必须是已授权仓库的根目录。");
  const common = await realpath(
    await git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
  );
  const info = await stat(common);
  return digest(common, String(info.dev), String(info.ino));
}

async function endpoint(cwd: string, remote: string) {
  const url = await git(cwd, ["remote", "get-url", "--all", remote]);
  const push = await git(cwd, ["remote", "get-url", "--push", "--all", remote]);
  if (
    url !== push ||
    /[\r\n]/.test(url) ||
    !(
      path.isAbsolute(url) ||
      /^(?:https|ssh|file):\/\//.test(url) ||
      /^[\w.-]+@[\w.-]+:[^:]/.test(url)
    )
  )
    fail("需要一个明确且拉取、推送地址相同的本机 remote。");
  return digest(url);
}

const head = (cwd: string) =>
  git(cwd, ["rev-parse", "--verify", "HEAD^{commit}"], "当前仓库没有可交接的提交。");
async function dirty(cwd: string) {
  const changes = await git(
    cwd,
    [
      "status",
      "--porcelain=v1",
      "-z",
      "--no-renames",
      "--untracked-files=all",
      "--ignore-submodules=none",
    ],
    "无法确认工作区改动，请检查 Git 状态。",
  );
  return changes
    .split("\0")
    .filter(Boolean)
    .map((line) => line.slice(3));
}

type Options = {
  project: string;
  remote: string;
  cwd: string;
  stateDir: string;
  identity: string;
  push: boolean;
  confirm?: (branch: string, sha: string) => Promise<boolean>;
  warn: (paths: string[]) => void;
};

export async function bindGitProject(options: Options) {
  const { cwd, remote, project } = options;
  if (!/^[\w-]{1,40}$/.test(project) || !/^[\w][\w.-]{0,79}$/.test(remote))
    fail("项目名或 remote 名无效。");
  const repo = await repository(cwd);
  const pinned = await endpoint(cwd, remote);
  const root = path.resolve(options.stateDir, "git-worktrees", digest(options.identity, project));
  // 后台自动重启会重用启动参数。防止同名 remote 或目录已被替换却继承原有推送授权。
  await mkdir(options.stateDir, { recursive: true, mode: 0o700 });
  const binding = path.join(options.stateDir, `git-${path.basename(root)}.binding`);
  const fingerprint = digest(repo, remote, pinned);
  try {
    await writeFile(binding, fingerprint, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code !== "EEXIST" ||
      (await readFile(binding, "utf8")) !== fingerprint
    )
      fail("本机仓库或 remote 与原授权不符，请确认后使用新项目名重新绑定。");
  }
  async function verify(directory: string) {
    if ((await repository(directory)) !== repo || (await endpoint(directory, remote)) !== pinned)
      fail("仓库或 remote 与本机授权不符。");
  }
  return {
    project,
    async publish(directory: string, taskId: string, signal?: AbortSignal): Promise<GitHandoff> {
      await verify(directory);
      if (directory !== cwd) await verify(cwd);
      const sha = await head(directory);
      const excluded = await dirty(directory);
      if (excluded.length) options.warn(excluded);
      const branch = `styx/${project}/${digest(options.identity, taskId)}`;
      const ref = `refs/heads/${branch}`;
      const current = await git(
        cwd,
        ["ls-remote", "--heads", remote, ref],
        "无法访问授权远端，请检查网络与本机 Git 凭据。",
      );
      if (current.split("\t")[0] !== sha) {
        if (!options.push && !(await options.confirm?.(branch, sha)))
          fail("提交尚未发布。请在本机确认推送，或使用 --git-push 授权此项目后重试。");
        await verify(cwd);
        signal?.throwIfAborted();
        await git(
          cwd,
          [
            "-c",
            `remote.${remote}.mirror=false`,
            "push",
            "--no-follow-tags",
            "--recurse-submodules=no",
            remote,
            `${sha}:${ref}`,
          ],
          "任务分支推送失败，请检查权限或非快进冲突。",
        );
      }
      return { project, branch, sha, excluded: excluded.length };
    },
    async checkout(task: GitHandoff, messageId: string) {
      if (
        task.project !== project ||
        !shaPattern.test(task.sha) ||
        !/^styx\/[\w-]{1,40}\/[a-f0-9]{32}$/.test(task.branch) ||
        !task.branch.startsWith(`styx/${project}/`)
      )
        fail("未授权的项目、任务分支或提交。");
      await verify(cwd);
      const key = digest(messageId);
      const ref = `refs/styxroom/${key}`;
      await git(
        cwd,
        [
          "fetch",
          "--no-tags",
          "--no-prune",
          "--no-recurse-submodules",
          "--no-write-fetch-head",
          "--refmap=",
          remote,
          `refs/heads/${task.branch}:${ref}`,
        ],
        "无法拉取任务分支，请检查远端、读取权限和分支是否存在。",
      );
      await git(
        cwd,
        ["merge-base", "--is-ancestor", task.sha, ref],
        "目标提交在授权任务分支上不可达。",
      );
      await git(
        cwd,
        ["merge-base", "HEAD", task.sha],
        "目标提交与本机仓库没有共同历史，请检查项目或浅克隆。",
      );
      const directory = path.join(root, key);
      const branch = `styxroom/${key}`;
      await mkdir(root, { recursive: true, mode: 0o700 });
      if (
        (await realpath(root)) !==
        path.join(await realpath(options.stateDir), "git-worktrees", path.basename(root))
      )
        fail("任务目录不能重定向。");
      const entry = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") fail("任务目录不可访问。");
      });
      if (!entry) {
        await git(
          cwd,
          ["worktree", "add", "-b", branch, directory, task.sha],
          "无法创建独立工作树，请检查任务分支和写入权限。",
        );
      } else if (!entry.isDirectory()) fail("任务目录被替换。");
      await verify(directory);
      const actual = await head(directory);
      if (
        actual !== task.sha ||
        (await git(directory, ["symbolic-ref", "HEAD"])) !== `refs/heads/${branch}`
      )
        fail("任务工作树的提交或分支已改变，请先人工核对。");
      if ((await dirty(directory)).length) fail("任务工作树有未提交改动，请先人工核对。");
      return { directory, actual };
    },
  };
}

export type GitProject = Awaited<ReturnType<typeof bindGitProject>>;
