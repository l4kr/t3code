#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
UPSTREAM="${UPSTREAM:-pingdotgg/t3code}"
url="${UPSTREAM_URL:-https://github.com/$UPSTREAM.git}"
ref="${UPSTREAM_REF:-refs/heads/main}"
target=upstream/target
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"
output="${GITHUB_OUTPUT:-/dev/null}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

bullets() { sed 's/^/- `/; s/$/`/'; }

merge() {
  git fetch --no-tags "$url" "+$ref:refs/remotes/$target"
  if git merge-base --is-ancestor "$target" HEAD; then
    echo "Already up to date with $UPSTREAM."
    return 0
  fi
  git ls-files .github/workflows | sort -u > "$tmp/fork-workflows"
  git merge --no-ff --no-commit "$target" > /dev/null 2>&1 || true

  git diff --name-only --diff-filter=U -- fork/upstream-workflows | while read -r file; do
    if git cat-file -e ":3:$file" 2> /dev/null; then
      git checkout --theirs -- "$file" && git add -- "$file"
    else
      git rm -q -f -- "$file"
    fi
  done
  git ls-files .github/workflows | sort -u | comm -23 - "$tmp/fork-workflows" | while read -r file; do
    target="fork/upstream-workflows/$(basename "$file")"
    for stage in 0 3; do
      if git cat-file -e ":$stage:$file" 2> /dev/null; then git show ":$stage:$file" > "$target"; break; fi
    done
    git rm -q -f -- "$file"
    if [ -f "$target" ]; then git add -- "$target"; fi
  done

  local fork_owned branded both_added conflicts rebranded="" message body=""
  fork_owned="$(bash "$here/resolve-fork-owned.sh")"
  branded="$(bash "$here/resolve-rebrand.sh")"
  both_added="$(bash "$here/resolve-additive-conflicts.sh")"
  conflicts="$(git diff --name-only --diff-filter=U)"

  if [ "${ref#refs/tags/}" != "$ref" ]; then
    message="Merge $UPSTREAM ${ref#refs/tags/}"
  else
    message="Merge $UPSTREAM ${ref#refs/heads/} ($(git rev-parse --short "$target"))"
  fi
  section() {
    [ -n "$2" ] || return 0
    body="${body:+$body$'\n\n'}$1"$'\n'"$(echo "$2" | sed 's/^/- /')"
    { echo "### $1"; echo; echo "$2" | bullets; echo; } >> "$summary"
  }
  section "Kept the fork's side of fork-owned files:" "$fork_owned"
  section "Kept the fork's branding where upstream edited the same lines:" "$branded"
  section "Kept both sides where each only added lines:" "$both_added"

  if [ -n "$conflicts" ]; then
    printf '%s\n' "$message" ${body:+"" "$body"} > "$(git rev-parse --git-path MERGE_MSG)"
    {
      echo "### Upstream merge needs a hand"
      echo
      echo "These files conflict with fork changes. Resolve them following fork/merge-rules.md, run \`node fork/rebrand.mjs --i18n --stage\`, then \`git commit --no-edit\`:"
      echo
      echo "$conflicts" | bullets
    } | tee -a "$summary"
    exit 1
  fi

  rebranded="$(node "$here/rebrand.mjs" --i18n --stage)"
  section "Rebranded upstream's new text:" "$rebranded"
  if [ -n "$body" ]; then
    git commit -q --no-edit -m "$message" -m "$body"
  else
    git commit -q --no-edit -m "$message"
  fi
  echo "merged=true" >> "$output"
  git log --oneline -1
}

verify() {
  git fetch -q --no-tags "$url" +refs/heads/main:refs/remotes/upstream/main
  local pending
  if ! pending="$(node "$here/rebrand.mjs" --check)"; then
    {
      echo "### Release verification failed"
      echo
      echo "Run \`node fork/rebrand.mjs --i18n --stage\` and commit. These files still carry upstream's name:"
      echo
      echo "$pending" | bullets
    } | tee -a "$summary"
    exit 1
  fi
  local cmd="${FORK_VERIFY:-bash $here/verify.sh}"
  if bash -c "$cmd" > "$tmp/verify.log" 2>&1; then
    tail -n 20 "$tmp/verify.log"
    return 0
  fi
  cat "$tmp/verify.log"
  {
    echo "### Release verification failed"
    echo
    echo '```'
    tail -n 60 "$tmp/verify.log"
    echo '```'
  } >> "$summary"
  echo "::error::main fails release verification; nothing was released."
  exit 1
}

case "${1:-}" in
  merge) merge ;;
  verify) verify ;;
  *)
    echo "usage: bash fork/sync.sh merge|verify" >&2
    exit 2
    ;;
esac
