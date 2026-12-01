# Goal — Build Prime Controller for Android

Build an installable, offline-first Android tablet controller for the full-size HeadRush Prime in [kokizzu/headrushprimectrl](https://github.com/kokizzu/headrushprimectrl), plus a PC browser companion for testing the same setlist, pitch, effect-sync, and scene-backup workflows. The tablet or PC is the controller. The Prime processes the guitar audio. Implement the app, produce a debug APK, and document how to run both clients with a real pedal. Use Kotlin, Jetpack Compose and Android's MIDI API for Android; use a local browser UI and loopback API bridge for PC use.

![Single-screen landscape design with the tablet setlist and a D-sharp song selected](design/tablet-landscape.png)

## One performance screen

- Place a single **Setlist** dropdown above the left song list. Setlists live on the tablet. Each has a stable ID, a local calendar date, a title and an ordered list of song entries. Render the date and title together as `YYYY-MM-DD text`, e.g. `2026-12-06 Sunday service`. Two events may share a date. Keep this data independent of HeadRush setlists, rigs and sync.
- The dropdown lists saved setlists, marks the current one, and offers **New setlist…**, **Edit setlist…** and **Delete setlist…**. New and Edit use a date picker and a nonblank title field on a small sheet. Creating a setlist selects the new, empty list. Editing its date or title preserves its songs and their order. Before deleting, show the selected setlist’s name and how many song entries will be removed. Delete only that setlist and its entries after confirmation. When no setlists exist, the dropdown offers New setlist.
- Choosing a setlist displays only its songs in performance order. **Add song** creates an entry in the selected setlist. Persist the last selected setlist across restarts. Browsing, creating, editing, deleting or restoring this selection sends zero MIDI messages. Keep the sounding pitch as it is until the player taps a song or root.
- Keep the selected setlist’s song list scrollable. Add, edit and delete its songs locally. Each song has a name and one to three ordered target roots. The edit sheet lets me add, change, remove and reorder roots, including a return such as G → A → G. Keep at least one root. Persist songs and preferences across restarts. Editing a song, launching the app or reconnecting a cable must send zero performance commands.
- Tapping a song **immediately recalls its first root**. Show all its roots as large numbered buttons beside the song title. Tapping the second or third root recalls that modulation. The twelve manual pads recall a target without changing the saved song.
- Lay out the twelve target pads in two rows of six, always chromatic from D through C♯. Display note, signed semitone offset and scene side. Put an editable **Playing root** control above the pads. Default to G. Changing it updates offsets and scene assignments displayed on the pads while preserving saved song keys. Represent target minus playing root in −5…+6 semitones, using +6 for the tritone. Send the new pitch on the next performance tap.
- Under the pitch pads, show fourteen numbered effect buttons in two rows of seven. Display the rig's slot names and bypass states when available. Label confirmed, last-known and unknown states visibly. Distinguish an unread slot from a confirmed empty slot. A tap on a populated slot sends one toggle. Keep status legible without relying on color.
- Put **Sync effects 1–14**, **Overwrite scenes…** and **Restore backup** on this screen. Use sheets for editing, device settings and maintenance. Keep the performed song, pitch controls and effects visible together on a landscape tablet. Aim for 48 dp minimum touch targets. The mockup's songs, rig and slot names are fixtures. Show actual MIDI and editor availability in the live build.

[View the expanded setlist dropdown](design/setlist-dropdown.png).

## Pitch recall

Assign the following semitone pairs to the first six scene switches of the current rig. The labels below assume playing root G. Switches 7 and 8 are available for distortion and acoustic sim or the player's existing assignments.

| Switch | Scene CC | A · first activation from baseline | B · second activation from baseline |
|---|---:|---|---|
| 1 | 21 | D · −5 | D♯ · −4 |
| 2 | 22 | E · −3 | F · −2 |
| 3 | 23 | F♯ · −1 | G · 0 |
| 4 | 24 | G♯ · +1 | A · +2 |
| 5 | 25 | A♯ · +3 | B · +4 |
| 6 | 26 | C · +5 | C♯ · +6 |

**Required example:** With G as the playing root, tap a song starting in D♯. Establish neutral G (zero shift) on the pedal. From a verified baseline where Scene 1's next activation recalls A, send Scene 1 (CC 21) once for D (−5), then once more for D♯ (−4). The player taps once. Tapping a song in D uses the same reset and one activation. A song in G ends at the neutral step. Use the same recall procedure for a modulation or manual pad. An activation means one scene action. Physical footswitch emulation (CC 49–60) has a separate 127 press / 0 release protocol.

Make the reset a real rig operation. Verify on the full-size Prime which command or saved rig baseline establishes zero pitch and which side fires next, including Scene 3 itself. Neutral pitch alone does not establish the next side of another switch. Test revisiting Scene 1 after both A and B and after someone steps on the hardware. If the rig remembers A/B independently, use observed feedback to stop on the requested side or advance once more, with a bounded timeout. HeadRush scene MIDI Out can be assigned by switch state. Test distinct return messages over a bidirectional connection, or use verified editor readback. Show “Sent” when only delivery to the output port is known, and “Needs calibration” if a reliable recall sequence is unavailable. Avoid blind retries. Serialize recalls so a rapid song change cannot interleave two reset sequences or finish on an older target.

## Hardware, sync and backup

1. Provide MIDI port and channel selection. Support an Android USB-MIDI peripheral connection to the Prime's USB-A host where the tablet offers MIDI mode. Also support Android USB host/OTG with a class-compliant MIDI interface into the Prime's five-pin MIDI In. For DIN feedback, connect Prime MIDI Out to the interface's MIDI In. Keep MIDI performance and Wi-Fi HeadRush Remote capability independent in the UI.
2. Send CC 75–88 for block slots 1–14. **Sync** must read the active rig's slot order, names and bypass states using a verified full-size Prime read path. Never toggle blocks to infer their state. Preserve all fourteen positions, including gaps. Invalidate stale values after rig changes or disconnects. When live reads are unavailable, keep MIDI controls usable and label the limitation.
3. **Overwrite** prepares both states on switches 1–6. Use supported, rig-appropriate pitch block presets and bypass settings for each semitone offset. Scope the scene changes to pitch so distortion, acoustic sim and other live effects retain their states. Show the current rig and a before/after preview. Read and save a durable, timestamped backup of the original assignments (including both states, preset references, labels and existing MIDI actions) and any other data the operation will change. Verify the backup can be reopened before enabling the write. Keep switches 7–8 and unrelated rig settings intact.
4. On confirmation, verify rig identity and that the preview is still current. Apply, save and read back the changes. On interrupted write or disconnect, retain the original backup, show what was verified and provide **Restore backup** for the matching rig with its own preview and verification. A read-only or unsupported connection must show why writing is unavailable and offer the six-pair setup table for manual entry in HeadRush Remote. Standard MIDI has documented triggers. Use verified editor capabilities for rig reads and writes. Identify the full-size model and firmware used for any compatibility claim.

## Acceptance

- Create two setlists for the same date with different titles and give them different songs. Switch between them, edit the date and title, cancel a deletion, restart, then delete the selected setlist. Check song order, isolation, selection persistence and the empty state after deleting the last setlist. Record zero MIDI sends for all setlist operations and confirm tapping a song still recalls its first root.
- Build a debug APK. Test song CRUD and persistence, one/two/three-root songs, repeated roots, all twelve G-reference mappings, and recomputation when the playing root changes (A as reference → D♯ is +6).
- With a recording MIDI transport, demonstrate D♯ song selection, D from the same scene, G neutral, a later modulation, repeated selection, rapid taps, mid-sequence disconnect and an external footswitch press. Include both a reset-clears-state fixture and a reset-retains-state fixture. No stale or unacknowledged state may be presented as confirmed.
- Test fourteen-slot sync with empty and unread slots, one toggle per tap, backup failure preventing writes, partial-write recovery and restoration of the original assignments for both sides. Verify switches 7–8 survive overwrite and restore. Confirm the design fits a tablet and remains usable at a smaller landscape size.
- Start the PC browser companion locally, connect it to a same-Wi-Fi full-size Prime, read all fourteen effect slots and all eight scene switches, and keep scene writes behind the same durable backup, review, and confirmation sequence. Web MIDI availability is browser-dependent and must be stated in the UI.
- Deliver source, reproducible build instructions, APK location, connection setup and a short verification matrix distinguishing simulator results from tests actually performed on a full-size Prime. Make demo mode explicit when no device is attached.

## References

- [HeadRush Prime User Guide, especially §§4.6.2, 4.6.5, 4.23 and HeadRush Remote](https://cdn.inmusicbrands.com/Software/SGEE/5/HeadRush%20Prime%20-%20User%20Guide%20-%20v5.0.0.pdf) and [versioned guides and updates](https://www.headrushfx.com/downloads).
- [HeadRush support — accessing the official Remote editor on a tablet](https://support.headrushfx.com/en/support/solutions/articles/69000844140-is-revalver-5-a-software-editor-for-the-headrush-prime-hardware-).
- [Android MIDI API](https://developer.android.com/reference/android/media/midi/package-summary).
- [Community editor protocol implementation](https://github.com/Haervwe/headrush-mcp). Its reported Flex Prime results are a reference for investigation. Verify full-size Prime support separately.
