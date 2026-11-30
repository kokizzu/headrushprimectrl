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
        if (proposed.keys != (1..6).toSet()) return fail(SceneMaintenanceStatus.STALE_PREVIEW, "Provide both states for switches 1–6") to null
        val rigId = rig.currentRigId() ?: return fail(SceneMaintenanceStatus.WRONG_RIG, "Active rig identity is unavailable") to null
        val before = rig.readScenes() ?: return fail(SceneMaintenanceStatus.STALE_PREVIEW, "Scene assignments could not be read") to null
        if (before.rigId != rigId || before.switches.keys != (1..8).toSet()) {
            return fail(SceneMaintenanceStatus.STALE_PREVIEW, "Expected one verified rig with all eight scene switches") to null
        }
        val backup = SceneBackup(newId(), now(), before)
        if (!backups.write(backup) || backups.read(backup.id) != backup) {
            return fail(SceneMaintenanceStatus.BACKUP_FAILED, "Backup did not reopen exactly; no rig writes were attempted", backup.id) to null
        }
        if (rig.currentRigId() != rigId || rig.readScenes() != before) {
            return fail(SceneMaintenanceStatus.STALE_PREVIEW, "Rig changed while the backup was prepared", backup.id) to null
        }
        val expected = before.copy(switches = before.switches + proposed)
        return SceneMaintenanceResult(SceneMaintenanceStatus.READY, backup.id, detail = "Backup reopened and the preview is current") to
            SceneOverwritePlan(backup, before, expected)
    }

    suspend fun apply(plan: SceneOverwritePlan): SceneMaintenanceResult {
        val stored = backups.read(plan.backup.id)
        if (stored != plan.backup) return fail(SceneMaintenanceStatus.BACKUP_FAILED, "The reviewed backup is missing or changed", plan.backup.id)
        if (rig.currentRigId() != plan.before.rigId) return fail(SceneMaintenanceStatus.WRONG_RIG, "Active rig does not match the preview", plan.backup.id)
        if (rig.readScenes() != plan.before) return fail(SceneMaintenanceStatus.STALE_PREVIEW, "Rig changed after preview; prepare a new backup", plan.backup.id)

        val written = linkedSetOf<Int>()
        for (scene in 1..6) {
            val expectedBeforeWrite = plan.before.copy(
                switches = plan.before.switches + written.associateWith { plan.after.switches.getValue(it) },
            )
            if (rig.currentRigId() != plan.before.rigId || rig.readScenes() != expectedBeforeWrite) {
                return SceneMaintenanceResult(
                    SceneMaintenanceStatus.STALE_PREVIEW,
                    plan.backup.id,
                    completedWrites = written,
                    verifiedScenes = verifiedScenes(plan.after, plan.before.rigId),
                    detail = "Rig changed during overwrite at switch $scene; backup retained",
                )
            }
            if (!rig.writeScene(scene, plan.after.switches.getValue(scene))) {
                return SceneMaintenanceResult(
                    SceneMaintenanceStatus.WRITE_FAILED,
                    plan.backup.id,
                    completedWrites = written,
                    verifiedScenes = verifiedScenes(plan.after, plan.before.rigId),
                    detail = "Write stopped at switch $scene; backup retained for restore",
                )
            }
            written += scene
        }
        if (rig.currentRigId() != plan.before.rigId) {
            return SceneMaintenanceResult(
                SceneMaintenanceStatus.WRITE_FAILED,
                plan.backup.id,
                completedWrites = written,
                verifiedScenes = verifiedScenes(plan.after, plan.before.rigId),
                detail = "Rig changed before save; backup retained",
            )
        }
        if (!rig.saveRig()) return SceneMaintenanceResult(
            SceneMaintenanceStatus.SAVE_FAILED,
            plan.backup.id,
            completedWrites = written,
            verifiedScenes = verifiedScenes(plan.after, plan.before.rigId),
            detail = "Rig save failed; backup retained",
        )
        val readback = rig.readScenes()
        return if (readback == plan.after && readback.switches[7] == plan.before.switches[7] && readback.switches[8] == plan.before.switches[8]) {
            SceneMaintenanceResult(SceneMaintenanceStatus.APPLIED, plan.backup.id, written, written, "Switches 1–6 read back; 7–8 are unchanged")
        } else {
            SceneMaintenanceResult(
                SceneMaintenanceStatus.VERIFY_FAILED,
                plan.backup.id,
                completedWrites = written,
                verifiedScenes = verifiedScenes(plan.after, plan.before.rigId),
                detail = "Readback differed from preview; backup retained for restore",
            )
        }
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
        val expected = backup.snapshot.copy(switches = backup.snapshot.switches + (7..8).associateWith { beforeRestore.switches.getValue(it) })
        val plan = SceneRestorePlan(backup, beforeRestore, expected)
        return SceneMaintenanceResult(SceneMaintenanceStatus.READY, backupId, detail = "Restore preview is current; switches 7–8 will be preserved") to plan
    }

    suspend fun restore(plan: SceneRestorePlan): SceneMaintenanceResult {
        val backupId = plan.backup.id
        if (backups.read(backupId) != plan.backup) {
            return fail(SceneMaintenanceStatus.BACKUP_FAILED, "Backup is missing or changed", backupId)
        }
        if (plan.before.rigId != plan.backup.snapshot.rigId || plan.before.firmware != plan.backup.snapshot.firmware) {
            return fail(SceneMaintenanceStatus.STALE_PREVIEW, "Restore preview does not match the backup rig and firmware", backupId)
        }
        if (rig.currentRigId() != plan.before.rigId) {
            return fail(SceneMaintenanceStatus.WRONG_RIG, "Active rig does not match the restore preview", backupId)
        }
        if (rig.readScenes() != plan.before) {
            return fail(SceneMaintenanceStatus.STALE_PREVIEW, "Rig changed after restore preview; prepare it again", backupId)
        }
        val restored = linkedSetOf<Int>()
        for (scene in 1..6) {
            val expectedBeforeWrite = plan.before.copy(
                switches = plan.before.switches + restored.associateWith { plan.after.switches.getValue(it) },
            )
            if (rig.currentRigId() != plan.before.rigId || rig.readScenes() != expectedBeforeWrite) {
                return SceneMaintenanceResult(
                    SceneMaintenanceStatus.STALE_PREVIEW,
                    backupId,
                    completedWrites = restored,
                    verifiedScenes = verifiedScenes(plan.after, plan.before.rigId),
                    detail = "Rig changed during restore at switch $scene; backup retained",
                )
            }
            if (!rig.writeScene(scene, plan.after.switches.getValue(scene))) {
                return SceneMaintenanceResult(
                    SceneMaintenanceStatus.WRITE_FAILED,
                    backupId,
                    completedWrites = restored,
                    verifiedScenes = verifiedScenes(plan.after, plan.before.rigId),
                    detail = "Restore stopped at switch $scene; backup retained",
                )
            }
            restored += scene
        }
        if (rig.currentRigId() != plan.before.rigId) {
            return SceneMaintenanceResult(
                SceneMaintenanceStatus.WRITE_FAILED,
                backupId,
                completedWrites = restored,
                verifiedScenes = verifiedScenes(plan.after, plan.before.rigId),
                detail = "Rig changed before restore save; backup retained",
            )
        }
        if (!rig.saveRig()) return SceneMaintenanceResult(
            SceneMaintenanceStatus.SAVE_FAILED,
            backupId,
            completedWrites = restored,
            verifiedScenes = verifiedScenes(plan.after, plan.before.rigId),
            detail = "Restore save failed; backup retained",
        )
        val readback = rig.readScenes()
        return if (readback == plan.after) {
            SceneMaintenanceResult(SceneMaintenanceStatus.RESTORED, backupId, restored, restored, "Original states 1–6 restored; current 7–8 preserved")
        } else {
            SceneMaintenanceResult(
                SceneMaintenanceStatus.VERIFY_FAILED,
                backupId,
                completedWrites = restored,
                verifiedScenes = verifiedScenes(plan.after, plan.before.rigId),
                detail = "Restore readback differed; backup retained",
            )
        }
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
        return (1..6).filter { scene -> actual.switches[scene] == expected.switches[scene] }.toSet()
    }

    private fun fail(status: SceneMaintenanceStatus, detail: String, backupId: String? = null) =
        SceneMaintenanceResult(status, backupId, detail = detail)
}
