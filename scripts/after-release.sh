#!/usr/bin/env bash
set -euo pipefail
exec bash "$(dirname "$0")/../apps/mobile-nitro/scripts/ios-release-watch.sh"
