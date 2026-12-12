# A80RT Configurator 1.1.3

1.1.3 builds on [1.1.2](release-1.1.2.md) and fixes the findings of an independent review of the web-version commit. The protocol rules, the write gate (including the Fn block, `0x26`) and the measured commands are unchanged. The full history is in the [changelog](../CHANGELOG.md).

## Writing from several places

- **Overwrite guard.** Apply now re-reads every block it is about to write, using the same read commands as a normal read, and compares it with the snapshot the draft was built on. If anything changed since (the tray `.exe`, another tab or the vendor driver wrote to the keyboard), Apply stops **before the first write frame**, keeps the draft and says which groups changed. The groups the draft changes are re-read, plus the groups that hold references into them, so a change elsewhere cannot leave a broken reference behind (for example deleting a macro that another app just bound to a key):
  - writing macros or DKS also re-reads the key and Fn layers (DKS also the switch ids of the Rapid Trigger block, which bound DKS thresholds);
  - writing key or Fn bindings also re-reads the other layer, macros and DKS (and switch ids when a DKS binding is present);
  - changing a switch type also re-reads the key layers and DKS.
  The Fn layer is only ever read; its write (`0x26`) stays blocked.
- **Recovering from a blocked Apply.** Close whatever else is writing, then press **Read configuration**. The app reads the keyboard again and re-applies **only the fields you edited** onto the new read; everything you did not touch keeps the value the other program wrote. A field changed both by you and elsewhere keeps the keyboard's value and is named in the message (e.g. "Rapid Trigger · W"); so do macro lists or DKS patterns whose key references changed elsewhere, together with the bindings that point at them and the key repairs of a skipped macro deletion. A key you assigned to a macro or DKS pattern whose content was changed elsewhere keeps the keyboard's binding. If one of your edits no longer fits the new read (for example a travel that exceeds a switch swapped elsewhere), only that edit is dropped and named; the others are re-applied. If the read itself fails, your edits are kept for the next **Read configuration**. Check the draft, then Apply again. (Saving the draft as a profile and loading it after the read is **not** a recovery path: a profile is a whole configuration and would put back the old values of keys changed elsewhere.)
- **Read-back covers the whole block.** After writing, each written block must read back exactly as written (macros and DKS compared as decoded macros and patterns), not only in the edited fields. A difference means another program wrote during the Apply; the result is reported as unconfirmed and a full read is required before editing again.
- **Limits.** The check narrows the window but cannot close it: the keyboard has no lock, and the web version cannot see or lock the tray `.exe`, other tabs or the vendor driver. A write from elsewhere that lands between the re-read and this Apply's write frames is overwritten without being detected. Close other writers first, on every operating system.
- **Web version notice.** On the hosted web version the page asks, on Windows, macOS and Linux alike, to close other A80RT tabs or windows and the vendor driver (and on Windows the tray `.exe`) before applying, and says that the pre-write check cannot prevent a write that lands while Apply is sending. Writing stays enabled.

## Sleep and wake

- While the keyboard sleeps and the app retries in the background, a **Stop reconnecting** button stays visible. Stop takes effect immediately, even if a retry is already opening the receiver. Connecting manually afterwards turns automatic reconnection back on.
- A keyboard that stops answering without the receiver's link-loss message is now also shown as asleep, with the last battery value marked "last known".
- If the full read after waking fails part way (a dropped packet, the keyboard falling asleep again), the next answered battery poll retries it, up to 3 times per wake. Before, the app could stay on battery-only polling until it was reconnected.
- A read you stop yourself is not restarted, also not after the receiver is reopened automatically following a link loss. Pressing **Connect** or **Read configuration** lifts the stop.
- A keyboard that wakes after being silent is read again even when an earlier read exists, as long as that read has no draft changes (the configuration may have changed while it slept). A draft with changes is never replaced.
- After a link loss the old receiver handle is fully closed before it is released and before a new connection may open it. Before, a manual **Connect** during a slow close could open a session that the old close then shut. **Stop reconnecting** stays usable during the close.
- Retry timing is described as approximate: browsers slow timers in hidden windows.

## Battery

- The last known battery is saved per physical receiver with its time, only where the host can tell receivers apart: the Windows app gives each one an opaque id (a hash of its device path). Two receivers of the same model never share a value. In the browser (WebHID has no per-device id) nothing is saved; the value is kept in memory only for the receiver that is open, and a different receiver opened later starts without one. Values saved by earlier versions are ignored.
- Connecting over the USB cable clears the receiver's battery from the page, the title and the tray.
- A battery byte outside 0–100 keeps the previous value as "last known" instead of clearing it.
- Tray (exe): only the app window that reported the battery can clear it or mark it stale; a fresh reading from another window takes over only if it was read later than the current one. A second window without a keyboard can no longer wipe the tray value. Each report carries a per-window sequence number and the time the keyboard was actually read: a report that arrives after a newer one from the same window is dropped (an old receiver reading can no longer reclaim the tray after switching to the cable), and heartbeats or focus that restate an older reading keep its time and stale flag. The tray reads one consistent report at a time, and a low-battery balloon appears at most once per reading, only for fresh readings (re-armed above 25%).

## Windows app

- Start with Windows keeps a custom `--port` in the startup entry.
- Accent changes free the replaced window and tray icons, and the battery tray icon is released on exit.
- The Appearance preview video follows **Pause animation** and the system's reduced-motion setting, and stops when the dialog closes. A GIF/WebP still frame that finishes drawing after you unpause is discarded instead of freezing the background or the preview.

## Web version (GitHub Pages)

- The deploy workflow runs `npm test` before staging.
- The page sets a Content-Security-Policy: scripts only from the app itself plus the inline import map and theme script by hash; images and video also from `data:`/`blob:` (logo, theme background).
- `scripts/stage-pages.mjs` refuses an output folder that is, contains or sits inside the source (decided by path segments, so `dist/..release` counts as inside `dist`), refuses an output that is a symbolic link or junction, stages into a temporary folder and, only after validation, swaps it in (old output moved aside, new one moved in, old one deleted; restored if the move fails), and compares the exact module sets of the import map and the service worker.

## Tests

371 automated tests, including the overwrite guard (no write frame on a conflict), dependent-block re-reads (macro delete against a key bound elsewhere, DKS switch ids), whole-block read-back, field-level recovery after a conflict (another key's external change kept, same-field conflict reported) in the session and in the app, recovery that never binds a key to a macro or DKS pattern changed elsewhere, skips a macro deletion's key repairs together with it, keeps a re-edited new macro and the other edits when one edit no longer fits, keeps the pending edits through a failed read, an unexpected re-apply error and an automatic reopen of the same receiver after a link loss (connecting another device drops them at once, even before a read, so returning to the first device does not revive them), scopes DKS conflicts per pattern (one owner per pattern, also when a key's pattern move fails in the fallback so another key cannot take the pattern it still holds, while a mutual two-key pattern swap re-applies together; another pattern bound elsewhere does not block yours), re-applies both keys of a cleared RS/SOCD pair together when another edit fails, and conflicts only the macro edit when the macro block no longer decodes, Stop holding the keyboard lock until a slow close finishes, the tray keeping a window's report order across an event-stream reconnect, a late still frame of a replaced GIF, Stop during a retry, a stopped read surviving a reconnect, the wake re-read, Connect during a slow close, bounded read retries, battery scoping across two receivers of one model, ordered tray battery reports in the exe, the GIF still-frame race, CSP coverage and staging path safety (path segments, links, swap rollback).
