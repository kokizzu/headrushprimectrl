package dev.kokizzu.headrushprime.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class PerformanceModelTest {
    @Test
    fun `G reference maps all twelve roots to the specified scene sides`() {
        val expected = listOf(
            5 to (6 to SceneSide.A), 6 to (6 to SceneSide.B),
            -5 to (1 to SceneSide.A), -4 to (1 to SceneSide.B),
            -3 to (2 to SceneSide.A), -2 to (2 to SceneSide.B),
            -1 to (3 to SceneSide.A), 0 to (3 to SceneSide.B),
            1 to (4 to SceneSide.A), 2 to (4 to SceneSide.B),
            3 to (5 to SceneSide.A), 4 to (5 to SceneSide.B),
        )
        Note.chromatic.forEachIndexed { index, note ->
            val target = recallTarget(note, Note.G)
            val (offset, pair) = expected[index]
            assertEquals(note.label, offset, target.offset)
            assertEquals(note.label, pair.first, target.scene)
            assertEquals(note.label, pair.second, target.side)
        }
    }

    @Test
    fun `playing root changes offsets without changing saved song roots`() {
        assertEquals(6, semitoneOffset(Note.D_SHARP, Note.A))
        val song = Song(name = "Return", roots = listOf(Note.G, Note.A, Note.G))
        assertEquals(listOf(Note.G, Note.A, Note.G), song.roots)
    }

    @Test
    fun `effect slots map to the documented fourteen controller range`() {
        assertEquals((75..88).toList(), (1..14).map(::effectControlChange))
    }

    @Test
    fun `setlists can share dates and edits preserve song order`() {
        val date = LocalDate.of(2026, 12, 6)
        var state = PerformanceActions.createSetlist(PerformanceState(emptyList()), date, "Morning", "morning")
        state = PerformanceActions.addSong(state, "morning", "First", listOf(Note.G), "one")
        state = PerformanceActions.addSong(state, "morning", "Second", listOf(Note.A), "two")
        state = PerformanceActions.createSetlist(state, date, "Evening", "evening")
        assertEquals(2, state.setlists.size)
        assertEquals(date, state.setlists[0].date)
        state = PerformanceActions.editSetlist(state, "morning", date.plusDays(1), "Morning updated")
        assertEquals(listOf("one", "two"), state.setlists.first { it.id == "morning" }.songs.map { it.id })
        assertEquals("Evening", state.selectedSetlist?.title)
    }

    @Test
    fun `song CRUD reorder roots and setlist deletion stay isolated`() {
        var state = PerformanceActions.createSetlist(PerformanceState(emptyList()), LocalDate.now(), "One", "one")
        state = PerformanceActions.addSong(state, "one", "Song", listOf(Note.G, Note.A, Note.G), "song")
        state = PerformanceActions.addSong(state, "one", "Other", listOf(Note.C), "other")
        state = PerformanceActions.moveSong(state, "one", "other", -1)
        assertEquals(listOf("other", "song"), state.selectedSetlist?.songs?.map { it.id })
        state = PerformanceActions.editSong(state, "one", "song", "Changed", listOf(Note.D, Note.E, Note.D))
        assertEquals(listOf(Note.D, Note.E, Note.D), state.setlists.single().songs.last().roots)
        state = PerformanceActions.deleteSong(state, "one", "other")
        assertEquals(listOf("song"), state.setlists.single().songs.map { it.id })
        state = PerformanceActions.createSetlist(state, LocalDate.now(), "Two", "two")
        state = PerformanceActions.deleteSetlist(state, "two")
        assertEquals("one", state.preferences.selectedSetlistId)
        state = PerformanceActions.deleteSetlist(state, "one")
        assertTrue(state.setlists.isEmpty())
        assertNull(state.preferences.selectedSetlistId)
        assertFalse(state.setlists.any { it.songs.isNotEmpty() })
    }
}
