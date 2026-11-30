# HeadRush Prime Controller

An offline-first Android landscape controller for setlists, song roots, pitch targets, and effect slots. The tablet controls the Prime; the Prime remains the guitar audio processor.

## Build

From the repository root:

```text
make android-test
make android-build
```

The debug APK is copied to `artifacts/headrush-prime-controller-debug.apk` (ignored by Git). The build script reuses the Android SDK and Gradle distribution already installed for `music_analyzer_obs_plugin`; it does not fetch that project's large audio or model assets. `android/local.properties` is generated locally and ignored.

## Tablet and pedal

- The app opens in visibly labeled demo mode. Setlists, songs, ordered roots, selection, playing root, MIDI channel, and Prime host are stored locally. Editing or selecting setlists and songs sends no MIDI.
- Open **Device settings → Find MIDI**, select a detected device, choose a channel, and connect. It supports Android MIDI devices exposed over USB. USB host/OTG with a class-compliant DIN interface is also supported when Android exposes that interface as MIDI. Connecting does not send a performance command.
- **Open Web Editor** opens the official HeadRush Remote page in the browser. Put the tablet and Prime on the same Wi-Fi, enable Remote on the Prime, then use `headrushprime.local` or its private Wi-Fi address. **Check** only reports whether that local host responds; it does not authenticate or identify a Prime.
- Device settings also offers an explicit **Connect read-only API** action. It uses the Prime's local Remote API to identify the model/firmware and read the active rig, scene feedback, and effect-chain state; every request is GET-only, requires a stable rig ID, and is restricted to a `.local` name or private IP. A PIN/authorization error is surfaced for on-pedal approval; the app does not perform pairing. This API is undocumented and reverse-engineered. The public implementation notes say they tested it on Flex Prime firmware 5.2, not the full-size Prime, so the full-size compatibility remains unverified until tested on the actual pedal ([API notes](https://github.com/Haervwe/headrush-mcp/blob/main/docs/api.md), [official Remote Editor setup](https://support.headrushfx.com/en/support/solutions/articles/69000844140-is-revalver-5-a-software-editor-for-the-headrush-prime-hardware-)).
- Live pitch recall requires both connected MIDI output and this read-only scene feedback. Without both, it reports **Needs calibration** and sends no scene command. Live effect sync reads the chain; it never toggles to infer state. Scene overwrite and restore remain locked because full-size Prime write/readback is not validated. The overwrite sheet gives the six-pair manual setup table and opens the official Web Editor. Do not treat the demo simulator as hardware verification.

## Pitch and effects

Target pads are chromatic D through C♯ and recompute their offsets from the editable playing root. The mapping chooses +6 for the tritone. The tested recall coordinator serializes requests, resets through neutral G, checks rig identity and scene feedback, bounds activations, and distinguishes confirmed, sent, disconnected, and needs-calibration results.

Effect slot numbers map to CC 75–88. The screen keeps unread, confirmed empty, last-known, and confirmed states visibly distinct. A live toggle is allowed only for a populated slot with confirmed state, then invalidates that state until sync.

`SceneOverwriteService` requires a durable backup that can be reopened before any scene write, rechecks the preview and rig identity, writes only switches 1–6, verifies both states, and retains the backup on partial failure. Restore is limited to the matching rig and preserves current switches 7–8. The service is covered by simulator tests; it is not connected to a Prime write adapter.

## Verification limits

The unit suite exercises local CRUD/mapping, the D♯ reset-and-scene sequence, simulated scene feedback, fourteen slot positions with confirmed empty/unread gaps, reconnect/disconnect conditions, both reset-state fixtures, and overwrite/restore safety. These are simulator results: no full-size Prime or Android tablet is connected for hardware testing. Full-size Prime effect sync, pitch recall, and scene write/readback still need on-device verification.
