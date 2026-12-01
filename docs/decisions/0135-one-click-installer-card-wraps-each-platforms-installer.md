# 0135 - The one-click installer card is a small Rust binary that wraps each platform's installer

**Date:** 2026-12-01
**Status:** Accepted

## Context

Philip wanted one branded install on Windows, macOS and Linux: a dark card
that installs by itself, then says Open (#3841, design
`nekko-designs/one-click-installer-design-v2.html`). What shipped before could
not look like that. NSIS's one-click window is its stock grey progress box,
the disk image asked people to drag, and the AppImage had no install step.

## Decision

`crates/nekko-setup` draws the card and wraps what each platform already
ships, so updates, uninstalling and signing keep working as they did:

- **Drawing:** SVG rendered on the CPU (resvg) into a softbuffer window
  (winit). No GPU and no webview, so it opens in a VM, over Remote Desktop and
  on a Linux desktop without WebKit. Text is Geist, embedded. The backdrop's
  glow is computed per pixel, because a large SVG blur is drawn with box blurs
  that band.
- **Windows:** `NekkoAgent-Setup-<version>-<arch>.exe` is the binary with the
  signed NSIS installer appended (an overlay, read from before any Authenticode
  table). It runs NSIS with `/S` and shows the bytes NSIS has written
  (GetProcessIoCounters) against the unpacked size recorded at build time. The
  NSIS `.exe` still ships for electron-updater. The binary is built with a
  static C runtime and an `asInvoker` manifest (installer detection would
  otherwise elevate anything named Setup).
- **macOS:** the disk image holds `Install Nekko Agent.app` and the app in an
  `install` folder. The installer copies the app into Applications, drops the
  quarantine flag on the copy, ejects the image and opens the app. It is signed
  and notarized like the app (`scripts/setup-card.cjs`, afterSign; afterPack
  for unsigned builds, since electron-builder skips afterSign then).
- **Linux:** the AppImage's first run outside `~/.local/share/nekko-agent`
  hands over to the card (`src/main/linuxSetup.ts`), which runs from a copy in
  the temporary folder because the AppImage's mount goes away when the app exits.

## Alternatives not taken

- **Restyling NSIS** (custom dialogs, skin plugins): no rounded borderless
  window, no smooth drawing, and a second UI to keep in step with the other two
  platforms.
- **A webview card (Tauri/wry, or Electron itself):** the same HTML as the
  design, but WebKitGTK is not on every Linux desktop, and an Electron
  installer would download or carry a second Chromium.
- **egui/wgpu:** needs OpenGL or a GPU adapter, which a VM or Remote Desktop
  session may not have.
- **Replacing NSIS outright** with our own extraction: faster progress, but
  electron-updater, the uninstaller and the registry layout would all have to
  be rebuilt to match.
