package dev.kokizzu.headrushprime.domain

import java.time.LocalDate
import java.util.UUID

enum class Note(val label: String, val midiSemitone: Int) {
    C("C", 0), C_SHARP("C♯", 1), D("D", 2), D_SHARP("D♯", 3),
    E("E", 4), F("F", 5), F_SHARP("F♯", 6), G("G", 7),
    G_SHARP("G♯", 8), A("A", 9), A_SHARP("A♯", 10), B("B", 11);

    companion object {
        val chromatic: List<Note> = entries

        fun fromLabel(label: String): Note = entries.first { it.label == label }
    }
}

data class Song(
    val id: String = UUID.randomUUID().toString(),
    val name: String,
    val roots: List<Note>,
)

data class Setlist(
    val id: String = UUID.randomUUID().toString(),
    val date: LocalDate,
    val title: String,
    val songs: List<Song> = emptyList(),
)

data class AppPreferences(
    val selectedSetlistId: String? = null,
    val playingRoot: Note = Note.G,
    val midiChannel: Int = 1,
    val selectedMidiDeviceId: Int? = null,
    val selectedMidiInputPort: Int = 0,
    val selectedMidiOutputPort: Int? = 0,
    val primeHost: String = "headrushprime.local",
    val demoMode: Boolean = true,
)

data class PerformanceState(
    val setlists: List<Setlist>,
    val preferences: AppPreferences = AppPreferences(),
    val selectedSongId: String? = null,
) {
    val selectedSetlist: Setlist?
        get() = setlists.firstOrNull { it.id == preferences.selectedSetlistId }

    val selectedSong: Song?
        get() = selectedSetlist?.songs?.firstOrNull { it.id == selectedSongId }

}

data class RecallTarget(
    val note: Note,
    val offset: Int,
    val scene: Int,
    val switchNumber: Int,
    val side: SceneSide,
)

val PITCH_SCENE_SWITCHES = listOf(1, 2, 3, 5, 6, 7)

enum class SceneSide(val stateValue: Int, val label: String) {
    A(0, "A"), B(1, "B");

    companion object {
        fun fromState(value: Int): SceneSide? = entries.firstOrNull { it.stateValue == value }
    }
}

fun semitoneOffset(target: Note, playingRoot: Note): Int {
    // Normalize to [-5, +6], choosing +6 for the tritone.
    return Math.floorMod(target.midiSemitone - playingRoot.midiSemitone + 5, 12) - 5
}

fun recallTarget(target: Note, playingRoot: Note): RecallTarget {
    val offset = semitoneOffset(target, playingRoot)
    val zeroBased = offset + 5
    return RecallTarget(
        note = target,
        offset = offset,
        scene = zeroBased / 2 + 1,
        switchNumber = PITCH_SCENE_SWITCHES[zeroBased / 2],
        side = if (zeroBased % 2 == 0) SceneSide.A else SceneSide.B,
    )
}

fun effectControlChange(slot: Int): Int {
    require(slot in 1..14) { "Effect slot must be 1 through 14" }
    return 74 + slot
}

enum class SlotState { ON, OFF, EMPTY, UNKNOWN }
enum class SlotEvidence { CONFIRMED, LAST_KNOWN, UNKNOWN }

data class EffectSlot(
    val number: Int,
    val name: String? = null,
    val state: SlotState = SlotState.UNKNOWN,
    val evidence: SlotEvidence = SlotEvidence.UNKNOWN,
)

data class EffectsSnapshot(
    val rigId: String? = null,
    val rigName: String? = null,
    val firmware: String? = null,
    val deviceName: String? = null,
    val slots: List<EffectSlot> = (1..14).map { EffectSlot(it) },
)

object PerformanceActions {
    fun createSetlist(
        state: PerformanceState,
        date: LocalDate,
        title: String,
        id: String = UUID.randomUUID().toString(),
    ): PerformanceState {
        val setlist = Setlist(id = id, date = date, title = requireText(title, "Setlist title"))
        return state.copy(
            setlists = state.setlists + setlist,
            preferences = state.preferences.copy(selectedSetlistId = id),
            selectedSongId = null,
        )
    }

    fun editSetlist(
        state: PerformanceState,
        id: String,
        date: LocalDate,
        title: String,
    ): PerformanceState {
        val replacement = requireText(title, "Setlist title")
        return state.copy(setlists = state.setlists.map {
            if (it.id == id) it.copy(date = date, title = replacement) else it
        })
    }

    fun selectSetlist(state: PerformanceState, id: String): PerformanceState {
        require(state.setlists.any { it.id == id }) { "Unknown setlist" }
        return state.copy(
            preferences = state.preferences.copy(selectedSetlistId = id),
            selectedSongId = if (state.preferences.selectedSetlistId == id) state.selectedSongId else null,
        )
    }

    fun deleteSetlist(state: PerformanceState, id: String): PerformanceState {
        val remaining = state.setlists.filterNot { it.id == id }
        val selected = if (state.preferences.selectedSetlistId == id) remaining.firstOrNull()?.id
        else state.preferences.selectedSetlistId
        return state.copy(
            setlists = remaining,
            preferences = state.preferences.copy(selectedSetlistId = selected),
            selectedSongId = if (state.preferences.selectedSetlistId == id) null else state.selectedSongId,
        )
    }

    fun addSong(
        state: PerformanceState,
        setlistId: String,
        name: String,
        roots: List<Note>,
        id: String = UUID.randomUUID().toString(),
    ): PerformanceState {
        require(state.setlists.any { it.id == setlistId }) { "Unknown setlist" }
        val song = Song(id = id, name = requireText(name, "Song name"), roots = requireRoots(roots))
        return state.copy(setlists = state.setlists.map {
            if (it.id == setlistId) it.copy(songs = it.songs + song) else it
        })
    }

    fun editSong(
        state: PerformanceState,
        setlistId: String,
        songId: String,
        name: String,
        roots: List<Note>,
    ): PerformanceState {
        require(state.setlists.any { it.id == setlistId }) { "Unknown setlist" }
        require(state.setlists.first { it.id == setlistId }.songs.any { it.id == songId }) { "Unknown song" }
        val replacement = Song(id = songId, name = requireText(name, "Song name"), roots = requireRoots(roots))
        return state.copy(setlists = state.setlists.map { setlist ->
            if (setlist.id != setlistId) setlist
            else setlist.copy(songs = setlist.songs.map { if (it.id == songId) replacement else it })
        })
    }

    fun deleteSong(state: PerformanceState, setlistId: String, songId: String): PerformanceState {
        require(state.setlists.any { it.id == setlistId }) { "Unknown setlist" }
        return state.copy(setlists = state.setlists.map { setlist ->
            if (setlist.id != setlistId) setlist
            else setlist.copy(songs = setlist.songs.filterNot { it.id == songId })
        }, selectedSongId = if (state.selectedSongId == songId) null else state.selectedSongId)
    }

    fun selectSong(state: PerformanceState, songId: String?): PerformanceState {
        require(songId == null || state.selectedSetlist?.songs?.any { it.id == songId } == true) {
            "Selected song does not exist in the active setlist"
        }
        return state.copy(selectedSongId = songId)
    }

    fun moveSong(state: PerformanceState, setlistId: String, songId: String, delta: Int): PerformanceState =
        state.copy(setlists = state.setlists.map { setlist ->
            if (setlist.id != setlistId) return@map setlist
            val from = setlist.songs.indexOfFirst { it.id == songId }
            if (from < 0 || setlist.songs.size < 2) return@map setlist
            val to = (from + delta).coerceIn(0, setlist.songs.lastIndex)
            if (from == to) return@map setlist
            val songs = setlist.songs.toMutableList()
            val moved = songs.removeAt(from)
            songs.add(to, moved)
            setlist.copy(songs = songs)
        })

    fun updatePreferences(state: PerformanceState, preferences: AppPreferences): PerformanceState {
        require(preferences.midiChannel in 1..16) { "MIDI channel must be 1 through 16" }
        require(preferences.selectedSetlistId == null || state.setlists.any {
            it.id == preferences.selectedSetlistId
        }) { "Selected setlist does not exist" }
        return state.copy(preferences = preferences)
    }

    private fun requireRoots(roots: List<Note>): List<Note> {
        require(roots.size in 1..3) { "A song must have one to three roots" }
        return roots.toList()
    }

    private fun requireText(value: String, label: String): String = value.trim().also {
        require(it.isNotEmpty()) { "$label cannot be blank" }
    }
}

fun demoPerformanceState(): PerformanceState {
    val songs = listOf(
        Song(id = "demo-amazing-grace", name = "Amazing Grace", roots = listOf(Note.G)),
        Song(id = "demo-holy-holy", name = "Holy, Holy, Holy", roots = listOf(Note.D_SHARP, Note.E, Note.F_SHARP)),
        Song(id = "demo-be-thou", name = "Be Thou My Vision", roots = listOf(Note.D, Note.E)),
        Song(id = "demo-abide", name = "Abide with Me", roots = listOf(Note.F)),
        Song(id = "demo-how-great", name = "How Great Thou Art", roots = listOf(Note.G, Note.A)),
        Song(id = "demo-doxology", name = "Doxology", roots = listOf(Note.C)),
    )
    val setlist = Setlist(
        id = "demo-sunday-service",
        date = LocalDate.of(2026, 12, 6),
        title = "Sunday service",
        songs = songs,
    )
    return PerformanceState(
        setlists = listOf(setlist),
        preferences = AppPreferences(selectedSetlistId = setlist.id, demoMode = true),
        selectedSongId = songs[1].id,
    )
}

fun demoEffectsSnapshot(): EffectsSnapshot = EffectsSnapshot(
    rigId = "demo-rig",
    rigName = "Sunday Clean · demo",
    firmware = null,
    deviceName = "DEMO",
    slots = listOf(
        EffectSlot(1, "Drop Tune", SlotState.ON, SlotEvidence.LAST_KNOWN),
        EffectSlot(2, "Up Tune", SlotState.OFF, SlotEvidence.LAST_KNOWN),
        EffectSlot(3, "Compressor", SlotState.ON, SlotEvidence.LAST_KNOWN),
        EffectSlot(4, "Acoustic Sim", SlotState.OFF, SlotEvidence.LAST_KNOWN),
        EffectSlot(5, "Distortion", SlotState.OFF, SlotEvidence.LAST_KNOWN),
        EffectSlot(6, "Chorus", SlotState.OFF, SlotEvidence.LAST_KNOWN),
        EffectSlot(7, "Amp", SlotState.ON, SlotEvidence.LAST_KNOWN),
        EffectSlot(8, "Cab", SlotState.ON, SlotEvidence.LAST_KNOWN),
        EffectSlot(9, "EQ", SlotState.ON, SlotEvidence.LAST_KNOWN),
        EffectSlot(10, "Delay", SlotState.OFF, SlotEvidence.LAST_KNOWN),
        EffectSlot(11, "Reverb", SlotState.ON, SlotEvidence.LAST_KNOWN),
        EffectSlot(12, "Volume", SlotState.ON, SlotEvidence.LAST_KNOWN),
        EffectSlot(13, "Empty", SlotState.EMPTY, SlotEvidence.CONFIRMED),
        EffectSlot(14, null, SlotState.UNKNOWN, SlotEvidence.UNKNOWN),
    ),
)
