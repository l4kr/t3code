#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
base="${1:-$(git merge-base HEAD upstream/main)}"

mapfile -t changed < <(git diff --name-only "$base" HEAD -- . \
  ':(exclude).github' ':(exclude)fork' ':(exclude)FORK.md')

mapfile -t packages < <(printf '%s\n' "${changed[@]}" | grep -oE '^(apps|packages)/[^/]+' | sort -u \
  | while read -r pkg; do [ -f "$pkg/package.json" ] && echo "$pkg"; done)
if [ "${#packages[@]}" -gt 0 ]; then
  echo "== check"
  vp exec effect-tsgo vp check --no-fmt "${packages[@]}"
fi

mapfile -t tests < <(
  for file in "${changed[@]}"; do
    case "$file" in
      *.test.ts | *.test.tsx) [ -f "$file" ] && echo "$file" ;;
      *.ts | *.tsx)
        for test in "${file%.*}.test.ts" "${file%.*}.test.tsx"; do
          [ -f "$test" ] && echo "$test"
        done
        ;;
    esac
  done | sort -u
)
if printf '%s\n' "${tests[@]}" | grep '\.browser\.test\.' >/dev/null \
  || { [ "${#tests[@]}" -gt 0 ] && grep -qE 'from "playwright(-core)?"' "${tests[@]}"; }; then
  echo "== browser for browser tests"
  node apps/web/node_modules/playwright/cli.js install --only-shell chromium
  if [ -n "${CI:-}" ]; then node apps/web/node_modules/playwright/cli.js install-deps chromium; fi
fi
if [ "${#tests[@]}" -gt 0 ]; then
  echo "== tests of fork changes"
  vp test run "${tests[@]}"
fi

for test in "$here"/tests/*.test.sh; do
  echo "== $(basename "$test")"
  bash "$test"
done

echo "== build"
vp run --filter t3 build
(cd apps/desktop && node scripts/build-preview-annotation-css.mjs && vp pack)
echo "== telemetry and account"
node "$here/guard.mjs" --dist apps/server/dist --dist apps/desktop/dist-electron
