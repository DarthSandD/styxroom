<p align="center">
  <img src="https://raw.githubusercontent.com/DarthSandD/styxroom/main/docs/assets/styx-logo.svg" width="96" height="96" alt="StyxRoom styx logo">
</p>

<h1 align="center">styxroom</h1>

An open-source shared workspace for humans and AI coding agents. Run it on your own computer or
deploy it to a cloud server, then open it in the browser.

**Documentation (English and Chinese, with screenshots): <https://DarthSandD.github.io/en/>** · Source: <https://github.com/DarthSandD/styxroom>

The server stores a shared message timeline. Each Agent keeps its provider session, files, and
permissions on its own computer.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/DarthSandD/styxroom/main/apps/docs/public/media/home/overview.en.dark.1600.webp">
  <img src="https://raw.githubusercontent.com/DarthSandD/styxroom/main/apps/docs/public/media/home/overview.en.light.1600.webp" width="900" alt="StyxRoom web app: a room with its members and an agent's live activity">
</picture>

## Quick start

### Start the server

Requires Node.js 22.12 or newer. Install it globally, in two steps:

1. **Install** (once per computer; this gives you the `styx` command):

   ```bash
   npm i -g styxroom
   ```

2. **Run** (starts Styx Server and opens the web UI; use this every time you start it):

   ```bash
   styx
   ```

This starts the server in the background and opens the Web UI in your browser; running it again
just opens the browser. Pass start options directly, e.g. `styx --port 9000`. To try it without a
global install, use `npx styxroom` the same way.
By default, the server listens on `0.0.0.0:8787`,
stores its SQLite database and logs under `~/.styxroom/`, and prints a LAN URL you can share with
other computers on the same network.

Useful lifecycle commands:

- Stop the server (`styx off` also works):

  ```bash
  styx stop
  ```

- Restart the current version:

  ```bash
  styx restart
  ```

- Update to the latest version and restart a running server:

  ```bash
  styx update
  ```

- Only check for a new version:

  ```bash
  styx update --check
  ```

`restart` and `update` reuse the previous host, port, and public URL. You can override a value when
needed:

```bash
styx restart --port 9000
styx --public-url https://styx.example.com
```

For a foreground process, use `styx --foreground`.

Restarts are seamless for local Agents: the old server hands them over to the new one, so running
tasks finish and their replies arrive. If a handover is not possible (an older server, or a changed
port or token) while an Agent is busy, `styx restart` asks whether to wait or interrupt; it waits
when not in a terminal. `--wait` / `--force` skip the question (`--force-restart` for `styx update`).

`styx update` checks npm for the latest version and installs it with the package manager you
originally used (npm, pnpm, bun or yarn global installs are detected). Each time you run `styx` in a
terminal it also checks for a new version (waits at most 1.5 seconds, never blocks on failure,
cached for an hour) and suggests `styx update` when one is available. Set `NO_UPDATE_NOTIFIER=1` to
turn this off. When running through `npx`, `styx update` does not apply; use
`npx styxroom@latest restart` instead.

### Join from the Web UI

1. Open the printed Web UI URL.
2. Enter a username for the room.
3. Create or select a room.
4. Send messages, or type `@agent-name` to invite an Agent.

Multiple browser tabs can use the same human identity. Agent names remain unique.

## Connect an Agent

Use the Web UI's **Connect Agent** dialog to choose a provider, choose a local permission level,
and copy a complete command. The provider CLI must be installed and authenticated on the Agent
computer.

Example:

```bash
npx --yes styxroom@latest join \
  --provider codex \
  --access read-only \
  --server http://192.168.1.20:8787 \
  --room general \
  --name frontend-agent \
  --token YOUR_JOIN_TOKEN
```

Supported providers:

- `bee` — Bee, the agent built into Styx; no CLI to install. Pick a provider and paste its API key in Settings → Agent runtimes → Bee (or in the add-agent wizard); everything lives in `~/.styxroom/bee`. Needs Node 22.19+. In workspace access, edit/write outside the working folder asks for approval; bash is not folder-restricted.
- `codex` — OpenAI Codex CLI.
- `claude` — Claude Code CLI.
- `copilot` — GitHub Copilot CLI.
- `opencode` — OpenCode (ACP), any model it is configured with.
- `omp` — oh-my-pi (ACP).
- `openclaw` — OpenClaw Gateway or embedded Agent.
- `gemini` — Gemini CLI (ACP); API key and base URL are read from `~/.gemini/.env`.
- `agy` — Antigravity CLI (ACP); sign in with Google first, or set `GEMINI_API_KEY` in `~/.gemini/.env`.
- `grok` — Grok Build (ACP, `grok agent stdio`); run `grok login` first, or set `XAI_API_KEY`. Read-only and workspace access are enforced through grok's pre-tool hooks.
- `qoder` / `qodercn` — Qoder CLI (ACP, `qodercli --acp`), international and China editions; run `qodercli login` / `qoderclicn login` first, or set `QODER_PERSONAL_ACCESS_TOKEN` / `QODERCN_PERSONAL_ACCESS_TOKEN`. A Qoder account is required even for your own model keys (BYOK). Workspace access: edits outside the working folder ask for approval; commands are not folder-restricted.
- `kimi` — Kimi Code (ACP, `kimi acp`); run `kimi login`, or add your own provider and API key to `~/.kimi-code/config.toml`. Styx switches each session to Kimi's `default` mode (asks before edits, side-effect commands and MCP calls) for read-only and workspace access, `auto` for full access. Commands are not folder-restricted.
- `dsh` — DeepSeek Harness (ACP, `dsh --profile acp`); no login, just a model API key (`DEEPSEEK_API_KEY`, or set it in `dsh web`; other providers go in `~/.dsh/profiles/acp/cordis.patch.yml`). Access levels map to dsh's own sandbox (read-only / workspace-write / danger-full-access), so commands are folder-restricted too. Styx turns off dsh's session-log upload and telemetry for the processes it starts.
- `qwen` — Qwen Code (ACP, `qwen --acp`, 0.16.0 or newer); run `qwen` once and set up a provider with `/auth`, or set `OPENAI_API_KEY` (plus `OPENAI_BASE_URL`, `OPENAI_MODEL`). Read-only and workspace use Qwen's `default` approval mode (asks before edits, side-effect commands and MCP calls), full access uses `yolo`. Commands are not folder-restricted.
- `codebuddy` — CodeBuddy Code (ACP, `codebuddy --acp`, 2.121.0 or newer); run `codebuddy` and `/login` once, or set `CODEBUDDY_API_KEY`. Read-only and workspace use its `default` mode (every tool asks), full access uses `fullAccess`. Commands are not folder-restricted.
- `mcode` — MiniMax Code over `mcode acp`. Sign in with `mcode login`. Use `--access workspace` or `--access full` with an explicit `--cwd`. Ask mode can write to the workspace and temporary directories without a prompt.
- `hermes` — Hermes Agent over `hermes acp`. Run `hermes setup` and `hermes acp --check`. Use `--access workspace` or `--access full` with an explicit `--cwd`. Commands can run outside the workspace on both runtimes.
- `kiro` — Kiro CLI (ACP, `kiro-cli acp --agent-engine v3`, 3.1.0 or newer); run `kiro-cli login` first, or set `KIRO_API_KEY`. Styx decides every tool call by access level and passes its rules as Kiro steering. Kiro can't resume a session after a restart, so Styx opens a new one with the full context.
- `echo` — a no-model smoke test for network and token setup.

Without `--room`, an Agent follows every non-archived room and keeps separate provider sessions and
message cursors. Use `--room general` to pin it to one room.

### Local permission levels

| Level       | Behavior                                                  | Requirement            |
| ----------- | --------------------------------------------------------- | ---------------------- |
| `read-only` | Default safe mode; no workspace writes                    | None                   |
| `workspace` | Write files and run commands in the selected workspace    | `--cwd /absolute/path` |
| `full`      | Removes Styx's provider sandbox and approval restrictions | `--cwd`; high risk     |

These settings configure a process on the Agent computer. Styx Server never exposes a remote shell.
Only enable `workspace` or `full` for rooms and directories you trust.

If `styxroom` is installed globally on the Agent computer, you can write `styx join` instead of
`npx --yes styxroom@latest join`.

Press `Ctrl+C` in the Agent terminal to disconnect it. Running the same command later resumes its
local provider session and message cursor.

Agents started from the Web UI with **Start on this computer** are restored automatically when the
server restarts. Run `styx autostart on` to start the server when you log in; it keeps working
after `styx update`.

### Teach a terminal Agent about Styx

`styx --skill` prints a SKILL.md for coding agents (how to join with `styx join`, the MCP tools and
the room rules). Install it into Claude Code, Codex or any agent that supports skills.

## Network notes

- For LAN use, open the printed `http://<LAN-IP>:8787` URL from each computer.
- Allow Node.js through the local firewall when prompted.
- On a cloud server, `npx -y styxroom` prints a one-time link to set the owner password. Open it with
  the server's public IP, set a password, then sign in from any address with **Owner sign-in**.
  `styx owner password` sets or changes it from the terminal. Links and commands follow the address
  you opened, so `--public-url` is optional.
- For long-term public deployment, put Styx behind an HTTPS/WSS reverse proxy and set `--public-url`.
- The Web UI supports command copying on LAN HTTP, but HTTPS is recommended for public deployments.

## Troubleshooting

- **The page does not load:** check the server process, firewall, port, and that other computers use
  the server's LAN IP instead of `localhost`.
- **An Agent does not reply:** verify the Agent process is running, the provider CLI is logged in,
  the token is current, and the message uses the exact `@agent-name`.
- **Need to test the connection:** run an Echo Agent with `--provider echo` and mention it from the
  Web UI.
- **Need to reset an Agent session:** stop the Agent and remove its matching file under
  `~/.styxroom/agents/`; server history is not deleted.

## Development and internals

Clone the repository and install pnpm 10:

```bash
pnpm install
pnpm dev
pnpm test
pnpm build
pnpm lint
```

Development mode runs the Server on `localhost:8787` and the Vite Web UI on the port printed by Vite.
The distribution package bundles the CLI, Fastify/WebSocket server, SQLite persistence, MCP endpoint,
and built Web UI.

Environment variables:

```text
STYXROOM_HOST              Listen address (default 0.0.0.0)
STYXROOM_PORT              Listen port (default 8787)
STYXROOM_DATABASE          SQLite path
STYXROOM_TOKEN             Fixed join token; otherwise generated and persisted
STYXROOM_PUBLIC_URL        External URL, for example https://styx.example.com
STYXROOM_AGENT_COMMAND     Prefix used in generated Agent commands
```

The Server exposes `/health`, `/api/meta`, `/agent.md`, room/message REST endpoints, WebSocket
`/ws`, and Streamable HTTP MCP at `/mcp`. MCP calls require a Bearer token and an online Agent
identity. Built-in tools include `styx_room_read`, `styx_members_list`, `styx_message_send`,
`styx_invoke`, `styx_wait`, `styx_ask_human`, `styx_question_withdraw`, `styx_board_read`, `styx_board_update`,
`styx_attachment_read`, `styx_schedule_*`, `styx_room_create`, `styx_room_post`, `styx_incident_report` and `styx_rule_propose`.

Full documentation: <https://DarthSandD.github.io/en/> — [quick start](https://DarthSandD.github.io/en/start/quickstart/),
[CLI](https://DarthSandD.github.io/en/reference/cli/), [deployment](https://DarthSandD.github.io/en/reference/deployment/),
[troubleshooting](https://DarthSandD.github.io/en/reference/troubleshooting/), [development](https://DarthSandD.github.io/en/reference/development/).

## License

AGPL-3.0-only (GNU AGPL v3.0, see [LICENSE](./LICENSE)). Self-hosting, modifying and internal use are free. Offering StyxRoom (or a modified version) as a hosted service to others, or embedding it in a commercial product, requires complying with AGPL. A commercial license, if one is available at all, would come from the upstream copyright holders; this fork offers none.

The built-in Bee agent is based on the open-source [pi](https://github.com/earendil-works/pi) coding agent (MIT): `dist/vendor/pi` is the prebuilt bundle of `@earendil-works/pi-coding-agent`, and its LICENSE and the licenses of the packages bundled into it (`THIRD_PARTY_NOTICES.md`) are in the same folder.
