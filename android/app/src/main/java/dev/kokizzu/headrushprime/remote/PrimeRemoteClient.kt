package dev.kokizzu.headrushprime.remote

import dev.kokizzu.headrushprime.domain.EffectSlot
import dev.kokizzu.headrushprime.domain.EffectsSnapshot
import dev.kokizzu.headrushprime.domain.FootswitchSceneConfig
import dev.kokizzu.headrushprime.domain.PITCH_SCENE_SWITCHES
import dev.kokizzu.headrushprime.domain.RigSceneSnapshot
import dev.kokizzu.headrushprime.domain.SceneBlockAssignment
import dev.kokizzu.headrushprime.domain.SceneBlockMode
import dev.kokizzu.headrushprime.domain.SceneActivationFeedback
import dev.kokizzu.headrushprime.domain.SceneActivationTransport
import dev.kokizzu.headrushprime.domain.ScenePosition
import dev.kokizzu.headrushprime.domain.SceneRigAccess
import dev.kokizzu.headrushprime.domain.SceneSide
import dev.kokizzu.headrushprime.domain.SceneStateConfig
import dev.kokizzu.headrushprime.domain.SceneStateReader
import dev.kokizzu.headrushprime.domain.SlotEvidence
import dev.kokizzu.headrushprime.domain.SlotState
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

data class PrimeConnection(val deviceName: String, val firmware: String, val rigId: String, val rigName: String)

class PrimeRemoteException(message: String, val httpStatus: Int? = null) : Exception(message)

internal const val PRIME_REMOTE_HTTP_TIMEOUT_MILLIS = 10_000

/** Retry a transient read once after an idle timeout; callers must never use this for writes. */
internal fun <T> withOneRemoteReadRetry(block: () -> T): T {
    var firstFailure: IOException? = null
    repeat(2) { attempt ->
        try {
            return block()
        } catch (error: IOException) {
            if (attempt > 0) {
                firstFailure?.let(error::addSuppressed)
                throw error
            }
            firstFailure = error
            try {
                Thread.sleep(150)
            } catch (interrupted: InterruptedException) {
                Thread.currentThread().interrupt()
                error.addSuppressed(interrupted)
                throw error
            }
        }
    }
    error("Remote read retry exhausted without a result")
}

/** Small transport boundary so the remote read path can be exercised without a pedal. */
fun interface PrimeRemoteApi {
    suspend fun properties(path: String): Map<String, Any?>

    suspend fun putProperties(path: String, values: Map<String, Any?>): Boolean = false

    suspend fun callMethod(path: String, method: String, arguments: List<Any?>): Any? = null
}

/** Local HeadRush Remote client. Scene writes are only issued by the reviewed overwrite/restore flow. */
class PrimeRemoteClient(
    host: String,
    private val api: PrimeRemoteApi = HttpPrimeRemoteApi(PrimeWebRemote.normalizedHost(host)),
) : SceneStateReader, SceneRigAccess, SceneActivationTransport {
    val host: String = PrimeWebRemote.normalizedHost(host)
    @Volatile var connectedDeviceName: String? = null
        private set
    @Volatile var connectedFirmware: String? = null
        private set
    @Volatile private var connectedRigId: String? = null

    suspend fun connect(): PrimeConnection = withContext(Dispatchers.IO) {
        val gui = api.properties("/Evil/Gui")
        val name = gui.stringValue("DeviceName").trim()
        val firmware = gui.stringValue("AppVersion").trim()
        if (!name.matches(Regex("(?i)^HeadRush Prime(?:_\\d+)?$"))) {
            throw PrimeRemoteException("Expected the full-size HeadRush Prime; the editor reported '${name.ifBlank { "unknown device" }}'")
        }
        val rigs = api.properties("/Evil/API/Rigs")
        val rigId = rigs.stringValue("loadedID").takeIf { it.isNotBlank() && it != "null" }
            ?: throw PrimeRemoteException("Prime did not report a stable active rig ID")
        val rigName = rigs.stringValue("loadedName").ifBlank { "Unnamed rig" }
        connectedDeviceName = name
        connectedFirmware = firmware
        connectedRigId = rigId
        PrimeConnection(name, firmware, rigId, rigName)
    }

    override suspend fun currentRigId(): String? = withContext(Dispatchers.IO) {
        if (connectedDeviceName == null) return@withContext null
        runCatching {
            val current = api.properties("/Evil/API/Rigs").stringValue("loadedID").takeIf { it.isNotBlank() && it != "null" }
            current?.takeIf { it == connectedRigId }
        }.getOrNull()
    }

    override suspend fun readScenes(): RigSceneSnapshot? = withContext(Dispatchers.IO) {
        runCatching {
            val connection = connect()
            val properties = api.properties("/Evil/Engine/FootSwitch")
            val switches = (1..8).associateWith { number ->
                val required = number in PITCH_SCENE_SWITCHES
                val mode = properties.intProperty("ModeNew$number", required) ?: 0
                val numberOfStates = properties.intProperty("SceneNumberOfStates$number", required) ?: 1
                require(numberOfStates in 1..2) { "Switch $number reported unsupported scene state count $numberOfStates" }
                val activeState = properties.intProperty("SceneState$number", required) ?: 0
                require(activeState in 0..1) { "Switch $number reported unsupported active state $activeState" }
                FootswitchSceneConfig(
                    userLabel = properties.stringProperty("UserFootSwitchText$number", required) ?: "",
                    mode = mode,
                    module = properties.stringProperty("Module$number", required) ?: "",
                    operation = properties.stringProperty("Operation$number", required) ?: "",
                    numberOfStates = numberOfStates,
                    activeState = activeState,
                    a = readSceneState(properties, number, second = false, required = required),
                    b = readSceneState(properties, number, second = true, required = required && numberOfStates == 2),
                )
            }
            if (currentRigId() != connection.rigId) throw PrimeRemoteException("Rig changed while scene assignments were being read")
            RigSceneSnapshot(connection.rigId, connection.rigName, connection.firmware, switches)
        }.getOrNull()
    }

    override suspend fun writeScene(scene: Int, configuration: FootswitchSceneConfig): Boolean = withContext(Dispatchers.IO) {
        if (scene !in 1..8) return@withContext false
        val rigId = currentRigId() ?: return@withContext false
        runCatching {
            val path = "/Evil/Engine/FootSwitch"
            val before = api.properties(path)
            val currentStates = before.intProperty("SceneNumberOfStates$scene", required = true)!!
            var setupStarted = false
            val sceneKeys = setOf(
                "ModeNew$scene", "UserFootSwitchText$scene", "SceneNumberOfStates$scene", "Module$scene", "Operation$scene",
                "SceneState$scene",
                "SceneDoubleSwitch$scene", "State2SceneDoubleSwitch$scene", "ScenePathSwitch$scene", "State2ScenePathSwitch$scene",
                "MacroColour$scene", "State2MacroColour$scene", "SceneMIDIOut$scene", "State2SceneMIDIOut$scene",
            )
            val sceneProperty = Regex("^(State2)?Scene${scene}_[0-9]+_Mode$")
            val presetProperty = Regex("^(State2)?Scene${scene}Slot[0-9]+Preset$")
            val originalValues = before.filterKeys { it in sceneKeys || sceneProperty.matches(it) || presetProperty.matches(it) }

            suspend fun rollbackSetup(): Boolean {
                if (!setupStarted || currentRigId() != rigId || originalValues.isEmpty()) return false
                if (!api.putProperties(path, originalValues)) return false
                repeat(10) { attempt ->
                    if (attempt > 0) delay(100)
                    if (currentRigId() != rigId) return false
                    val readback = api.properties(path)
                    if (originalValues.all { (key, value) -> readback[key] == value }) return true
                }
                return false
            }

            try {
            if (configuration.numberOfStates == 2 && currentStates < 2) {
                if (before.intProperty("ModeNew$scene", required = true) != 2) {
                    val firstState = buildMap<String, Any?> {
                        put("ModeNew$scene", 2)
                        put("UserFootSwitchText$scene", configuration.userLabel)
                        put("SceneNumberOfStates$scene", 1)
                        put("Module$scene", configuration.module)
                        put("Operation$scene", configuration.operation)
                        writeState(scene, "", configuration.a)
                    }
                    setupStarted = true
                    if (currentRigId() != rigId || !api.putProperties(path, firstState)) {
                        throw PrimeRemoteException("Prime did not accept switch $scene as a one-state scene")
                    }
                    var firstStateReady = false
                    for (attempt in 0 until 10) {
                        if (attempt > 0) delay(100)
                        if (currentRigId() != rigId) throw PrimeRemoteException("Active rig changed while switch $scene was being prepared")
                        val readback = api.properties(path)
                        if (readback.intProperty("ModeNew$scene", required = true) == 2 &&
                            readback.intProperty("SceneNumberOfStates$scene", required = true) == 1) {
                            firstStateReady = true
                            break
                        }
                    }
                    if (!firstStateReady) throw PrimeRemoteException("Prime did not confirm the first scene state on switch $scene")
                }
                if (currentRigId() != rigId) throw PrimeRemoteException("Active rig changed before adding state B to switch $scene")
                setupStarted = true
                val created = api.callMethod(path, "createNewSceneState", listOf(scene - 1, 0))
                if (created == false) throw PrimeRemoteException("Prime refused to create state B on switch $scene")
                if (currentRigId() != rigId || !api.putProperties(path, mapOf("SceneNumberOfStates$scene" to 2))) {
                    throw PrimeRemoteException("Prime did not accept the two-state assignment for switch $scene")
                }
                var secondStateReady = false
                for (attempt in 0 until 10) {
                    if (attempt > 0) delay(100)
                    if (currentRigId() != rigId) throw PrimeRemoteException("Active rig changed while state B was being created on switch $scene")
                    val readback = api.properties(path)
                    if ((readback.intProperty("SceneNumberOfStates$scene", required = true) ?: 0) >= 2) {
                        secondStateReady = true
                        break
                    }
                }
                if (!secondStateReady) throw PrimeRemoteException("Prime did not confirm state B on switch $scene")
            }
            val properties = buildMap<String, Any?> {
                put("ModeNew$scene", configuration.mode)
                put("UserFootSwitchText$scene", configuration.userLabel)
                put("SceneNumberOfStates$scene", configuration.numberOfStates)
                put("SceneState$scene", configuration.activeState)
                put("Module$scene", configuration.module)
                put("Operation$scene", configuration.operation)
                if (configuration.mode == 2) {
                    writeState(scene, "", configuration.a)
                    if (configuration.numberOfStates == 2) writeState(scene, "State2", configuration.b)
                }
            }
            if (currentRigId() != rigId) return@withContext false
            if (!api.putProperties(path, properties)) throw PrimeRemoteException("Prime rejected the scene write on switch $scene")
            currentRigId() == rigId
            } catch (error: Exception) {
                if (setupStarted) {
                    val restored = runCatching { rollbackSetup() }.getOrDefault(false)
                    if (!restored) throw PrimeRemoteException("${error.message}; original switch $scene assignment could not be confirmed after rollback")
                    throw PrimeRemoteException("${error.message}; original switch $scene assignment was restored")
                }
                throw error
            }
        }.getOrDefault(false)
    }

    override suspend fun saveRig(): Boolean = withContext(Dispatchers.IO) {
        val rigId = currentRigId() ?: return@withContext false
        runCatching {
            val result = api.callMethod("/Evil/API/Rigs", "saveRig", emptyList())
            result != false && currentRigId() == rigId
        }.getOrDefault(false)
    }

    override suspend fun lastScenePosition(): ScenePosition? = withContext(Dispatchers.IO) {
        val rigId = currentRigId() ?: return@withContext null
        val footswitch = runCatching { api.properties("/Evil/Engine/FootSwitch") }.getOrNull() ?: return@withContext null
        val scene = footswitch.intValue("LastScene") ?: return@withContext null
        val state = footswitch.intValue("LastSceneState") ?: return@withContext null
        val side = SceneSide.fromState(state) ?: return@withContext null
        if (scene !in 0..7) return@withContext null
        if (currentRigId() != rigId) return@withContext null
        ScenePosition(scene + 1, side, rigId)
    }

    suspend fun pressFootswitch(switchNumber: Int, expectedRigId: String): SceneActivationFeedback = withContext(Dispatchers.IO) {
        if (switchNumber !in 1..8) return@withContext SceneActivationFeedback(false, "Footswitch must be 1 through 8")
        try {
            val connection = connect()
            if (connection.rigId != expectedRigId) throw PrimeRemoteException("Active rig changed before footswitch press")
            val path = "/Evil/Engine/FootSwitch"
            val before = api.properties(path)
            val mode = before.intProperty("ModeNew$switchNumber", required = true) ?: 0
            if (mode != 2) throw PrimeRemoteException("Switch $switchNumber is not configured as a scene switch")
            val stateCount = before.intProperty("SceneNumberOfStates$switchNumber", required = true) ?: 1
            if (stateCount !in 1..2) throw PrimeRemoteException("Switch $switchNumber has an unsupported scene state count")
            if (currentRigId() != expectedRigId) throw PrimeRemoteException("Active rig changed before footswitch press; no command was sent")

            val lastScene = before.intValue("LastScene") ?: -1
            val lastSide = before.intValue("LastSceneState") ?: -1
            val storedState = before.intProperty("SceneState$switchNumber", required = true) ?: 0
            if (storedState !in 0..1) throw PrimeRemoteException("Switch $switchNumber has an unsupported remembered state")
            val currentState = if (lastScene == switchNumber - 1 && lastSide in 0..1) lastSide else storedState
            val sameSceneActive = if (lastScene == switchNumber - 1) {
                lastSide == currentState
            } else {
                lastScene < 0 && before["SceneActive$switchNumber"] == true
            }
            val targetState = if (stateCount == 2 && sameSceneActive) 1 - currentState else storedState
            val side = SceneSide.fromState(targetState) ?: throw PrimeRemoteException("Switch $switchNumber has no readable target state")
            activateSceneState(switchNumber, side, expectedRigId)
        } catch (error: Exception) {
            SceneActivationFeedback(false, error.message ?: "Prime Remote footswitch press failed")
        }
    }

    override suspend fun activateSceneState(
        scene: Int,
        side: SceneSide,
        expectedRigId: String,
    ): SceneActivationFeedback = withContext(Dispatchers.IO) {
        var commandsSent = 0
        if (scene !in 1..8) return@withContext SceneActivationFeedback(false, "Footswitch must be 1 through 8")
        try {
            val connection = connect()
            if (connection.rigId != expectedRigId) throw PrimeRemoteException("Active rig changed before scene activation")
            val path = "/Evil/Engine/FootSwitch"
            var observed = api.properties(path)
            val mode = observed.intProperty("ModeNew$scene", required = true)
            val count = observed.intProperty("SceneNumberOfStates$scene", required = true)
            if (mode != 2) throw PrimeRemoteException("Switch $scene is not configured as a scene switch")
            if (side == SceneSide.B && count != 2) throw PrimeRemoteException("Switch $scene does not have a state B")
            if (currentRigId() != expectedRigId) throw PrimeRemoteException("Active rig changed before scene activation; no command was sent")

            val targetState = side.stateValue
            fun activeSwitches(snapshot: Map<String, Any?>): List<Int> = (1..8).filter { snapshot["SceneActive$it"] == true }
            fun isConfirmed(snapshot: Map<String, Any?>): Boolean {
                if (snapshot.intValue("SceneState$scene") != targetState) return false
                val last = snapshot.intValue("LastScene") ?: -1
                val lastSide = snapshot.intValue("LastSceneState") ?: -1
                return if (last >= 0) last == scene - 1 && lastSide == targetState
                else activeSwitches(snapshot) == listOf(scene)
            }
            fun confirmed(snapshot: Map<String, Any?>) = SceneActivationFeedback(
                true,
                "Switch $scene${side.label} confirmed by Prime readback",
                commandsSent,
            )
            fun unconfirmed(snapshot: Map<String, Any?>, message: String) = SceneActivationFeedback(
                false,
                message,
                commandsSent,
            )
            suspend fun readCurrent(): Map<String, Any?> {
                if (currentRigId() != expectedRigId) throw PrimeRemoteException("Active rig changed during scene activation")
                val readback = api.properties(path)
                if (currentRigId() != expectedRigId) throw PrimeRemoteException("Active rig changed during scene activation")
                return readback
            }
            suspend fun write(values: Map<String, Any?>): Boolean {
                if (currentRigId() != expectedRigId) throw PrimeRemoteException("Active rig changed before scene control")
                commandsSent++
                return api.putProperties(path, values)
            }

            if (isConfirmed(observed)) return@withContext confirmed(observed)

            suspend fun selectRequestedSide(): Boolean {
                if (observed.intValue("SceneState$scene") != targetState) {
                    if (!write(mapOf("SceneState$scene" to targetState))) return false
                    repeat(10) { attempt ->
                        if (attempt > 0) delay(100)
                        observed = readCurrent()
                        if (isConfirmed(observed)) return true
                    }
                }
                return isConfirmed(observed)
            }

            suspend fun activateOnce(): SceneActivationFeedback? {
                val beforeLast = observed.intValue("LastScene") ?: -1
                val beforeSide = observed.intValue("LastSceneState") ?: -1
                if (!write(mapOf("SceneActive$scene" to false))) {
                    return unconfirmed(observed, "Prime rejected release of switch $scene; no activation was sent")
                }
                for (attempt in 0 until 10) {
                    if (attempt > 0) delay(100)
                    observed = readCurrent()
                    if (observed["SceneActive$scene"] == false) break
                }
                if (observed["SceneActive$scene"] != false) {
                    return unconfirmed(observed, "Prime did not confirm release of switch $scene; no activation was sent")
                }
                if (!write(mapOf("SceneActive$scene" to true))) {
                    return unconfirmed(observed, "Prime rejected activation of switch $scene; readback is unconfirmed")
                }
                for (attempt in 0 until 20) {
                    if (attempt > 0) delay(100)
                    observed = readCurrent()
                    if (isConfirmed(observed)) return confirmed(observed)
                    val last = observed.intValue("LastScene") ?: -1
                    val lastSide = observed.intValue("LastSceneState") ?: -1
                    val positionChanged = last != beforeLast || lastSide != beforeSide
                    if (positionChanged && last >= 0 && last != scene - 1) {
                        val actualSide = if (lastSide == 0) "A" else "B"
                        return unconfirmed(observed, "Prime activated unexpected scene ${last + 1}$actualSide while requesting switch ${scene}${side.label}; no further command was sent")
                    }
                    if (last == scene - 1 && observed["SceneActive$scene"] == true) break
                    if (last < 0 && activeSwitches(observed) == listOf(scene)) break
                }
                val last = observed.intValue("LastScene") ?: -1
                val selected = last == scene - 1 || (last < 0 && activeSwitches(observed) == listOf(scene))
                if (!selected) return unconfirmed(observed, "Prime did not confirm activation of switch $scene; no scene-side change was sent")
                return null
            }

            if (observed["SceneActive$scene"] == true && selectRequestedSide()) {
                return@withContext confirmed(observed)
            }
            val firstAttempt = activateOnce()
            if (firstAttempt != null) return@withContext firstAttempt
            if (isConfirmed(observed)) return@withContext confirmed(observed)
            if (selectRequestedSide()) return@withContext confirmed(observed)

            val secondAttempt = activateOnce()
            if (secondAttempt != null) return@withContext secondAttempt
            if (isConfirmed(observed)) return@withContext confirmed(observed)
            unconfirmed(observed, "Prime readback did not confirm switch ${scene}${side.label}; stopped without another press")
        } catch (error: Exception) {
            SceneActivationFeedback(false, error.message ?: "Prime Remote scene activation failed", commandsSent)
        }
    }

    suspend fun readEffects(): EffectsSnapshot = withContext(Dispatchers.IO) {
        val connection = connect()
        val chain = api.properties("/Evil/Engine/Patch/Chain")
        val blockTypes = api.properties("/Evil/API/Blocks")
        val modules = blockTypes["ModuleTypes"] as? List<*>
        val slots = (1..14).map { slot ->
            val rawType = chain["ModuleType$slot"]
            val blockName = resolveModuleName(rawType, modules)
            if (blockName.equals("Empty Slot", ignoreCase = true) || blockName.equals("Empty", ignoreCase = true)) {
                EffectSlot(slot, "Empty", SlotState.EMPTY, SlotEvidence.CONFIRMED)
            } else if (blockName == null) {
                EffectSlot(slot, null, SlotState.UNKNOWN, SlotEvidence.UNKNOWN)
            } else {
                val blockPath = URLEncoder.encode(blockName.replace(' ', '_'), Charsets.UTF_8.name()).replace("+", "%20")
                val block = runCatching { api.properties("/Evil/Engine/Patch/$blockPath") }.getOrNull()
                val state = block?.let(::readBypassState)
                if (state == null) EffectSlot(slot, blockName, SlotState.UNKNOWN, SlotEvidence.UNKNOWN)
                else EffectSlot(slot, blockName, state, SlotEvidence.CONFIRMED)
            }
        }
        if (currentRigId() != connection.rigId) throw PrimeRemoteException("Rig changed while effect sync was reading it; retry sync")
        EffectsSnapshot(
            rigId = connection.rigId,
            rigName = connection.rigName,
            firmware = connection.firmware,
            deviceName = connection.deviceName,
            slots = slots,
        )
    }

    suspend fun setEffectState(slotNumber: Int, desiredState: SlotState, expectedRigId: String): EffectsSnapshot = withContext(Dispatchers.IO) {
        require(slotNumber in 1..14) { "Effect slot must be 1 through 14" }
        require(desiredState == SlotState.ON || desiredState == SlotState.OFF) { "Effect state must be ON or OFF" }
        require(expectedRigId.isNotBlank()) { "A confirmed active rig is required" }

        val connection = connect()
        require(connection.rigId == expectedRigId) { "Active rig changed before the effect command; sync again" }
        val before = readEffects()
        require(before.rigId == expectedRigId) { "Active rig changed while effect state was read" }
        val slot = before.slots[slotNumber - 1]
        require(slot.name != null && slot.evidence == SlotEvidence.CONFIRMED && (slot.state == SlotState.ON || slot.state == SlotState.OFF)) {
            "Effect slot $slotNumber is not a confirmed populated slot"
        }
        if (slot.state == desiredState) return@withContext before

        val pathPart = URLEncoder.encode(slot.name.replace(' ', '_'), Charsets.UTF_8.name()).replace("+", "%20")
        val path = "/Evil/Engine/Patch/$pathPart"
        val properties = api.properties(path)
        val control = effectControl(properties)
            ?: throw PrimeRemoteException("${slot.name} exposes no unambiguous on/off property; no change was sent")
        if (currentRigId() != expectedRigId) throw PrimeRemoteException("Active rig changed before the effect command; no change was sent")
        val value = if (control.bypass) desiredState == SlotState.OFF else desiredState == SlotState.ON
        if (!api.putProperties(path, mapOf(control.key to value))) throw PrimeRemoteException("Prime rejected the effect change; no readback was confirmed")

        var latest: EffectsSnapshot? = null
        repeat(5) { attempt ->
            if (attempt > 0) delay(100)
            if (currentRigId() != expectedRigId) throw PrimeRemoteException("Active rig changed while the effect state was being verified")
            val readback = readEffects()
            if (readback.rigId != expectedRigId) throw PrimeRemoteException("Active rig changed while the effect state was being verified")
            latest = readback
            val actual = readback.slots[slotNumber - 1]
            if (actual.evidence == SlotEvidence.CONFIRMED && actual.state == desiredState) return@withContext readback
        }
        val actual = latest?.slots?.get(slotNumber - 1)?.state?.name?.lowercase() ?: "unavailable"
        throw PrimeRemoteException("Requested ${slot.name} ${desiredState.name.lowercase()}, but readback is $actual; check the pedal before trying again")
    }

    fun disconnect() {
        connectedDeviceName = null
        connectedFirmware = null
        connectedRigId = null
    }

    private fun resolveModuleName(raw: Any?, modules: List<*>?): String? = when (raw) {
        is String -> raw.takeIf { it.isNotBlank() && it != "null" }
        is Number -> {
            val index = raw.toInt()
            if (modules != null && index in modules.indices) (modules[index] as? String)?.takeIf { it.isNotBlank() }
            else null
        }
        else -> null
    }

    private fun Map<String, Any?>.stringValue(key: String): String = this[key]?.toString().orEmpty()

    private fun Map<String, Any?>.intValue(key: String): Int? = when (val value = this[key]) {
        is Number -> value.toInt()
        is String -> value.toIntOrNull()
        else -> null
    }

    private fun Map<String, Any?>.intProperty(key: String, required: Boolean): Int? {
        val value = intValue(key)
        if (required && value == null) throw PrimeRemoteException("Prime scene read is missing $key")
        return value
    }

    private fun Map<String, Any?>.stringProperty(key: String, required: Boolean): String? {
        if (required && !containsKey(key)) throw PrimeRemoteException("Prime scene read is missing $key")
        return this[key]?.toString()
    }

    private fun readSceneState(
        properties: Map<String, Any?>,
        scene: Int,
        second: Boolean,
        required: Boolean,
    ): SceneStateConfig {
        val blocks = (1..14).map { slot ->
            val modeKey = if (second) "State2Scene${scene}_${slot}_Mode" else "Scene${scene}_${slot}_Mode"
            val effectKey = if (second) "State2Scene${scene}_${slot}_Effect" else "Scene${scene}_${slot}_Effect"
            val presetKey = if (second) "State2Scene${scene}Slot${slot}Preset" else "Scene${scene}Slot${slot}Preset"
            val mode = properties.intProperty(modeKey, required) ?: 0
            val apiMode = SceneBlockMode.entries.firstOrNull { it.apiValue == mode }
                ?: throw PrimeRemoteException("Prime reported unsupported mode $modeKey=$mode")
            val blockId = properties.stringProperty(effectKey, required) ?: "Empty Slot"
            val preset = properties.stringProperty(presetKey, required)?.takeUnless {
                it.isBlank() || it.equals("No Preset", ignoreCase = true) || it == "--"
            }
            SceneBlockAssignment(slot, blockId, preset, apiMode)
        }
        val colour = properties.intProperty(if (second) "State2MacroColour$scene" else "MacroColour$scene", required) ?: 0
        val doubleSwitch = properties.intProperty(if (second) "State2SceneDoubleSwitch$scene" else "SceneDoubleSwitch$scene", required) ?: 0
        val pathSwitch = properties.intProperty(if (second) "State2ScenePathSwitch$scene" else "ScenePathSwitch$scene", required) ?: 0
        val midiOut = properties.stringProperty(if (second) "State2SceneMIDIOut$scene" else "SceneMIDIOut$scene", required)
            ?.takeUnless { it.isBlank() || it == "--" }
        return SceneStateConfig(
            label = properties.stringProperty("UserFootSwitchText$scene", required) ?: "",
            blocks = blocks,
            // Scene MIDI action presets are referenced by name and left untouched by this operation.
            midiActions = emptyList(),
            midiOutPresetName = midiOut,
            macroColour = colour,
            doubleSwitch = doubleSwitch,
            pathSwitch = pathSwitch,
        )
    }

    private fun MutableMap<String, Any?>.writeState(scene: Int, prefix: String, state: SceneStateConfig) {
        val statePrefix = if (prefix.isEmpty()) "" else "State2"
        val key = { suffix: String -> "$statePrefix$suffix$scene" }
        put(key("SceneMIDIOut"), state.midiOutPresetName ?: "--")
        put(key("MacroColour"), state.macroColour)
        put(key("SceneDoubleSwitch"), state.doubleSwitch)
        put(key("ScenePathSwitch"), state.pathSwitch)
        state.blocks.forEach { block ->
            val base = if (statePrefix.isEmpty()) "Scene${scene}_${block.slot}" else "State2Scene${scene}_${block.slot}"
            put("${base}_Mode", block.mode.apiValue)
            val preset = if (statePrefix.isEmpty()) "Scene${scene}Slot${block.slot}Preset" else "State2Scene${scene}Slot${block.slot}Preset"
            put(preset, block.presetId ?: "No Preset")
        }
    }

    private fun readBypassState(properties: Map<String, Any?>): SlotState? {
        val bypassKeys = listOf("Bypass", "Bypassed", "IsBypassed")
        bypassKeys.firstNotNullOfOrNull { key -> properties[key] as? Boolean }?.let {
            return if (it) SlotState.OFF else SlotState.ON
        }
        val enabledKeys = listOf("Enabled", "Enable", "On", "Active")
        val values = enabledKeys.mapNotNull { key -> (properties[key] as? Boolean)?.let { key to it } }
        if (values.size == 1) return if (values.single().second) SlotState.ON else SlotState.OFF
        return null
    }

    private data class EffectControl(val key: String, val bypass: Boolean)

    private fun effectControl(properties: Map<String, Any?>): EffectControl? {
        listOf("Bypass", "Bypassed", "IsBypassed").firstOrNull { properties[it] is Boolean }?.let {
            return EffectControl(it, bypass = true)
        }
        val enabled = listOf("Enabled", "Enable", "On", "Active").filter { properties[it] is Boolean }
        return enabled.singleOrNull()?.let { EffectControl(it, bypass = false) }
    }
}

private class HttpPrimeRemoteApi(private val host: String) : PrimeRemoteApi {
    override suspend fun properties(path: String): Map<String, Any?> = withContext(Dispatchers.IO) {
        request("/object-properties$path")
    }

    override suspend fun putProperties(path: String, values: Map<String, Any?>): Boolean = withContext(Dispatchers.IO) {
        request("/object-properties$path", "PUT", values.toJsonObject())
        true
    }

    override suspend fun callMethod(path: String, method: String, arguments: List<Any?>): Any? = withContext(Dispatchers.IO) {
        val body = JSONObject().put("arguments", JSONArray().apply { arguments.forEach { put(it) } })
        request("/object-method$path/$method", "POST", body)["methodReturnValue"]
    }

    // Reads are idempotent; PUT/POST requests are never automatically replayed.
    private fun request(endpoint: String, method: String = "GET", body: JSONObject? = null): Map<String, Any?> =
        if (method == "GET") withOneRemoteReadRetry { requestOnce(endpoint, method, body) }
        else requestOnce(endpoint, method, body)

    private fun requestOnce(endpoint: String, method: String, body: JSONObject?): Map<String, Any?> {
        val connection = URL("http://$host/api/v1$endpoint").openConnection() as HttpURLConnection
        connection.connectTimeout = PRIME_REMOTE_HTTP_TIMEOUT_MILLIS
        connection.readTimeout = PRIME_REMOTE_HTTP_TIMEOUT_MILLIS
        connection.instanceFollowRedirects = false
        connection.requestMethod = method
        connection.setRequestProperty("Accept", "application/json")
        if (body != null) {
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
        }
        try {
            if (body != null) {
                connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            }
            val status = connection.responseCode
            if (status == 401) throw PrimeRemoteException("Prime requires on-pedal approval. Approve the local connection on its screen, then retry.", status)
            if (status == 403) throw PrimeRemoteException("HeadRush Remote is off or access is denied. Enable Remote in Prime Wi-Fi settings.", status)
            if (status !in 200..299) throw PrimeRemoteException("Prime Remote returned HTTP $status for $endpoint", status)
            val body = connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            if (body.isBlank()) return emptyMap()
            return try { JSONObject(body).toPropertyMap() } catch (error: Exception) {
                throw PrimeRemoteException("Prime Remote returned invalid JSON for $endpoint: ${error.message}", status)
            }
        } finally {
            connection.disconnect()
        }
    }

    private fun JSONObject.toPropertyMap(): Map<String, Any?> = buildMap {
        val names = keys()
        while (names.hasNext()) {
            val key = names.next()
            put(key, opt(key).toPropertyValue())
        }
    }

    private fun Any?.toPropertyValue(): Any? = when (this) {
        JSONObject.NULL -> null
        is JSONObject -> toPropertyMap()
        is JSONArray -> (0 until length()).map { opt(it).toPropertyValue() }
        else -> this
    }

    private fun Map<String, Any?>.toJsonObject() = JSONObject().apply {
        entries.forEach { (key, value) -> put(key, value.toJsonValue()) }
    }

    private fun Any?.toJsonValue(): Any = when (this) {
        null -> JSONObject.NULL
        is Map<*, *> -> buildMap {
            this@toJsonValue.entries.forEach { (key, value) -> if (key is String) put(key, value.toJsonValue()) }
        }.let { JSONObject().apply { it.forEach { (key, value) -> put(key, value) } } }
        is Iterable<*> -> JSONArray().apply { this@toJsonValue.forEach { put(it.toJsonValue()) } }
        else -> this
    }
}
