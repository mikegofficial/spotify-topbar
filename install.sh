#!/usr/bin/env bash
set -euo pipefail

UUID="spotify-topbar@mikeg.local"
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="${HOME}/.local/share/gnome-shell/extensions/${UUID}"

glib-compile-schemas "${SRC}/schemas"

rm -rf "${DEST}"
mkdir -p "${DEST}"
cp -a "${SRC}/metadata.json" "${SRC}/extension.js" "${SRC}/mpris.js" "${SRC}/spotifyApi.js" \
      "${SRC}/prefs.js" "${SRC}/stylesheet.css" "${SRC}/spotify-auth.py" \
      "${SRC}/icons" "${SRC}/schemas" "${DEST}/"
chmod +x "${DEST}/spotify-auth.py"

echo "Installed ${UUID} to ${DEST}"
echo "Log out and back in on Wayland (or run: gnome-extensions enable ${UUID}) to activate."
