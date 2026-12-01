package dev.kokizzu.headrushprime.data

import android.content.Context
import dev.kokizzu.headrushprime.domain.FootswitchSceneConfig
import dev.kokizzu.headrushprime.domain.RigSceneSnapshot
import dev.kokizzu.headrushprime.domain.SceneBackup
import dev.kokizzu.headrushprime.domain.SceneBackupStore
import dev.kokizzu.headrushprime.domain.SceneBlockAssignment
import dev.kokizzu.headrushprime.domain.SceneBlockMode
import dev.kokizzu.headrushprime.domain.SceneMidiAction
import dev.kokizzu.headrushprime.domain.SceneStateConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.time.Instant

/** Internal durable backup store with temp-file + atomic replacement and exact reopen checks. */
class SceneBackupFileStore(context: Context) : SceneBackupStore {
    private val directory = File(context.applicationContext.filesDir, "scene-backups")

    override suspend fun write(backup: SceneBackup): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            require(backup.id.matches(Regex("[A-Za-z0-9-]{1,80}")))
            check(directory.exists() || directory.mkdirs())
            val target = File(directory, "${backup.id}.json")
            val temporary = File(directory, "${backup.id}.json.tmp")
            FileOutputStream(temporary).use { stream ->
                stream.write(backup.toJson().toString().toByteArray(Charsets.UTF_8))
                stream.fd.sync()
            }
            try {
                Files.move(temporary.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            } catch (_: Exception) {
                Files.move(temporary.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
            true
        }.getOrDefault(false)
    }

    override suspend fun read(id: String): SceneBackup? = withContext(Dispatchers.IO) {
        runCatching {
            require(id.matches(Regex("[A-Za-z0-9-]{1,80}")))
            val target = File(directory, "$id.json")
            if (!target.isFile) return@runCatching null
            JSONObject(target.readText(Charsets.UTF_8)).toBackup()
        }.getOrNull()
    }

    override suspend fun latestForRig(rigId: String): SceneBackup? = withContext(Dispatchers.IO) {
        if (!directory.isDirectory) return@withContext null
        directory.listFiles { file -> file.isFile && file.name.endsWith(".json") }
            ?.asSequence()
            ?.mapNotNull { file -> runCatching { JSONObject(file.readText(Charsets.UTF_8)).toBackup() }.getOrNull() }
            ?.filter { it.snapshot.rigId == rigId }
            ?.maxByOrNull { it.createdAt }
    }

    override suspend fun findIdentical(snapshot: RigSceneSnapshot): SceneBackup? = withContext(Dispatchers.IO) {
        if (!directory.isDirectory) return@withContext null
        directory.listFiles { file -> file.isFile && file.name.endsWith(".json") }
            ?.asSequence()
            ?.mapNotNull { file -> runCatching { JSONObject(file.readText(Charsets.UTF_8)).toBackup() }.getOrNull() }
            ?.filter { it.snapshot == snapshot }
            ?.maxByOrNull { it.createdAt }
    }

    override suspend fun delete(id: String): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            require(id.matches(Regex("[A-Za-z0-9-]{1,80}")))
            val target = File(directory, "$id.json")
            val recoveryMarker = File(directory, "$id.recovery")
            !recoveryMarker.exists() && (!target.exists() || target.delete())
        }.getOrDefault(false)
    }

    override suspend fun protectForRecovery(id: String): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            require(id.matches(Regex("[A-Za-z0-9-]{1,80}")))
            check(File(directory, "$id.json").isFile) { "Backup $id is missing" }
            check(directory.exists() || directory.mkdirs())
            val target = File(directory, "$id.recovery")
            val temporary = File(directory, "$id.recovery.tmp")
            FileOutputStream(temporary).use { stream ->
                stream.write("$id\n".toByteArray(Charsets.UTF_8))
                stream.fd.sync()
            }
            try {
                Files.move(temporary.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            } catch (_: Exception) {
                Files.move(temporary.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
            true
        }.getOrDefault(false)
    }

    override suspend fun releaseRecoveryProtection(id: String): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            require(id.matches(Regex("[A-Za-z0-9-]{1,80}")))
            val target = File(directory, "$id.recovery")
            !target.exists() || target.delete()
        }.getOrDefault(false)
    }

    private fun SceneBackup.toJson() = JSONObject()
        .put("schema", 1)
        .put("id", id)
        .put("createdAt", createdAt.toString())
        .put("snapshot", snapshot.toJson())

    private fun RigSceneSnapshot.toJson() = JSONObject()
        .put("rigId", rigId)
        .put("rigName", rigName)
        .put("firmware", firmware)
        .put("switches", JSONArray().apply {
            (1..8).forEach { scene ->
                val config = switches.getValue(scene)
                put(JSONObject()
                    .put("scene", scene)
                    .put("userLabel", config.userLabel)
                    .put("mode", config.mode)
                    .put("module", config.module)
                    .put("operation", config.operation)
                    .put("numberOfStates", config.numberOfStates)
                    .put("activeState", config.activeState)
                    .put("a", config.a.toJson())
                    .put("b", config.b.toJson()))
            }
        })

    private fun SceneStateConfig.toJson() = JSONObject()
        .put("label", label)
        .put("midiOutPresetName", midiOutPresetName)
        .put("macroColour", macroColour)
        .put("doubleSwitch", doubleSwitch)
        .put("pathSwitch", pathSwitch)
        .put("blocks", JSONArray().apply {
            blocks.forEach {
                put(JSONObject()
                    .put("slot", it.slot)
                    .put("blockId", it.blockId)
                    .put("presetId", it.presetId)
                    .put("mode", it.mode.apiValue))
            }
        })
        .put("midiActions", JSONArray().apply {
            midiActions.forEach {
                put(JSONObject()
                    .put("type", it.type)
                    .put("channel", it.channel)
                    .put("msb", it.msb)
                    .put("lsb", it.lsb)
                    .put("value1", it.value1)
                    .put("value2", it.value2))
            }
        })

    private fun JSONObject.toBackup(): SceneBackup {
        require(getInt("schema") == 1)
        return SceneBackup(
            id = getString("id"),
            createdAt = Instant.parse(getString("createdAt")),
            snapshot = getJSONObject("snapshot").toSnapshot(),
        )
    }

    private fun JSONObject.toSnapshot(): RigSceneSnapshot {
        val scenes = getJSONArray("switches")
        val switches = buildMap {
            for (i in 0 until scenes.length()) {
                val item = scenes.getJSONObject(i)
                put(item.getInt("scene"), FootswitchSceneConfig(
                    userLabel = item.getString("userLabel"),
                    mode = item.getInt("mode"),
                    module = item.getString("module"),
                    operation = item.getString("operation"),
                    numberOfStates = item.getInt("numberOfStates"),
                    activeState = item.getInt("activeState"),
                    a = item.getJSONObject("a").toState(),
                    b = item.getJSONObject("b").toState(),
                ))
            }
        }
        require(switches.keys == (1..8).toSet())
        return RigSceneSnapshot(getString("rigId"), getString("rigName"), getString("firmware"), switches)
    }

    private fun JSONObject.toState(): SceneStateConfig {
        val blocksJson = getJSONArray("blocks")
        val blocks = buildList {
            for (i in 0 until blocksJson.length()) {
                val item = blocksJson.getJSONObject(i)
                val mode = SceneBlockMode.entries.first { it.apiValue == item.getInt("mode") }
                add(SceneBlockAssignment(
                    item.getInt("slot"),
                    item.getString("blockId"),
                    item.optString("presetId").takeUnless { item.isNull("presetId") },
                    mode,
                ))
            }
        }
        val midiJson = getJSONArray("midiActions")
        val actions = buildList {
            for (i in 0 until midiJson.length()) {
                val item = midiJson.getJSONObject(i)
                add(SceneMidiAction(
                    item.getInt("type"), item.getInt("channel"), item.getInt("msb"), item.getInt("lsb"),
                    item.getInt("value1"), item.getInt("value2"),
                ))
            }
        }
        return SceneStateConfig(
            label = getString("label"),
            blocks = blocks,
            midiActions = actions,
            midiOutPresetName = optString("midiOutPresetName").takeUnless { isNull("midiOutPresetName") },
            macroColour = getInt("macroColour"),
            doubleSwitch = getInt("doubleSwitch"),
            pathSwitch = getInt("pathSwitch"),
        )
    }
}
