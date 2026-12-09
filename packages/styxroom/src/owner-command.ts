import { parseArgs } from "node:util";
import { readServiceState } from "./service.js";
import { styxroomHome } from "./home-dir.js";
import path from "node:path";

const usage = `
Usage:
  styx owner password [--data-dir PATH] [--stdin]

Notes:
  Set or change the room owner password. Once set, open the web page from any address (for example a cloud server's http://public-IP:8787),
  click "Owner login" on the "Invitation needed" page and enter the password. After changing the password, devices signed in with the old password are signed out.
  Start the Server with styx start first. Password must be at least 8 characters.

Options:
  --data-dir PATH  The Server's data directory (default ~/.styxroom)
  --stdin          Read the password from standard input (one line), for scripts; without it, type it twice in the terminal, no echo
`;

/** 在终端里读一行，不回显（密码） */
async function promptHidden(question: string): Promise<string> {
  const input = process.stdin;
  if (!input.isTTY)
    throw new Error(
      "No interactive terminal; in scripts pass the password with --stdin from standard input.",
    );
  process.stdout.write(question);
  input.setRawMode(true);
  input.resume();
  input.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let value = "";
    const done = (error?: Error) => {
      input.setRawMode(false);
      input.pause();
      input.off("data", onData);
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") return done();
        if (char === "\u0003") return done(new Error("Cancelled."));
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else if (char >= " ") value += char;
      }
    };
    input.on("data", onData);
  });
}

async function readStdinLine(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8").split(/\r?\n/)[0] ?? "";
}

export async function ownerCommand(args: string[]): Promise<void> {
  const [sub, ...rest] = args;
  if (sub !== "password") {
    console.log(usage);
    if (sub && sub !== "--help" && sub !== "-h") throw new Error(`Unknown subcommand: "${sub}".`);
    return;
  }
  const parsed = parseArgs({
    args: rest,
    options: {
      "data-dir": { type: "string" },
      stdin: { type: "boolean", default: false },
      help: { type: "boolean", short: "h" },
    },
  });
  if (parsed.values.help) {
    console.log(usage);
    return;
  }
  const dataDir = path.resolve(parsed.values["data-dir"] ?? styxroomHome());
  const state = readServiceState(dataDir);
  if (!state?.shutdownToken) {
    throw new Error(
      "没有找到由 styx start 启动、正在运行的 Server。先运行 npx styxroom 启动；用 STYXROOM_OWNER_PASSWORD 环境变量启动也能预置密码。",
    );
  }
  let password: string;
  if (parsed.values.stdin) {
    password = await readStdinLine();
  } else {
    password = await promptHidden("新的房主密码：");
    const again = await promptHidden("再输入一次：");
    if (again !== password) throw new Error("两次输入的不一样，密码没有改。");
  }
  let response: Response;
  try {
    response = await fetch(new URL("/api/local/launcher/owner-password", state.healthUrl), {
      method: "PUT",
      headers: { "content-type": "application/json", "x-styx-shutdown": state.shutdownToken },
      body: JSON.stringify({ password }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new Error(`连不上 Server：${(error as Error).message}`, { cause: error });
  }
  const payload = (await response.json().catch(() => ({}))) as {
    error?: string;
    revoked?: number;
  };
  if (response.status === 404) {
    throw new Error(
      "正在运行的 Server 版本太旧，不支持房主密码。先运行 npx styxroom@latest update。",
    );
  }
  if (!response.ok) throw new Error(payload.error ?? `Server 返回 ${response.status}`);
  console.log("[styx] 房主密码已设好。从任何地址打开网页，点「房主登录」输入密码即可进入。");
  if (payload.revoked) console.log(`[styx] 之前用旧密码登录的 ${payload.revoked} 台设备已退出。`);
}
