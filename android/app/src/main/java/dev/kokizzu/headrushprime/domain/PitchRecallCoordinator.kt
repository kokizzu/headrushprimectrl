package dev.kokizzu.headrushprime.domain

import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

data class ScenePosition(val scene: Int, val state: SceneSide, val rigId: String)

interface MidiCommandTransport {
    val connected: Boolean
    suspend fun sendControlChange(controller: Int, value: Int): Boolean
}

interface SceneStateReader {
    suspend fun currentRigId(): String?
    suspend fun lastScenePosition(): ScenePosition?
}

data class SceneActivationFeedback(
    val confirmed: Boolean,
    val message: String,
    val commandsSent: Int = 0,
)

interface SceneActivationTransport {
    suspend fun activateSceneState(scene: Int, side: SceneSide, expectedRigId: String): SceneActivationFeedback
}

enum class RecallStatus { CONFIRMED, SENT, NEEDS_CALIBRATION, DISCONNECTED }

data class RecallResult(
    val target: RecallTarget,
    val status: RecallStatus,
    val message: String,
    val commandsSent: Int,
)

/** Serializes scene recalls and confirms them only from live readback for the same rig. */
class PitchRecallCoordinator(
    private val midi: MidiCommandTransport,
    private val reader: SceneStateReader?,
    private val pollAttempts: Int = 5,
    private val pollDelayMillis: Long = 100,
    private val pause: suspend (Long) -> Unit = { delay(it) },
    private val remoteActivation: SceneActivationTransport? = null,
) {
    private val mutex = Mutex()

    suspend fun recall(note: Note, playingRoot: Note): RecallResult = mutex.withLock {
        val target = recallTarget(note, playingRoot)
        if (!midi.connected && remoteActivation == null) {
            return@withLock RecallResult(target, RecallStatus.DISCONNECTED, "MIDI and Prime Remote scene control are disconnected", 0)
        }
        val stateReader = reader
            ?: return@withLock RecallResult(
                target,
                RecallStatus.NEEDS_CALIBRATION,
                "Scene feedback is unavailable; live recall is not calibrated",
                0,
            )
        val rigId = stateReader.currentRigId()
            ?: return@withLock RecallResult(
                target,
                RecallStatus.NEEDS_CALIBRATION,
                "The active rig identity could not be read",
                0,
            )
        if (rigId.isBlank()) {
            return@withLock RecallResult(target, RecallStatus.NEEDS_CALIBRATION, "The rig has no stable identity", 0)
        }

        var sent = 0
        var activationMessage: String? = null
        suspend fun activate(scene: Int, side: SceneSide): RecallStatus {
            var before = stateReader.lastScenePosition()
            val alreadyActive = before
            if (alreadyActive?.rigId != rigId && alreadyActive != null) return RecallStatus.NEEDS_CALIBRATION
            if (alreadyActive?.scene == scene && alreadyActive.state == side) return RecallStatus.CONFIRMED

            if (!midi.connected) {
                val remote = remoteActivation ?: return RecallStatus.DISCONNECTED
                if (stateReader.currentRigId() != rigId) return RecallStatus.DISCONNECTED
                val feedback = try {
                    remote.activateSceneState(scene, side, rigId)
                } catch (error: Exception) {
                    activationMessage = error.message ?: "Prime Remote scene activation failed"
                    return if (stateReader.currentRigId() == rigId) RecallStatus.NEEDS_CALIBRATION else RecallStatus.DISCONNECTED
                }
                sent += feedback.commandsSent
                if (!feedback.confirmed) {
                    activationMessage = feedback.message
                    return RecallStatus.NEEDS_CALIBRATION
                }
                val observed = awaitPosition(stateReader, rigId, before)
                if (observed?.scene == scene && observed.state == side) return RecallStatus.CONFIRMED
                activationMessage = "Prime Remote reported success, but live scene readback did not confirm ${scene}${side.label}"
                return if (stateReader.currentRigId() == rigId) RecallStatus.NEEDS_CALIBRATION else RecallStatus.DISCONNECTED
            }

            repeat(2) {
                if (!midi.connected || stateReader.currentRigId() != rigId) return RecallStatus.DISCONNECTED
                if (!midi.sendControlChange(controller = 20 + scene, value = 127)) {
                    return RecallStatus.DISCONNECTED
                }
                sent++
                val observed = awaitPosition(stateReader, rigId, before)
                    ?: return if (stateReader.currentRigId() == rigId) RecallStatus.SENT
                    else RecallStatus.DISCONNECTED
                if (observed.scene == scene && observed.state == side) return RecallStatus.CONFIRMED
                // A second activation is permitted only after readback proves the same scene
                // is on its other side. Any other observation stops the sequence.
                if (observed.scene != scene) return RecallStatus.NEEDS_CALIBRATION
                before = observed
            }
            return RecallStatus.NEEDS_CALIBRATION
        }

        if (target.switchNumber != 3 || target.side != SceneSide.B) {
            when (activate(scene = 3, side = SceneSide.B)) {
                RecallStatus.CONFIRMED -> Unit
                RecallStatus.SENT -> return@withLock RecallResult(
                    target, RecallStatus.SENT, "Neutral scene was sent; readback is unavailable", sent,
                )
                RecallStatus.DISCONNECTED -> return@withLock RecallResult(
                    target, RecallStatus.DISCONNECTED, "Connection changed during recall", sent,
                )
                RecallStatus.NEEDS_CALIBRATION -> return@withLock RecallResult(
                    target,
                    RecallStatus.NEEDS_CALIBRATION,
                    activationMessage ?: "Could not confirm neutral G; stopped before target scene",
                    sent,
                )
            }
        }

        val status = activate(target.switchNumber, target.side)
        val message = activationMessage ?: when (status) {
            RecallStatus.CONFIRMED -> "${note.label} confirmed · Switch ${target.switchNumber}${target.side.label}"
            RecallStatus.SENT -> "MIDI sent; the target state was not confirmed"
            RecallStatus.NEEDS_CALIBRATION -> "Needs calibration · stopped after an unexpected scene state"
            RecallStatus.DISCONNECTED -> "Connection changed during recall"
        }
        RecallResult(target, status, message, sent)
    }

    private suspend fun awaitPosition(
        reader: SceneStateReader,
        rigId: String,
        previous: ScenePosition?,
    ): ScenePosition? {
        repeat(pollAttempts.coerceAtLeast(1)) { index ->
            if (reader.currentRigId() != rigId) return null
            reader.lastScenePosition()?.let { position ->
                if (position.rigId == rigId && position != previous) return position
            }
            if (index + 1 < pollAttempts) pause(pollDelayMillis)
        }
        return null
    }
}
