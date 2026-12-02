package dev.kokizzu.headrushprime.remote

import dev.kokizzu.headrushprime.domain.SlotEvidence
import dev.kokizzu.headrushprime.domain.SceneBlockMode
import dev.kokizzu.headrushprime.domain.SceneSide
import dev.kokizzu.headrushprime.domain.SlotState
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.SocketTimeoutException

class PrimeRemoteClientTest {
    @Test
    fun `Prime Remote reads allow a slow wake and retry a transient timeout once`() {
        var attempts = 0

        val result = withOneRemoteReadRetry {
            attempts++
            if (attempts == 1) throw SocketTimeoutException("first read after idle timed out")
            "connected"
        }

        assertEquals("connected", result)
        assertEquals(2, attempts)
        assertEquals(10_000, PRIME_REMOTE_HTTP_TIMEOUT_MILLIS)
    }

    @Test
    fun `sync maps all fourteen positions and preserves empty and unread gaps`() = runTest {
        val api = FixtureApi()
        val client = PrimeRemoteClient("headrushprime.local", api)

        val snapshot = client.readEffects()

        assertEquals("HeadRush Prime", snapshot.deviceName)
        assertEquals("rig-1", snapshot.rigId)
        assertEquals((1..14).toList(), snapshot.slots.map { it.number })
        assertEquals(14, snapshot.slots.size)
        assertEquals("Drop Tune", snapshot.slots[0].name)
        assertEquals(SlotState.ON, snapshot.slots[0].state)
        assertEquals(SlotEvidence.CONFIRMED, snapshot.slots[0].evidence)
        assertEquals(SlotState.EMPTY, snapshot.slots[1].state)
        assertEquals(SlotEvidence.CONFIRMED, snapshot.slots[1].evidence)
        assertEquals("Up Tune", snapshot.slots[2].name)
        assertEquals(SlotState.OFF, snapshot.slots[2].state)
        assertEquals("Unknown FX", snapshot.slots[3].name)
        assertEquals(SlotState.UNKNOWN, snapshot.slots[3].state)
        assertEquals(SlotState.UNKNOWN, snapshot.slots[7].state) // Out-of-range module index.
        assertEquals(SlotState.UNKNOWN, snapshot.slots[12].state) // Missing ModuleType field.
        assertEquals(SlotEvidence.UNKNOWN, snapshot.slots[13].evidence)
        assertTrue(api.paths.contains("/Evil/Engine/Patch/Drop_Tune"))
        assertTrue(api.paths.contains("/Evil/Engine/Patch/Up_Tune"))
        assertTrue(api.paths.contains("/Evil/Engine/Patch/Unknown_FX"))
        assertTrue(api.paths.none { it.contains("/Scene") })
    }

    @Test
    fun `explicit effect change writes requested state and verifies readback`() = runTest {
        val api = FixtureApi()
        val client = PrimeRemoteClient("headrushprime.local", api)

        val snapshot = client.setEffectState(1, SlotState.OFF, "rig-1")

        assertEquals(SlotState.OFF, snapshot.slots[0].state)
        assertEquals(SlotEvidence.CONFIRMED, snapshot.slots[0].evidence)
        assertEquals(false, api.data.getValue("/Evil/Engine/Patch/Drop_Tune")["On"])
    }

    @Test
    fun `connect rejects a device name that is not the full-size Prime`() = runTest {
        val api = FixtureApi(deviceName = "HeadRush Flex Prime")
        val client = PrimeRemoteClient("headrushprime.local", api)

        val error = runCatching { client.connect() }.exceptionOrNull()

        assertTrue(error is PrimeRemoteException)
        assertTrue(error!!.message!!.contains("Expected the full-size HeadRush Prime"))
    }

    @Test
    fun `connect accepts the full-size Prime identifier with its numeric suffix`() = runTest {
        val api = FixtureApi(deviceName = "HeadRush Prime_5520")
        val client = PrimeRemoteClient("headrushprime.local", api)

        val connection = client.connect()

        assertEquals("HeadRush Prime_5520", connection.deviceName)
        assertEquals("rig-1", connection.rigId)
    }

    @Test
    fun `scene reader captures both states and eight switch assignments`() = runTest {
        val api = FixtureApi()
        val client = PrimeRemoteClient("headrushprime.local", api)

        val snapshot = client.readScenes()

        assertEquals("rig-1", snapshot?.rigId)
        assertEquals((1..8).toSet(), snapshot?.switches?.keys)
        assertEquals(14, snapshot?.switches?.getValue(1)?.a?.blocks?.size)
        assertEquals("Pitch", snapshot?.switches?.getValue(1)?.a?.blocks?.first()?.blockId)
        assertEquals("Pitch preset A", snapshot?.switches?.getValue(1)?.a?.blocks?.first()?.presetId)
        assertEquals(SceneBlockMode.ON, snapshot?.switches?.getValue(1)?.a?.blocks?.first()?.mode)
        assertEquals("Pitch preset B", snapshot?.switches?.getValue(1)?.b?.blocks?.first()?.presetId)
        assertEquals("Original MIDI A", snapshot?.switches?.getValue(1)?.a?.midiOutPresetName)
        assertTrue(api.paths.contains("/Evil/Engine/FootSwitch"))
    }

    @Test
    fun `scene writer creates second state when needed and saves by explicit method`() = runTest {
        val api = FixtureApi(oneStateScene = 1)
        val client = PrimeRemoteClient("headrushprime.local", api)
        val original = client.readScenes()!!.switches.getValue(1)
        val proposed = original.copy(
            userLabel = "Pitch -5/-4",
            numberOfStates = 2,
            a = original.a.copy(blocks = original.a.blocks.map {
                if (it.slot == 1) it.copy(presetId = "D -5", mode = SceneBlockMode.ON) else it
            }),
            b = original.b.copy(blocks = original.b.blocks.map {
                if (it.slot == 1) it.copy(presetId = "D# -4", mode = SceneBlockMode.ON) else it
            }),
        )

        assertTrue(client.writeScene(1, proposed))
        assertTrue(client.saveRig())

        assertEquals(listOf("createNewSceneState", "saveRig"), api.methods.map { it.second })
        val written = api.data.getValue("/Evil/Engine/FootSwitch")
        assertEquals(2, written["SceneNumberOfStates1"])
        assertEquals("Pitch -5/-4", written["UserFootSwitchText1"])
        assertEquals("D -5", written["Scene1Slot1Preset"])
        assertEquals("D# -4", written["State2Scene1Slot1Preset"])
        assertEquals("Original MIDI A", written["SceneMIDIOut1"])
        assertEquals("Original MIDI B", written["State2SceneMIDIOut1"])
    }

    @Test
    fun `scene writer persists and reads back the requested remembered side`() = runTest {
        val api = FixtureApi()
        val path = "/Evil/Engine/FootSwitch"
        api.data[path] = api.data.getValue(path) + mapOf("SceneState1" to 1)
        val client = PrimeRemoteClient("headrushprime.local", api)
        val before = client.readScenes()!!.switches.getValue(1)
        assertEquals(1, before.activeState)

        assertTrue(client.writeScene(1, before.copy(activeState = 0)))

        assertEquals(0, api.data.getValue(path)["SceneState1"])
        assertTrue(api.events.any { it.contains("SceneState1") })
        assertEquals(0, client.readScenes()!!.switches.getValue(1).activeState)
    }

    @Test
    fun `scene writer creates a scene before adding the second state to a toggle`() = runTest {
        val api = FixtureApi(oneStateScene = 7)
        val path = "/Evil/Engine/FootSwitch"
        api.data[path] = api.data.getValue(path) + mapOf("ModeNew7" to 0, "SceneNumberOfStates7" to 1, "Module7" to "Chorus", "Operation7" to "On")
        val client = PrimeRemoteClient("headrushprime.local", api)
        val original = client.readScenes()!!.switches.getValue(7)
        val proposed = original.copy(userLabel = "C/C#", mode = 2, numberOfStates = 2)

        assertTrue(client.writeScene(7, proposed))

        val modeWrite = api.events.indexOfFirst { it.startsWith("PUT:") && it.contains("ModeNew7") && it.contains("SceneNumberOfStates7") }
        val createState = api.events.indexOf("POST:createNewSceneState")
        val countWrite = api.events.indexOf("PUT:SceneNumberOfStates7")
        assertTrue(modeWrite >= 0 && modeWrite < createState && createState < countWrite)
        assertEquals(2, api.data.getValue(path)["ModeNew7"])
        assertEquals(2, api.data.getValue(path)["SceneNumberOfStates7"])
        assertEquals("C/C#", api.data.getValue(path)["UserFootSwitchText7"])
    }

    @Test
    fun `scene writer assigns effect latches on switches four and eight`() = runTest {
        val api = FixtureApi()
        val client = PrimeRemoteClient("headrushprime.local", api)
        val original = client.readScenes()!!.switches.getValue(4)
        val proposed = original.copy(userLabel = "Acoust Sim", mode = 0, module = "Acoust Sim", operation = "On", numberOfStates = 1)

        assertTrue(client.writeScene(4, proposed))

        val written = api.data.getValue("/Evil/Engine/FootSwitch")
        assertEquals(0, written["ModeNew4"])
        assertEquals("Acoust Sim", written["Module4"])
        assertEquals("On", written["Operation4"])
        assertEquals("Acoust Sim", written["UserFootSwitchText4"])
    }

    @Test
    fun `scene writer waits for a newly created second state before writing it`() = runTest {
        val api = FixtureApi(oneStateScene = 4, createStateAfterReads = 2)
        val client = PrimeRemoteClient("headrushprime.local", api)
        val configuration = client.readScenes()!!.switches.getValue(4)

        assertTrue(client.writeScene(4, configuration.copy(numberOfStates = 2)))
        assertEquals(2, api.data.getValue("/Evil/Engine/FootSwitch")["SceneNumberOfStates4"])
        assertTrue(api.paths.count { it == "/Evil/Engine/FootSwitch" } >= 4)
    }

    @Test
    fun `failed scene state setup restores the original toggle assignment`() = runTest {
        val api = FixtureApi(oneStateScene = 7, createStateAfterReads = -1)
        val path = "/Evil/Engine/FootSwitch"
        api.data[path] = api.data.getValue(path) + mapOf("ModeNew7" to 0, "SceneNumberOfStates7" to 1, "Module7" to "Chorus", "Operation7" to "On")
        val client = PrimeRemoteClient("headrushprime.local", api)
        val original = client.readScenes()!!.switches.getValue(7)
        val proposed = original.copy(userLabel = "C/C#", mode = 2, numberOfStates = 2)

        assertFalse(client.writeScene(7, proposed))
        assertEquals(0, api.data.getValue(path)["ModeNew7"])
        assertEquals(1, api.data.getValue(path)["SceneNumberOfStates7"])
        assertEquals("Original 7", api.data.getValue(path)["UserFootSwitchText7"])
    }

    @Test
    fun `last scene feedback maps zero based scene seven to physical switch seven`() = runTest {
        val api = FixtureApi()
        api.data["/Evil/Engine/FootSwitch"] = api.data.getValue("/Evil/Engine/FootSwitch") + mapOf("LastScene" to 6, "LastSceneState" to 1)
        val client = PrimeRemoteClient("headrushprime.local", api)
        client.connect()

        val position = client.lastScenePosition()

        assertEquals(7, position?.scene)
        assertEquals(SceneSide.B, position?.state)
        assertEquals("rig-1", position?.rigId)
    }

    @Test
    fun `scene activation selects and confirms the requested side over Prime Remote`() = runTest {
        val api = FixtureApi()
        val path = "/Evil/Engine/FootSwitch"
        api.data[path] = api.data.getValue(path) + mapOf(
            "SceneActive3" to true,
            "LastScene" to 2,
            "LastSceneState" to 1,
            "SceneState3" to 1,
        )
        val client = PrimeRemoteClient("headrushprime.local", api)
        client.connect()

        val result = client.activateSceneState(1, SceneSide.B, "rig-1")

        assertTrue(result.confirmed)
        assertEquals(3, result.commandsSent)
        assertEquals(0, api.data.getValue(path)["LastScene"])
        assertEquals(1, api.data.getValue(path)["LastSceneState"])
        assertEquals(1, api.data.getValue(path)["SceneState1"])
        assertEquals(true, api.data.getValue(path)["SceneActive1"])
        assertTrue(api.events.contains("PUT:SceneActive1"))
        assertTrue(api.events.contains("PUT:SceneState1"))
    }

    @Test
    fun `scene activation changes side directly when the target switch is already active`() = runTest {
        val api = FixtureApi()
        val path = "/Evil/Engine/FootSwitch"
        api.data[path] = api.data.getValue(path) + mapOf(
            "SceneActive1" to true,
            "LastScene" to 0,
            "LastSceneState" to 0,
            "SceneState1" to 0,
        )
        val client = PrimeRemoteClient("headrushprime.local", api)
        client.connect()

        val result = client.activateSceneState(1, SceneSide.B, "rig-1")

        assertTrue(result.confirmed)
        assertEquals(listOf("PUT:SceneState1"), api.events)
        assertEquals(1, api.data.getValue(path)["LastSceneState"])
    }

    @Test
    fun `footswitch press toggles the side when the same two-state scene is active`() = runTest {
        val api = FixtureApi()
        val path = "/Evil/Engine/FootSwitch"
        api.data[path] = api.data.getValue(path) + mapOf(
            "SceneActive1" to true,
            "LastScene" to 0,
            "LastSceneState" to 0,
            "SceneState1" to 0,
        )
        val client = PrimeRemoteClient("headrushprime.local", api)
        client.connect()

        val result = client.pressFootswitch(1, "rig-1")

        assertTrue(result.confirmed)
        assertEquals(1, api.data.getValue(path)["SceneState1"])
        assertEquals(1, api.data.getValue(path)["LastSceneState"])
    }

    @Test
    fun `footswitch press recalls remembered side when another scene is active`() = runTest {
        val api = FixtureApi()
        val path = "/Evil/Engine/FootSwitch"
        api.data[path] = api.data.getValue(path) + mapOf(
            "SceneState2" to 1,
            "SceneActive1" to true,
            "LastScene" to 0,
            "LastSceneState" to 0,
        )
        val client = PrimeRemoteClient("headrushprime.local", api)
        client.connect()

        val result = client.pressFootswitch(2, "rig-1")

        assertTrue(result.confirmed)
        assertEquals(1, api.data.getValue(path)["SceneState2"])
        assertEquals(1, api.data.getValue(path)["LastScene"])
        assertEquals(1, api.data.getValue(path)["LastSceneState"])
    }

    @Test
    fun `footswitch press refuses to emulate an effect toggle as a scene`() = runTest {
        val api = FixtureApi()
        val path = "/Evil/Engine/FootSwitch"
        api.data[path] = api.data.getValue(path) + mapOf("ModeNew4" to 0, "Module4" to "Acoust Sim")
        val client = PrimeRemoteClient("headrushprime.local", api)
        client.connect()

        val result = client.pressFootswitch(4, "rig-1")

        assertFalse(result.confirmed)
        assertTrue(result.message.contains("not configured as a scene"))
        assertTrue(api.events.isEmpty())
    }

    @Test
    fun `scene activation sends no write when the expected rig identity changed`() = runTest {
        val api = FixtureApi()
        val client = PrimeRemoteClient("headrushprime.local", api)
        client.connect()

        val result = client.activateSceneState(1, SceneSide.B, "another-rig")

        assertFalse(result.confirmed)
        assertTrue(result.message.contains("Active rig changed"))
        assertTrue(api.events.isEmpty())
    }

    private class FixtureApi(
        deviceName: String = "HeadRush Prime",
        private val oneStateScene: Int? = null,
        private val createStateAfterReads: Int? = 0,
    ) : PrimeRemoteApi {
        val paths = mutableListOf<String>()
        val events = mutableListOf<String>()
        private var pendingStateCreation: Pair<Int, Int>? = null
        private var pendingStateCountWrite = false
        val data = mutableMapOf<String, Map<String, Any?>>(
            "/Evil/Gui" to mapOf("DeviceName" to deviceName, "AppVersion" to "5.2-test"),
            "/Evil/API/Rigs" to mapOf("loadedID" to "rig-1", "loadedName" to "Test rig"),
            "/Evil/API/Blocks" to mapOf("ModuleTypes" to listOf("Drop Tune", "Empty Slot", "Up Tune", "Unknown FX")),
            "/Evil/Engine/Patch/Drop_Tune" to mapOf("On" to true),
            "/Evil/Engine/Patch/Up_Tune" to mapOf("On" to false),
            "/Evil/Engine/Patch/Unknown_FX" to mapOf("Level" to 0.5),
        ).apply {
            put("/Evil/Engine/Patch/Chain", mapOf(
                "ModuleType1" to 0,
                "ModuleType2" to 1,
                "ModuleType3" to 2,
                "ModuleType4" to 3,
                "ModuleType5" to 0,
                "ModuleType6" to 2,
                "ModuleType7" to 1,
                "ModuleType8" to 99,
                "ModuleType9" to 0,
                "ModuleType10" to 2,
                "ModuleType11" to 1,
                "ModuleType12" to 0,
                "ModuleType14" to 3,
            ))
            put("/Evil/Engine/FootSwitch", buildFootswitch(oneStateScene))
        }

        val methods = mutableListOf<Pair<String, String>>()

        override suspend fun properties(path: String): Map<String, Any?> {
            paths += path
            if (path == "/Evil/Engine/FootSwitch") {
                pendingStateCreation?.let { (scene, remaining) ->
                    if (pendingStateCountWrite && remaining == 0) {
                        data[path] = data.getValue(path) + mapOf("SceneNumberOfStates$scene" to 2)
                        pendingStateCreation = null
                        pendingStateCountWrite = false
                    } else if (pendingStateCountWrite && remaining > 0) {
                        pendingStateCreation = scene to (remaining - 1)
                    }
                }
            }
            return data[path] ?: throw PrimeRemoteException("No fixture for $path", 404)
        }

        override suspend fun putProperties(path: String, values: Map<String, Any?>): Boolean {
            val previous = data[path] ?: return false
            events += "PUT:${values.keys.joinToString(",") }"
            val stateCount = values.entries.firstOrNull { it.key.startsWith("SceneNumberOfStates") }
            if (stateCount != null && stateCount.value == 2 && pendingStateCreation?.first == stateCount.key.removePrefix("SceneNumberOfStates").toIntOrNull()) {
                val (scene, remaining) = pendingStateCreation!!
                if (remaining > 0 || remaining < 0) {
                    data[path] = previous + values.filterKeys { it != stateCount.key }
                    pendingStateCountWrite = true
                } else {
                    data[path] = previous + values
                    pendingStateCreation = null
                    pendingStateCountWrite = false
                }
                return true
            }
            if (stateCount != null && stateCount.value == 1) {
                pendingStateCreation = null
                pendingStateCountWrite = false
            }
            var updated = previous + values
            val activeChange = values.entries.firstNotNullOfOrNull { entry ->
                Regex("^SceneActive([1-8])$").matchEntire(entry.key)?.let { it.groupValues[1].toInt() to entry.value }
            }
            if (activeChange?.second == true) {
                val selected = activeChange.first
                updated = (1..8).fold(updated) { result, number -> result + ("SceneActive$number" to (number == selected)) }
                val side = (updated["SceneState$selected"] as? Number)?.toInt() ?: 0
                updated = updated + mapOf("LastScene" to selected - 1, "LastSceneState" to side)
            }
            val sceneSideChange = values.entries.firstNotNullOfOrNull { entry ->
                Regex("^SceneState([1-8])$").matchEntire(entry.key)?.let { it.groupValues[1].toInt() to entry.value }
            }
            if (sceneSideChange != null && (previous["SceneActive${sceneSideChange.first}"] == true ||
                    (previous["LastScene"] as? Number)?.toInt() == sceneSideChange.first - 1)) {
                val side = (sceneSideChange.second as? Number)?.toInt() ?: 0
                updated = updated + ("LastSceneState" to side)
            }
            data[path] = updated
            return true
        }

        override suspend fun callMethod(path: String, method: String, arguments: List<Any?>): Any? {
            methods += path to method
            events += "POST:$method"
            if (method == "createNewSceneState" && createStateAfterReads != null) {
                val scene = ((arguments.firstOrNull() as? Number)?.toInt() ?: return false) + 1
                if ((data[path]?.get("ModeNew$scene") as? Number)?.toInt() != 2) return false
                pendingStateCreation = scene to createStateAfterReads
                pendingStateCountWrite = false
            }
            return true
        }

        private fun buildFootswitch(oneStateScene: Int?): Map<String, Any?> = buildMap {
            (1..8).forEach { scene ->
                put("ModeNew$scene", 2)
                put("UserFootSwitchText$scene", "Original $scene")
                put("Module$scene", "")
                put("Operation$scene", "")
                put("SceneNumberOfStates$scene", if (scene == oneStateScene) 1 else 2)
                put("SceneState$scene", 0)
                put("SceneActive$scene", false)
                put("LastScene", -1)
                put("LastSceneState", 0)
                for (second in listOf(false, true)) {
                    val prefix = if (second) "State2" else ""
                    put("${prefix}MacroColour$scene", if (second) 2 else 1)
                    put("${prefix}SceneDoubleSwitch$scene", 0)
                    put("${prefix}ScenePathSwitch$scene", 0)
                    put("${prefix}SceneMIDIOut$scene", if (second) "Original MIDI B" else "Original MIDI A")
                    for (slot in 1..14) {
                        val block = if (second) "State2Scene${scene}_${slot}" else "Scene${scene}_${slot}"
                        val preset = if (second) "State2Scene${scene}Slot${slot}Preset" else "Scene${scene}Slot${slot}Preset"
                        put("${block}_Effect", if (slot == 2) "Delay" else "Pitch")
                        put("${block}_Mode", if (slot == 1 && !second) 1 else 0)
                        put(preset, if (slot == 1) "Pitch preset ${if (second) "B" else "A"}" else "No Preset")
                    }
                }
            }
        }
    }
}
