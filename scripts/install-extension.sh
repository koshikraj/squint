#!/usr/bin/env bash
# Installs Squint's GNOME Shell extension for this user and turns it on.
# GNOME Shell on Wayland only finds new extensions when it starts, so the
# first time, log out and back in once.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
UUID="squint@squint.it.com"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

gnome-extensions pack "$ROOT/gnome-extension/$UUID" --force --out-dir "$OUT"
gnome-extensions install --force "$OUT/$UUID.shell-extension.zip"

# Turn it on, at the next login if the running shell doesn't know it yet.
if ! gnome-extensions enable "$UUID" 2>/dev/null; then
  current="$(gsettings get org.gnome.shell enabled-extensions)"
  if [[ "$current" != *"'$UUID'"* ]]; then
    if [[ "$current" == "@as []" || "$current" == "[]" ]]; then
      gsettings set org.gnome.shell enabled-extensions "['$UUID']"
    else
      gsettings set org.gnome.shell enabled-extensions "${current%]}, '$UUID']"
    fi
  fi
fi

sleep 1
running="$(gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus \
  --method org.freedesktop.DBus.NameHasOwner dev.squint.app.Shell 2>/dev/null || true)"
if [[ "$running" == "(true,)" ]]; then
  echo "Installed, and the extension is on. After an update, log out and back in to run the new version."
else
  echo "Installed. Log out and back in once, and the extension turns on."
fi
