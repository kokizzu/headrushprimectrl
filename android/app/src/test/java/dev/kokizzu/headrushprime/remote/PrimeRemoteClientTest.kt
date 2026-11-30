package dev.kokizzu.headrushprime.remote

import dev.kokizzu.headrushprime.domain.SlotEvidence
import dev.kokizzu.headrushprime.domain.SlotState
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PrimeRemoteClientTest {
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
    fun `connect rejects a device name that is not the full-size Prime`() = runTest {
        val api = FixtureApi(deviceName = "HeadRush Flex Prime")
        val client = PrimeRemoteClient("headrushprime.local", api)

        val error = runCatching { client.connect() }.exceptionOrNull()

        assertTrue(error is PrimeRemoteException)
        assertTrue(error!!.message!!.contains("Expected the full-size HeadRush Prime"))
    }

    private class FixtureApi(deviceName: String = "HeadRush Prime") : PrimeRemoteApi {
        val paths = mutableListOf<String>()
        private val data = mutableMapOf(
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
        }

        override suspend fun properties(path: String): Map<String, Any?> {
            paths += path
            return data[path] ?: throw PrimeRemoteException("No fixture for $path", 404)
        }
    }
}
