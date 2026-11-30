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
- Device settings also offers **Connect Prime API**. It identifies the model/firmware and reads the active rig, scene feedback, scene assignments, and effect-chain state. Scene edits use the same local API only after the app has saved and reopened a tablet backup, shown a before/after preview, and the player confirms **Apply and save**. Restore has a separate preview and confirmation. A PIN/authorization error is surfaced for on-pedal approval; the app does not perform pairing. The API is undocumented and reverse-engineered. The public implementation notes report Flex Prime firmware 5.2 testing, not full-size Prime testing, so the full-size read/write behavior is unverified until tested on the actual pedal ([API notes](https://github.com/Haervwe/headrush-mcp/blob/main/docs/api.md), [official Remote Editor setup](https://support.headrushfx.com/en/support/solutions/articles/69000844140-is-revalver-5-a-software-editor-for-the-headrush-prime-hardware-)).
- Prime's `saveRig` commits the whole active rig. Save or discard unrelated pending editor changes before applying a scene update; the tablet backup contains scene assignments, not the entire rig's parameter state.
- Live pitch recall requires connected MIDI output and usable scene feedback. Without both, it reports **Needs calibration** and sends no scene command. Live effect sync reads the chain; it never toggles to infer state. Scene overwrite requires the user to select the existing pitch block slot and enter its twelve installed preset names for offsets −5 through +6. The app writes only switches 1–6, keeps the other effect slots at No Change, and leaves switches 7–8 alone. Existing MIDI-Out preset names are backed up as scene references and are not edited; the named MIDI-Out preset contents remain on the pedal. If live reads or writes fail, use the official Web Editor to enter the six-pair setup manually. Do not treat the simulator as hardware verification.

## Pitch and effects

Target pads are chromatic D through C♯ and recompute their offsets from the editable playing root. The mapping chooses +6 for the tritone. The tested recall coordinator serializes requests, resets through neutral G, checks rig identity and scene feedback, bounds activations, and distinguishes confirmed, sent, disconnected, and needs-calibration results.

Effect slot numbers map to CC 75–88. The screen keeps unread, confirmed empty, last-known, and confirmed states visibly distinct. A live toggle is allowed only for a populated slot with confirmed state, then invalidates that state until sync.

`SceneOverwriteService` requires a durable backup that can be reopened before any scene write, rechecks the preview and rig identity, writes only switches 1–6, verifies both states, and retains the backup on partial failure. Restore is limited to the matching rig and firmware, has its own preview, and preserves current switches 7–8. The local backup includes the eight switch configurations, both states, all fourteen slot references and modes, labels, and scene MIDI-Out preset names. The actual named MIDI-Out preset contents are left unchanged on the pedal.

## Verification limits

The unit suite exercises local CRUD/mapping, the D♯ reset-and-scene sequence, simulated scene feedback, fourteen slot positions with confirmed empty/unread gaps, reconnect/disconnect conditions, both reset-state fixtures, and overwrite/restore safety. It also tests the API adapter against simulated property and method responses, including saving both scene states. These are simulator results: no full-size Prime or Android tablet is connected for hardware testing. Full-size Prime effect sync, pitch recall, API writes, save/readback, and restore still need on-device verification. The controller source, backup flow, and reproducible debug APK build are available in this repository.
