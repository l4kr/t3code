#!/usr/bin/env bash
set -u

here="$(cd "$(dirname "$0")" && pwd)"
fork_dir="$(cd "$here/.." && pwd)"
failures=0
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.com
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.com
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
unset GITHUB_STEP_SUMMARY GITHUB_OUTPUT UPSTREAM UPSTREAM_REF UPSTREAM_URL FORK_VERIFY
export CLAUDE_CODE_OAUTH_TOKEN=test-token

fail() {
  echo "FAIL $1"
  [ -f "$case_dir/out" ] && sed 's/^/    /' "$case_dir/out"
  failures=$((failures + 1))
}
ok() { echo "ok   $1"; }

lines() { printf '%s\n' "$@"; }

# upstream: one repo with history; fork: a clone with fork/ tooling and its own edits.
setup() {
  case_dir="$work/$1"
  mkdir -p "$case_dir/upstream" "$case_dir/bin"
  git -C "$case_dir/upstream" init -q -b main
  (
    cd "$case_dir/upstream"
    mkdir -p src .github/workflows
    lines one two three four five six seven eight > src/app.ts
    lines "send(1)" "send(2)" keep-a keep-b keep-c keep-d keep-e keep-f "tail" > src/telemetry.ts
    lines "name: ci" > .github/workflows/ci.yml
    mkdir -p src/account
    lines "signIn()" > src/account/clerk.ts
    lines 'title("T3 Code home")' 'body()' > src/brand.ts
    git add -A && git commit -qm "upstream base"
  )
  git clone -q "$case_dir/upstream" "$case_dir/fork"
  (
    cd "$case_dir/fork"
    mkdir -p fork/upstream-workflows
    cp "$fork_dir"/sync.sh "$fork_dir"/resolve-fork-owned.sh "$fork_dir"/resolve-additive-conflicts.sh \
      "$fork_dir"/resolve-rebrand.sh "$fork_dir"/rebrand.mjs fork/
    lines "# test" src/telemetry.ts src/account/ > fork/fork-owned.txt
    git rm -q -r src/account
    git mv .github/workflows/ci.yml fork/upstream-workflows/ci.yml
    lines "noop(1)" "noop(2)" keep-a keep-b keep-c keep-d keep-e keep-f "tail" > src/telemetry.ts
    lines one two three FORK five six seven eight > src/app.ts
    lines 'title("l4code home")' 'body()' > src/brand.ts
    echo "# fork" > FORK.md
    git add -A && git commit -qm "fork changes"
  )
  printf '#!/usr/bin/env bash\necho call >> "%s/claude-calls"\n' "$case_dir" > "$case_dir/bin/claude"
  chmod +x "$case_dir/bin/claude"
  touch "$case_dir/claude-calls"
}

upstream() { (cd "$case_dir/upstream" && "$@" && git add -A && git commit -qm "upstream change"); }

sync() {
  (
    cd "${fork_path:-$case_dir/fork}"
    UPSTREAM_URL="$case_dir/upstream" GITHUB_STEP_SUMMARY="$case_dir/summary" \
      GITHUB_OUTPUT="$case_dir/output" PATH="$case_dir/bin:$PATH" "$@" bash fork/sync.sh "${SYNC_STEP:-merge}"
  ) > "$case_dir/out" 2>&1
}

claude_calls() { wc -l < "$case_dir/claude-calls" | tr -d ' '; }
head_subject() { git -C "$case_dir/fork" log -1 --format=%s; }
is_merge() { git -C "$case_dir/fork" rev-parse -q --verify HEAD^2 > /dev/null; }

name="up to date: does nothing"
setup uptodate
before="$(git -C "$case_dir/fork" rev-parse HEAD)"
sync env
if [ $? -eq 0 ] && [ "$(git -C "$case_dir/fork" rev-parse HEAD)" = "$before" ] && ! grep -q merged=true "$case_dir/output" 2> /dev/null; then ok "$name"; else fail "$name"; fi

name="unrelated upstream change: merges with no Claude call"
setup clean
upstream sh -c 'echo nine >> src/app.ts'
sync env
if [ $? -eq 0 ] && is_merge && [ "$(claude_calls)" = 0 ] && grep -q merged=true "$case_dir/output" \
  && head_subject | grep -Eq '^Merge pingdotgg/t3code main \([0-9a-f]+\)$' \
  && grep -q FORK "$case_dir/fork/src/app.ts" && grep -q nine "$case_dir/fork/src/app.ts"; then ok "$name"; else fail "$name"; fi

name="upstream edits fork-owned code: fork's version wins, upstream's other hunks stay, no Claude call"
setup owned
upstream sh -c 'printf "%s\n" "send(1, extra)" "send(2)" keep-a keep-b keep-c keep-d keep-e keep-f "tail-upstream" > src/telemetry.ts'
sync env
t="$case_dir/fork/src/telemetry.ts"
if [ $? -eq 0 ] && is_merge && [ "$(claude_calls)" = 0 ] && grep -qx 'noop(1)' "$t" && ! grep -q send "$t" \
  && grep -qx tail-upstream "$t" && git -C "$case_dir/fork" log -1 --format=%b | grep -q 'src/telemetry.ts'; then ok "$name"; else fail "$name"; fi

name="upstream edits and adds files in a directory the fork removed: they stay removed, no Claude call"
setup removed
upstream sh -c 'echo "signOut()" >> src/account/clerk.ts && echo "profile()" > src/account/profile.ts'
sync env
if [ $? -eq 0 ] && is_merge && [ "$(claude_calls)" = 0 ] && [ ! -e "$case_dir/fork/src/account" ] \
  && [ -z "$(git -C "$case_dir/fork" ls-files src/account)" ] \
  && git -C "$case_dir/fork" log -1 --format=%b | grep -q 'src/account/clerk.ts' \
  && git -C "$case_dir/fork" log -1 --format=%b | grep -q 'src/account/profile.ts'; then ok "$name"; else fail "$name"; fi

name="a release tag: merges that version, not upstream main past it, with no Claude call"
setup tag
upstream sh -c 'echo nine >> src/app.ts && git add -A && git commit -qm release && git tag v1.2.3 && echo ten >> src/app.ts'
sync env UPSTREAM_REF=refs/tags/v1.2.3
a="$case_dir/fork/src/app.ts"
if [ $? -eq 0 ] && is_merge && [ "$(claude_calls)" = 0 ] && [ "$(head_subject)" = "Merge pingdotgg/t3code v1.2.3" ] \
  && grep -qx nine "$a" && ! grep -qx ten "$a" && grep -qx FORK "$a"; then ok "$name"; else fail "$name"; fi

name="a release tag main already has: does nothing"
SYNC_STEP=merge sync env UPSTREAM_REF=refs/tags/v1.2.3
if [ $? -eq 0 ] && [ "$(head_subject)" = "Merge pingdotgg/t3code v1.2.3" ]; then ok "$name"; else fail "$name"; fi

name="new upstream workflow: parked under fork/upstream-workflows"
setup workflow
upstream sh -c 'echo "name: new" > .github/workflows/new.yml'
sync env
if [ $? -eq 0 ] && [ -f "$case_dir/fork/fork/upstream-workflows/new.yml" ] && [ ! -e "$case_dir/fork/.github/workflows/new.yml" ]; then ok "$name"; else fail "$name"; fi

name="real conflict: the merge stays open for you with the file listed, no Claude call"
setup conflict
upstream sh -c 'printf "%s\n" one two three UPSTREAM five six seven eight > src/app.ts'
sync env
status=$?
f="$case_dir/fork"
if [ "$status" -ne 0 ] && [ "$(claude_calls)" = 0 ] && git -C "$f" rev-parse -q --verify MERGE_HEAD > /dev/null \
  && [ "$(git -C "$f" diff --name-only --diff-filter=U)" = src/app.ts ] && grep -q 'src/app.ts' "$case_dir/out" \
  && head -1 "$(git -C "$f" rev-parse --absolute-git-dir)/MERGE_MSG" | grep -Eq '^Merge pingdotgg/t3code main \([0-9a-f]+\)$'; then ok "$name"; else fail "$name"; fi

name="rules and a conflict together: the open merge's message records what the rules kept"
setup mixed
upstream sh -c 'printf "%s\n" one two three UPSTREAM five six seven eight > src/app.ts && printf "%s\n" "send(1, extra)" "send(2)" keep-a keep-b keep-c keep-d keep-e keep-f "tail" > src/telemetry.ts'
sync env
status=$?
f="$case_dir/fork"
if [ "$status" -ne 0 ] && grep -q 'src/telemetry.ts' "$(git -C "$f" rev-parse --absolute-git-dir)/MERGE_MSG" \
  && grep -qx 'noop(1)' "$f/src/telemetry.ts"; then ok "$name"; else fail "$name"; fi

name="verification passes: no Claude call"
setup verify-pass
upstream sh -c 'echo nine >> src/app.ts'
sync env
merge="$(git -C "$case_dir/fork" rev-parse HEAD)"
SYNC_STEP=verify sync env FORK_VERIFY=true
if [ $? -eq 0 ] && [ "$(claude_calls)" = 0 ] && [ "$(git -C "$case_dir/fork" rev-parse HEAD)" = "$merge" ]; then ok "$name"; else fail "$name"; fi

name="verification fails: stops with its output, commits nothing, no Claude call"
setup verify-fail
upstream sh -c 'echo nine >> src/app.ts'
sync env
merge="$(git -C "$case_dir/fork" rev-parse HEAD)"
SYNC_STEP=verify sync env FORK_VERIFY='echo broken-build; false'
if [ $? -ne 0 ] && [ "$(claude_calls)" = 0 ] && [ "$(git -C "$case_dir/fork" rev-parse HEAD)" = "$merge" ] \
  && grep -q broken-build "$case_dir/out" && grep -qi 'verification' "$case_dir/summary"; then ok "$name"; else fail "$name"; fi

name="upstream edits a line the fork rebranded: upstream's edit lands under the fork's name, no Claude call"
setup rebrand-conflict
upstream sh -c 'printf "%s\n" "title(\"T3 Code home\", { bold })" "body()" > src/brand.ts'
sync env
status=$?
b="$case_dir/fork/src/brand.ts"
if [ "$status" -eq 0 ] && is_merge && [ "$(claude_calls)" = 0 ] && grep -qxF 'title("l4code home", { bold })' "$b" \
  && git -C "$case_dir/fork" log -1 --format=%b | grep -q 'src/brand.ts'; then ok "$name"; else fail "$name"; fi

name="upstream adds text with its name: merged under the fork's name"
setup rebrand-new
upstream sh -c 'printf "%s\n" "notify(\"T3 Code is ready\")" > src/ready.ts'
sync env
status=$?
if [ "$status" -eq 0 ] && is_merge && [ "$(git -C "$case_dir/fork" show HEAD:src/ready.ts)" = 'notify("l4code is ready")' ] \
  && [ -z "$(git -C "$case_dir/fork" status --porcelain)" ]; then ok "$name"; else fail "$name"; fi

name="a conflict resolved by hand: the printed steps commit upstream's new text under the fork's name"
setup rebrand-by-hand
upstream sh -c 'printf "%s\n" one two three UPSTREAM five six seven eight > src/app.ts && printf "%s\n" "notify(\"T3 Code is ready\")" > src/ready.ts'
sync env
(
  cd "$case_dir/fork"
  git checkout -q --theirs -- src/app.ts && git add -- src/app.ts
  node fork/rebrand.mjs --i18n --stage > /dev/null && git commit -q --no-edit
) >> "$case_dir/out" 2>&1
if is_merge && [ "$(git -C "$case_dir/fork" show HEAD:src/ready.ts)" = 'notify("l4code is ready")' ] \
  && grep -qF 'rebrand.mjs --i18n --stage' "$case_dir/summary"; then ok "$name"; else fail "$name"; fi

name="a file still carries upstream's name: verification stops before building"
setup rebrand-pending
(cd "$case_dir/fork" && lines 'notify("T3 Code is ready")' > src/ready.ts && git add -A && git commit -qm "unbranded")
SYNC_STEP=verify sync env FORK_VERIFY='echo built'
if [ $? -ne 0 ] && ! grep -q built "$case_dir/out" && grep -q 'src/ready.ts' "$case_dir/summary"; then ok "$name"; else fail "$name"; fi

name="a checkout reached through a symlink: verification still stops on upstream's name"
setup rebrand-symlink
(cd "$case_dir/fork" && lines 'notify("T3 Code is ready")' > src/ready.ts && git add -A && git commit -qm "unbranded")
ln -s "$case_dir/fork" "$case_dir/fork-link"
fork_path="$case_dir/fork-link" SYNC_STEP=verify sync env FORK_VERIFY='echo built'
if [ $? -ne 0 ] && ! grep -q built "$case_dir/out" && grep -q 'src/ready.ts' "$case_dir/summary"; then ok "$name"; else fail "$name"; fi

[ "$failures" -eq 0 ]
