#!/usr/bin/env bash
# Runs the debug build as its own desktop app (dev.squint.app) instead of inside
# whatever launched it. GNOME's screenshot service keys its "Allow" permission to
# that app id, so this is needed to test capture. Start `npm run dev` first.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BIN="$ROOT/src-tauri/target/debug/squint"
APP_ID="dev.squint.app"
DESKTOP="$HOME/.local/share/applications/$APP_ID.desktop"

(cd "$ROOT/src-tauri" && cargo build --quiet)

# The screenshot portal only trusts app ids that have a desktop entry. An
# installed Squint brings its own, and a hidden one here would override it and
# hide Squint from the app grid.
if [ -e "/usr/share/applications/$APP_ID.desktop" ]; then
  rm -f "$DESKTOP"
else
  mkdir -p "$(dirname "$DESKTOP")"
  cat > "$DESKTOP" <<DESKTOP_ENTRY
[Desktop Entry]
Type=Application
Name=Squint (dev)
Exec=$BIN %U
Icon=$ROOT/src-tauri/icons/128x128.png
NoDisplay=true
StartupWMClass=$APP_ID
DESKTOP_ENTRY
fi

exec systemd-run --user --scope --quiet --collect \
  --unit="app-gnome-$APP_ID-$$" "$BIN" "$@"
