<p align="center">
  <img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="l4code logo" />
</p>

<h1 align="center">l4code</h1>

<p align="center">
  <a href="https://github.com/l4kr/t3code/releases"><strong>Download</strong></a> ·
  <a href="./docs/README.md">Docs</a>
</p>

l4code runs the coding agents on your machine and gives them one fast interface. Start a thread at your desk, then approve the next step from your phone.

It works with Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, l4code can control it.

l4code is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code). It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.

## How this fork differs from T3 Code

l4code is built from [l4kr/t3code](https://github.com/l4kr/t3code), a fork that tracks each stable release of [T3 Code](https://github.com/pingdotgg/t3code). Download it from [Releases](https://github.com/l4kr/t3code/releases). Versions read `<T3 Code version>-l4kr.<build>`, so `0.1.13-l4kr.2` is T3 Code 0.1.13 with this fork's second build on top.

- **No telemetry.** Nothing goes to T3 Code's analytics, T3 Code's mobile apps never send crash reports, the iOS app from l4krtools sends them only to your own l4krtools hub, and the usage-data notices are gone.
- **No T3 account.** There is no sign-in and no T3 Connect, and nothing talks to T3 Code's relay. Pair your machines directly over your network, Tailscale or SSH, and link them to each other. Guest links need a machine with its own HTTPS address, such as Tailscale Serve.
- **No agent feedback.** Agents get no feedback tools or instructions, Labs no longer offers it, and `t3 feedback` is gone.
- **Automatic updates.** The desktop app and the background service install each new release without asking, once nothing on that machine is working: no thread running or waiting on you, no subagent or agent background command still going, no workflow step or scheduled task in progress, no terminal command running. The desktop app also waits until you have been away for five minutes or locked the screen.
- **Activity at a glance.** On desktop and web, each connected machine shows CPU, memory, simulator use and the number of threads waiting. Look at the bottom right of a wide chat or in the sidebar on smaller screens. Click a machine to jump to a thread, inspect processes or stop a simulator.
- **Storage map and folder rules.** The sidebar and each thread's Disk row show how full each machine's disk is, and on mobile each environment has a Storage page. Open its storage map to see what takes the space, drill into any folder, and give it a rule: keep it, delete old items, cap its size or trim build output, always or only when space is low. Each rule shows what it would free before you save it. When space runs low, l4code also clears build output that hasn't changed in a week from your projects and worktrees, skipping any project a program is running in. The Rules view has a switch to turn this off. Windows servers skip this, since they can't tell which projects programs are running in.
- **Machine queue.** Each computer runs one full-screen game or up to two simulators by default. Change the simulator limit from the machine's activity row, or set it to 0 to keep simulators off that computer. On a Mac, simulators started outside l4code count toward the limit. If too many are running, l4code shuts down the most recently started ones it didn't open. Requests run in arrival order. Once a game is waiting, new simulators wait behind it until it finishes.
- **Real devices first.** When an agent needs an iPhone or Android device, l4code picks one for it across your linked computers: a free phone or tablet plugged into any of them first, then a simulator on a computer with room, otherwise it waits its turn. Real devices skip the queue and the simulator limit. Each computer's activity row shows which thread is using each one.
- **Simulator and emulator lifecycle.** Agents close the simulator when they finish interacting with it and rejoin the queue if they need it again. l4code shuts down simulators the agent started on close or when its thread goes idle. It keeps their data until the thread passes its retention period.
- **Live background output.** Background work details show each command an agent left running in the background with its output as it prints, on desktop, web and mobile.
- **Shelves in the corner.** On desktop and web, when the chat is wide enough for the right-hand column, Working, Awaiting PR, Snoozed and Settled move out of the sidebar into one card at the bottom right, under Thread details. Only Working starts open. Narrow windows and non-chat pages fall back to the sidebar sections.
- **Awaiting PR.** On desktop and web, finished threads you have read whose pull request is still open move to their own sidebar section. Once it is merged or closed, or the thread needs you, they return to the top of the inbox.
- **Fewer slow-request warnings.** A request has to wait a minute, not 15 seconds, and the sidebar's activity check never counts.
- **Environment links don't expire.** A link to another machine stays valid until you forget or revoke it, however long it sits unused.
- **Physical iPhones and iPads.** The Device panel lists iPhones and iPads plugged into a Mac, streams them live and lets you tap and type on them.
- **Right panel as an overlay.** On desktop and web the right panel floats over the chat instead of pushing it aside, and browser tabs and devices are tabs in it rather than separate windows. Drag its left edge to resize it for that thread; double-click the edge to go back to the default size.
- **Full-height message box.** On desktop and web, the message box keeps growing with your text until it fills the window, instead of stopping at about ten lines.
- **Pinned skills.** Pin skills to send them in one click from thread details on desktop and web (with custom icons), or in one tap from chips above the message box and the `+` menu on iPhone and iPad. Any pinned skill can start in the background.
- **`t3 skills rescan`**. The running app rescans skills in every workspace and reloads them in open windows.
- **Codex accounts.** Extra Codex accounts start with newer Codex CLIs.
- **Branch cleanup.** Removing a settled thread's worktree also deletes its branch once every commit is on the default branch or its pull request merged.
- **Windows smooth scrolling off.**
- **No spell check.** Spell check and spelling suggestions are turned off across desktop windows, preview tabs, and web inputs.
- **iPhone and iPad app from l4krtools.** The iOS app installs from l4krtools, which tells you about each release and updates it with one tap.
- **Direct notifications.** With an APNs key in its state folder, a server sends notifications and Live Activities to the iOS app itself.
- **l4code branding.** The name, logo, app icons and wordmark are l4code's own. The `t3` command, data folders and settings keep their names, so existing installs carry on as they are.
- **Builds and updates from this repo.** The desktop apps, `t3 update` and SSH installs all download from this fork's releases. The macOS app is signed with this fork's own Developer ID, so passkeys in its in-app browser are unavailable. The Windows installer is unsigned. Android has no build from this fork.

## What you get

- **Your subscriptions.** l4code does not resell tokens. It drives the agents you are already signed in to.
- **Every agent in one place.** Change models in the middle of a thread. Let Claude hand a task to Codex.
- **Desktop, web, and phone.** One server, and every client shows the same threads.
- **Remote ready.** Run agents on any machine. Connect over your local network, Tailscale, or [SSH](./docs/user/remote-access.md).
- **Git built in.** Each thread can work in its own worktree. Review the diff, then commit, push, and open a pull request with one button.

## Install

Download the desktop app for macOS or Windows from [Releases](https://github.com/l4kr/t3code/releases). It installs the `t3` command too; run `t3` to start the server and open the web app.

l4code needs one agent that is installed and signed in. For example, install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`. [Provider setup](./docs/user/install.md#providers) has the steps for each agent.

## Documentation

- [Install and first run](./docs/user/install.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## License

The source code in this repository is licensed under the [MIT License](./LICENSE). T3 Code is a trademark of T3 Tools, Inc.; see [TRADEMARK.md](./TRADEMARK.md).
