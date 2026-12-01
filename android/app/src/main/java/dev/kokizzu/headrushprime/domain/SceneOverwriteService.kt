package dev.kokizzu.headrushprime.domain

import java.time.Instant
import java.util.UUID

data class SceneMidiAction(
    val type: Int,
    val channel: Int,
    val msb: Int,
    val lsb: Int,
    val value1: Int,
    val value2: Int,
)
enum class SceneBlockMode(val apiValue: Int) { NO_CHANGE(0), ON(1), OFF(2) }
data class SceneBlockAssignment(
    val slot: Int,
    val blockId: String,
    val presetId: String?,
    val mode: SceneBlockMode,
)
data class SceneStateConfig(
    val label: String,
    val blocks: List<SceneBlockAssignment>,
    val midiActions: List<SceneMidiAction>,
    val midiOutPresetName: String?,
    val macroColour: Int,
    val doubleSwitch: Int,
    val pathSwitch: Int,
)
data class FootswitchSceneConfig(
    val userLabel: String,
    val mode: Int,
    val module: String,
    val operation: String,
    val numberOfStates: Int,
    val activeState: Int,
    val a: SceneStateConfig,
    val b: SceneStateConfig,
)
data class RigSceneSnapshot(
    val rigId: String,
    val rigName: String,
    val firmware: String,
    val switches: Map<Int, FootswitchSceneConfig>,
)
data class SceneBackup(val id: String, val createdAt: Instant, val snapshot: RigSceneSnapshot)
data class SceneOverwritePlan(val backup: SceneBackup, val before: RigSceneSnapshot, val after: RigSceneSnapshot)
data class SceneRestorePlan(val backup: SceneBackup, val before: RigSceneSnapshot, val after: RigSceneSnapshot)

interface SceneRigAccess {
    suspend fun currentRigId(): String?
    suspend fun readScenes(): RigSceneSnapshot?
    suspend fun writeScene(scene: Int, configuration: FootswitchSceneConfig): Boolean
    suspend fun saveRig(): Boolean
}

interface SceneBackupStore {
    suspend fun write(backup: SceneBackup): Boolean
    suspend fun read(id: String): SceneBackup?
    suspend fun latestForRig(rigId: String): SceneBackup? = null
    suspend fun findIdentical(snapshot: RigSceneSnapshot): SceneBackup? = null
    suspend fun delete(id: String): Boolean = false
    suspend fun protectForRecovery(id: String): Boolean = false
    suspend fun releaseRecoveryProtection(id: String): Boolean = false
}

enum class SceneMaintenanceStatus {
    READY, BACKUP_FAILED, STALE_PREVIEW, WRONG_RIG, WRITE_FAILED, SAVE_FAILED, VERIFY_FAILED, APPLIED, RESTORED
}

data class SceneMaintenanceResult(
    val status: SceneMaintenanceStatus,
    val backupId: String? = null,
    val completedWrites: Set<Int> = emptySet(),
    val verifiedScenes: Set<Int> = emptySet(),
    val detail: String,
)

/** Transaction-like guard for scene overwrite. A durable, reopened backup is mandatory before writes. */
class SceneOverwriteService(
    private val rig: SceneRigAccess,
    private val backups: SceneBackupStore,
    private val now: () -> Instant = Instant::now,
    private val newId: () -> String = { UUID.randomUUID().toString() },
) {
    suspend fun prepare(proposed: Map<Int, FootswitchSceneConfig>): Pair<SceneMaintenanceResult, SceneOverwritePlan?> {
        if (proposed.keys != (1..8).toSet()) return fail(SceneMaintenanceStatus.STALE_PREVIEW, "Provide the pitch scenes and effect assignments for all eight switches") to null
        val rigId = rig.currentRigId() ?: return fail(SceneMaintenanceStatus.WRONG_RIG, "Active rig identity is unavailable") to null
        val before = rig.readScenes() ?: return fail(SceneMaintenanceStatus.STALE_PREVIEW, "Scene assignments could not be read") to null
        if (before.rigId != rigId || before.switches.keys != (1..8).toSet()) {
            return fail(SceneMaintenanceStatus.STALE_PREVIEW, "Expected one verified rig with all eight scene switches") to null
        }
        val existing = backups.findIdentical(before)
        val backup = existing ?: SceneBackup(newId(), now(), before)
        if (existing == null && !backups.write(backup)) {
            return fail(SceneMaintenanceStatus.BACKUP_FAILED, "Backup could not be written; no rig writes were attempted", backup.id) to null
        }
        if (backups.read(backup.id) != backup) {
            return fail(SceneMaintenanceStatus.BACKUP_FAILED, "Backup did not reopen exactly; no rig writes were attempted", backup.id) to null
        }
        if (rig.currentRigId() != rigId || !sameSnapshot(rig.readScenes(), before)) {
            return fail(SceneMaintenanceStatus.STALE_PREVIEW, "Rig changed while the backup was prepared", backup.id) to null
        }
        val expected = before.copy(switches = before.switches + proposed)
        val detail = if (existing == null) "Backup reopened and the preview is current" else "Identical backup reused and the preview is current"
        return SceneMaintenanceResult(SceneMaintenanceStatus.READY, backup.id, detail = detail) to
            SceneOverwritePlan(backup, before, expected)
    }

    suspend fun apply(plan: SceneOverwritePlan): SceneMaintenanceResult {
        val result = applyPlan(plan.backup, plan.before, plan.after, SceneMaintenanceStatus.APPLIED, "Pitch and effect assignments read back on switches 1–8")
        return trackRecoveryBackup(plan.backup.id, result)
    }

    suspend fun prepareRestore(backupId: String, expectedRigId: String): Pair<SceneMaintenanceResult, SceneRestorePlan?> {
        val backup = backups.read(backupId)
            ?: return fail(SceneMaintenanceStatus.BACKUP_FAILED, "Backup could not be reopened", backupId) to null
        if (backup.snapshot.rigId != expectedRigId || rig.currentRigId() != expectedRigId) {
            return fail(SceneMaintenanceStatus.WRONG_RIG, "Restore is limited to the matching rig", backupId) to null
        }
        val beforeRestore = rig.readScenes()
            ?: return fail(SceneMaintenanceStatus.STALE_PREVIEW, "Current rig assignments could not be read", backupId) to null
        if (beforeRestore.rigId != expectedRigId || beforeRestore.switches.keys != (1..8).toSet()) {
            return fail(SceneMaintenanceStatus.STALE_PREVIEW, "Restore requires all eight current scene switches", backupId) to null
        }
        if (beforeRestore.firmware != backup.snapshot.firmware) {
            return fail(SceneMaintenanceStatus.STALE_PREVIEW, "Firmware differs from the saved backup; refusing restore", backupId) to null
        }
        if (backup.snapshot.switches.keys != (1..8).toSet()) {
            return fail(SceneMaintenanceStatus.BACKUP_FAILED, "Backup does not contain all eight scene switches", backupId) to null
        }
        val expected = backup.snapshot
        val plan = SceneRestorePlan(backup, beforeRestore, expected)
        return SceneMaintenanceResult(SceneMaintenanceStatus.READY, backupId, detail = "Restore preview is current; only switch assignments that differ from the backup will be written") to plan
    }

    suspend fun restore(plan: SceneRestorePlan): SceneMaintenanceResult {
        val result = applyPlan(plan.backup, plan.before, plan.after, SceneMaintenanceStatus.RESTORED, "Saved backup read back on all changed switches")
        return trackRecoveryBackup(plan.backup.id, result)
    }

    suspend fun restore(backupId: String, expectedRigId: String): SceneMaintenanceResult {
        val (preview, plan) = prepareRestore(backupId, expectedRigId)
        return plan?.let { restore(it) } ?: preview
    }

    private suspend fun verifiedScenes(expected: RigSceneSnapshot, expectedRigId: String): Set<Int> {
        val actual = rig.readScenes() ?: return emptySet()
        if (actual.rigId != expectedRigId || actual.firmware != expected.firmware || rig.currentRigId() != expectedRigId) {
            return emptySet()
        }
        return (1..8).filter { scene -> sameSwitch(actual.switches[scene], expected.switches[scene]) }.toSet()
    }

    private suspend fun applyPlan(
        backup: SceneBackup,
        before: RigSceneSnapshot,
        after: RigSceneSnapshot,
        successStatus: SceneMaintenanceStatus,
        successDetail: String,
    ): SceneMaintenanceResult {
        val backupId = backup.id
        if (backups.read(backupId) != backup) return fail(SceneMaintenanceStatus.BACKUP_FAILED, "The reviewed backup is missing or changed", backupId)
        if (before.rigId != backup.snapshot.rigId || before.firmware != backup.snapshot.firmware) {
            return fail(SceneMaintenanceStatus.STALE_PREVIEW, "The reviewed plan does not match the backup rig and firmware", backupId)
        }
        if (rig.currentRigId() != before.rigId) return fail(SceneMaintenanceStatus.WRONG_RIG, "Active rig does not match the preview", backupId)
        val changed = changedSwitches(before, after)
        val current = rig.readScenes()
            ?: return fail(SceneMaintenanceStatus.STALE_PREVIEW, "Scene readback is unavailable; backup retained", backupId)
        val written = linkedSetOf<Int>()
        for (switch in changed) {
            when {
                sameSwitch(current.switches[switch], after.switches[switch]) -> written += switch
                sameSwitch(current.switches[switch], before.switches[switch]) -> Unit
                else -> return SceneMaintenanceResult(
                    SceneMaintenanceStatus.STALE_PREVIEW,
                    backupId,
                    completedWrites = written,
                    verifiedScenes = verifiedScenes(after, before.rigId),
                    detail = "Switch $switch is neither the reviewed before nor after state; stopped without another write. Restore the backup or prepare a new preview.",
                )
            }
        }
        if (!sameSnapshot(current, expectedAtProgress(before, after, written))) {
            return SceneMaintenanceResult(
                SceneMaintenanceStatus.STALE_PREVIEW,
                backupId,
                completedWrites = written,
                verifiedScenes = verifiedScenes(after, before.rigId),
                detail = "Rig changed outside the reviewed switch assignments; backup retained",
            )
        }
        for (switch in changed) {
            if (switch in written) continue
            val expectedBeforeWrite = expectedAtProgress(before, after, written)
            val beforeWrite = rig.readScenes()
            if (rig.currentRigId() != before.rigId || !sameSnapshot(beforeWrite, expectedBeforeWrite)) {
                return SceneMaintenanceResult(
                    SceneMaintenanceStatus.STALE_PREVIEW,
                    backupId,
                    completedWrites = written,
                    verifiedScenes = verifiedScenes(after, before.rigId),
                    detail = "Rig changed at switch $switch; backup retained",
                )
            }
            if (!rig.writeScene(switch, after.switches.getValue(switch))) {
                return SceneMaintenanceResult(
                    SceneMaintenanceStatus.WRITE_FAILED,
                    backupId,
                    completedWrites = written,
                    verifiedScenes = verifiedScenes(after, before.rigId),
                    detail = "Write stopped at switch $switch; backup retained. Safe resume will verify each state first.",
                )
            }
            val readback = rig.readScenes()
            val expectedAfterWrite = expectedAtProgress(before, after, written + switch)
            if (!sameSnapshot(readback, expectedAfterWrite)) {
                return SceneMaintenanceResult(
                    SceneMaintenanceStatus.VERIFY_FAILED,
                    backupId,
                    completedWrites = written,
                    verifiedScenes = verifiedScenes(after, before.rigId),
                    detail = "Switch $switch readback differed from the reviewed change; backup retained. Resume will compare before/after states before writing again.",
                )
            }
            written += switch
        }
        if (rig.currentRigId() != before.rigId) {
            return SceneMaintenanceResult(SceneMaintenanceStatus.WRITE_FAILED, backupId, written, verifiedScenes(after, before.rigId), "Rig changed before save; backup retained")
        }
        if (changed.isNotEmpty() && !rig.saveRig()) {
            return SceneMaintenanceResult(SceneMaintenanceStatus.SAVE_FAILED, backupId, written, verifiedScenes(after, before.rigId), "Rig save failed; backup retained")
        }
        val readback = rig.readScenes()
        return if (sameSnapshot(readback, after)) {
            SceneMaintenanceResult(successStatus, backupId, written, written, successDetail)
        } else {
            SceneMaintenanceResult(
                SceneMaintenanceStatus.VERIFY_FAILED,
                backupId,
                completedWrites = written,
                verifiedScenes = verifiedScenes(after, before.rigId),
                detail = "Saved readback differed from preview; backup retained",
            )
        }
    }

    private suspend fun trackRecoveryBackup(backupId: String, result: SceneMaintenanceResult): SceneMaintenanceResult {
        val protect = result.status in setOf(
            SceneMaintenanceStatus.WRITE_FAILED,
            SceneMaintenanceStatus.SAVE_FAILED,
            SceneMaintenanceStatus.VERIFY_FAILED,
        ) || (result.status == SceneMaintenanceStatus.STALE_PREVIEW && result.completedWrites.isNotEmpty())
        val updated = if (protect) backups.protectForRecovery(backupId) else if (
            result.status == SceneMaintenanceStatus.APPLIED || result.status == SceneMaintenanceStatus.RESTORED
        ) backups.releaseRecoveryProtection(backupId) else true
        return if (updated) result else result.copy(
            detail = "${result.detail}; recovery protection could not be updated, so keep backup $backupId",
        )
    }

    private fun changedSwitches(before: RigSceneSnapshot, after: RigSceneSnapshot): List<Int> =
        (1..8).filter { switch -> !sameSwitch(before.switches[switch], after.switches[switch]) }

    private fun expectedAtProgress(
        before: RigSceneSnapshot,
        after: RigSceneSnapshot,
        written: Set<Int>,
    ): RigSceneSnapshot = before.copy(switches = before.switches + written.associateWith { after.switches.getValue(it) })

    private fun sameSnapshot(actual: RigSceneSnapshot?, expected: RigSceneSnapshot): Boolean =
        actual != null && actual.rigId == expected.rigId && actual.rigName == expected.rigName && actual.firmware == expected.firmware &&
            actual.switches.keys == expected.switches.keys && (1..8).all { sameSwitch(actual.switches[it], expected.switches[it]) }

    private fun sameSwitch(actual: FootswitchSceneConfig?, expected: FootswitchSceneConfig?): Boolean {
        if (actual == null || expected == null) return false
        val sameAssignment = actual.copy(activeState = expected.activeState, a = expected.a, b = expected.b) == expected
        val usesSceneStates = actual.mode == 2 && expected.mode == 2
        return sameAssignment && (!usesSceneStates || (
            actual.activeState == expected.activeState && actual.a == expected.a && actual.b == expected.b
        ))
    }

    private fun fail(status: SceneMaintenanceStatus, detail: String, backupId: String? = null) =
        SceneMaintenanceResult(status, backupId, detail = detail)
}
