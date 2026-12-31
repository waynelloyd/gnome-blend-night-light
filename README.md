# GNOME Blend Night Light

A GNOME Shell 50 extension that brings native-feeling **Night Light** support to Wayland displays lacking KMS `GAMMA_LUT` — tested on **Gravity Linux 44** (Apple Silicon), and should also work on other GNOME 50 Wayland distributions such as **Fedora Asahi Remix 44** or other ARM/Wayland hardware where Mutter 50's built-in Night Light is unavailable.

> **Note for KDE Plasma users:** KDE Plasma already supports Night Color natively via KWin's KMS CTM support — this extension is only needed for **GNOME**.

![GNOME Blend Night Light Quick Settings](screenshots/gnome-blend-night-light.png)

## Why this exists

Apple Silicon's `apple-drm` display driver does not expose legacy KMS `GAMMA_LUT` properties, and on GNOME 50 (`mutter-50.x`), Mutter reports `NightLightSupported = false` (native KMS CTM Night Light support landed upstream for GNOME 51 via Mutter MR `!5205`). Because of that, GNOME Settings hides the Night Light toggle and built-in Night Light has no effect.

Instead of redirecting the desktop into an offscreen framebuffer (`Clutter.OffscreenEffect` / `Shell.GLSLEffect`, which causes cursor ghosting under Mutter's clipped redraws), **GNOME Blend Night Light** attaches a lightweight multiplicative-blend `Clutter.Effect` (`Cogl.Pipeline` with `RGBA = ADD(SRC_COLOR*(DST_COLOR), 0)`) directly to `Main.uiGroup`:

- **No offscreen FBO** — eliminates cursor trails and avoids allocating an extra full-screen framebuffer.
- **Zero overhead when inactive** — the effect is completely detached during daytime or when turned off.

## Features

- **Quick Settings Night Light toggle** with a live **Color Temperature** slider (`1700 K` – `6500 K`) and schedule switcher.
- **Three schedule modes:**
  - **Sunset to Sunrise** (default): automatically syncs with `gsd-color` and GNOME Location Services, or computes astronomical sunrise/sunset offline with built-in NOAA solar elevation math (smooth golden-hour → civil-twilight fade).
  - **Manual Schedule**: custom From/To hours with a smooth 30-minute fade.
  - **Always On**: keep warm tint enabled anytime.
- **Adwaita Preferences window** (`gnome-extensions prefs`) with live preview of today's Sunset & Sunrise times.
- **Single top-bar indicator**: automatically deduplicates with GNOME's built-in Night Light panel icon when `gsd-color` is active.
- **Automatic native handoff**: watches Mutter's `night-light-supported` flag and automatically stands down (detaching the blend effect and hiding its toggle) if official KMS CTM Night Light support is backported into Mutter 50.

## Requirements & Compatibility

- **Tested on:** Gravity Linux 44 (GNOME Shell 50.7, Mutter 50.7, Linux 7.3 `aarch64+16k`, Apple Silicon `apple-drm` + `gravity` GPU)
- **Other distros:** Untested outside Gravity Linux 44, but has no distro-specific dependencies and should work on Fedora Asahi Remix 44 and other Linux distributions running GNOME Shell 50 on Wayland where `GAMMA_LUT`/CTM Night Light is unavailable
- **Desktop:** GNOME Shell **50** on Wayland (`shell-version: ["50"]`)
- **Tools:** `gnome-extensions` and `glib-compile-schemas` (pre-installed with GNOME Shell / GLib on Fedora-based distros)

## Installation

```bash
git clone https://github.com/waynelloyd/gnome-blend-night-light.git
cd gnome-blend-night-light
./install.sh
```

1. **Log out and log back in once** so GNOME Shell on Wayland discovers the newly installed extension.
2. Enable it:
   ```bash
   gnome-extensions enable gnome-blend-night-light@waynelloyd.github.com
   ```
3. Configure preferences from **Quick Settings → Night Light → Night Light Settings…** or via:
   ```bash
   gnome-extensions prefs gnome-blend-night-light@waynelloyd.github.com
   ```

### Setting up Sunset to Sunrise
- **Automatic (recommended):** Enable **Settings → Privacy & Security → Location** so `gsd-color` can detect your coordinates.
- **Offline / No Location Services:** Open **Night Light Settings…**, enable **Use Manual Coordinates**, and enter your latitude and longitude.

## Uninstall

```bash
./uninstall.sh
```

## Notes

- Built for GNOME Shell 50 (`shell-version: ["50"]` in `metadata.json`). Once distributions ship GNOME 51+ with native KMS CTM Night Light support, this extension should no longer be needed.
- Because the tint is applied via compositor blending on `Main.uiGroup`, the hardware mouse cursor plane itself is not tinted.
