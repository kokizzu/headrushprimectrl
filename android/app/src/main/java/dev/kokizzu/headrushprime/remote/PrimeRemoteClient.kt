package dev.kokizzu.headrushprime.remote

import android.net.Uri
import dev.kokizzu.headrushprime.domain.EffectSlot
import dev.kokizzu.headrushprime.domain.EffectsSnapshot
import dev.kokizzu.headrushprime.domain.ScenePosition
import dev.kokizzu.headrushprime.domain.SceneSide
import dev.kokizzu.headrushprime.domain.SceneStateReader
import dev.kokizzu.headrushprime.domain.SlotEvidence
import dev.kokizzu.headrushprime.domain.SlotState
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

data class PrimeConnection(val deviceName: String, val firmware: String, val rigId: String, val rigName: String)

class PrimeRemoteException(message: String, val httpStatus: Int? = null) : Exception(message)

/** Read-only client for the local HeadRush Remote API. Every call is explicit and GET-only. */
class PrimeRemoteClient(host: String) : SceneStateReader {
    val host: String = PrimeWebRemote.normalizedHost(host)
    @Volatile var connectedDeviceName: String? = null
        private set
    @Volatile var connectedFirmware: String? = null
        private set
    @Volatile private var connectedRigId: String? = null

    suspend fun connect(): PrimeConnection = withContext(Dispatchers.IO) {
        val gui = properties("/Evil/Gui")
        val name = gui.optString("DeviceName").trim()
        val firmware = gui.optString("AppVersion").trim()
        if (!name.equals("HeadRush Prime", ignoreCase = true)) {
            throw PrimeRemoteException("Expected the full-size HeadRush Prime; the editor reported '${name.ifBlank { "unknown device" }}'")
        }
        val rigs = properties("/Evil/API/Rigs")
        val rigId = rigs.optString("loadedID").takeIf { it.isNotBlank() && it != "null" }
            ?: throw PrimeRemoteException("Prime did not report a stable active rig ID")
        val rigName = rigs.optString("loadedName").ifBlank { "Unnamed rig" }
        connectedDeviceName = name
        connectedFirmware = firmware
        connectedRigId = rigId
        PrimeConnection(name, firmware, rigId, rigName)
    }

    override suspend fun currentRigId(): String? = withContext(Dispatchers.IO) {
        if (connectedDeviceName == null) return@withContext null
        runCatching {
            val current = properties("/Evil/API/Rigs").optString("loadedID").takeIf { it.isNotBlank() && it != "null" }
            current?.takeIf { it == connectedRigId }
        }.getOrNull()
    }

    override suspend fun lastScenePosition(): ScenePosition? = withContext(Dispatchers.IO) {
        val rigId = currentRigId() ?: return@withContext null
        val footswitch = runCatching { properties("/Evil/Engine/FootSwitch") }.getOrNull() ?: return@withContext null
        val scene = footswitch.intValue("LastScene") ?: return@withContext null
        val state = footswitch.intValue("LastSceneState") ?: return@withContext null
        val side = SceneSide.fromState(state) ?: return@withContext null
        if (scene !in 0..5) return@withContext null
        if (currentRigId() != rigId) return@withContext null
        ScenePosition(scene + 1, side, rigId)
    }

    suspend fun readEffects(): EffectsSnapshot = withContext(Dispatchers.IO) {
        val connection = connect()
        val chain = properties("/Evil/Engine/Patch/Chain")
        val blockTypes = properties("/Evil/API/Blocks")
        val modules = blockTypes.optJSONArray("ModuleTypes")
        val slots = (1..14).map { slot ->
            val rawType = chain.opt("ModuleType$slot")
            val blockName = resolveModuleName(rawType, modules)
            if (blockName.equals("Empty Slot", ignoreCase = true) || blockName.equals("Empty", ignoreCase = true)) {
                EffectSlot(slot, "Empty", SlotState.EMPTY, SlotEvidence.CONFIRMED)
            } else if (blockName == null) {
                EffectSlot(slot, null, SlotState.UNKNOWN, SlotEvidence.UNKNOWN)
            } else {
                val block = runCatching { properties("/Evil/Engine/Patch/${Uri.encode(blockName.replace(' ', '_'))}") }.getOrNull()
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

    fun disconnect() {
        connectedDeviceName = null
        connectedFirmware = null
        connectedRigId = null
    }

    private fun properties(path: String): JSONObject = request("/object-properties$path")

    private fun request(endpoint: String): JSONObject {
        val connection = URL("http://$host/api/v1$endpoint").openConnection() as HttpURLConnection
        connection.connectTimeout = 1800
        connection.readTimeout = 1800
        connection.instanceFollowRedirects = false
        connection.requestMethod = "GET"
        connection.setRequestProperty("Accept", "application/json")
        try {
            val status = connection.responseCode
            if (status == 401) throw PrimeRemoteException("Prime requires on-pedal approval. Approve the local connection on its screen, then retry.", status)
            if (status == 403) throw PrimeRemoteException("HeadRush Remote is off or access is denied. Enable Remote in Prime Wi-Fi settings.", status)
            if (status !in 200..299) throw PrimeRemoteException("Prime Remote returned HTTP $status for $endpoint", status)
            val body = connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            return try { JSONObject(body) } catch (error: Exception) {
                throw PrimeRemoteException("Prime Remote returned invalid JSON for $endpoint: ${error.message}", status)
            }
        } finally {
            connection.disconnect()
        }
    }

    private fun resolveModuleName(raw: Any?, modules: JSONArray?): String? = when (raw) {
        is String -> raw.takeIf { it.isNotBlank() && it != "null" }
        is Number -> {
            val index = raw.toInt()
            if (modules != null && index in 0 until modules.length()) modules.optString(index).takeIf { it.isNotBlank() }
            else null
        }
        else -> null
    }

    private fun JSONObject.intValue(key: String): Int? = when (val value = opt(key)) {
        is Number -> value.toInt()
        is String -> value.toIntOrNull()
        else -> null
    }

    private fun readBypassState(properties: JSONObject): SlotState? {
        val bypassKeys = listOf("Bypass", "Bypassed", "IsBypassed")
        bypassKeys.firstNotNullOfOrNull { key -> properties.opt(key) as? Boolean }?.let {
            return if (it) SlotState.OFF else SlotState.ON
        }
        val enabledKeys = listOf("Enabled", "Enable", "On", "Active")
        val values = enabledKeys.mapNotNull { key -> (properties.opt(key) as? Boolean)?.let { key to it } }
        if (values.size == 1) return if (values.single().second) SlotState.ON else SlotState.OFF
        return null
    }
}
