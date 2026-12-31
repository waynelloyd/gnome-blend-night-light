#!/usr/bin/env bash
set -euo pipefail

UUID="gnome-blend-night-light@waynelloyd.github.com"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE="${SRC_DIR}/${UUID}.shell-extension.zip"

echo "Packing extension bundle..."
gnome-extensions pack "${SRC_DIR}" \
  --extra-source="solar.js" \
  --schema="schemas/org.gnome.shell.extensions.gnome-blend-night-light.gschema.xml" \
  --force \
  --out-dir="${SRC_DIR}"

echo "Installing extension..."
gnome-extensions install --force "${BUNDLE}"

echo "Compiling installed GSettings schema..."
glib-compile-schemas "${HOME}/.local/share/gnome-shell/extensions/${UUID}/schemas"

echo ""
echo "Installed ${UUID}!"
echo "Next steps:"
echo "  1. Log out and log back in once (GNOME Wayland) so GNOME Shell loads the updated extension."
echo "  2. Enable it:"
echo "       gnome-extensions enable ${UUID}"
echo "  3. Open preferences anytime:"
echo "       gnome-extensions prefs ${UUID}"
