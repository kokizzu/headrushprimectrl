package dev.kokizzu.headrushprime.data

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import dev.kokizzu.headrushprime.domain.AppPreferences
import dev.kokizzu.headrushprime.domain.Note
import dev.kokizzu.headrushprime.domain.PerformanceState
import dev.kokizzu.headrushprime.domain.Setlist
import dev.kokizzu.headrushprime.domain.Song
import java.time.LocalDate

/** Small, offline-first JSON store. Writes are synchronous so a completed edit is durable. */
class PerformanceStore(context: Context) {
    private val preferences = context.getSharedPreferences("performance-v1", Context.MODE_PRIVATE)

    fun load(): PerformanceState? = runCatching {
        val encoded = preferences.getString(KEY_STATE, null) ?: return null
        val root = JSONObject(encoded)
        val setlists = root.getJSONArray("setlists").toSetlists()
        val prefs = root.getJSONObject("preferences")
        val selectedSetlistId = prefs.optString("selectedSetlistId").takeIf { it.isNotBlank() }
        val selectedSongId = root.optString("selectedSongId").takeIf { it.isNotBlank() }
        val safeSetlist = selectedSetlistId?.takeIf { id -> setlists.any { it.id == id } }
        val safeSong = selectedSongId?.takeIf { id ->
            setlists.firstOrNull { it.id == safeSetlist }?.songs?.any { it.id == id } == true
        }
        PerformanceState(
            setlists = setlists,
            preferences = AppPreferences(
                selectedSetlistId = safeSetlist,
                playingRoot = Note.fromLabel(prefs.optString("playingRoot", Note.G.label)),
                midiChannel = prefs.optInt("midiChannel", 1).coerceIn(1, 16),
                selectedMidiDeviceId = if (prefs.has("selectedMidiDeviceId") && !prefs.isNull("selectedMidiDeviceId")) {
                    prefs.optInt("selectedMidiDeviceId")
                } else null,
                selectedMidiInputPort = prefs.optInt("selectedMidiInputPort", 0).coerceAtLeast(0),
                selectedMidiOutputPort = if (prefs.has("selectedMidiOutputPort") && !prefs.isNull("selectedMidiOutputPort")) {
                    prefs.optInt("selectedMidiOutputPort").coerceAtLeast(0)
                } else null,
                primeHost = prefs.optString("primeHost", "headrushprime.local")
                    .let { if (it == "headrushflexprime.local") "headrushprime.local" else it },
                demoMode = prefs.optBoolean("demoMode", false),
            ),
            selectedSongId = safeSong,
        )
    }.getOrNull()

    fun save(state: PerformanceState): Boolean = runCatching {
        val root = JSONObject()
            .put("setlists", JSONArray().apply { state.setlists.forEach { put(it.toJson()) } })
            .put("preferences", JSONObject()
                .put("selectedSetlistId", state.preferences.selectedSetlistId)
                .put("playingRoot", state.preferences.playingRoot.label)
                .put("midiChannel", state.preferences.midiChannel)
                .put("selectedMidiDeviceId", state.preferences.selectedMidiDeviceId)
                .put("selectedMidiInputPort", state.preferences.selectedMidiInputPort)
                .put("selectedMidiOutputPort", state.preferences.selectedMidiOutputPort)
                .put("primeHost", state.preferences.primeHost)
                .put("demoMode", state.preferences.demoMode))
            .put("selectedSongId", state.selectedSongId)
        preferences.edit().putString(KEY_STATE, root.toString()).commit()
    }.getOrDefault(false)

    private fun Setlist.toJson() = JSONObject()
        .put("id", id)
        .put("date", date.toString())
        .put("title", title)
        .put("songs", JSONArray().apply { songs.forEach { put(it.toJson()) } })

    private fun Song.toJson() = JSONObject()
        .put("id", id)
        .put("name", name)
        .put("roots", JSONArray().apply { roots.forEach { put(it.label) } })

    private fun JSONArray.toSetlists(): List<Setlist> = buildList {
        for (i in 0 until length()) {
            val item = getJSONObject(i)
            val songs = item.getJSONArray("songs").toSongs()
            add(Setlist(
                id = item.getString("id"),
                date = LocalDate.parse(item.getString("date")),
                title = item.getString("title"),
                songs = songs,
            ))
        }
    }

    private fun JSONArray.toSongs(): List<Song> = buildList {
        for (i in 0 until length()) {
            val item = getJSONObject(i)
            val roots = item.getJSONArray("roots")
            add(Song(
                id = item.getString("id"),
                name = item.getString("name"),
                roots = buildList { for (index in 0 until roots.length()) add(Note.fromLabel(roots.getString(index))) },
            ))
        }
    }

    private companion object { const val KEY_STATE = "state" }
}
