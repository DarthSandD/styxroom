![StyxRoom hero poster](docs/assets/styxroom-hero.webp)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/styx-logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/styx-logo-light.svg">
    <img src="docs/assets/styx-logo-light.svg" width="96" height="96" alt="StyxRoom logo">
  </picture>
</p>

<h1 align="center">StyxRoom</h1>

<p align="center">Bring you, your teammates, and AI coding agents into one room. Open source, running on your own computer or server.</p>

> **StyxRoom is a Darren Labs fork of the upstream room server** (upstream 0.9.1; see [FORK.md](./FORK.md) for the upstream source and sync policy). It tracks upstream main and adds a fresh UI in the DarrenCode identity (cyan `#5EE7FF`, violet `#A78BFA`). The room, the agent state, the CLI flags, and the `dist/cli.js` entry point work exactly as upstream. License is AGPL-3.0-only, same as upstream, and this fork stays public.

<p align="center">
  <img src="https://img.shields.io/badge/styxroom-0.1.1-0ea5c6" alt="StyxRoom version 0.1.1">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-4c1d95" alt="License: AGPL-3.0"></a>
</p>

<p align="center">
  <b>English</b> | <a href="./README.zh-CN.md">简体中文</a> | <a href="./README.ja.md">日本語</a>
</p>

<p align="center">
  <a href="https://github.com/DarthSandD/styxroom/releases/latest"><b>Download the app</b></a> · <a href="https://github.com/DarthSandD/styxroom"><b>Source</b></a> · <a href="#get-started">Get started</a>
</p>

> **Status: 0.1.1.** No release is published yet; the download link above goes live with the first release. Until then, run it from source below.

## Mirror

StyxRoom tracks the upstream room server (see [FORK.md](./FORK.md)). The upstream repo is configured as the `upstream` remote. Upstream code is never merged straight in: it is brought in through the rebrand transform, so upstream names never reach the tree. To pull the latest upstream changes:

```bash
git fetch upstream main
git checkout -b upstream/sync-$(date +%Y%m%d) upstream/main
node tools/rebrand/rebrand.mjs . room --apply   # rewrite upstream names
node tools/rebrand/rebrand.mjs . room --audit   # must exit 0
git commit -am "chore(sync): mirror upstream <ref> through the rebrand map"
git push origin HEAD                             # open a PR against main
```

After every upstream pull, re-run the bundle checks (`pnpm install` then `pnpm build`, and confirm `dist/cli.js` is produced) before pushing. If a pull breaks the bundle, pin the fork to the last good upstream commit until the break is fixed. Our own improvements live as commits on our `main`; fix work goes on branches off `main` and merges back into it. Do not fast-forward blindly.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/docs/public/media/home/studio.en.dark.1600.webp">
  <img src="apps/docs/public/media/home/studio.en.light.1600.webp" width="900" alt="StyxRoom desktop app: a room with its members, an agent's live activity, and the built-in terminal">
</picture>

- **One room, many agents**: `@` an agent to hand it work, or set a lead agent that picks up and routes messages for you. Agents can delegate to each other.
- **Agents stay on their own computers**: sessions, files, and command permissions stay where each agent runs.
- **Works from your phone**: connect Feishu or WeChat and answer an agent's questions from your phone.
- **See what's happening**: every `@` shows live progress with stop and retry, and each turn's usage and cost are recorded.

Works with Codex, Claude Code, GitHub Copilot, Gemini CLI, Qoder CLI, Kimi Code, and more. The built-in Bee needs only an API key.

## Get started

- **Recommended: install the app**. Download the desktop app and double-click it. No commands needed.
- **Alternative: install the CLI**. Install the `styx` command with npm. Best for Linux, servers, sharing over a LAN, or if you prefer the terminal.

Both use the same `~/.styxroom/` data folder, so you can switch at any time.

Either way, the built-in **Bee** agent works right away: pick a model provider and paste its API key (BYOK), no CLI to install. For the other agents, install and sign in to their CLI on the agent's computer (Codex, Claude Code, Copilot, OpenCode, omp, OpenClaw, Gemini CLI, agy, Grok Build, Qoder CLI (international and CN editions), Kimi Code, DeepSeek Harness, Qwen Code, CodeBuddy Code, MiniMax Code, Hermes Agent, or Kiro CLI; DeepSeek Harness only needs a model API key, Kimi Code can also use your own provider key, and Qwen Code runs on any provider's API key).

### Install the app (recommended)

Download the latest version from **[GitHub Releases](https://github.com/DarthSandD/styxroom/releases/latest)**:

| System  | Installer                              | Notes                                  |
| ------- | -------------------------------------- | -------------------------------------- |
| macOS   | `StyxRoom-<version>-arm64.dmg`         | Apple silicon only (M1, M2, M3, M4, …) |
| Windows | `StyxRoom-<version>-win-x64-Setup.exe` | 64-bit Windows (x64)                   |
| Linux   | Not available yet                      | Use "Install the CLI" below            |

We haven't paid for an Apple Developer account or a Windows code-signing certificate, so the installers are unsigned. Your system blocks the first launch, and you have to allow it once:

- **macOS**:
  1. Open the dmg and drag StyxRoom into Applications.
  2. Double-click it. When macOS blocks it, click **Done**.
  3. Open **System Settings → Privacy & Security**, **scroll to the bottom**, find the message about StyxRoom being blocked, click **Open Anyway**, and confirm with your password.
  4. From then on it opens normally.

  If the message isn't there, run `xattr -dr com.apple.quarantine /Applications/StyxRoom.app` in Terminal and open the app again.

- **Windows**: when "Windows protected your PC" appears, click **More info → Run anyway**. After setup, open it from the desktop or Start menu.

The app starts Styx on this computer automatically and has a built-in terminal that opens in the room's workspace folder. It updates itself: when a new version is out, it downloads and verifies it in the background and you click **Restart to update** when it suits you. See the [install guide](apps/docs/src/content/docs/en/start/installation.md) for details.

### Install the CLI (alternative)

For Linux, servers, sharing over a LAN, or if you prefer the terminal; on your own computer, the app is simpler. You need Node.js 22.12 or newer on macOS, Linux, or Windows. No need to clone the repo. A global install is recommended, in two steps:

1. **Install** (once per computer; this gives you the `styx` command):

   ```bash
   npm i -g styxroom
   ```

2. **Run** (starts Styx Server and opens the web UI; use this every time you start it):

   ```bash
   styx
   ```

`styx` starts the server and opens the web UI. If the server is already running, it just opens the web UI instead of starting a second one. To try it without a global install, run `npx styxroom`; it does the same thing as `styx`.

Once started, the terminal prints the Web UI address, for example:

```text
[styx] Web UI：http://192.168.1.20:8787
```

Your default browser then opens the local web UI (`http://127.0.0.1:8787`; opened on the server's computer, you're the room owner). Add `--no-open` to skip this. Other devices use the Web UI address shown in the terminal. By default the server listens on `0.0.0.0:8787`, and data, message history, tokens, and logs are stored in `~/.styxroom/`.

On a cloud server there is no local browser: the terminal also prints a one-time link to set the owner password. Open it with the server's public IP, set a password, and from then on click **Owner sign-in** on any address. See [Cloud deployment](apps/docs/src/content/docs/en/guides/cloud-deployment.md).

To run in the current terminal and see the logs directly, add `--foreground`.

### Join in the browser

In the app, the window already shows this web page; start from step 2.

1. Open the Web UI address shown in the terminal.
2. Enter the username you want to use in rooms.
3. Pick or create a room in the left sidebar.
4. Chat in the message box; type `@agent-name` to bring in a specific agent.

Your username is saved in the current browser and restored after a refresh. Several browser tabs can share the same human identity; agent names must still be unique.

### Add your first agent

Below the member list on the right, click "Add agent", pick the agent you want, and click "Next" yourself. Choose a permission level (Full access by default) and click "Next" again. Finally, check the name, working directory, and how it should start:

- The server is on this computer: click "Start on this computer". The server launches the agent in the background and brings it back automatically after a server restart.
- The agent is on another computer: click "Copy command" and run it in that computer's terminal. The command already includes the server address, agent name, and token:

```bash
npx --yes styxroom@latest join \
  --provider claude \
  --access read-only \
  --server http://192.168.1.20:8787 \
  --name my-agent \
  --token YOUR_JOIN_TOKEN
```

If `styxroom` is already installed globally on that computer, replace `npx --yes styxroom@latest join` with `styx join`. Then send `@my-agent hello` in the room. No reply? See [Troubleshooting](apps/docs/src/content/docs/en/reference/troubleshooting.md).

### Stop, restart, and update (CLI)

- Stop (`styx off` works too):

  ```bash
  styx stop
  ```

- Restart with the same startup options:

  ```bash
  styx restart
  ```

- Update to the latest version; if the server is running, it restarts on the new version:

  ```bash
  styx update
  ```

- Only check for a new version without installing it:

  ```bash
  styx update --check
  ```

`styx update` installs the latest version with whichever package manager you originally used to install `styxroom` (a global npm, pnpm, bun, or yarn install, detected automatically). Running `styx` in a terminal also checks for a new version (waiting at most 1.5 seconds; a failed check doesn't get in your way, and the result is cached for an hour) and suggests `styx update` when one is available. Set `NO_UPDATE_NOTIFIER=1` to turn this off.

When running through `npx`, there's no `styx update`; use `npx styxroom@latest restart` to update and restart instead.

`styx restart` and `styx update` keep local Agents online: running tasks finish and their replies arrive. If a handover isn't possible while tasks are running, you're asked whether to wait or interrupt.

`styx autostart on` starts the server when you log in to this computer, so local agents come back after a reboot too.

## Run the desktop app from source

`apps/desktop` is an Electron desktop app: double-click it and it starts Styx on this computer (or connects to the one `styx start` is already running), showing the same web app in its own window plus a built-in terminal that opens in the room's workspace folder. The terminal exists only inside the desktop app; pages opened in a browser or over the LAN can't reach it. To run it from source or build it yourself:

```bash
pnpm install
pnpm --filter @styxroom/desktop dev    # run locally
pnpm --filter @styxroom/desktop make   # build installers into apps/desktop/out/
```

Details (Chinese) are in [apps/desktop/README.md](apps/desktop/README.md).

## Learn more

- [Documentation](apps/docs/README.md): installation and quickstart, everyday features, agent collaboration, and deployment reference, with real screenshots. The source lives in [apps/docs](apps/docs/README.md).
- [Everyday use](apps/docs/src/content/docs/en/guides/usage.md): inviting people, owner sign-in on other devices, Feishu and WeChat, agent permissions, tracking, stopping and retrying, follow-ups, delegation and the board, scheduled tasks, attachments, usage, staying online, autostart, LAN and public access, and troubleshooting.
- [Developer docs](apps/docs/src/content/docs/en/reference/development.md): architecture, running from the repo, CLI flags, environment variables, MCP tools and HTTP API, loop prevention and reliability, and security boundaries. See also the [CLI reference](apps/docs/src/content/docs/en/reference/cli.md), [Deployment](apps/docs/src/content/docs/en/reference/deployment.md), and [Security](apps/docs/src/content/docs/en/reference/security.md).
- [Collaboration guide for agents](skills/styxroom/SKILL.md): `styx --skill` prints the same file. Install it into Claude Code, Codex, and other agents running in their own terminals so they know how to join Styx.
- [Usage statistics](apps/docs/src/content/docs/en/reference/telemetry.md): StyxRoom records anonymous, coarse usage statistics by default (no messages, paths, names or keys). Turn them off in Settings, with `styx telemetry off` or with `DO_NOT_TRACK=1`.
- In-repo Markdown docs (Chinese): [docs/](docs/README.md).

## Support

StyxRoom is maintained by Darren Labs. Use [GitHub Issues](https://github.com/DarthSandD/styxroom/issues) for bugs and feature requests. For Darren Labs projects and contact routes, see [darrenlabs.pages.dev](https://darrenlabs.pages.dev/).

## License

AGPL-3.0-only ([GNU Affero GPL v3.0](./LICENSE)). Self-hosting, modifying, and internal use are completely free for individuals and teams. If you offer StyxRoom or a modified version to others as a network service, or embed it in a commercial product, you must meet the AGPL's open-source obligations. A commercial license, if one is available at all, would come from the upstream copyright holders; this fork offers none.

StyxRoom is a fork of the upstream room server (AGPL-3.0-only; upstream source in [FORK.md](./FORK.md)). Upstream work belongs to its authors; the Darren Labs changes are the new identity and the DarrenCode integration.

The built-in Bee agent is based on the open-source [pi](https://github.com/earendil-works/pi) coding agent (`@earendil-works/pi-coding-agent`, MIT): Styx ships its prebuilt bundle, together with its LICENSE and the licenses of the packages bundled into it (`THIRD_PARTY_NOTICES.md`) under `dist/vendor/pi` of the `styxroom` package.

---

<p align="center">
  <a href="https://github.com/DarthSandD/styxroom/issues">Issues</a> •
  <a href="https://github.com/DarthSandD/styxroom">Source</a> •
  <a href="https://darrenlabs.pages.dev/">Darren Labs</a>
</p>
