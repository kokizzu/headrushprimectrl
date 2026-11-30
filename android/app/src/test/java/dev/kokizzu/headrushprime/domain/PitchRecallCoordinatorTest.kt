package dev.kokizzu.headrushprime.domain

import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PitchRecallCoordinatorTest {
    @Test
    fun `D sharp selection resets to neutral then advances scene one from A to B`() = runTest {
        val prime = SimulatedPrime(ResetBehavior.CLEARS)
        val result = PitchRecallCoordinator(prime, prime, pause = {}).recall(Note.D_SHARP, Note.G)

        assertEquals(RecallStatus.CONFIRMED, result.status)
        assertEquals(ScenePosition(1, SceneSide.B, "rig-1"), prime.lastScenePosition())
        assertEquals(listOf(23, 23, 21, 21), prime.sentControllers())
    }

    @Test
    fun `D from the same scene ends on A after the neutral reset`() = runTest {
        val prime = SimulatedPrime(ResetBehavior.CLEARS)
        val coordinator = PitchRecallCoordinator(prime, prime, pause = {})
        coordinator.recall(Note.D_SHARP, Note.G)
        prime.clearEvents()

        val result = coordinator.recall(Note.D, Note.G)
        assertEquals(RecallStatus.CONFIRMED, result.status)
        assertEquals(ScenePosition(1, SceneSide.A, "rig-1"), prime.lastScenePosition())
        assertEquals(listOf(23, 23, 21), prime.sentControllers())
    }

    @Test
    fun `G neutral later modulation and repeated D sharp each finish on the requested side`() = runTest {
        val prime = SimulatedPrime(ResetBehavior.RETAINS)
        val coordinator = PitchRecallCoordinator(prime, prime, pause = {})

        assertEquals(RecallStatus.CONFIRMED, coordinator.recall(Note.D_SHARP, Note.G).status)
        assertEquals(RecallStatus.CONFIRMED, coordinator.recall(Note.G, Note.G).status)
        assertEquals(ScenePosition(3, SceneSide.B, "rig-1"), prime.lastScenePosition())
        assertEquals(RecallStatus.CONFIRMED, coordinator.recall(Note.A, Note.G).status)
        assertEquals(ScenePosition(4, SceneSide.B, "rig-1"), prime.lastScenePosition())
        assertEquals(RecallStatus.CONFIRMED, coordinator.recall(Note.D_SHARP, Note.G).status)
        assertEquals(ScenePosition(1, SceneSide.B, "rig-1"), prime.lastScenePosition())
    }

    @Test
    fun `concurrent rapid recalls serialize and leave the latest target active`() = runTest {
        val prime = SimulatedPrime(ResetBehavior.RETAINS, commandPauseMillis = 10)
        val coordinator = PitchRecallCoordinator(prime, prime, pause = {})
        val first = async { coordinator.recall(Note.D_SHARP, Note.G) }
        val second = async { coordinator.recall(Note.E, Note.G) }

        assertEquals(RecallStatus.CONFIRMED, first.await().status)
        assertEquals(RecallStatus.CONFIRMED, second.await().status)
        assertEquals(ScenePosition(2, SceneSide.A, "rig-1"), prime.lastScenePosition())
        assertEquals(listOf(23, 23, 21, 21, 23, 23, 22), prime.sentControllers())
    }

    @Test
    fun `disconnect mid sequence stops without claiming a confirmed target`() = runTest {
        val prime = SimulatedPrime(ResetBehavior.CLEARS, disconnectAfterCommands = 1)
        val result = PitchRecallCoordinator(prime, prime, pause = {}).recall(Note.D_SHARP, Note.G)

        assertEquals(RecallStatus.DISCONNECTED, result.status)
        assertEquals(1, result.commandsSent)
        assertNotEquals(RecallStatus.CONFIRMED, result.status)
    }

    @Test
    fun `missing readback requires calibration and sends nothing`() = runTest {
        val prime = SimulatedPrime(ResetBehavior.CLEARS)
        val result = PitchRecallCoordinator(prime, null, pause = {}).recall(Note.D_SHARP, Note.G)
        assertEquals(RecallStatus.NEEDS_CALIBRATION, result.status)
        assertTrue(prime.sentControllers().isEmpty())
    }

    @Test
    fun `external footswitch state is incorporated by the next recall`() = runTest {
        val prime = SimulatedPrime(ResetBehavior.RETAINS)
        val coordinator = PitchRecallCoordinator(prime, prime, pause = {})
        coordinator.recall(Note.D_SHARP, Note.G)
        prime.externalPress(1)
        val result = coordinator.recall(Note.D_SHARP, Note.G)
        assertEquals(RecallStatus.CONFIRMED, result.status)
        assertEquals(ScenePosition(1, SceneSide.B, "rig-1"), prime.lastScenePosition())
    }
}

private enum class ResetBehavior { CLEARS, RETAINS }

private class SimulatedPrime(
    private val resetBehavior: ResetBehavior,
    private val disconnectAfterCommands: Int? = null,
    private val commandPauseMillis: Long = 0,
) : MidiCommandTransport, SceneStateReader {
    private val states = (1..6).associateWith { SceneSide.B }.toMutableMap()
    private val events = mutableListOf<Int>()
    private val boundaries = mutableListOf<Int>()
    private var last: ScenePosition? = null
    private var isConnected = true

    override val connected: Boolean get() = isConnected

    override suspend fun currentRigId(): String? = if (isConnected) "rig-1" else null
    override suspend fun lastScenePosition(): ScenePosition? = last

    override suspend fun sendControlChange(controller: Int, value: Int): Boolean {
        if (!isConnected) return false
        if (commandPauseMillis > 0) kotlinx.coroutines.delay(commandPauseMillis)
        if (controller !in 21..26 || value != 127) return false
        val scene = controller - 20
        if (scene == 3 && last?.scene != 3 && resetBehavior == ResetBehavior.CLEARS) {
            (1..6).forEach { states[it] = SceneSide.B }
        }
        val next = if (states[scene] == SceneSide.A) SceneSide.B else SceneSide.A
        states[scene] = next
        last = ScenePosition(scene, next, "rig-1")
        events += controller
        boundaries += events.size
        if (disconnectAfterCommands != null && events.size >= disconnectAfterCommands) isConnected = false
        return true
    }

    fun externalPress(scene: Int) {
        val next = if (states[scene] == SceneSide.A) SceneSide.B else SceneSide.A
        states[scene] = next
        last = ScenePosition(scene, next, "rig-1")
    }

    fun sentControllers(): List<Int> = events.toList()
    fun clearEvents() { events.clear(); boundaries.clear() }

    fun commandGroupsAreContiguous(): Boolean = boundaries.zipWithNext().all { (a, b) -> a < b }
}
