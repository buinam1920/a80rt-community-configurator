# A80RT Community Configurator — 1.1.3

An unofficial community configurator compatible with LEOBOG A80RT keyboards. This project is not affiliated with or endorsed by LEOBOG. Product names identify compatible hardware only.

**[Open web version](https://buinam1920.github.io/a80rt-community-configurator/)** — runs in Chrome, Edge, Brave, Opera, or Vivaldi over WebHID on Windows, macOS, Linux, and ChromeOS (no download).

**[Download for Windows](https://github.com/buinam1920/a80rt-community-configurator/releases/tag/v1.1.3)** — choose `A80RT-Configurator-1.1.3.exe` under Assets (adds global in-game hotkeys, system tray, Start with Windows, and auto-detect without the browser device picker).

## Getting started

### Web version (Windows, macOS, Linux, ChromeOS)

1. Open [the web version](https://buinam1920.github.io/a80rt-community-configurator/) in a Chromium-based desktop browser (Chrome, Edge, Brave, Opera, or Vivaldi). Firefox and Safari do not support WebHID.
2. Close the manufacturer's configuration page, click **Connect keyboard**, choose **A80RT U** (USB cable) or **A80RT U Dongle** (2.4 GHz), and read all nine configuration blocks before editing.
3. Edit the draft, review the changes, then click **Apply**. You can also install the page as an app (PWA) from the browser address bar.
   Before you apply, close everything else that writes to the keyboard, on Windows, macOS and Linux alike: other A80RT tabs or windows, the vendor driver, and on Windows the tray `.exe`. The web version cannot see or lock them. Just before writing, Apply reads the affected blocks again and stops without sending anything if another program changed them since your read; then press **Read configuration**, which re-applies only the fields you edited and keeps the other program's changes (a field changed in both places keeps the keyboard's value and is named). This check narrows but cannot close the window: a write from elsewhere that lands while Apply is sending can still be overwritten, and is reported as unconfirmed when the read-back shows it.
4. Profile shortcuts work while the configurator has focus; global in-game hotkeys, tray battery, and Start with Windows require the Windows `.exe`.
5. **Linux:** if the browser cannot open the keyboard, create `/etc/udev/rules.d/70-a80rt.rules` (numbered before systemd's `73-seat-late.rules` so `uaccess` applies) with rules scoped to the supported IDs:
   ```text
   SUBSYSTEM=="hidraw", ATTRS{idVendor}=="0c45", ATTRS{idProduct}=="80a1", TAG+="uaccess"
   SUBSYSTEM=="hidraw", ATTRS{idVendor}=="0c45", ATTRS{idProduct}=="80a2", TAG+="uaccess"
   SUBSYSTEM=="hidraw", ATTRS{idVendor}=="0c45", ATTRS{idProduct}=="fefc", TAG+="uaccess"
   ```
   Then run `sudo udevadm control --reload-rules && sudo udevadm trigger` and reconnect the keyboard.

### Windows app (`.exe`)

1. Run the executable. It opens its own window using Microsoft WebView2 (see [Requirements](#requirements)); Edge or Chrome is only needed for the `--browser` fallback. Python is not required.
2. Close the manufacturer's configuration page. In the app, connect the keyboard and read its configuration. All nine configuration blocks must be read before editing.
3. Edit the draft, review the changes, then click Apply. Sliders and preset buttons only change the local draft.
4. Keep the app running (closing the window keeps it in the tray) while using global shortcuts. Defaults are **Ctrl+Alt+1 → LoL** and **Ctrl+Alt+2 → Apex**; assign your own under **Manage profiles & shortcuts** in the Rapid Trigger tab. A shortcut applies its profile automatically only when the existing draft has no changes. Otherwise, review the staged profile and click Apply.
5. Use the system tray menu to reopen the window, toggle sound, create a desktop shortcut, or exit completely.

Profiles and themes stay on this machine (in the app window's WebView2 storage, or in the browser's storage for the web version), never uploaded to a server. Export profile JSON files to back them up or move them between the web version and the Windows app. Changing the browser, origin, or clearing site data can make existing profiles unavailable.

## Requirements

- **Web version:** Chrome, Edge, Brave, Opera, or Vivaldi on Windows, macOS, Linux (with `hidraw` udev permission for VID `0c45` and PID `80a1`/`80a2`/`fefc`), or ChromeOS.
- **Windows `.exe`:** Windows 10 version 1809 or later, or Windows 11 (x64 or x86), .NET Framework 4.x (included with Windows), and Microsoft Edge WebView2 Runtime (falls back to Edge/Chrome if missing).
- A80RT U on firmware 1.37, connected with a USB data cable or the A80RT U Dongle (2.4 GHz). See the compatibility notes below.

## Status and compatibility

Live writes are qualified for the **wired A80RT U, firmware 1.37**, using interface FF68/61, report ID 0, 64-byte reports.

Through the **A80RT U Dongle** (2.4 GHz receiver, FEFC, interface FF80/1, 32-byte reports) only **Rapid Trigger (0x27)** and **general settings (0x21, including dead zones)** are writable, after a fresh read that attests an inner A80RT U at firmware 1.37. This covers every RT preset and the LoL/Apex profiles, so hotkey profile switching works wirelessly. It is based on a native measurement on 2026-10-31: W actuation raw 120→121→120 and top dead zone 30→31→30, each verified by readback and followed by a byte-for-byte match of all nine blocks; ACKs have the wired header shape in 32-byte reports. Other groups (key bindings, colors, lighting, macros, DKS) still require the USB cable, and a mixed draft is blocked before any byte is sent. On 2026-11-05 the same keyboard was read through the receiver and over the cable: every block matched byte for byte except the Fn layer, which the receiver returns as all zeros. Reads through the receiver therefore show the keyboard's real configuration; **connect the cable to see the Fn layer**. Plain A80RT and other firmware/interface variants are not enabled for live writes.

**Fn writes are blocked.** Fn mappings can be edited and saved locally, but any draft with Fn changes blocks the entire Apply operation before transmission. Revert those changes to apply supported blocks.

A successful Apply means the changed fields matched a fresh readback. It does not establish persistence after power loss, visible lighting behavior, key output, or gameplay behavior. Unconfirmed writes preserve the draft and lock editing, Apply, and Revert until a fresh complete read. Export the draft first if needed.

The executable is unsigned, so Windows SmartScreen may warn on first launch. On 2026-11-05 the owner applied the full Apex preset over the cable with a matching readback, and switched profiles with the global hotkeys over 2.4 GHz. Automated tests do not replace hardware measurements.

## Features

- Read all nine configuration blocks, with raw data inspection.
- Per-key actuation, Rapid Trigger press/release thresholds, and whole-travel RT.
- Base/Fn mappings, lighting, per-key colors, macros, DKS, MT, TGL, RS/SOCD, and general settings, subject to model capabilities and write restrictions.
- Fn layer view like the manufacturer driver: switching the key map to Fn labels each key with what Fn + key does (functions and media highlighted, keys that send another key in amber), with the full name on hover and in Key details. Empty Fn slots (common when reading through the 2.4 GHz receiver) show the firmware default with a dashed border.
- Key binding picker like the manufacturer driver: tabs for keys, modifiers, media, mouse and functions, a button grid, search in Vietnamese and English, and an Unassign button.
- Vendor-derived Office, Beginner, and Gaming presets; community LoL and Apex presets.
- Your own Rapid Trigger profiles: name the current draft and save it as a button next to the presets, delete or hide any profile (built-ins can be restored), and assign a global shortcut to any profile (Ctrl, Alt or Win plus A–Z, 0–9 or F1–F24).
- Shareable profile files: export any Rapid Trigger profile as a small JSON file, import one from a file or by pasting JSON, and use **Copy AI instructions** so ChatGPT, Claude or another assistant can write a profile for your game. See the [profile file format](docs/rt-profile-format.md) and the [example profiles](examples/rt-profiles/).
- Local profiles, JSON import/export, draft previews, and session recovery.
- A standalone Windows executable with embedded interface assets and system tray controls. Since 0.4.0-beta.3 it opens its **own window (WebView2)** instead of a browser: the exe talks to the keyboard through the Windows HID API and exposes the same `navigator.hid` surface to the app (`scripts/native/hid-shim.js`, `scripts/native/NativeShell.cs`). Report bytes pass through unchanged, so every measured protocol rule is still enforced by the same JavaScript; the host never builds, alters, retries or originates a report. No device chooser is needed and the keyboard is detected automatically. Closing the window keeps the app in the tray (hotkeys, battery); use the tray menu to exit. **Start with Windows** (off by default; checkbox at the bottom of the sidebar, or in the tray menu) starts the exe hidden in the tray when you sign in to Windows, for the current user only. `--browser` forces the previous Edge/Chrome app window, which is also the automatic fallback when WebView2 is unavailable. Profiles saved in the browser version live in that browser's storage: export them as JSON there and import them in the window. WebView2 SDK 1.0.4314.35 is redistributed under its license (`vendor/webview2/`).
- English or Vietnamese interface (VI/EN switch in the top bar; follows the system language by default).
- Custom appearance (palette button in the top bar): an image, animated GIF or short MP4/WebM video as the background, with darken, blur, panel opacity and position controls and a pause switch; an accent colour from presets, a colour picker or picked from the background. The logo follows the accent in the app, the browser tab, and (in the exe) the window, taskbar button and tray. Stored on this machine only; themes can be exported and imported as JSON. Nothing is sent to the keyboard.
- Readable and keyboard-friendly: text contrast meets WCAG AA, the key map is one Tab stop with arrow-key navigation (Shift+arrow extends the selection), a sticky Apply bar shows write progress and results, deletes ask for confirmation and offer Undo, and motion follows the Windows "reduce motion" setting.
- Global profile shortcuts with sound feedback in the Windows `.exe` (tray balloon, visible over games) and the local Python bridge (`scripts/a80rt_local.py`, web notifications). The app window sends its shortcut list to the local bridge, which registers them with `RegisterHotKey`. On the hosted web version, shortcuts work while the configurator has focus.
- Single-window event dispatch: the bridge selects one app window, prioritizes a connected/read session, and accepts only the first matching result for each event. Events time out after 45 seconds.
- Installable browser app (PWA) with an offline interface cache.

See the [feature comparison](docs/feature-parity.md) for implementation coverage, simulation tests, hardware evidence, and manufacturer-dependent features. Linked technical documents may be in Vietnamese.

## Rapid Trigger and presets

Actuation raw value 0 is preserved. The interface displays the manufacturer's 1.2 mm fallback for it, but its physical meaning has not been measured. Manual actuation input starts at 0.01 mm. Positive raw distances use units of 0.01 mm.

Whole-travel RT uses bit 0. According to the manufacturer's source, enabling it keeps RT active throughout travel; otherwise RT becomes active after actuation. This is source-derived behavior, not a separate physical measurement. Bottom Optimization and Rampage Mode remain readable and preserved but have no qualified editor for all supported variants.

Global top/bottom dead zones are settings bytes 8/9, with a range of 0.00–0.50 mm in 0.01 mm steps. They are independent of the current key selection. Zero and unknown stored values remain unchanged until the corresponding field is edited; no separate firmware enable flag is inferred.

Per-key switch selection is available for wired A80RT/A80RT U under source-derived capability gates and hidden for the dongle. Unknown switch IDs are preserved. Distance edits are rejected if switch travel is unknown. Changing a switch does not calibrate it; use the manufacturer's calibration tool.

Vendor-derived presets preserve switch IDs and the bottom/rtMode bits. Only Office resets both global dead zones to zero. Preset values and source notes are in [presets.js](dist/config/presets.js).

Saved profiles store Rapid Trigger for every key (actuation, RT press/release, whole-travel) and both global dead zones; switch IDs and the bottom/rtMode bits are left untouched. They are kept in this window's local storage, apply through the same draft, preflight and readback as any other edit, and are therefore writable over the receiver as well as the cable.

Community presets are starting points, not manufacturer data:

- **LoL:** default 1.5 mm; Q/W/E/R/D/F at 1.0 mm; 1–6/B/Tab at 1.4 mm; Space at 1.8 mm; RT off.
- **Apex:** W/A/S/D at 0.4 mm with 0.15 mm whole-travel RT; Space/Shift at 0.8 mm; left Ctrl/C at 0.6 mm with 0.2 mm RT; Q/Z/E/R/G/Tab at 1.2 mm; remaining keys at 1.5 mm.

## Profiles and recovery

Profiles are stored in IndexedDB and separated by model identity, connection type, VID/PID, and product name. Saving a draft creates a new profile. Profiles can be renamed, duplicated, deleted, previewed, and exported as JSON v2.

Import, selected-profile preview, and recovery always open a preview first. Confirm before moving changes into the draft. Supported fields are transferred in one atomic transaction; unsupported fields are listed as skipped. Reserved bits, color markers, device information, and locked Fn F1–F12 fields retain their current draft values. Changed binding records own all four bytes according to the manufacturer's encoding. Unchanged records remain intact.

Macro, DKS, RS, and SOCD references are validated. A different model, missing block, invalid byte, or malformed macro pointer rejects the transfer without changing the draft. Unsupported bottom/rtMode fields and dongle switch fields keep their current values.

Opening a profile without an active session creates an offline baseline that preserves its stored bytes, including unknown values. It grants no device-write permission. Connecting discards the offline session and requires a fresh nine-block read. Moving a profile into a live session validates semantic edits and preserves current opaque/locked fields. For example, a stored brightness value of 255 can be preserved offline but cannot be applied as a brightness edit; editable brightness is 1–5.

Stored raw-zero actuation can be restored from a profile after a positive edit. Only the corresponding actuation bytes are changed, with normal validation and readback.

Valid draft changes are saved for recovery after roughly 350 ms. Wait for the recovery confirmation before reloading. Recovery opens offline; connect/read again before transferring it into a device session. Unsaved macro input is not included. Storage failures do not erase the open draft or previous saved recovery.

Macro input survives Revert and profile replacement of its source macro. Recording stops, and the macro must be saved again or reselected before assignment. DKS selectors support an unused usage 0; new patterns default to A (usage 4). MT/TGL do not offer usage 0.

Legacy JSON v1 is view-only, even when it contains all nine blocks. Source/firmware labels in JSON cannot grant write authority. Export stays local. There is no manufacturer cloud sync, account backend, or hardware profile-bank switching.

## Hardware evidence

Measurements below apply only to the stated device and procedure:

- **2026-10-22:** native USB tooling read nine blocks (4,688 bytes) from A80RT U 0C45:80A1, FF68/61, report 0/64, firmware bytes [55,1] = 1.37. An authorized W color edit was read back and restored; all nine final blocks matched the original. Twenty-two color-write/control ACKs were measured. Test fixtures contain sanitized headers and synthetic padding, not private USB captures.
- **2026-10-23:** the deployed browser app read nine blocks, changed W's stored RGB from #000000 to #1b80ff, verified Apply, then restored #000000 with verified Apply. Lighting mode stayed at 11. This establishes that browser workflow for stored W color only.
- **2026-10-24:** browser Apply/readback verified W RT press threshold 0→0.01→0 mm, global top dead zone 0.30→0.31→0.30 mm, and base W mapping [0,0,0,0]→[2,0,26,0]→[0,0,0,0], including restoration.
- **2026-10-25:** native USB tooling using production codec commit `9697747` passed ten write/readback/restoration cases: unassigned macro, assigned macro, TGL, MT, RS, SOCD, DKS, polling, brightness, and actuation. The run used 6,036 frames; all nine blocks matched the original after each case. Assignments used Print slot 99 and Insert slot 103; DKS used empty pattern 1 with [16,30,30,16]. Polling codes were 6→3→6, brightness 5→4→5, and Print actuation raw 0→120→0. See the [sanitized fixture](tests/fixtures/a80rt-wired-feature-qualification.json).

- **2026-11-05:** the full Apex preset (98 changed RT bytes) applied over the USB cable with a matching readback. A read through the receiver and a read over the cable then matched byte for byte in every block except Fn (receiver: all zeros; cable: 169 non-zero bytes) and the battery/link bytes of device info. Profile hotkeys over 2.4 GHz switched profiles and showed the tray result.

Those ten native USB cases have **not** all been exercised through browser Apply. Key output, timing, visible lighting, power-cycle persistence, full-profile Apply, maintenance operations, receivers, and other model/firmware combinations remain unverified.

Fn W/U changes failed in app versions 0.3.0/0.3.1 and in a native USB attempt without control 0. The manufacturer UI changed Fn+U visually, but a fresh USB read still showed Print and the user's Fn+U press still produced PrintScreen. The original state was restored and all nine blocks matched. Fn writes have therefore been blocked since 0.3.2 for this qualified device/firmware. The cause is not established; do not generalize to other models. See [binding evidence](docs/binding-source-evidence.md).

## Build and test

The Windows executable embeds the interface assets and is built with the Windows .NET Framework C# compiler. Node.js is required for the build script:

```text
npm run build
npm test
```

The 1.1.3 build passes **371 automated tests**, including executable and Python bridge tests. To build without overwriting an executable that is already running, set `A80RT_BUILD_OUTPUT`. Set `A80RT_TEST_EXE` to test that specific output.

For source-based serving, Python's standard library is sufficient:

```text
npm start
```

Alternatively, run `start.cmd`. It prefers the executable when available and otherwise uses Python. Open `http://localhost:8787/` in Edge/Chrome, not a file URL.

To install the PWA, open [the web version](https://buinam1920.github.io/a80rt-community-configurator/) (or `http://localhost:8787/` when serving from source) and use the browser's install-app option. Its profiles share storage with the same browser/origin. The service worker uses network-first loading and a versioned offline cache of static interface files. It does not cache the hotkey bridge or manage WebHID/profile data.

GitHub Pages deployment is defined in [pages.yml](.github/workflows/pages.yml): set **Settings → Pages → Build and deployment → Source** to **GitHub Actions** (and restrict the `github-pages` environment to `main` if manual runs should deploy only from `main`). Each run first runs `npm test`, then stages `dist/` with `scripts/stage-pages.mjs` using the commit SHA so installed PWAs refresh their offline cache on every deploy. Staging refuses an output folder that is, contains or sits inside `dist/`, builds into a temporary folder and replaces the output only after validation (exact import-map/service-worker module sets, stamped tokens, Content-Security-Policy hashes for the inline import map and theme script).

All 18 JavaScript modules, the entry script, and CSS use the same release token through an import map. Update package version, import map, entry/CSS tokens, snapshot metadata, and service worker VERSION together. Release-graph tests check module coverage and cycles.

## Protocol and limits

Protocol observations came from the [manufacturer's browser tool](https://leobog.driveall.cn/), bundle `static/js/app.3086f769.js`, observed on 2026-10-22. This is a separate implementation based on those observations. [Protocol facts](dist/device/protocol-facts.json) distinguish source evidence from measurements.

- VID 0C45; PID 80A1 for wired A80RT U, 80A2 for A80RT, FEFC for A80RT U Dongle. Product identity must also match; shared PIDs alone are insufficient.
- Read blocks: device 0x10/32, settings 0x11/32, keymap 0x12/512, lighting 0x13/16, colors 0x14/512, macro 0x15/1024, Fn 0x16/512, RT 0x17/1024, DKS 0x18/1024. Physical macro capacity has not been measured; 1,024 bytes is the source-derived read region.
- Request header: AA/command/count/offsetLE/00/final/00, payload at byte 8. Reads may retry once; writes and controls never retry. Unrelated command/offset replies are ignored. Matching write replies with invalid count, flags, or length fail closed. ACK payload echo is not assumed.
- Apply re-reads every block it is about to write, plus the blocks that hold references into them (key and Fn layers for macros and DKS; macros, DKS and switch ids for key layers; key layers and DKS for switch changes), and aborts before the first write frame if any differs from the snapshot. The draft is kept; nothing is sent. Fn is only ever read. After writing, the read-back must match the whole written block (decoded macros/DKS patterns), not only the edited fields; a difference is reported as an external write during Apply. Recovery re-applies only the edited fields onto a fresh read (field-level three-way merge).
- Only one transaction owns a transport at a time. Genuine device snapshots carry provenance that JSON cannot recreate. Session/write epochs prevent stale snapshots after writes or reconnects. Firmware attestation requires a complete current-session device response.
- Mapped configuration commands 0x21–0x28, except Fn 0x26, use strict header validation and changed-field readback on the qualified wired interface. Arbitrary opcodes and compact maintenance commands remain blocked.
- Codecs preserve unknown bytes and reject invalid fields/references. Physical slots are non-contiguous: W 34, Backspace 92, PgDn 108.
- Post-write control 0 follows the observed manufacturer sequence; it is not proof of permanent storage.

Manufacturer cloud libraries, music sync, calibration, reset, and firmware updates remain external. Use the [manufacturer's tool](https://leobog.driveall.cn/) for the correct model. Opening that link does not mean this app performed those operations.

## Earlier versions

- **0.3.7:** per-key actuation/RT display, vendor-derived presets, and an actuation drag control.
- **0.3.6:** installable PWA and offline interface caching.
- **0.3.5:** draft context, macro ownership, DKS/profile validation, and import-race fixes. See the [historical correctness notes](docs/0.3.5-correctness.md).

These older version numbers describe project history. The current release is **1.1.3** ([release notes](docs/release-1.1.3.md), [changelog](CHANGELOG.md)); see also the notes for [1.1.2](docs/release-1.1.2.md), [1.1.1](docs/release-1.1.1.md), [1.1.0](docs/release-1.1.0.md), [1.0.0](docs/release-1.0.0.md), [0.4.0-beta.14](docs/release-0.4.0-beta.14.md), [0.4.0-beta.13](docs/release-0.4.0-beta.13.md), [0.4.0-beta.12](docs/release-0.4.0-beta.12.md), [0.4.0-beta.11](docs/release-0.4.0-beta.11.md), [0.4.0-beta.10](docs/release-0.4.0-beta.10.md), [0.4.0-beta.9](docs/release-0.4.0-beta.9.md), [0.4.0-beta.8](docs/release-0.4.0-beta.8.md), [0.4.0-beta.7](docs/release-0.4.0-beta.7.md), [0.4.0-beta.6](docs/release-0.4.0-beta.6.md), [0.4.0-beta.5](docs/release-0.4.0-beta.5.md), [0.4.0-beta.4](docs/release-0.4.0-beta.4.md) and [0.4.0-beta.3](docs/release-0.4.0-beta.3.md).

## Troubleshooting

- **The app cannot find or read the keyboard.** Close the manufacturer's configuration page (two programs cannot share the keyboard), plug the USB data cable directly into the PC rather than a hub, and press a key to wake the keyboard in 2.4 GHz mode.
- **"Cannot write yet".** All nine configuration groups must be read in the current connection first. Over the receiver only Rapid Trigger and general settings can be written; connect the cable for the other groups.
- **The Fn layer looks empty.** The receiver does not pass the Fn layer through. Connect the cable to see and edit it.
- **"Partially sent, unconfirmed".** Press Read configuration to check what the keyboard now holds. Export the draft first if you want to keep it.
- **"A stuck HID write could not be cancelled".** Disconnect and connect again; nothing more is sent on the old connection.
- **Profiles are missing.** Profiles live in the storage of the app window (or of the browser you used). Clearing site data removes them; export profiles as JSON for backups.
- **"Port 8787 is used by another program".** Close that program, or start the app with `--port <other number>`.

## Reporting bugs

Open an issue at <https://github.com/buinam1920/a80rt-community-configurator/issues> with the app version, the connection (USB cable or 2.4 GHz dongle), the keyboard firmware, what you did and what you expected. **Export reading** (Data & diagnostics) saves a JSON file with the configuration and the packet log, which helps diagnose read and write problems. Do not attach private USB captures.

## License

MIT; see [LICENSE](LICENSE). The executable bundles the Microsoft Edge WebView2 SDK; see [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt). LEOBOG and A80RT are trademarks of their owner; this project is unofficial.
