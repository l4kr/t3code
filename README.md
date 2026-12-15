<p align="center">
  <a href="https://t3.codes">
    <img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="T3 Code logo" />
  </a>
</p>

<h1 align="center">T3 Code</h1>

<p align="center">The open-source control plane for coding agents.</p>

<p align="center">
  <a href="https://t3.codes/download"><strong>Download</strong></a> ·
  <a href="https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824">iOS</a> ·
  <a href="https://play.google.com/store/apps/details?id=com.t3tools.t3code">Android</a> ·
  <a href="https://app.t3.codes">Web</a> ·
  <a href="./docs/README.md">Docs</a> ·
  <a href="https://discord.gg/jn4EGJjrvv">Discord</a>
</p>

<p align="center">
  <a href="https://t3.codes">
    <img src="./.github/readme/hero.webp" width="100%" alt="T3 Code on desktop with a finished Claude thread, next to the phone app asking to approve a command from Codex" />
  </a>
</p>

T3 Code runs the coding agents on your machine and gives them one fast interface. Start a thread at your desk, then approve the next step from your phone.

It works with Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, T3 Code can control it.

## How this fork differs from T3 Code

This is [l4kr/t3code](https://github.com/l4kr/t3code), a fork that tracks each stable release of [T3 Code](https://github.com/pingdotgg/t3code). Download it from [Releases](https://github.com/l4kr/t3code/releases). Versions read `<T3 Code version>-l4kr.<build>`, so `0.1.13-l4kr.2` is T3 Code 0.1.13 with this fork's second build on top.

- **No telemetry.** Nothing goes to T3 Code's analytics, T3 Code's mobile apps never send crash reports, the iOS app from l4krtools sends them only to your own l4krtools hub, and the usage-data notices are gone.
- **No T3 account.** There is no sign-in and no T3 Connect, and nothing talks to T3 Code's relay. Pair your machines directly over your network, Tailscale or SSH, and link them to each other. Guest links need a machine with its own HTTPS address, such as Tailscale Serve.
- **No agent feedback.** Agents get no feedback tools or instructions, Labs no longer offers it, and `t3 feedback` is gone.
- **Automatic updates.** The desktop app and the background service install each new release without asking, once nothing on that machine is working: no thread running or waiting on you, no subagent or agent background command still going, no workflow step or scheduled task in progress, no terminal command running. The desktop app also waits until you have been away for five minutes or locked the screen.
- **Activity at a glance.** On desktop and web, each connected machine shows CPU, memory, simulator use and the number of threads waiting. Look at the bottom right of a wide chat or in the sidebar on smaller screens. Click a machine to jump to a thread, inspect processes or stop a simulator.
- **Storage map and folder rules.** The sidebar and each thread's Disk row show how full each machine's disk is, and on mobile each environment has a Storage page. Open its storage map to see what takes the space, drill into any folder, and give it a rule: keep it, delete old items, cap its size or trim build output, always or only when space is low. Each rule shows what it would free before you save it.
- **Machine queue.** Each computer runs one full-screen game or up to two simulators by default. Change the simulator limit from the machine's activity row. On a Mac, simulators started outside T3 Code count toward the limit. If too many are running, T3 Code shuts down the most recently started ones it didn't open. Requests run in arrival order. Once a game is waiting, new simulators wait behind it until it finishes.
- **Real devices first.** When an agent needs an iPhone or Android device, T3 Code picks one for it across your linked computers: a free phone or tablet plugged into any of them first, then a simulator on a computer with room, otherwise it waits its turn. Real devices skip the queue and the simulator limit. Each computer's activity row shows which thread is using each one.
- **Simulator and emulator lifecycle.** Agents close the simulator when they finish interacting with it and rejoin the queue if they need it again. T3 Code shuts down simulators the agent started on close or when its thread goes idle. It keeps their data until the thread passes its retention period.
- **Live background output.** Background work details show each command an agent left running in the background with its output as it prints, on desktop, web and mobile.
- **Shelves in the corner.** On desktop and web, when the chat is wide enough for the right-hand column, Working, Awaiting PR, Snoozed and Settled move out of the sidebar into one card at the bottom right, under Thread details. Only Working starts open. Narrow windows and non-chat pages fall back to the sidebar sections.
- **Awaiting PR.** On desktop and web, finished threads you have read whose pull request is still open move to their own sidebar section. Once it is merged or closed, or the thread needs you, they return to the top of the inbox.
- **Fewer slow-request warnings.** A request has to wait a minute, not 15 seconds, and the sidebar's activity check never counts.
- **Environment links don't expire.** A link to another machine stays valid until you forget or revoke it, however long it sits unused.
- **Physical iPhones and iPads.** The Device panel lists iPhones and iPads plugged into a Mac, streams them live and lets you tap and type on them.
- **Right panel as an overlay.** On desktop and web the right panel floats over the chat instead of pushing it aside, and browser tabs and devices are tabs in it rather than separate windows.
- **Full-height message box.** On desktop and web, the message box keeps growing with your text until it fills the window, instead of stopping at about ten lines.
- **Pinned skills.** Pin skills to send them in one click from thread details on desktop and web (with custom icons), or in one tap from chips above the message box and the `+` menu on iPhone and iPad. Any pinned skill can start in the background.
- **`t3 skills rescan`**. The running app rescans skills in every workspace and reloads them in open windows.
- **Codex accounts.** Extra Codex accounts start with newer Codex CLIs.
- **Branch cleanup.** Removing a settled thread's worktree also deletes its branch once every commit is on the default branch or its pull request merged.
- **Windows smooth scrolling off.**
- **No spell check.** Spell check and spelling suggestions are turned off across desktop windows, preview tabs, and web inputs.
- **iPhone and iPad app from l4krtools.** The iOS app installs from l4krtools, which tells you about each release and updates it with one tap.
- **Direct notifications.** With an APNs key in its state folder, a server sends notifications and Live Activities to the iOS app itself.
- **Builds and updates from this repo.** The desktop apps, `t3 update` and SSH installs all download from this fork's releases. The macOS app is signed with this fork's own Developer ID, so passkeys in its in-app browser are unavailable. The Windows installer is unsigned. Android uses T3 Code's own app.

## What you get

- **Your subscriptions.** T3 Code does not resell tokens. It drives the agents you are already signed in to.
- **Every agent in one place.** Change models in the middle of a thread. Let Claude hand a task to Codex.
- **Desktop, web, and phone.** One server, and every client shows the same threads. There are apps for iOS and Android.
- **Remote ready.** Run agents on any machine. Connect over your local network, Tailscale, or [SSH](./docs/user/remote-access.md).
- **Git built in.** Each thread can work in its own worktree. Review the diff, then commit, push, and open a pull request with one button.
- **Fast.** Performance is a feature here. We measure it, and we treat a dropped frame as a bug.
- **Open.** Source code is MIT licensed. If you don't like something, fork it under your own branding (see [Trademarks and forks](#trademarks-and-forks)).

## Install

### Desktop app

[Download T3 Code](https://t3.codes/download) for macOS, Windows, or Linux. You can also use a package manager:

| Platform       | Command                                                              |
| -------------- | -------------------------------------------------------------------- |
| macOS          | `brew install --cask t3-code`                                        |
| Windows        | `winget install T3Tools.T3Code` or `scoop install extras/t3code`     |
| Arch Linux     | `yay -S t3code-bin`                                                  |
| Nix            | `nix profile add github:NixOS/nixpkgs/nixos-unstable#t3code`         |
| Debian, Ubuntu | `.deb` from [Releases](https://github.com/pingdotgg/t3code/releases) |

If you haven't added the Extras bucket, run `scoop bucket add extras` before installing with Scoop.

### Command line

This installs the `t3` command. Run `t3` to start the server and open the web app.

```bash
curl -fsSL https://t3.codes/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://t3.codes/install.ps1 | iex
```

To try it once without an install, run `npx t3@latest`.

### Phone

Get the app from the [App Store](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824) or [Google Play](https://play.google.com/store/apps/details?id=com.t3tools.t3code). Then follow [remote access](./docs/user/remote-access.md) to connect it to your computer.

### Sign in to an agent

T3 Code needs one agent that is installed and signed in. For example, install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`.

[Provider setup](./docs/user/install.md#providers) has the steps for each agent. [Install T3 Code](./docs/user/install.md) covers nightly builds, AppImage, WSL, and NixOS.

## "Wait, what are you selling me?"

Nothing. We built T3 Code because we wanted the best possible development experience with agents. We were inspired by existing solutions like the Codex desktop app, Conductor, Claude Desktop and Cursor Glass, but none met our bar.

We wanted something performant, remote-ready, and truly open. If we ever go the wrong direction, we want you to have everything you need to fork the source code and build the tool that you want, under your own name and branding.

## Documentation

- [Install and first run](./docs/user/install.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## Contributing

We have limited review capacity. Small, focused fixes are the most likely to be merged. Features need an approved discussion first.

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.
- Put feature requests in [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas).
- Build from source with the [development runbook](./docs/operations/00_development.md#first-checkout). The [architecture overview](./docs/internals/01_architecture.md) explains how it works.
- Get help in [Discord](https://discord.gg/jn4EGJjrvv).

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).

## Trademarks and forks

The MIT license applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, branding, or trade dress, including the **T3 Code** name, wordmark, logos, and application icons.

If you fork, redistribute, or build on T3 Code's source code:

- **Use your own branding.** Replace the T3 Code name, wordmark, logos, and application icons in any public fork, redistributed build, website, package, or app store listing.
- **Be explicitly clear that your project is unofficial.** Do not use the T3 Code name, wordmark, logo, or branding in your own projects without making it unmistakably clear that your project is unofficial and not affiliated with or endorsed by T3 Tools, Inc.

Using our name, wordmark, logo, or branding in a way that suggests official status or affiliation is trademark infringement and unlawful. **Any project indicating or implying that it is an official version of T3 Code when it is not will be pursued to the full extent of the law.**

See [TRADEMARK.md](./TRADEMARK.md) for the full trademark and branding policy.
