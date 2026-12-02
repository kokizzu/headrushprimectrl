# HeadRush Prime Controller

An offline-first remote controller for the full-size HeadRush Prime, with a native Android landscape app and a PC browser companion. Manage local setlists and song-specific roots, recall pitch scenes, and control effects and footswitches; the Prime remains the guitar audio processor.

## Screenshots

These screenshots show the controller while the Prime is offline. Footswitch and effect states become available after the controller connects to the pedal.

### Android

![HeadRush Prime Controller on Android, showing setlists, pitch pads, footswitches, and effects](docs/images/android-controller.png)

### Web

![HeadRush Prime Controller in a desktop browser](docs/images/web-controller.png)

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

The browser keeps setlists and songs in that browser's local storage. Its song editor separates ordered roots with spaces and converts typed or pasted commas to spaces. Scene backups and reviewed operation progress are stored in `~/.local/share/headrushprimectrl/web-controller.sqlite`; identical snapshots are deduplicated and payloads are compressed. The browser controls the Prime through its local Remote API over Wi-Fi, so Web MIDI is not required for pitch recall, effect changes, or footswitch control.

## Tablet and pedal

- The app opens in visibly labeled demo mode and automatically attempts a Prime Remote connection. Android tries `headrushprime.local` first; if mDNS fails, set the Prime's current private address in Device settings. Setlists, songs, ordered roots, selection, playing root, MIDI channel, and Prime host are stored locally. Editing or selecting setlists and songs sends no performance command.
- Both clients provide song reorder controls. Song deletion is inside the song editor and asks for confirmation; on Android Device settings stays directly below the song list, which scrolls when it outgrows the available space.
- Open **Device settings → Find MIDI**, select a detected device, choose a channel, and connect. It supports Android MIDI devices exposed over USB. USB host/OTG with a class-compliant DIN interface is also supported when Android exposes that interface as MIDI. Connecting does not send a performance command.
- **Open Web Editor** opens the official HeadRush Remote page in the browser. Put the tablet and Prime on the same Wi-Fi, enable Remote on the Prime, then use `headrushprime.local` or its private Wi-Fi address. **Check** only reports whether that local host responds; it does not authenticate or identify a Prime.
- The app automatically connects to the local Prime API at startup and also offers **Connect Prime API** in Device settings. It identifies the full-size Prime (including the firmware-suffixed `HeadRush Prime_5520` device name), reads the active rig, scene feedback, scene assignments, and effect-chain state. Scene edits use the local API only after a durable backup has been reopened, a before/after preview is shown, and the player confirms **Apply and save**. Restore has a separate preview and confirmation, and its preview includes all eight switches with a delete option for the selected backup. After deletion, the app previews the next newest backup for that rig or reports that none remains. Backups used by applying or interrupted operations stay protected; deleting a partial-operation recovery backup is allowed after a clear warning and confirmation. A PIN/authorization error is surfaced for on-pedal approval; the app does not perform pairing. The API is undocumented and reverse-engineered. The public implementation notes report Flex Prime firmware 5.2 testing; this repository has also completed full-size Prime read-only checks on 5.2.0.2a405ee ([API notes](https://github.com/Haervwe/headrush-mcp/blob/main/docs/api.md), [official Remote Editor setup](https://support.headrushfx.com/en/support/solutions/articles/69000844140-is-revalver-5-a-software-editor-for-the-headrush-prime-hardware-)).
- Prime's `saveRig` commits the whole active rig. Save or discard unrelated pending editor changes before applying a scene update; the tablet backup contains scene assignments, not the entire rig's parameter state.
- Pitch scenes use the Prime's leftmost 2×3 switches in physical order 1/2/3/5/6/7. For each playing root, it generates the six adjacent note pairs from −5 through +6; for root G the first pair is D/D♯. The first root state is green and the second is lime. Switch 4 is assigned to the rig's Acoustic Sim and switch 8 to the first distortion effect by chain order. Both controls use explicit on/off changes and confirm the result through effect readback. The browser can activate pitch states and these effect switches through the local API without MIDI. The Android app uses the same direct effect control; its separate performance recall can use USB MIDI. Scene overwrite and restore review all eight switches, compare only actual differences, verify writes, and retain a resumable backup after partial failure. Existing MIDI-Out preset references are preserved.

## Pitch and effects

Target pads are chromatic D through C♯ and recompute their offsets from the editable playing root. The selected target key and the playing root use separate highlights in the pad grid; the playing-root selector is highlighted as well. The selected song card has a bright mint border in both the browser and tablet clients. The mapping chooses +6 for the tritone. The tested recall coordinator serializes requests, resets through neutral G, checks rig identity and scene feedback, bounds activations, and distinguishes confirmed, sent, disconnected, and needs-calibration results.

The effect screen keeps unread, confirmed empty, last-known, and confirmed states visibly distinct. A live state change is allowed only for a populated slot with confirmed state. It requests an explicit on/off state through the Prime API and updates the screen only after readback confirms it. The browser latch buttons name the action they will take: green **Turn on** or coral **Turn off**. A stale label can never invert the requested target; if the Prime already reached that state from a physical stomp, its readback confirms the no-op and refreshes the next action. Remote reads wait up to ten seconds and retry once after a transient network timeout; scene and effect writes are never automatically replayed.

Android uses lifted blue-gray surfaces and brighter secondary text for contrast. Pitch pads place the note at the upper left, with offset at the lower left and switch side at the lower right. Effect tiles use larger, vertically centered slot/name/state text, aligned from the left.

`SceneOverwriteService` requires a durable backup that can be reopened before any scene write, rechecks the preview and rig identity, and verifies all changed switches, including the remembered A/B side. Pitch overwrites normalize the six pitch pairs to side A so their dimmed indicators start consistently; restore returns the remembered sides from the backup. Identical snapshots reuse a prior backup. Restore is limited to the matching rig and firmware and has its own preview. The local backup includes the eight switch configurations, both states, all fourteen slot references and modes, labels, and scene MIDI-Out preset names. The actual named MIDI-Out preset contents are left unchanged on the pedal.

Unapplied restore previews remain reusable for deduplication, but are not shown in the recovery attention list or backup operation count. Only operations that started applying, stopped partially, or were interrupted need attention. Long readback mismatches are summarized inline while the full error remains available from the row's title and saved operation.

## Verification limits

The Android unit suite passes, and `make web-test` passes. On the connected full-size `HeadRush Prime_5520` running firmware `5.2.0.2a405ee`, the browser/API workflow read all 14 effect slots, confirmed D♯ recall on switch 1B (`+ Down 4`) and D on 1A (`+ Down 5`), and toggled Acoust Sim (slot 5) and D1 Dist (slot 6) with confirmed readback before restoring their original states. A reviewed overwrite of switches 1, 2, 3, 5, 6 and 7 was applied and read back, then restored from its backup and read back; switches 4 and 8 remained the effect latches.

The debug APK was rebuilt and installed on the connected itel. Its live screen connected to Prime Remote over Wi-Fi and displayed all fourteen slots with confirmed state labels. The direct USB cable exposed zero Android MIDI devices, so pitch recall used the Prime Remote connection. The Android UI recalled D♯ on 1B and D on 1A with the expected presets and confirmed Drop Tune ON / Up Tune OFF; Acoust Sim and D1 Dist were toggled and restored. The backup preview and delete confirmation were checked; the backup stayed intact and restore was canceled because the app could not prove that saved snapshot identical to the live assignments.

The Android screen and settings controls were compacted, rebuilt and visually inspected on the tablet; common buttons are 36 dp, pitch pads are 48 dp, and effect tiles are 60 dp. The song list uses a wider column and two-line title wrapping. After the contrast and text-layout update, the startup screenshot showed the controller running and Prime Remote connected to the full-size Prime with all fourteen slots read. The browser automated/API workflows passed, but a manual browser rendering check was unavailable because this session exposed no browser window.
