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
    fun `effect latch readback verifies its assignment without inactive scene states`() = runTest {
        val rig = FakeRig(original())
        val backups = FakeBackups()
        val service = SceneOverwriteService(rig, backups)
        val (prepared, plan) = service.prepare(proposed())
        assertEquals(SceneMaintenanceStatus.READY, prepared.status)
        assertNotNull(plan)

        val result = service.apply(plan!!)

        assertEquals(SceneMaintenanceStatus.APPLIED, result.status)
        assertEquals("Acoust Sim", rig.snapshot.switches.getValue(4).module)
        assertEquals("D1 Dist", rig.snapshot.switches.getValue(8).module)
    }

    @Test
    fun `identical snapshot reuses an existing backup`() = runTest {
        val snapshot = original()
        val backups = FakeBackups()
        val existing = SceneBackup("same-backup", Instant.parse("2026-12-01T00:00:00Z"), snapshot)
        assertTrue(backups.write(existing))
        val rig = FakeRig(snapshot)
        val service = SceneOverwriteService(rig, backups, newId = { "unexpected-new-backup" })

        val (result, plan) = service.prepare(proposed())

        assertEquals(SceneMaintenanceStatus.READY, result.status)
        assertEquals("same-backup", plan?.backup?.id)
        assertTrue(result.detail.contains("reused"))
        assertEquals(1, backups.values.size)
    }

    @Test
    fun `backup can be deleted by its stable id`() = runTest {
        val backups = FakeBackups()
        val backup = SceneBackup("delete-me", Instant.parse("2026-12-01T00:00:00Z"), original())
        assertTrue(backups.write(backup))

        assertTrue(backups.delete(backup.id))
        assertNull(backups.read(backup.id))
    }

    @Test
    fun `deleting the newest backup leaves the next backup ready for preview`() = runTest {
        val backups = FakeBackups()
        val older = SceneBackup("older-backup", Instant.parse("2026-12-01T00:00:00Z"), original())
        val newest = SceneBackup("newest-backup", Instant.parse("2026-12-02T00:00:00Z"), original())
        assertTrue(backups.write(older))
        assertTrue(backups.write(newest))

        assertTrue(backups.delete(newest.id))
        val nextBackup = backups.latestForRig("rig-a")
        assertEquals(older.id, nextBackup?.id)
        val (result, plan) = SceneOverwriteService(FakeRig(original()), backups)
            .prepareRestore(nextBackup!!.id, "rig-a")

        assertEquals(SceneMaintenanceStatus.READY, result.status)
        assertEquals(older.id, plan?.backup?.id)
    }

    @Test
    fun `partial backup remains protected until the reviewed operation resumes successfully`() = runTest {
        val backups = FakeBackups()
        val rig = FakeRig(original())
        val service = SceneOverwriteService(rig, backups)
        val (_, plan) = service.prepare(proposed())
        assertNotNull(plan)
        rig.failSceneOnce = 3

        val partial = service.apply(plan!!)

        assertEquals(SceneMaintenanceStatus.WRITE_FAILED, partial.status)
        assertFalse(backups.delete(partial.backupId!!))
        assertTrue(backups.isProtected(partial.backupId))

        assertEquals(SceneMaintenanceStatus.APPLIED, service.apply(plan).status)
        assertFalse(backups.isProtected(partial.backupId))
        assertTrue(backups.delete(partial.backupId))
    }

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
    fun `partial overwrite keeps backup and safely restores the complete original eight switches`() = runTest {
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
        assertEquals((1..2).toSet(), restored.verifiedScenes)
        assertEquals(original, rig.snapshot)
        assertNotNull(backups.read("backup-1"))
    }

    @Test
    fun `partial overwrite safely resumes only after before and after states are read back`() = runTest {
        val rig = FakeRig(original())
        val service = SceneOverwriteService(rig, FakeBackups())
        val (_, plan) = service.prepare(proposed())
        assertNotNull(plan)
        rig.failSceneOnce = 3

        val firstAttempt = service.apply(plan!!)
        assertEquals(SceneMaintenanceStatus.WRITE_FAILED, firstAttempt.status)
        val resumed = service.apply(plan)

        assertEquals(SceneMaintenanceStatus.APPLIED, resumed.status)
        assertEquals((1..8).toSet(), resumed.verifiedScenes)
        assertSceneAssignments(proposed(), rig.snapshot.switches)
        assertEquals(listOf(1, 2, 3, 3, 4, 5, 6, 7, 8), rig.writes)
    }

    @Test
    fun `successful overwrite applies the left 2x3 pitch map and effect latches on four and eight`() = runTest {
        val before = original()
        val rig = FakeRig(before)
        val service = SceneOverwriteService(rig, FakeBackups())
        val (prepared, plan) = service.prepare(proposed())
        assertEquals(SceneMaintenanceStatus.READY, prepared.status)

        val applied = service.apply(plan!!)

        assertEquals(SceneMaintenanceStatus.APPLIED, applied.status)
        assertEquals((1..8).toSet(), applied.verifiedScenes)
        assertEquals("D/D#", rig.snapshot.switches.getValue(1).userLabel)
        assertEquals("F#/G", rig.snapshot.switches.getValue(3).userLabel)
        assertEquals("Acoust Sim", rig.snapshot.switches.getValue(4).module)
        assertEquals("G#/A", rig.snapshot.switches.getValue(5).userLabel)
        assertEquals("C/C#", rig.snapshot.switches.getValue(7).userLabel)
        assertEquals("D1 Dist", rig.snapshot.switches.getValue(8).module)
        assertSceneAssignments(proposed(), rig.snapshot.switches)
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
        val values = mutableMapOf<String, SceneBackup>()
        private val protected = mutableSetOf<String>()
        override suspend fun write(backup: SceneBackup): Boolean {
            if (failWrite) return false
            values[backup.id] = backup
            return true
        }
        override suspend fun read(id: String): SceneBackup? = values[id]
        override suspend fun latestForRig(rigId: String): SceneBackup? = values.values
            .filter { it.snapshot.rigId == rigId }
            .maxByOrNull { it.createdAt }
        override suspend fun findIdentical(snapshot: RigSceneSnapshot): SceneBackup? = values.values.firstOrNull { it.snapshot == snapshot }
        override suspend fun delete(id: String): Boolean = if (id in protected) false else values.remove(id) != null
        override suspend fun protectForRecovery(id: String): Boolean = values.containsKey(id) && protected.add(id).let { true }
        override suspend fun releaseRecoveryProtection(id: String): Boolean { protected.remove(id); return true }
        fun isProtected(id: String): Boolean = id in protected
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
            val readback = if (configuration.mode == 2) configuration else configuration.copy(
                a = configuration.a.copy(label = configuration.userLabel),
                b = configuration.b.copy(label = configuration.userLabel),
            )
            snapshot = snapshot.copy(switches = snapshot.switches + (scene to readback))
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
                activeState = if (switch == 1 || switch == 5) 1 else 0,
                a = SceneStateConfig("Switch $switch A", listOf(
                    SceneBlockAssignment(1, "Drop Tune", "+ Down 5", SceneBlockMode.ON),
                    SceneBlockAssignment(2, "Up Tune", "+ Up 2", SceneBlockMode.OFF),
                    SceneBlockAssignment(3, "Acoust Sim", null, SceneBlockMode.OFF),
                    SceneBlockAssignment(4, "D1 Dist", null, SceneBlockMode.OFF),
                ), listOf(SceneMidiAction(1, 1, 0, 0, 40 + switch, 0)), "MIDI A", 1, 0, 0),
                b = SceneStateConfig("Switch $switch B", listOf(
                    SceneBlockAssignment(1, "Drop Tune", "+ Down 5", SceneBlockMode.ON),
                    SceneBlockAssignment(2, "Up Tune", "+ Up 2", SceneBlockMode.OFF),
                    SceneBlockAssignment(3, "Acoust Sim", null, SceneBlockMode.OFF),
                    SceneBlockAssignment(4, "D1 Dist", null, SceneBlockMode.OFF),
                ), listOf(SceneMidiAction(1, 1, 0, 0, 40 + switch, 127)), "MIDI B", 2, 0, 0),
            )
        },
    )

    private fun proposed(): Map<Int, FootswitchSceneConfig> = PitchScenePlanBuilder.build(original(), Note.G)

    private fun assertSceneAssignments(expected: Map<Int, FootswitchSceneConfig>, actual: Map<Int, FootswitchSceneConfig>) {
        for (switchNumber in 1..8) {
            val planned = expected.getValue(switchNumber)
            val readback = actual.getValue(switchNumber)
            assertEquals(planned.activeState, readback.activeState)
            assertEquals(planned.userLabel, readback.userLabel)
            assertEquals(planned.mode, readback.mode)
            assertEquals(planned.module, readback.module)
            assertEquals(planned.operation, readback.operation)
            if (planned.mode == 2) {
                assertEquals(planned.a, readback.a)
                assertEquals(planned.b, readback.b)
            }
        }
    }
}
