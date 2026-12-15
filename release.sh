#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: ./release.sh [--dry-run]

Ships origin/main as the next v<upstream>-l4kr.N. It starts the Release
workflow (.github/workflows/mirror-release.yml) on GitHub, which builds and
publishes it, follows the run, and prints the release once it is out.
Merging to main alone never releases.

  --dry-run   Print the release origin/main would get, and change nothing.
EOF
}

DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 64 ;;
  esac
done

cd "$(git rev-parse --show-toplevel)"
WORKFLOW=mirror-release.yml
REPO=$(gh repo view --json nameWithOwner --jq .nameWithOwner)

git fetch --quiet origin main --tags
SHA=$(git rev-parse origin/main)
echo "origin/main is ${SHA:0:10}: $(git log -1 --format=%s "$SHA")"

PLAN=$(REPO="$REPO" UPSTREAM=pingdotgg/t3code node fork/release-version.mjs)
echo "$PLAN" | head -1
if grep -qx 'skip=true' <<<"$PLAN"; then
  echo "Nothing new on main since the last release: no release."
  exit 0
fi
[ "$DRY_RUN" = 0 ] || exit 0

gh workflow enable "$WORKFLOW" --repo "$REPO"
STARTED=$(date -u +%Y-%m-%dT%H:%M:%SZ)
gh workflow run "$WORKFLOW" --repo "$REPO" --ref main
RUN=""
for _ in $(seq 1 60); do
  sleep 5
  RUN=$(gh run list --repo "$REPO" --workflow "$WORKFLOW" --event workflow_dispatch \
    --commit "$SHA" --created ">=$STARTED" --limit 1 --json databaseId \
    --jq '.[0].databaseId // empty')
  [ -n "$RUN" ] && break
done
[ -n "$RUN" ] || { echo "The release run never appeared." >&2; exit 1; }

echo "Following https://github.com/$REPO/actions/runs/$RUN"
gh run watch "$RUN" --repo "$REPO" --exit-status --interval 30 >/dev/null || {
  echo "The release run failed: https://github.com/$REPO/actions/runs/$RUN" >&2
  exit 1
}

TAG=$(gh release view --repo "$REPO" --json tagName --jq .tagName)
git fetch --quiet origin --tags
if ! git merge-base --is-ancestor "$SHA" "$TAG^{commit}"; then
  echo "The run passed, but the latest release $TAG doesn't include ${SHA:0:10}." >&2
  exit 1
fi
echo "Released $TAG: https://github.com/$REPO/releases/tag/$TAG"
