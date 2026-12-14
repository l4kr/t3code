#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
list="${FORK_OWNED:-$here/fork-owned.txt}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

grep -v '^#' "$list" | grep '/$' > "$tmp/removed" || true
owned() { grep -qxF -- "$1" "$list"; }
removed() {
  local dir
  while IFS= read -r dir; do
    case "$1" in "$dir"*) return 0 ;; esac
  done < "$tmp/removed"
  return 1
}
fork_stage=2

git diff --name-only -z --diff-filter=U | while IFS= read -r -d '' file; do
  if removed "$file"; then
    git rm -q -f -- "$file"
    printf '%s\n' "$file"
    continue
  fi
  owned "$file" || continue
  if ! git cat-file -e ":$fork_stage:$file" 2> /dev/null; then
    git rm -q -f -- "$file"
  elif git cat-file -e ":1:$file" 2> /dev/null && git cat-file -e ":2:$file" 2> /dev/null \
    && git cat-file -e ":3:$file" 2> /dev/null; then
    for stage in 1 2 3; do git show ":$stage:$file" > "$tmp/$stage"; done
    git merge-file -p --ours "$tmp/2" "$tmp/1" "$tmp/3" > "$file"
    git add -- "$file"
  else
    git show ":$fork_stage:$file" > "$file"
    git add -- "$file"
  fi
  printf '%s\n' "$file"
done

while IFS= read -r dir; do
  git ls-files -z -- "$dir" | while IFS= read -r -d '' file; do
    git rm -q -f -- "$file"
    printf '%s\n' "$file"
  done
done < "$tmp/removed"
