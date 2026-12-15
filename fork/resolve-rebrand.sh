#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

git diff --name-only -z --diff-filter=U | while IFS= read -r -d '' file; do
  for stage in 1 2 3; do
    git cat-file -e ":$stage:$file" 2>/dev/null || continue 2
    git show ":$stage:$file" > "$tmp/$stage"
  done
  node "$here/rebrand.mjs" --stdin "$file" < "$tmp/1" > "$tmp/base"
  node "$here/rebrand.mjs" --stdin "$file" < "$tmp/3" > "$tmp/theirs"
  git merge-file -p "$tmp/2" "$tmp/base" "$tmp/theirs" > "$tmp/merged" 2>/dev/null || continue
  cp "$tmp/merged" "$file"
  git add -- "$file"
  printf '%s\n' "$file"
done
