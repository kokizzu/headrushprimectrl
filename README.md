# HeadRush Prime Controller

An offline-first Android landscape controller and PC browser companion for setlists, song roots, pitch targets, and effect slots. The tablet or PC controls the Prime; the Prime remains the guitar audio processor.

## Build

From the repository root:

```text
make android-test
make android-build
make android-install
make web-test
make web-open
make web-restart-plan
make web-restart
```

The debug APK is copied to `artifacts/headrush-prime-controller-debug.apk` (ignored by Git). The build script reuses the Android SDK and Gradle distribution already installed for `music_analyzer_obs_plugin`; it does not fetch that project's large audio or model assets. `android/local.properties` is generated locally and ignored.

`make android-install` requires one authorized Android device and checks that ADB identifies it as an itel before installing and launching the APK. The PC browser app opens at `http://127.0.0.1:8765/`; `make web-serve` runs its server in the foreground. The server binds to loopback and proxies the Prime's local API, so the PC and Prime must share Wi-Fi. `make web-check-prime` performs a read-only model, rig, effect-slot, and scene-read check.

If Firefox is still talking to an older local bridge, run `make web-restart-plan`, review the reported listener, then run `make web-restart` to restart this repository's verified bridge and reopen the browser page.

The browser keeps setlists and songs in that browser's local storage. Scene backups and reviewed operation progress are stored in `~/.local/share/headrushprimectrl/web-controller.sqlite`; unique snapshot payloads are compressed and deduplicated. Live MIDI output uses Web MIDI when the selected browser supports it. If Web MIDI is unavailable, setlists, Prime reads, and the reviewed scene-maintenance flow remain available, while live pitch recall and effect toggles require the Android app or a MIDI-capable browser.

## Tablet and pedal

- The app opens in visibly labeled demo mode. Setlists, songs, ordered roots, selection, playing root, MIDI channel, and Prime host are stored locally. Editing or selecting setlists and songs sends no MIDI.
- Open **Device settings → Find MIDI**, select a detected device, choose a channel, and connect. It supports Android MIDI devices exposed over USB. USB host/OTG with a class-compliant DIN interface is also supported when Android exposes that interface as MIDI. Connecting does not send a performance command.
- **Open Web Editor** opens the official HeadRush Remote page in the browser. Put the tablet and Prime on the same Wi-Fi, enable Remote on the Prime, then use `headrushprime.local` or its private Wi-Fi address. **Check** only reports whether that local host responds; it does not authenticate or identify a Prime.
- Device settings also offers **Connect Prime API**. It identifies the full-size Prime (including the firmware-suffixed `HeadRush Prime_5520` device name), reads the active rig, scene feedback, scene assignments, and effect-chain state. Scene edits use the local API only after a durable backup has been reopened, a before/after preview is shown, and the player confirms **Apply and save**. Restore has a separate preview and confirmation. A PIN/authorization error is surfaced for on-pedal approval; the app does not perform pairing. The API is undocumented and reverse-engineered. The public implementation notes report Flex Prime firmware 5.2 testing; this repository has now also completed full-size Prime read-only checks on 5.2.0.2a405ee ([API notes](https://github.com/Haervwe/headrush-mcp/blob/main/docs/api.md), [official Remote Editor setup](https://support.headrushfx.com/en/support/solutions/articles/69000844140-is-revalver-5-a-software-editor-for-the-headrush-prime-hardware-)).
- Prime's `saveRig` commits the whole active rig. Save or discard unrelated pending editor changes before applying a scene update; the tablet backup contains scene assignments, not the entire rig's parameter state.
- Live pitch recall requires connected MIDI output and usable scene feedback. Without both, it reports **Needs calibration** and sends no scene command. Live effect sync reads the chain; it never toggles to infer state. Scene overwrite detects the rig's separate **Drop Tune** and **Up Tune** slots. It generates the `+ Down N` / `+ Up N` presets from each semitone offset and labels each switch with its A/B note pair (for playing root G: `D/D#` through `C/C#`). The active tuner is ON, the other tuner is OFF, and unrelated effect slots remain No Change. It writes only switches 1–6 and leaves switches 7–8 alone. Existing MIDI-Out preset names are backed up as scene references and are not edited; the named MIDI-Out preset contents remain on the pedal. If live reads or writes fail, use the official Web Editor to enter the six-pair setup manually. Do not treat the simulator as hardware verification.

## Pitch and effects

Target pads are chromatic D through C♯ and recompute their offsets from the editable playing root. The mapping chooses +6 for the tritone. The tested recall coordinator serializes requests, resets through neutral G, checks rig identity and scene feedback, bounds activations, and distinguishes confirmed, sent, disconnected, and needs-calibration results.

Effect slot numbers map to CC 75–88. The screen keeps unread, confirmed empty, last-known, and confirmed states visibly distinct. A live toggle is allowed only for a populated slot with confirmed state, then invalidates that state until sync.

`SceneOverwriteService` requires a durable backup that can be reopened before any scene write, rechecks the preview and rig identity, writes only switches 1–6, verifies both states, and retains the backup on partial failure. Restore is limited to the matching rig and firmware, has its own preview, and preserves current switches 7–8. The local backup includes the eight switch configurations, both states, all fourteen slot references and modes, labels, and scene MIDI-Out preset names. The actual named MIDI-Out preset contents are left unchanged on the pedal.

## Verification limits

The Android unit suite exercises local CRUD/mapping, the D♯ reset-and-scene sequence, simulated scene feedback, fourteen slot positions with confirmed empty/unread gaps, reconnect/disconnect conditions, and overwrite/restore safety. The browser checks cover note mapping, model validation, overwrite preservation rules, compressed backup round-trips, server startup, and static/API health. On the connected full-size Prime, firmware `5.2.0.2a405ee`, the PC check identified the device, read the active rig and eight scene switches, and confirmed 14 of 14 effect states on the latest read; an earlier sync left the Volume state unreadable. A user-confirmed overwrite attempt applied switch 1's `D/D#` pair, then stopped because the generated scene label was not mirrored into its A/B readback labels. That comparison is fixed in the current source; the retained backup remains available, and no other switches were attempted. Save, restore, and live MIDI recall still need hardware verification. The debug APK installed and launched on the connected itel; app-side connection and MIDI interaction still need to be exercised on its screen. The controller source, browser build, backup flow, and reproducible APK build are available in this repository.
