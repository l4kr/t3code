# l4kr/t3code

T3 Code for Windows x64 and macOS (Apple Silicon and Intel), tracking upstream `pingdotgg/t3code`. How it
differs for users is listed in [README.md](README.md#how-this-fork-differs-from-t3-code); every item
here must appear there. In detail:

- **Pinned skills**: on desktop and web, _Pick skills_ in thread details pins skills as one-click
  rows. Clicking one sends it; right-click for _Start in background_ (starts its own thread and opens
  the top unpinned thread) or _Unpin_. On the iPhone and iPad app, pinned skills appear as chips
  above the message box and under _Skills_ in the `+` menu (alongside _Pick skills_ to pin or reorder
  them). Tapping a chip appends `$skill` to the draft and sends it; long-press for _Start in
  background_ (returns to the thread list, or starts a new thread without opening it), _Pick skills_,
  or _Unpin_. Pins stay on each device. Skills show sentence-case names and `icon.png` beside
  `SKILL.md`; desktop and web also have _Change icon_ and _Reset icon_ per browser.
- **`t3 skills rescan`**: the running app rescans skills in every workspace it holds and tells open
  windows to reload them, icons included. Lstack's `sync.py` runs it after each sync.
- **Codex accounts**: each shadow home keeps its own `auth.json.lock`, so newer Codex CLIs no longer
  stop extra accounts from starting.
- **Branch cleanup**: when storage cleanup removes a settled thread's worktree, it also deletes the
  thread's branch if every commit is on the default branch or its pull request merged.
- **Windows smooth scrolling off**: Chromium smooth scrolling is turned off on Windows.
- **No spell check**: Chromium's spellchecker and right-click spelling suggestions are turned off in
  desktop windows and preview tabs, and the web app disables spell check on its root document,
  composer, and form controls. Mobile keeps upstream's spell check.
- **Physical iPhones and iPads**: the Device panel lists iPhones and iPads plugged into a Mac device
  host beside its simulators, streams them live and takes taps, typing, Home and rotation. Xcode's
  `devicectl` finds them; `pymobiledevice3`, installed on the Mac at the first open, streams and
  drives them from its own process, which stops when no one is watching. The simulator settings
  and tools stay hidden for them.
- **Right panel as an overlay**: on desktop and web the right panel floats over the chat at every
  width instead of pushing it aside, slides in and out, and closes on a click outside it or Escape.
  Dragging its left edge resizes it, remembered per thread; a double-click on the edge returns it
  to the default size, which every thread starts at.
  Browser tabs and devices are tabs in it: there are no separate windows and no floating player, and
  a tab an agent opens joins the panel without opening it. Maximize still fills the content area.
- **Shelves in the corner**: on desktop and web, when the chat view is wide enough for the right-hand
  column, the Working, Awaiting PR, Snoozed and Settled sections leave the sidebar and stack in one card
  at the bottom right, under Thread details. Each section folds on its own and shares its fold state
  with the sidebar; Working starts open and the others start folded. Rows keep the same clicks, hover
  actions and right-click menu but do not drag; the sidebar keeps a hidden Settled drop zone at its
  bottom so dragging a thread there still settles it. The chat canvas hosts the card through
  `ShelfDockHost`, the sidebar portals its sections into it (`SidebarShelfDock`), and Thread details
  gives up the card's height. When the card does not fit, a header button opens the
  sections in a popover; non-chat pages fall back to the sidebar sections, and mobile is unchanged.
- **Awaiting PR**: a thread with a linked open pull request and nothing else to do, or one parked only
  on a pull request watch, moves to its own section in the sidebar. It returns to the top of the inbox,
  by merge or close time, once no linked pull request is open, or when the thread needs you. Unread
  finished threads stay in the inbox unless they watch the pull request. The _Working section_ setting
  turns it on and off; mobile only changes if you build it yourself.
- **Fewer slow-request warnings**: the _Some requests are slow_ toast waits a minute instead of 15 seconds,
  and the activity row's own background poll never sets it off.
- **Full-height message box**: the composer grows until it fills the chat pane. `fitComposerEditorToPane`
  measures the room left around the editor. A terminal drawer still opens as if the composer had its
  upstream height, and the `/`, `$` and `@` menu opens beside the caret when the composer leaves too
  little room above it. Mobile keeps upstream's four lines.
- **Environment links don't expire**: a link to this machine stays valid until it is forgotten or
  revoked, however long it sits unused. Settings no longer shows an expiry date for one.
- **Automatic updates**: the desktop app and the background service download a new release as
  soon as it is out and install it once nothing on that machine is working and, on desktop, you
  have stepped away. See [Updating](docs/user/updating.md#automatic-updates).
- **Activity at a glance.** A row per connected machine at the bottom right of wide chats or in the sidebar shows how much
  of that machine T3 Code is using: CPU as a share of the whole machine and memory, for the
  server's process tree (agents, terminals and what they start) plus every booted simulator and
  emulator. Clicking it lists the busiest processes by name and each simulator or emulator with
  its own CPU and memory and _Stop_. Clicking a device opens it in the right panel of the thread
  using it, the open thread on that machine or the machine's latest thread, in that order.
  `MachineActivity` samples the tree through
  `ResourceTelemetry` and finds devices itself (`launchd_sim` per UDID, `qemu-system-*` per AVD);
  _Stop_ only acts on a device it finds running.
- **Storage map and folder rules**: the _Activity at a glance_ row shows how full each machine's
  disk is, and its details list every volume with a _Storage map_ button; the _Disk_ row in thread
  details opens it too. `/storage` draws a treemap of the volume holding the home folder (other
  volumes one click away), tagging worktrees, scratch folders, projects, caches and build output;
  double-click drills in. Any folder can take a rule (`storageCleanup.folderRules`): _Keep_, _Delete
  old items_, _Size cap_ (oldest first) or _Trim build output_, optionally only while free space is
  under `lowSpacePercent`. The editor previews what a rule would free and what it protects before
  saving. With no rule of its own, every project root and worktrees folder gets an implicit _Trim
  build output_ while space is low (`storageCleanup.trimWhenLow`, on by default, switch in the Rules
  view and each mobile Storage page, off on Windows servers, which only report each program's
  executable folder); trimming skips build output whose project or checkout a running program is
  using, holds files git doesn't ignore, or falls under a folder's own rule. `StorageMap` scans in
  a worker thread; `StorageCleanup` applies the rules in its sweep, every 10 minutes while space is
  low. Rules never remove a thread's worktree (worktree cleanup owns
  those), anything holding a git checkout with uncommitted, stashed or unpushed work, another disk
  or unreadable files, a folder a running program uses, a project root, T3 Code's own data or
  anything under a _Keep_ rule. Removal runs in a worker that never crosses a disk or follows a
  link, stops if the item changed since the scan, and a sweep stops once the cleanup settings
  change; with no way to list running programs, destructive rules are refused. Both mobile apps have
  the same map as a list, largest first, under each environment's _Storage_ row and the disk-space
  warning, with the same rule editor; the tree, rule and stepper logic lives in
  `@t3tools/client-runtime/state/storageMap`.
- **Machine queue.** Each host has one FIFO queue for local and SSH simulator opens and full-screen
  games. A game waits for all simulators to stop and runs alone. A later simulator cannot pass
  a waiting game, but can pass a request for a simulator another thread holds. An agent's
  `device_open` call stays open on the server until its turn, so a queued agent spends no tokens;
  cancelling the call leaves the line. A queued `t3_game_slot` answers at once and the agent ends
  its turn: the server keeps the thread's place, even across a restart or for hours, reserves the
  slot when it is free and wakes the thread to take it. A thread that does not take it within a few
  minutes passes it on. A held slot lasts while its thread runs or awaits background work, and is
  released a few minutes after the thread goes idle. Select the machine to see the order and set the simulator limit, initially two; zero keeps simulators off it.
  Lowering it lets current work finish. T3 servers using the same account share the queue in
  `~/.t3/machine-queue.sqlite`. Game agents acquire and release `t3_game_slot` on the target
  environment. Games launched outside this protocol can still take the screen. On a Mac, the
  server shuts down the newest simulators holding no slot whenever more are booted than the limit
  allows, whoever booted them, so agents open a simulator with `device_open` before a test or
  script boots it.
- **Real devices first.** An agent's `device_open` with only a platform goes through
  `DeviceService.routeDevice`: a free real phone or tablet on any local or SSH host (nearest first),
  else a simulator on the host with a free seat (local first, booted first, phones before tablets),
  else the same order through the queue. When the agent names a simulator, `preferRealDevice` swaps in
  a free real device of the same platform and form factor (guessed from the name), nearest host
  first, and the result says so; naming the simulator again while holding the real device gets
  the simulator. A real device is free unless any session or any server's queue entry holds it.
  Real-device use is recorded beside the queue in `machine-queue.sqlite` (`devices`, a field older
  servers preserve) so every server shows who uses it, but it never counts toward the simulator
  limit, waits, or blocks a game. Closing the tab of a real device the user opened ends its session.
- **Simulator and emulator lifecycle.** Agents use `device_open` for each interactive session.
  They call `device_close` after debugging, taking screenshots or recording. Closing normally
  shuts down the simulator the agent booted. The idle sweep catches abandoned sessions
  when the thread goes idle or after five minutes without device activity in a running thread.
  An ongoing recording or command, or a build or test naming its UDID, keeps the simulator in use. Reopening joins the back
  of the queue. Real devices close the same way but are never powered off; cloud devices use
  their own lifecycle. A simulator the user already had running still counts toward capacity.
  `device_close` with `shutdown` reports failures, force-stops hung shutdowns after
  60 seconds, and reaps orphaned iOS runtime processes. Simulators and emulators created through
  `device_open` `create` are deleted once every thread that used them passes its settled-retention
  period.
- **iPhone and iPad app from l4krtools**: the Nitro app (`apps/mobile-nitro`) installs and updates
  through l4krtools as an ad hoc build for team 9PLQMFXJH4 under the old TestFlight identity
  `com.l4kr.t3code` (`.sharing`, `.widgets`, `group.com.l4kr.t3code`); new bundle IDs can't get an
  App Group through an App Store Connect key. `vp run --filter @t3tools/mobile-nitro release:ios --
  --release <tag>` archives it, has Apple sign it in the cloud with the key in `~/.appstoreconnect`,
  checks its entitlements, and attaches `T3-Code-<version>-iOS.ipa` and its dSYMs to the GitHub
  release (through `gh` on nikador when kita has none). On kita,
  `apps/mobile-nitro/scripts/ios-release-watch.sh --install` does this for every release without an
  IPA, and `scripts/after-release.sh` runs it after a ship. L4krKit sends native crashes, render
  errors and its log tail to the l4krtools hub (`ssh l4krhub l4krtools-crash latest t3code`), and
  `l4kr-t3code://` links open the app.
- **Direct notifications**: a server whose state directory holds `apns.json`
  (`{"teamId","keyId"}`) and `AuthKey_<keyId>.p8` sends notifications and Live Activities to the iOS
  app itself (`apps/server/src/push`). The app registers its token, topic and APNs environment with
  each environment through `pushDevices.register`, reading its App Group and APNs environment from
  `embedded.mobileprovision`.
- **No telemetry**. Nothing is sent to `ingest.t3.codes`: `AnalyticsService.layer` records nothing,
  whatever the environment says. Agent feedback is gone: the server keeps its mode off, so agents get
  no feedback tools or instructions, Labs no longer offers it, and `t3 feedback` is removed. Mobile
  crash reports never dispatch; the mobile switches stay but send nothing, and mobile only changes if
  you build it yourself. The usage-data notices on the Welcome page and in Settings are gone. The
  l4krtools iOS app sends crash reports and logs only to the l4krtools hub.
- **No T3 account**. There is no Clerk sign-in, and everything that needed it is gone: T3 Connect
  (relay links, managed tunnels, `t3 connect`, `t3 up --connect`, host requests, Connect device
  approval), the T3 Chat plan link, relay push and Live Activities, relay webhook forwarding and
  holding, relay tracing, and `infra/relay`. Nothing talks to Clerk or upstream's relay. Machines
  are reached by direct pairing, environment links, SSH and Tailscale; guest links use a machine's
  own HTTPS address. Saved state from older versions still loads, and routes that only went through
  the relay are dropped. Directories the fork removed are listed in `fork/fork-owned.txt` with a
  trailing `/`, so upstream's edits and new files there stay out on their own, and
  `fork/guard.mjs` fails a release on any Clerk dependency or mount, or a Clerk or relay host in the
  built bundle.
- **l4code branding**: the product is called l4code, with an L4 mark drawn on the T3 mark's grid in
  every icon, wordmark and logo. `fork/rebrand.mjs` renames user-visible "T3 Code" and "T3" outside
  `fork/`, `.github/`, the marketing site and legal files, and keeps names that point at upstream's
  installed apps or that existing installs look for (`T3 Code.app`, `T3 Code (Beta)`, `Written by T3
  Code` markers), the identity Codex serves models by, and the workflow global `T3`. It moves
  translations to the new message keys with `--i18n`, and stages what it changed with `--stage`. The
  `t3` command, `~/.t3`, `T3CODE_*`, MCP tool names and bundle IDs are unchanged. During a sync,
  `fork/resolve-rebrand.sh` settles conflicts that are only about the name, the rebrand runs on the
  merged tree before the commit, and `verify` stops a release while any file still carries
  upstream's name. The released desktop apps are upstream's repacked builds, so the repack scripts
  swap in the fork's icons.

## Releases

Upstream versions are merged into `main` by hand; nothing merges or releases on a schedule.
`bash fork/sync.sh merge` merges upstream's `main`, or a release with
`UPSTREAM_REF=refs/tags/<tag>`, into the current branch with no tokens:

- Upstream's workflows are parked, unchanged, in `fork/upstream-workflows/` so they never run here;
  git's rename detection carries upstream's edits into them and new ones are moved there.
- In the files listed in `fork/fork-owned.txt` (the telemetry cuts and their tests), the fork's side
  of each conflicting hunk wins and upstream's other hunks stay; under its directories ending in
  `/`, which the fork removed, every file upstream edits or adds is removed again.
- A conflict where both sides only added lines at the same spot keeps both
  (`fork/resolve-additive-conflicts.sh`).
- Any other conflict leaves the merge open with the files listed. Resolve them following
  `fork/merge-rules.md`, then `git commit --no-edit` keeps the message listing what the rules settled.

Releases run on GitHub in `.github/workflows/mirror-release.yml`, started only by `./release.sh` at
the repo root (run by the ship skill). Pushing or merging to `main` does not release anything. The
script starts the workflow by hand (`workflow_dispatch`), which releases `main` as the next
`<upstream version>-l4kr.<n>` when `main` changed since the last release, where the upstream version
is the newest upstream stable release `main` has merged; the script follows the run and prints the
release link. `./release.sh --dry-run` prints the release `main` would get without changing
anything. Versions come from `fork/release-version.mjs`: `v0.1.12-l4kr.1`, `v0.1.12-l4kr.2` for a
fork change, `v0.1.13-l4kr.1` once `main` has merged the next upstream version. Installed apps and
`t3 update` take each one, since T3 reads the suffix as the stable channel; macOS keeps upstream's
numeric bundle version.

1. **Verify.** `bash fork/sync.sh verify` runs `fork/verify.sh`: it typechecks every package the fork
   changes, runs the tests of fork-changed files and `fork/tests/`, builds the server, web client and
   desktop main process, and runs `fork/guard.mjs`. The guard fails on a known telemetry SDK or any
   `@clerk/*` package in a shipped package's dependencies, a `<ClerkProvider>` or Swift
   `Clerk.configure` in shipped source, or a telemetry endpoint, exporter, Clerk frontend or T3
   Connect relay host in the built bundle. If verification fails, nothing is released.
2. **Ship.** `main`'s build is released:
   - **windows**: repacks upstream's installer (`fork/repack-windows.mjs`) with the fork's server
     and desktop main process, smooth scrolling off and the updater pointed at this repo.
   - **macos** (arm64 and x64): repacks upstream's app (`fork/repack-macos.mjs`) the same way,
     updates the asar integrity hash, drops the passkey entitlements tied to upstream's Apple team,
     re-signs with this fork's Developer ID, and notarizes and staples it.
   - **cli** (linux x64 and arm64, macOS arm64, Windows x64 and arm64, each on its own runner):
     builds the standalone `t3` runtime that `t3 serve`, the background service and SSH installs
     use, with upstream's `scripts/build-cli-archive.ts`, and smoke-tests it. `t3 update` and SSH
     installs download from this repo's releases.
   - **publish**: writes `latest-mac.yml` and `SHA256SUMS` and publishes everything under upstream's
     title. `fork/release-notes.mjs` writes the notes: a _This fork_ section with the fork's own
     commits since the last release (none from upstream, the bot or release tooling), then
     upstream's notes (or that upstream is unchanged), then the README's list of differences.

A failed run leaves the last release as it was, and GitHub emails the failure.

- The server and web client build with the config read from upstream's own build
  (`fork/upstream-client-env.mjs`; telemetry, Clerk and relay settings are left out). The desktop main process
  (`apps/desktop/dist-electron`) is built from fork source and swapped in (`fork/desktop-dist.mjs`);
  Electron and native parts stay upstream's builds. The swap fails loudly if the fork's build lacks
  an entry upstream ships or loads a module the app doesn't ship.
- When a new fork change replaces a file outright, add it to `fork/fork-owned.txt`.
- Windows builds are unsigned, so `app-update.yml` has no `publisherName`. Only the first manual
  install shows a SmartScreen prompt.
- macOS secrets: `MAC_CERT_P12_BASE64`, `MAC_CERT_PASSWORD` (Developer ID Application certificate),
  `APPLE_ID`, `APPLE_APP_PASSWORD` (app-specific), `APPLE_TEAM_ID`. The certificate expires in
  December 2027. An app installed from upstream won't update into this fork's signature; install the
  fork once by hand.
- macOS passkeys in the in-app browser are unavailable: their entitlements need upstream's Apple team.
- Stable channel only.
- `fork/tests/*.test.sh` test the scripts and that every change listed above is in the README.
