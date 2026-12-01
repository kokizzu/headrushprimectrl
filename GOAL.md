# Goal — Build Prime Controller for Android

Build an installable, offline-first Android tablet controller for the full-size HeadRush Prime in [kokizzu/headrushprimectrl](https://github.com/kokizzu/headrushprimectrl), plus a PC browser companion for testing the same setlist, pitch, effect-sync, and scene-backup workflows. The tablet or PC is the controller. The Prime processes the guitar audio. Implement the app, produce a debug APK, and document how to run both clients with a real pedal. Use Kotlin, Jetpack Compose and Android's MIDI API for Android; use a local browser UI and loopback API bridge for PC use.

## Resumed feedback progress

- [x] Use the Prime's leftmost 2×3 switches in physical order 1/2/3/5/6/7 for the six adjacent pitch pairs; switch 1 starts at D/D♯ for playing root G.
- [x] Assign switch 4 to Acoust Sim and switch 8 to the first distortion effect in chain order (D1 Dist on the connected rig), preserving both effects' current states.
- [x] Use green for pitch state A and lime for state B. The browser does not require Web MIDI and attempts its Prime Remote connection automatically; Android attempts Remote on startup and falls back from `headrushprime.local` to the Prime's currently verified private IP `192.168.1.202`.
- [x] Review and restore all eight switch assignments, reuse identical backups, offer confirmed backup deletion, and safely resume an interrupted operation only after reading the live before/after state.
- [x] Allow deleting a backup linked to a partial operation after a clear recovery-loss warning; keep backups for applying or interrupted operations protected.
- [x] Build and install the APK; web and Android unit suites pass. Apply and read back the requested layout on the full-size Prime, firmware 5.2.0.2a405ee.
- [x] Confirm Android auto-connect on cold start from device logcat: the full-size Prime_5520, firmware 5.2.0.2a405ee, and all 14 effect slots were read at `192.168.1.202`.
- [x] Confirm the physical neutral-to-D♯ sequence: switch 3B read both pitch effects OFF; switch 1B read Drop Tune `+ Down 4` ON and Up Tune OFF.
- [x] Toggle Acoust Sim on slot 5 and D1 Dist on slot 6 through the bridge, confirm both opposite states by readback, then restore Acoust Sim OFF and D1 Dist ON.
- [x] Compact Android control spacing: common controls are 36 dp, pitch/effect pads are 44 dp, and screen/settings gaps and button insets are reduced. Rebuilt and reinstalled over direct USB; inspected `/tmp/headrushprimectrl-android-live.png` on the tablet.
- [x] Verify the compact live Android UI on the itel. Direct cable refresh reported zero Android MIDI devices, so pitch pads used Prime Remote over Wi-Fi. Prime readback confirmed D♯ on switch 1B (`+ Down 4`) and D on 1A (`+ Down 5`), Drop Tune ON and Up Tune OFF; all 14 effect slots were visible with confirmed state evidence; Acoust Sim and D1 Dist were toggled and restored.
- [x] Verify Android backup preview and delete confirmation. The selected backup was kept; restore was canceled because the saved snapshot could not be proven identical to the live assignments.
- [x] Re-run the Android unit suite and web suite after the final spacing change; Android build/install and the live tablet flow passed. The web suite passed 20/20.
- [x] Fix mixed dimmed scene colors by resetting all six pitch switches to remembered side A during overwrite and verifying that state in readback; add Android and browser regression coverage.
- [x] Fix stale browser effect-switch actions: honor the displayed ON/OFF target, rely on Prime readback when hardware already reached that state, and color Turn on green / Turn off coral.
- [x] Keep unapplied restore previews available for reuse without listing them as recovery work; hide their counts and summarize long mismatch JSON while retaining full details.
- [x] Lighten Android's blue-gray surfaces and secondary text; align pitch-pad notes left with offset/switch labels on a lower row, and enlarge/center effect-tile text vertically while keeping slot/name/state left-aligned.
- [x] After deleting a restore backup, immediately preview the next newest backup for that rig or report that none remains; cover fallback selection with a regression test.
- [x] Recalculate browser backup-delete eligibility whenever the dropdown selection changes; show why backups needed for partial recovery stay protected.
- [x] Reduce post-idle Prime Remote timeouts in both clients; allow ten seconds per request and retry a failed read once without replaying writes.
- [x] Use space-separated roots in the browser song editor, converting typed or pasted comma separators to spaces and formatting existing songs without commas.
- [x] Widen Android's song-list column and wrap titles to two lines with lighter type so longer song names remain visible.
- [x] Highlight the selected target key and playing root on the browser pitch pads, and highlight the playing-root selector.
- [x] Make the selected song card easy to distinguish with a bright mint border and glow in both browser and tablet clients.
- [x] Keep song deletion inside edit dialogs with confirmation, add Android song reorder controls matching the browser, and keep Device settings directly below the song list while long lists scroll.

![Single-screen landscape design with the tablet setlist and a D-sharp song selected](design/tablet-landscape.png)

## One performance screen

- Place a single **Setlist** dropdown above the left song list. Setlists live on the tablet. Each has a stable ID, a local calendar date, a title and an ordered list of song entries. Render the date and title together as `YYYY-MM-DD text`, e.g. `2026-12-06 Sunday service`. Two events may share a date. Keep this data independent of HeadRush setlists, rigs and sync.
- The dropdown lists saved setlists, marks the current one, and offers **New setlist…**, **Edit setlist…** and **Delete setlist…**. New and Edit use a date picker and a nonblank title field on a small sheet. Creating a setlist selects the new, empty list. Editing its date or title preserves its songs and their order. Before deleting, show the selected setlist’s name and how many song entries will be removed. Delete only that setlist and its entries after confirmation. When no setlists exist, the dropdown offers New setlist.
- Choosing a setlist displays only its songs in performance order. **Add song** creates an entry in the selected setlist. Persist the last selected setlist across restarts. Browsing, creating, editing, deleting or restoring this selection sends zero MIDI messages. Keep the sounding pitch as it is until the player taps a song or root.
- Keep the selected setlist’s song list scrollable. Add, edit and delete its songs locally. Each song has a name and one to three ordered target roots. The edit sheet lets me add, change, remove and reorder roots, including a return such as G → A → G. Keep at least one root. Persist songs and preferences across restarts. Editing a song, launching the app or reconnecting a cable must send zero performance commands.
- Tapping a song **immediately recalls its first root**. Show all its roots as large numbered buttons beside the song title. Tapping the second or third root recalls that modulation. The twelve manual pads recall a target without changing the saved song.
- Lay out the twelve target pads in two rows of six, always chromatic from D through C♯. Display note, signed semitone offset and scene side. Put an editable **Playing root** control above the pads. Default to G. Changing it updates offsets and scene assignments displayed on the pads while preserving saved song keys. Represent target minus playing root in −5…+6 semitones, using +6 for the tritone. Send the new pitch on the next performance tap.
- Under the pitch pads, show fourteen numbered effect buttons in two rows of seven. Display the rig's slot names and bypass states when available. Label confirmed, last-known and unknown states visibly. Distinguish an unread slot from a confirmed empty slot. A tap requests an explicit ON or OFF state through Prime Remote and updates the display only after readback confirms it. Keep status legible without relying on color.
- Put **Sync effects 1–14**, **Overwrite scenes…** and **Restore backup** on this screen. Use sheets for editing, device settings and maintenance. Keep the performed song, pitch controls and effects visible together on a landscape tablet. Aim for 48 dp minimum touch targets. The mockup's songs, rig and slot names are fixtures. Show actual MIDI and editor availability in the live build.

[View the expanded setlist dropdown](design/setlist-dropdown.png).

## Pitch recall

Assign the six semitone pairs to the left 2×3 physical switches. Switch 4 controls Acoust Sim and switch 8 controls the first distortion pedal in the active effect chain (currently D1 Dist). The labels below assume playing root G.

| Switch | Scene CC | A · first activation from baseline | B · second activation from baseline |
|---|---:|---|---|
| 1 | 21 | D · −5 | D♯ · −4 |
| 2 | 22 | E · −3 | F · −2 |
| 3 | 23 | F♯ · −1 | G · 0 |
| 5 | 25 | G♯ · +1 | A · +2 |
| 6 | 26 | A♯ · +3 | B · +4 |
| 7 | 27 | C · +5 | C♯ · +6 |

**Required example:** With G as the playing root, tap a song starting in D♯. Establish neutral G (zero shift) on switch 3 state B. From a verified baseline where switch 1's next activation recalls A, send switch 1 (CC 21) once for D (−5), then once more for D♯ (−4). The player taps once. Tapping a song in D uses the same reset and one activation. A song in G ends at the neutral step. Use the same recall procedure for a modulation or manual pad. An activation means one scene action. Physical footswitch emulation (CC 49–60) has a separate 127 press / 0 release protocol.

Make the reset a real rig operation. Verify on the full-size Prime which command or saved rig baseline establishes zero pitch and which side fires next, including Scene 3 itself. Neutral pitch alone does not establish the next side of another switch. Test revisiting Scene 1 after both A and B and after someone steps on the hardware. If the rig remembers A/B independently, use observed feedback to stop on the requested side or advance once more, with a bounded timeout. HeadRush scene MIDI Out can be assigned by switch state. Test distinct return messages over a bidirectional connection, or use verified editor readback. Show “Sent” when only delivery to the output port is known, and “Needs calibration” if a reliable recall sequence is unavailable. Avoid blind retries. Serialize recalls so a rapid song change cannot interleave two reset sequences or finish on an older target.

## Hardware, sync and backup

1. Android supports MIDI port and channel selection, including USB-MIDI peripheral or class-compliant USB host/OTG interfaces. Keep MIDI performance and Wi-Fi HeadRush Remote capability independent. The PC browser uses the Prime Remote API over same-network Wi-Fi and does not require Web MIDI.
2. **Sync** must read the active rig's slot order, names and bypass states using a verified full-size Prime read path. Never toggle blocks to infer their state. Preserve all fourteen positions, including gaps. Invalidate stale values after rig changes or disconnects. When live reads are unavailable, show that state is unknown and do not send an unverified effect change.
3. **Overwrite** prepares both pitch states on switches 1, 2, 3, 5, 6 and 7. Use supported pitch block presets and bypass settings for each semitone offset, preserving unrelated blocks. Configure switch 4 as an Acoust Sim latch and switch 8 as a latch for the first distortion pedal found in the active chain. Use green for state A and lime for state B. Show the exact changed switch numbers and assignments before confirmation. Create a durable backup of all eight switch assignments and both scene states, deduplicating an identical rig snapshot. Verify it can be reopened before enabling writes.
4. On confirmation, verify rig identity and that the preview is still current. Apply, save and read back every changed switch, including the remembered A/B side of two-state pitch switches. Reset those six switches to side A during overwrite so their dimmed indicators begin consistently; restore the remembered sides stored in the backup. Ignore only the volatile editor-selected view tab when comparing scene assignments, and show the exact mismatched field on failure. On interrupted writes, retain the backup and allow a guarded resume only when each live switch matches the reviewed before or after state; otherwise stop and offer restore. Restore selection automatically refreshes the preview. Restore returns all changed switches to the chosen backup. Provide **Delete backup** with confirmation, while protecting backups required by an interrupted or partial recovery. A read-only or unsupported connection must show why writing is unavailable and offer the six-pair setup table for manual entry in HeadRush Remote.

## Acceptance

- Create two setlists for the same date with different titles and give them different songs. Switch between them, edit the date and title, cancel a deletion, restart, then delete the selected setlist. Check song order, isolation, selection persistence and the empty state after deleting the last setlist. Record zero MIDI sends for all setlist operations and confirm tapping a song still recalls its first root.
- Build a debug APK. Test song CRUD and persistence, one/two/three-root songs, repeated roots, all twelve G-reference mappings, and recomputation when the playing root changes (A as reference → D♯ is +6).
- With a recording MIDI transport, demonstrate D♯ song selection, D from the same scene, G neutral, a later modulation, repeated selection, rapid taps, mid-sequence disconnect and an external footswitch press. Include both a reset-clears-state fixture and a reset-retains-state fixture. No stale or unacknowledged state may be presented as confirmed.
- Test fourteen-slot sync with empty and unread slots, one toggle per tap with confirmed readback, backup failure preventing writes, safe partial-write resume and restoration. Verify pitch on 1, 2, 3, 5, 6, 7; Acoust Sim latch on 4; and first distortion latch on 8. Confirm the design fits a tablet and remains usable at a smaller landscape size.
- Toggle Acoust Sim or D1 Dist directly on the Prime, then press the browser action shown from its previous read. The requested label target must be honored, readback must confirm the resulting effect state, and the next action label and color must match that state.
- Open or cancel multiple restore previews and verify they do not appear as recovery work; leave genuine partial operations visible with a concise mismatch summary and retained full readback details.
- Compare the Android landscape screen with the browser: pitch pads show note/offset/switch on separate lines, effect tiles show slot/name/state left-aligned, and text stays readable on every tile background.
- Start the PC browser companion locally; it automatically tries to connect on startup. Connect it to a same-Wi-Fi full-size Prime, read all fourteen effect slots and all eight switches, and verify scene recall, footswitch press, and effect state changes by readback. The browser needs no MIDI port. Keep scene writes behind a durable backup, review, and confirmation sequence.
- Deliver source, reproducible build instructions, APK location, connection setup and a short verification matrix distinguishing simulator results from tests actually performed on a full-size Prime. Make demo mode explicit when no device is attached.

## References

- [HeadRush Prime User Guide, especially §§4.6.2, 4.6.5, 4.23 and HeadRush Remote](https://cdn.inmusicbrands.com/Software/SGEE/5/HeadRush%20Prime%20-%20User%20Guide%20-%20v5.0.0.pdf) and [versioned guides and updates](https://www.headrushfx.com/downloads).
- [HeadRush support — accessing the official Remote editor on a tablet](https://support.headrushfx.com/en/support/solutions/articles/69000844140-is-revalver-5-a-software-editor-for-the-headrush-prime-hardware-).
- [Android MIDI API](https://developer.android.com/reference/android/media/midi/package-summary).
- [Community editor protocol implementation](https://github.com/Haervwe/headrush-mcp). Its reported Flex Prime results are a reference for investigation. Verify full-size Prime support separately.
