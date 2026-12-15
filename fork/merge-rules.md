How to resolve the conflicts `bash fork/sync.sh merge` leaves when bringing upstream T3 Code
(pingdotgg/t3code) and the l4kr/t3code fork back together. FORK.md lists every fork change and why it
exists.

Rules:

- Keep every upstream change and every fork change. Where they collide, write the code that does
  what both intend. Never drop a fork feature to make a conflict go away.
- Telemetry stays removed. Nothing may send product analytics, crash reports, traces, or usage
  data to T3 Code, Axiom, PostHog, Sentry, or any other third party. A user's own OpenTelemetry
  export settings are not telemetry and stay. If upstream changed code the fork stubbed out, keep
  the stub and adapt it to upstream's new interface. If upstream added a new way to send telemetry,
  cut it where the data leaves the process and keep its callers compiling, so the next merge
  conflicts as little as possible. Add the file to fork/fork-owned.txt when the cut replaces it.
- The T3 account stays removed: no Clerk, no T3 Connect, no relay, no T3 Chat plan link. If upstream
  changed code the fork removed, drop upstream's change with it. If upstream added a feature that
  needs the account or the relay, leave that feature out and keep the rest of upstream's change. If
  the fork removed a whole file upstream still edits, keep it removed and add it to
  fork/fork-owned.txt.
- The fork's product name is l4code. Where a conflict is only about the name, keep the fork's
  wording, then run `node fork/rebrand.mjs --i18n --stage` to rename upstream's new "T3 Code" text
  before you commit.
- Keep the diff from upstream as small as the intent allows. No comments, no refactors, no
  formatting changes outside the lines you must touch.
- Do not edit .github/, AGENTS.md, CLAUDE.md, or anything under fork/ other than fork-owned.txt.
- Stage every file you resolve with `git add`, then `git commit --no-edit` keeps the merge message
  `fork/sync.sh` wrote.
- Check your work where you can: `vp run typecheck` in the affected package directories, and
  `vp test run <files>` for tests beside the code you touched. Install dependencies with `vp i`
  if they are missing.
