# <picture><source media="(prefers-color-scheme: dark)" srcset="apps/docs/src/assets/tuki-dark.svg"><img src="apps/docs/src/assets/tuki-light.svg" width="200" alt="Tuki"></picture>

**Be the force multiplier.** Tuki brings your coding harnesses into one open-source agentic development environment (ADE). Instead of being the bottleneck, you maximize the potential of your AI agents.

**[Quickstart](https://docs.tuki.run/quickstart)** · **[Pair a phone](https://docs.tuki.run/guides/phone)** · **[Documentation](https://docs.tuki.run)** · **[Contributing](CONTRIBUTING.md)**

![Tuki’s Apex Lab example with pinned bookmarks and fictional agents comparing simulated lap times.](apps/website/src/assets/apex.png)

> [!NOTE]
> Tuki is a preview for Windows, macOS and Linux. It works with Claude Code, Codex and other [ACP](https://agentclientprotocol.com) agents. There’s no stable release yet.

## Why Tuki

- The [activity board](https://docs.tuki.run/guides/board) shows which task is blocking the others and how long it’s been running.
- Heavy builds and tests you run through Tuki [wait in a queue](https://docs.tuki.run/guides/project-actions#manage-builds-and-tests) once the CPU reaches 85%, across all your projects.
- You can [comment on a step](https://docs.tuki.run/guides/plans) of an agent’s plan before it writes any code, or on [a line of the diff](https://docs.tuki.run/guides/files-and-git#comment-on-changed-lines) afterwards.
- You and the agents can draw on the same [whiteboard](https://docs.tuki.run/guides/attachments#share-a-board).
- Agents can work in separate [Git worktrees](https://docs.tuki.run/guides/worktrees) and [hand tasks to each other](https://docs.tuki.run/agents/delegation). You can [switch agents](https://docs.tuki.run/guides/handoffs) in the middle of a thread.
- You can open the same threads on your [phone](https://docs.tuki.run/guides/phone). Phone access is off by default.
- There’s no Tuki account. Chats and settings are saved on your computer. You sign in to each agent yourself, and agents still send what they read to their own providers.
- [Linked computers](https://docs.tuki.run/guides/computers#link-two-computers) and the [Apple Watch and Wear OS](https://docs.tuki.run/guides/watch) apps are still in development.

## Install

Check [GitHub Releases](https://github.com/celium-io/tuki/releases) for the latest nightly. [Verify and install a preview](https://docs.tuki.run/nightly) or [build from source](#build-from-source). To host Tuki on a machine without a display, [run the CLI and pair a browser or phone](https://docs.tuki.run/guides/headless).

Tuki opens your first chat in **No Project**. [Choose an agent](https://docs.tuki.run/agents/setup) and [start a conversation](https://docs.tuki.run/quickstart). Choose **Open project** when you want to work in a folder you trust.

## Build from source

Install [Git](https://git-scm.com/downloads), the build tools for your system, [rustup](https://rustup.rs/) and [moon](https://moonrepo.dev/docs/install), in that order.

| System | Build tools |
| --- | --- |
| Windows | [Visual Studio Build Tools](https://visualstudio.microsoft.com/downloads/#build-tools-for-visual-studio) with **Desktop development with C++** |
| macOS | Xcode Command Line Tools (`xcode-select --install`) |
| Linux | Your distribution’s C/C++ toolchain, such as `build-essential` on Ubuntu or Debian |

Open a new terminal so it can find the tools you installed. If you already have a checkout, open its folder and skip `git clone` and the line after it. Install the pinned Node.js, pnpm, Rust and project dependencies. If rustup asks for a toolchain name, update rustup and try again. If the install stops with `fetch failed`, run the last command again. On Windows, the first line allows local scripts in this terminal only. Run it again in each new terminal before you start Tuki.

**Windows · PowerShell**

```powershell
Set-ExecutionPolicy -Scope Process RemoteSigned -Force
git clone https://github.com/celium-io/tuki.git
Set-Location tuki
moon setup
rustup toolchain install
$env:Path = (Split-Path (moon bin node)) + ";" + $env:Path
& (moon bin pnpm) install --frozen-lockfile
```

**macOS and Linux · Unix shell**

```sh
git clone https://github.com/celium-io/tuki.git
cd tuki
moon setup
rustup toolchain install
export PATH="$(dirname "$(moon bin node)"):$PATH"
"$(moon bin pnpm)" install --frozen-lockfile
```

Start the desktop app in the same terminal. The first build can take several minutes.

```sh
moon run desktop:start
```

For the web app, run `moon run web:start` and open the address it prints. Pair each browser from desktop **Settings → Clients** or with `tuki pair --local`. It starts the server if needed. If the command keeps running, leave that terminal open.

> [!WARNING]
> The link grants access to your files, terminal and agents. Keep it private. Never forward this port.

For Android, iOS, Wear OS and Apple Watch, see the [mobile build instructions](apps/mobile/README.md). [DEVELOPMENT.md](DEVELOPMENT.md) covers profiles, running clients together, tests and the code layout.

## Documentation

- [Set up an agent](https://docs.tuki.run/agents/setup) and [add one from the registry](https://docs.tuki.run/agents/registry)
- [Choose a model, effort and approval mode](https://docs.tuki.run/agents/models#choose-a-model-or-mode)
- [Choose what agents can do](https://docs.tuki.run/agents/permissions)
- [Share threads between desktop and web](https://docs.tuki.run/desktop-and-web) or [pair a phone](https://docs.tuki.run/guides/phone#pair-your-phone)
- [Explore agent instructions and skills](https://docs.tuki.run/agents/sessions#explore-contexts) or [profile a thread](https://docs.tuki.run/guides/activity)
- [Find a feature](https://docs.tuki.run/reference/features), [settings and files](https://docs.tuki.run/reference/configuration) and [troubleshooting](https://docs.tuki.run/troubleshooting)

## How it fits together

A Rust server runs the agents over ACP and stores conversations in a local SQLite profile. Electron, web, Android and iOS share one React client. A separate web host serves the browser app and connects it to the same server.

| Package | Role |
| --- | --- |
| [`apps/cli`](apps/cli/README.md) | Headless startup, private access, device management and per-user services |
| [`apps/server`](apps/server/README.md) | Workspace API, conversations, agent processes, files, Git, terminals, browser tabs and storage |
| [`libs/protocol`](libs/protocol/README.md) | Shared launch events, messages and protocol versions |
| [`libs/client`](libs/client/README.md) | Shared React views, state and platform interface |
| [`libs/packaging`](libs/packaging/README.md) | Shared release steps for the installers and CLI archive |
| [`apps/desktop`](apps/desktop/README.md) | Electron app, installers and the end-to-end tests |
| [`apps/web`](apps/web/README.md) | Browser entry, web host and browser pairing |
| [`apps/mobile`](apps/mobile/README.md) and [`apps/push-relay`](apps/push-relay/README.md) | Capacitor phone apps, native Apple Watch and Wear OS companions, and the optional phone notification service |
| [`apps/docs`](apps/docs/README.md) and [`apps/website`](apps/website/README.md) | The user guides and the landing page |

## Contributing

Contributions are welcome. Start with an issue and read [CONTRIBUTING.md](CONTRIBUTING.md) before you open a pull request: it explains how changes are accepted, the sign-off on each commit and how to disclose AI assistance. [DEVELOPMENT.md](DEVELOPMENT.md) covers building and checking your change, and [AGENTS.md](AGENTS.md) lists the project rules. Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md). [Governance](GOVERNANCE.md) explains how decisions are made.

## Security

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md), not in a public issue. The same page describes what Tuki can access on your computer.

## License

Tuki is licensed under [Apache-2.0](LICENSE). You can sell copies and commercial forks under that license. See the [trademark and branding policy](GOVERNANCE.md#trademark-and-branding-policy) for how to describe your product and use the Tuki name, logo and app icon.

Third-party packages keep their own licenses. A desktop package includes Electron, Node.js and npm. Review the [dependency policy](DEVELOPMENT.md#dependencies) and redistribution terms before sharing a build.

Claude Code, Codex and other agent names identify the programs Tuki can run. Tuki isn't affiliated with or endorsed by their makers.
