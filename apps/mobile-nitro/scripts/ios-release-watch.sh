#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: ios-release-watch.sh [--install | --uninstall]

Attaches the iOS IPA and its dSYMs to the newest GitHub release that lacks them,
so l4krtools offers it on the iPhone and iPad. Builds in its own clone under
~/.cache/t3code-ios-release and does nothing when the release already has an IPA.

  --install     Run it every 30 minutes on this Mac (a launchd agent).
  --uninstall   Stop running it.
EOF
}

REPO=${T3_RELEASE_REPO:-l4kr/t3code}
STATE="$HOME/.cache/t3code-ios-release"
CHECKOUT="$STATE/repo"
LABEL=net.genoslab.t3code-ios-release
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
  --install)
    mkdir -p "$(dirname "$PLIST")" "$HOME/Library/Logs"
    cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$(cd "$(dirname "$0")" && pwd)/$(basename "$0")</string></array>
  <key>StartInterval</key><integer>1800</integer>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/t3code-ios-release.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/t3code-ios-release.log</string>
</dict>
</plist>
EOF
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST"
    echo "Installed $LABEL; log: ~/Library/Logs/t3code-ios-release.log"
    exit 0 ;;
  --uninstall)
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    exit 0 ;;
  "") ;;
  *) usage >&2; exit 64 ;;
esac

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
[ -f "$HOME/.config/vite-plus/env" ] && . "$HOME/.config/vite-plus/env"

mkdir -p "$STATE"
LOCK="$STATE/lock"
if ! mkdir "$LOCK" 2>/dev/null; then
  OWNER=$(cat "$LOCK/pid" 2>/dev/null || true)
  if [ -n "$OWNER" ] && kill -0 "$OWNER" 2>/dev/null; then
    echo "An iOS release is already running ($OWNER)."
    exit 0
  fi
  rm -rf "$LOCK"
  mkdir "$LOCK"
fi
echo $$ >"$LOCK/pid"
trap 'rm -rf "$LOCK"' EXIT

TAG=$(curl -fsS "https://api.github.com/repos/$REPO/releases/latest" | node -e '
  let body = "";
  process.stdin.on("data", (chunk) => (body += chunk)).on("end", () => {
    const release = JSON.parse(body);
    const hasIpa = release.assets.some((asset) => /^T3-Code-.+-iOS\.ipa$/.test(asset.name));
    process.stdout.write(hasIpa ? "" : release.tag_name);
  });
')
if [ -z "$TAG" ]; then
  exit 0
fi
if [ -f "$STATE/failed-$TAG" ]; then
  echo "$(date -u +%FT%TZ) $TAG failed before; delete $STATE/failed-$TAG to retry."
  exit 0
fi

echo "$(date -u +%FT%TZ) $TAG has no IPA yet: building it."
if [ ! -d "$CHECKOUT/.git" ]; then
  git clone --quiet "https://github.com/$REPO.git" "$CHECKOUT"
fi
cd "$CHECKOUT"
git fetch --quiet --force --tags origin
git checkout --quiet --force --detach "refs/tags/$TAG"
git clean -fdxq -e node_modules -e apps/mobile-nitro/.nitro/ios
if ! { vp i && node apps/mobile-nitro/scripts/iosRelease.ts --release "$TAG"; }; then
  touch "$STATE/failed-$TAG"
  echo "$(date -u +%FT%TZ) $TAG failed."
  exit 1
fi
echo "$(date -u +%FT%TZ) $TAG has its IPA."
