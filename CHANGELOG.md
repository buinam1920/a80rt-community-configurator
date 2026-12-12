# Changelog

Detailed notes for each release are in [docs/](docs/).

## 1.1.3 — 2026-12-12

Safer writing from several places: Apply re-reads the blocks it is about to write (and the blocks that reference them) and stops before sending anything if another tab, the tray exe or the vendor driver changed them; **Read configuration** then re-applies only your edited fields and keeps the other changes; the read-back checks the whole written block; the web version tells users on every OS to close other writers and states the limit of the check. A visible **Stop reconnecting** button while the keyboard sleeps; a failed read after waking is retried (up to 3 times) instead of leaving the app on battery only. Battery is remembered per physical receiver (exe) and never shared between two receivers of the same model, cleared on the USB cable, and kept as "last known" on an invalid reading; the tray battery belongs to the window that reported it and ignores late or restated older reports. A Stop on a read survives automatic reconnects; waking re-reads an unedited configuration; Connect waits for the old receiver handle to close. A paused GIF background no longer sticks on its still frame. Pages: tests before deploy, Content-Security-Policy, safer staging. [Notes](docs/release-1.1.3.md)

## 1.1.2 — 2026-11-22

Start with Windows: an opt-in toggle (sidebar checkbox in the exe, and the tray menu) starts the exe hidden in the tray at sign-in, with the keyboard connection, battery and profile hotkeys working. Receiver battery refreshes every 5 seconds and a failed read no longer keeps showing the old percentage. [Notes](docs/release-1.1.2.md)

## 1.1.1 — 2026-11-14

The logo follows the accent colour in the app, the browser tab, and in the exe also the window, taskbar button and tray. The exe icon now includes real 16–64 px sizes, so the arrow no longer disappears in the taskbar and tray. [Notes](docs/release-1.1.1.md)

## 1.1.0 — 2026-11-14

Interface refresh: the sidebar links to every section and highlights the one in view, one tab style everywhere, cleaner inputs. New Appearance panel: your own image, GIF or video background and any accent colour, saved locally and shareable as a theme file. New app logo. [Notes](docs/release-1.1.0.md)

## 1.0.0 — 2026-11-05

First stable release. Fixes from the final review: a stuck native write quarantines the connection, a failed connection keeps the draft, one app instance per Windows session, clear port-conflict and WebView2-failure handling, damaged saved profiles are skipped, recovery is saved before Apply, English-mode and accessibility fixes, MIT license and third-party notices. [Notes](docs/release-1.0.0.md)

## 0.4.0-beta.14

The receiver relays the keyboard's real configuration except the Fn block (byte comparison 2026-11-05). Auto-connect never wipes a draft; Restore draft after Revert; the profile library no longer loses profiles across windows, on full Undo or on import; bounded native write cancellation; profile-hotkey results as tray balloons. [Notes](docs/release-0.4.0-beta.14.md)

## 0.4.0-beta.13

Reads retry once after a timed-out HID send; a write that completed as the timeout fired counts as sent. [Notes](docs/release-0.4.0-beta.13.md)

## 0.4.0-beta.12

Shorter interface text and a conventional icon set; input attributes are translated. [Notes](docs/release-0.4.0-beta.12.md)

## 0.4.0-beta.11

Tabbed key-binding picker with search; corrected Fn/receiver explanation. [Notes](docs/release-0.4.0-beta.11.md)

## 0.4.0-beta.10

Empty Fn slots show the firmware default function. [Notes](docs/release-0.4.0-beta.10.md)

## 0.4.0-beta.9

Shareable Rapid Trigger profile files (`a80rt-rt-profile/v1`), import from file or pasted JSON, and copyable AI instructions. [Notes](docs/release-0.4.0-beta.9.md)

## 0.4.0-beta.8

Accessibility pass: `aria-invalid`/`aria-busy`, tabular numbers, z-index scale. [Notes](docs/release-0.4.0-beta.8.md)

## 0.4.0-beta.7

Fn-layer view with function names; fixed a crash on Disconnect. [Notes](docs/release-0.4.0-beta.7.md)

## 0.4.0-beta.6

Readability, larger click targets, sticky Apply bar, arrow-key navigation, delete confirmation with Undo. [Notes](docs/release-0.4.0-beta.6.md)

## 0.4.0-beta.5

Your own Rapid Trigger profiles with global shortcuts. [Notes](docs/release-0.4.0-beta.5.md)

## 0.4.0-beta.4

Recovery after a 2.4 GHz link loss. [Notes](docs/release-0.4.0-beta.4.md)

## 0.4.0-beta.3

Standalone WebView2 window with native HID, receiver writes for Rapid Trigger and settings, battery, auto-connect, English interface. [Notes](docs/release-0.4.0-beta.3.md)

## 0.3.x

Per-key actuation/RT display and vendor presets (0.3.7), installable PWA (0.3.6), draft and import correctness (0.3.5, [notes](docs/0.3.5-correctness.md)).
