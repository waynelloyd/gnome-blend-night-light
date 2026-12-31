#!/usr/bin/env bash
set -euo pipefail

UUID="gnome-blend-night-light@waynelloyd.github.com"

gnome-extensions disable "${UUID}" 2>/dev/null || true
gnome-extensions uninstall "${UUID}"

echo "Uninstalled ${UUID}."
echo "Log out and back in if you want GNOME Shell to drop the module from memory."
