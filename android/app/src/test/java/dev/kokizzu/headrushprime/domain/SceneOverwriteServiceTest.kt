package dev.kokizzu.headrushprime.domain

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class SceneOverwriteServiceTest {
    @Test
    fun `backup write failure blocks every scene write`() = runTest {
        val rig = FakeRig(original())
        val backups = FakeBackups(failWrite = true)
        val service = SceneOverwriteService(rig, backups)

        val (result, plan) = service.prepare(proposed())

        assertEquals(SceneMaintenanceStatus.BACKUP_FAILED, result.status)
        assertNull(plan)
        assertTrue(rig.writes.isEmpty())
    }

    @Test
    fun `partial overwrite keeps backup and restores original six while preserving seven and eight`() = runTest {
        val original = original()
        val rig = FakeRig(original)
        val backups = FakeBackups()
        val service = SceneOverwriteService(rig, backups, now = { Instant.parse("2026-12-01T00:00:00Z") }, newId = { "backup-1" })
        val (prepared, plan) = service.prepare(proposed())
        assertEquals(SceneMaintenanceStatus.READY, prepared.status)
        assertNotNull(plan)

        rig.failSceneOnce = 3
        val partial = service.apply(plan!!)
        assertEquals(SceneMaintenanceStatus.WRITE_FAILED, partial.status)
        assertEquals("backup-1", partial.backupId)
        assertEquals(listOf(1, 2), partial.completedWrites.toList())
        assertEquals((1..2).toSet(), partial.verifiedScenes)
        assertEquals(original.switches[7], rig.snapshot.switches[7])
        assertEquals(original.switches[8], rig.snapshot.switches[8])

        rig.writes.clear()
        val (restorePreview, restorePlan) = service.prepareRestore("backup-1", "rig-a")
        assertEquals(SceneMaintenanceStatus.READY, restorePreview.status)
        assertNotNull(restorePlan)
        assertTrue(rig.writes.isEmpty())
        assertEquals(original.switches[7], restorePlan!!.after.switches[7])
        assertEquals(original.switches[8], restorePlan.after.switches[8])

        val restored = service.restore(restorePlan)
        assertEquals(SceneMaintenanceStatus.RESTORED, restored.status)
        assertEquals((1..6).toSet(), restored.verifiedScenes)
        assertEquals(original, rig.snapshot)
        assertNotNull(backups.read("backup-1"))
    }

    @Test
    fun `successful overwrite changes only switches one through six and verifies both states`() = runTest {
        val before = original()
        val rig = FakeRig(before)
        val service = SceneOverwriteService(rig, FakeBackups())
        val (prepared, plan) = service.prepare(proposed())
        assertEquals(SceneMaintenanceStatus.READY, prepared.status)

        val applied = service.apply(plan!!)

        assertEquals(SceneMaintenanceStatus.APPLIED, applied.status)
        assertEquals((1..6).toSet(), applied.verifiedScenes)
        assertEquals(before.switches[7], rig.snapshot.switches[7])
        assertEquals(before.switches[8], rig.snapshot.switches[8])
        for (scene in 1..6) assertEquals(proposed()[scene], rig.snapshot.switches[scene])
    }

    @Test
    fun `stale preview and wrong rig are blocked before writes`() = runTest {
        val rig = FakeRig(original())
        val service = SceneOverwriteService(rig, FakeBackups())
        val (_, plan) = service.prepare(proposed())
        assertNotNull(plan)
        rig.snapshot = rig.snapshot.copy(rigName = "Another rig")

        val result = service.apply(plan!!)

        assertEquals(SceneMaintenanceStatus.STALE_PREVIEW, result.status)
        assertFalse(rig.writes.isNotEmpty())
    }

    @Test
    fun `restore refuses a firmware mismatch before writes`() = runTest {
        val rig = FakeRig(original())
        val backups = FakeBackups()
        val service = SceneOverwriteService(rig, backups, newId = { "backup-fw" })
        val (prepared, plan) = service.prepare(proposed())
        assertEquals(SceneMaintenanceStatus.READY, prepared.status)
        assertNotNull(plan)
        rig.snapshot = plan!!.after.copy(firmware = "different-firmware")
        rig.writes.clear()

        val result = service.restore("backup-fw", "rig-a")

        assertEquals(SceneMaintenanceStatus.STALE_PREVIEW, result.status)
        assertTrue(rig.writes.isEmpty())
    }

    @Test
    fun `restore rechecks the preview before writing`() = runTest {
        val rig = FakeRig(original())
        val backups = FakeBackups()
        val service = SceneOverwriteService(rig, backups, newId = { "backup-stale-restore" })
        val (_, overwritePlan) = service.prepare(proposed())
        assertNotNull(overwritePlan)
        assertEquals(SceneMaintenanceStatus.APPLIED, service.apply(overwritePlan!!).status)

        val (preview, restorePlan) = service.prepareRestore("backup-stale-restore", "rig-a")
        assertEquals(SceneMaintenanceStatus.READY, preview.status)
        assertNotNull(restorePlan)
        rig.writes.clear()
        rig.snapshot = rig.snapshot.copy(rigName = "Changed after preview")

        val result = service.restore(restorePlan!!)

        assertEquals(SceneMaintenanceStatus.STALE_PREVIEW, result.status)
        assertTrue(rig.writes.isEmpty())
    }

    private class FakeBackups(private val failWrite: Boolean = false) : SceneBackupStore {
        private val values = mutableMapOf<String, SceneBackup>()
        override suspend fun write(backup: SceneBackup): Boolean {
            if (failWrite) return false
            values[backup.id] = backup
            return true
        }
        override suspend fun read(id: String): SceneBackup? = values[id]
    }

    private class FakeRig(initial: RigSceneSnapshot) : SceneRigAccess {
        var snapshot = initial
        var failSceneOnce: Int? = null
        val writes = mutableListOf<Int>()
        override suspend fun currentRigId(): String = snapshot.rigId
        override suspend fun readScenes(): RigSceneSnapshot = snapshot
        override suspend fun writeScene(scene: Int, configuration: FootswitchSceneConfig): Boolean {
            writes += scene
            if (failSceneOnce == scene) {
                failSceneOnce = null
                return false
            }
            snapshot = snapshot.copy(switches = snapshot.switches + (scene to configuration))
            return true
        }
        override suspend fun saveRig(): Boolean = true
    }

    private fun original(): RigSceneSnapshot = RigSceneSnapshot(
        rigId = "rig-a",
        rigName = "Test Rig",
        firmware = "simulator",
        switches = (1..8).associateWith { switch ->
            FootswitchSceneConfig(
                userLabel = "Switch $switch",
                mode = 2,
                module = "",
                operation = "",
                numberOfStates = 2,
                activeState = 0,
                a = SceneStateConfig("Switch $switch A", listOf(SceneBlockAssignment(1, "pitch", "preset-a-$switch", SceneBlockMode.ON)), listOf(SceneMidiAction(1, 1, 0, 0, 40 + switch, 0)), "MIDI A", 1, 0, 0),
                b = SceneStateConfig("Switch $switch B", listOf(SceneBlockAssignment(1, "pitch", "preset-b-$switch", SceneBlockMode.OFF)), listOf(SceneMidiAction(1, 1, 0, 0, 40 + switch, 127)), "MIDI B", 2, 0, 0),
            )
        },
    )

    private fun proposed(): Map<Int, FootswitchSceneConfig> = (1..6).associateWith { switch ->
        FootswitchSceneConfig(
            userLabel = "Pitch $switch",
            mode = 2,
            module = "",
            operation = "",
            numberOfStates = 2,
            activeState = 0,
            a = SceneStateConfig("Pitch $switch A", listOf(SceneBlockAssignment(1, "pitch", "semitone-${switch * 2 - 1}", SceneBlockMode.ON)), listOf(SceneMidiAction(1, 1, 0, 0, 20 + switch, 0)), null, switch, 0, 0),
            b = SceneStateConfig("Pitch $switch B", listOf(SceneBlockAssignment(1, "pitch", "semitone-${switch * 2}", SceneBlockMode.ON)), listOf(SceneMidiAction(1, 1, 0, 0, 20 + switch, 127)), null, switch, 0, 0),
        )
    }
}
