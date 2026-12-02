package dev.kokizzu.headrushprime

import android.app.DatePickerDialog
import android.content.Context
import android.os.Bundle
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button as MaterialButton
import androidx.compose.material3.ButtonColors
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.clip
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.kokizzu.headrushprime.data.PerformanceStore
import dev.kokizzu.headrushprime.data.SceneBackupFileStore
import dev.kokizzu.headrushprime.domain.AppPreferences
import dev.kokizzu.headrushprime.domain.EffectSlot
import dev.kokizzu.headrushprime.domain.EffectsSnapshot
import dev.kokizzu.headrushprime.domain.Note
import dev.kokizzu.headrushprime.domain.PerformanceActions
import dev.kokizzu.headrushprime.domain.PerformanceState
import dev.kokizzu.headrushprime.domain.PITCH_SCENE_SWITCHES
import dev.kokizzu.headrushprime.domain.PitchScenePlanBuilder
import dev.kokizzu.headrushprime.domain.PitchRecallCoordinator
import dev.kokizzu.headrushprime.domain.ScenePosition
import dev.kokizzu.headrushprime.domain.SceneSide
import dev.kokizzu.headrushprime.domain.SceneMaintenanceResult
import dev.kokizzu.headrushprime.domain.SceneOverwritePlan
import dev.kokizzu.headrushprime.domain.SceneOverwriteService
import dev.kokizzu.headrushprime.domain.SceneRestorePlan
import dev.kokizzu.headrushprime.domain.SceneStateReader
import dev.kokizzu.headrushprime.domain.RigSceneSnapshot
import dev.kokizzu.headrushprime.domain.Setlist
import dev.kokizzu.headrushprime.domain.SlotEvidence
import dev.kokizzu.headrushprime.domain.SlotState
import dev.kokizzu.headrushprime.domain.Song
import dev.kokizzu.headrushprime.domain.demoEffectsSnapshot
import dev.kokizzu.headrushprime.domain.demoPerformanceState
import dev.kokizzu.headrushprime.domain.recallTarget
import dev.kokizzu.headrushprime.midi.AndroidMidiController
import dev.kokizzu.headrushprime.midi.MidiDeviceSummary
import dev.kokizzu.headrushprime.remote.PrimeRemoteClient
import dev.kokizzu.headrushprime.remote.PrimeWebRemote
import dev.kokizzu.headrushprime.remote.PrimeConnection
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.LocalDate

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { PrimeControllerApp(this) }
    }
}

private data class PrimeRemoteSession(
    val client: PrimeRemoteClient,
    val connection: PrimeConnection,
    val effects: EffectsSnapshot,
    val scenes: RigSceneSnapshot?,
)

private suspend fun connectPrimeRemote(host: String): PrimeRemoteSession {
    var lastError: Exception? = null
    val candidates = PrimeWebRemote.connectionCandidates(host)
    for (candidate in candidates) {
        val client = PrimeRemoteClient(candidate)
        try {
            val connection = client.connect()
            val effects = client.readEffects()
            val scenes = client.readScenes()
            return PrimeRemoteSession(client, connection, effects, scenes)
        } catch (error: Exception) {
            client.disconnect()
            lastError = error
        }
    }
    throw IllegalStateException(
        "Could not connect to Prime at ${candidates.joinToString(" or ")}: ${lastError?.message ?: "unknown error"}",
        lastError,
    )
}

private val Ink = Color(0xFF263640)
private val Panel = Color(0xFF30414C)
private val PanelRaised = Color(0xFF3D505D)
private val Accent = Color(0xFF6DE0C4)
private val SoftText = Color(0xFFD0D9E0)
private val CompactButtonPadding = PaddingValues(horizontal = 4.dp, vertical = 0.dp)

@Composable
private fun Button(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    colors: ButtonColors = ButtonDefaults.buttonColors(),
    contentPadding: PaddingValues = CompactButtonPadding,
    content: @Composable RowScope.() -> Unit,
) {
    MaterialButton(
        onClick = onClick,
        modifier = modifier,
        enabled = enabled,
        shape = RoundedCornerShape(10.dp),
        colors = colors,
        contentPadding = contentPadding,
        content = content,
    )
}

@Composable
private fun PrimeControllerApp(context: Context) {
    MaterialTheme(colorScheme = darkColorScheme(
        primary = Accent,
        secondary = Color(0xFF8AB8FF),
        background = Ink,
        surface = Panel,
        onPrimary = Color(0xFF0E2422),
        onBackground = Color(0xFFF4F7F9),
        onSurface = Color(0xFFF4F7F9),
    )) {
        val store = remember { PerformanceStore(context) }
        val sceneBackups = remember { SceneBackupFileStore(context) }
        var state by remember { mutableStateOf(store.load() ?: demoPerformanceState()) }
        var effects by remember {
            mutableStateOf(if (state.preferences.demoMode) demoEffectsSnapshot() else EffectsSnapshot())
        }
        var scenes by remember { mutableStateOf<RigSceneSnapshot?>(null) }
        var busyFootswitches by remember { mutableStateOf(emptySet<Int>()) }
        var remoteClient by remember { mutableStateOf<PrimeRemoteClient?>(null) }
        val midi = remember { AndroidMidiController(context.applicationContext) }
        val demoPrime = remember { DemoPrime() }
        val scope = rememberCoroutineScope()
        var status by remember { mutableStateOf(if (state.preferences.demoMode) "DEMO · connecting to Prime Remote…" else "Connecting to Prime Remote…") }
        var midiDevices by remember { mutableStateOf(emptyList<MidiDeviceSummary>()) }
        var settingsOpen by remember { mutableStateOf(false) }
        var setlistEditor by remember { mutableStateOf<Setlist?>(null) }
        var newSetlistOpen by remember { mutableStateOf(false) }
        var deleteSetlistOpen by remember { mutableStateOf(false) }
        var songEditor by remember { mutableStateOf<Song?>(null) }
        var newSongOpen by remember { mutableStateOf(false) }
        var songToDelete by remember { mutableStateOf<Song?>(null) }
        var overwriteOpen by remember { mutableStateOf(false) }
        var overwritePlan by remember { mutableStateOf<SceneOverwritePlan?>(null) }
        var restorePlan by remember { mutableStateOf<SceneRestorePlan?>(null) }
        var maintenanceBusy by remember { mutableStateOf(false) }
        var maintenanceStatus by remember { mutableStateOf("") }

        LaunchedEffect(state) { withContext(Dispatchers.IO) { store.save(state) } }
        LaunchedEffect(state.preferences.primeHost) {
            remoteClient?.disconnect()
            remoteClient = null
            status = "Connecting to HeadRush Prime Remote…"
            try {
                val session = connectPrimeRemote(state.preferences.primeHost)
                remoteClient = session.client
                effects = session.effects
                scenes = session.scenes
                status = "Prime Remote connected · ${session.connection.deviceName} ${session.connection.firmware} · ${session.effects.rigName} · ${session.client.host}${if (session.scenes == null) " · switches unread" else " · 8 switches synced"}"
                Log.i("PrimeController", "Prime Remote startup connection confirmed: ${session.connection.deviceName}, firmware ${session.connection.firmware}, ${session.effects.slots.size} effect slots at ${session.client.host}")
            } catch (error: Exception) {
                effects = if (state.preferences.demoMode) demoEffectsSnapshot() else EffectsSnapshot()
                scenes = null
                status = "Prime Remote connection failed: ${error.message ?: "unknown error"}"
                Log.e("PrimeController", "Prime Remote startup connection failed: ${error.message ?: "unknown error"}", error)
            }
        }
        DisposableEffect(midi) { onDispose { midi.close() } }
        DisposableEffect(remoteClient) {
            val client = remoteClient
            onDispose { client?.disconnect() }
        }

        val activeSetlist = state.selectedSetlist
        val selectedSong = state.selectedSong
        val demoMode = state.preferences.demoMode

        fun update(transform: (PerformanceState) -> PerformanceState) { state = transform(state) }
        fun performanceTap(note: Note) {
            scope.launch {
                val result = if (demoMode) {
                    PitchRecallCoordinator(demoPrime, demoPrime).recall(note, state.preferences.playingRoot)
                } else {
                    val client = remoteClient
                    if (!midi.connected && client != null) {
                        try {
                            client.connect()
                        } catch (error: Exception) {
                            status = "Prime Remote reconnect failed: ${error.message ?: "unknown error"}"
                            return@launch
                        }
                    }
                    PitchRecallCoordinator(midi, client, remoteActivation = client).recall(note, state.preferences.playingRoot)
                }
                status = result.message
            }
        }
        fun selectSongAndRecall(song: Song) {
            update { PerformanceActions.selectSong(it, song.id) }
            performanceTap(song.roots.first())
        }
        fun pressFootswitch(number: Int, requestedEffectState: SlotState? = null) {
            if (demoMode) {
                status = "DEMO · footswitch $number would be pressed. No pedal command was sent."
                return
            }
            val client = remoteClient
            val snapshot = scenes
            val configuration = snapshot?.switches?.get(number)
            if (client == null || snapshot == null || configuration == null) {
                status = "Connect and sync the Prime switches before pressing a footswitch."
                return
            }
            if (number in busyFootswitches) return

            if (configuration.mode == 2) {
                busyFootswitches = busyFootswitches + number
                scope.launch {
                    status = "Pressing switch $number and checking Prime readback…"
                    try {
                        val result = client.pressFootswitch(number, snapshot.rigId)
                        status = if (result.confirmed) "Prime confirmed switch $number · state read back" else result.message
                        scenes = runCatching { client.readScenes() }.getOrNull()
                    } catch (error: Exception) {
                        status = "Switch $number press was not confirmed: ${error.message ?: "readback unavailable"}"
                        scenes = runCatching { client.readScenes() }.getOrNull()
                    } finally {
                        busyFootswitches = busyFootswitches - number
                    }
                }
                return
            }

            if (configuration.mode != 0) {
                status = "Switch $number is in hold mode; Android will not emulate an unverified hold."
                return
            }
            val effect = effects.slots.firstOrNull { it.name?.equals(configuration.module, ignoreCase = true) == true }
            if (effect == null || effect.evidence != SlotEvidence.CONFIRMED || effect.state !in listOf(SlotState.ON, SlotState.OFF)) {
                status = "Switch $number is assigned to ${configuration.module.ifBlank { "an effect" }}, but its current state is not confirmed. Sync effects before changing it."
                return
            }
            val desired = requestedEffectState ?: if (effect.state == SlotState.ON) SlotState.OFF else SlotState.ON
            if (desired !in listOf(SlotState.ON, SlotState.OFF)) {
                status = "Switch $number has no confirmed ON/OFF action. Sync effects before changing it."
                return
            }
            if (effects.rigId != snapshot.rigId) {
                status = "The effect and switch snapshots are from different rigs. Sync again before pressing."
                return
            }
            busyFootswitches = busyFootswitches + number
            scope.launch {
                status = "Setting ${effect.name ?: "effect ${effect.number}"} ${desired.name.lowercase()} and checking Prime readback…"
                try {
                    effects = client.setEffectState(effect.number, desired, snapshot.rigId)
                    status = "${effect.name ?: "Effect ${effect.number}"} ${desired.name.lowercase()} · confirmed by Prime readback"
                } catch (error: Exception) {
                    val latest = runCatching { client.readEffects() }.getOrNull()
                    if (latest?.rigId == snapshot.rigId) effects = latest
                    status = "Effect switch $number change was not confirmed: ${error.message ?: "readback unavailable"}"
                } finally {
                    busyFootswitches = busyFootswitches - number
                }
            }
        }

        Surface(Modifier.fillMaxSize(), color = Ink) {
            Row(Modifier.fillMaxSize().padding(5.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Column(
                    Modifier.width(250.dp).fillMaxHeight().background(Panel, RoundedCornerShape(12.dp)).padding(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text("SETLIST", color = SoftText, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                    SetlistPicker(
                        setlists = state.setlists,
                        selectedId = state.preferences.selectedSetlistId,
                        onSelect = { id -> update { current -> PerformanceActions.selectSetlist(current, id) } },
                        onNew = { newSetlistOpen = true },
                        onEdit = { activeSetlist?.let { setlistEditor = it } },
                        onDelete = { if (activeSetlist != null) deleteSetlistOpen = true },
                    )
                    HorizontalDivider(color = Color(0xFF536570))
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("SONGS", color = SoftText, fontSize = 12.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                        SmallButton("+ Add", enabled = activeSetlist != null) { newSongOpen = true }
                    }
                    if (activeSetlist == null) {
                        Text("Create a setlist to add songs.", modifier = Modifier.weight(1f).fillMaxWidth(), color = SoftText, fontSize = 13.sp)
                    } else if (activeSetlist.songs.isEmpty()) {
                        Text("This setlist is empty.", modifier = Modifier.weight(1f).fillMaxWidth(), color = SoftText, fontSize = 13.sp)
                    } else {
                        LazyColumn(Modifier.weight(1f, fill = false), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            itemsIndexed(activeSetlist.songs, key = { _, song -> song.id }) { index, song ->
                                SongRow(
                                    song = song,
                                    selected = song.id == state.selectedSongId,
                                    canMoveUp = index > 0,
                                    canMoveDown = index < activeSetlist.songs.lastIndex,
                                    onTap = { selectSongAndRecall(song) },
                                    onEdit = { songEditor = song },
                                    onMove = { delta -> update { PerformanceActions.moveSong(it, activeSetlist.id, song.id, delta) } },
                                )
                            }
                        }
                    }
                    Button(onClick = { settingsOpen = true }, modifier = Modifier.fillMaxWidth().height(36.dp)) {
                        Text("Device settings")
                    }
                }

                Column(Modifier.weight(1f).fillMaxHeight().verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Prime Controller", fontSize = 20.sp, fontWeight = FontWeight.Bold)
                        if (demoMode) StatusChip("DEMO MODE", Color(0xFFFFC857))
                        Text(status, color = SoftText, fontSize = 12.sp, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Button(onClick = {
                            runCatching { PrimeWebRemote.open(context, state.preferences.primeHost) }
                                .onFailure { status = it.message ?: "Could not open HeadRush Remote" }
                        }, modifier = Modifier.height(36.dp)) { Text("Open Web Editor") }
                    }

                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Playing root", color = SoftText, fontSize = 13.sp)
                        NotePicker(state.preferences.playingRoot) { note ->
                            update { PerformanceActions.updatePreferences(it, it.preferences.copy(playingRoot = note)) }
                        }
                        Spacer(Modifier.weight(1f))
                        selectedSong?.let { song ->
                            Text(song.name, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            song.roots.forEachIndexed { index, root ->
                                Button(onClick = { performanceTap(root) }, modifier = Modifier.height(36.dp)) {
                                    Text("${index + 1} · ${root.label}")
                                }
                            }
                        } ?: Text("Select a song or target pad", color = SoftText, fontSize = 13.sp)
                    }

                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        val pads = listOf(Note.D, Note.D_SHARP, Note.E, Note.F, Note.F_SHARP, Note.G, Note.G_SHARP, Note.A, Note.A_SHARP, Note.B, Note.C, Note.C_SHARP)
                        pads.chunked(6).forEach { row ->
                            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.fillMaxWidth()) {
                                row.forEach { note ->
                                    val target = recallTarget(note, state.preferences.playingRoot)
                                    Button(
                                        onClick = { performanceTap(note) },
                                        modifier = Modifier.weight(1f).height(48.dp),
                                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                                        colors = ButtonDefaults.buttonColors(
                                            containerColor = if (selectedSong?.roots?.contains(note) == true) Color(0xFF4A7C70) else PanelRaised,
                                            contentColor = Color(0xFFF4F7F9),
                                        ),
                                    ) {
                                        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.Start) {
                                            Text(note.label, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                                            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                                                Text("${if (target.offset > 0) "+" else ""}${target.offset} st", color = Accent, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                                                Spacer(Modifier.weight(1f))
                                                Text("S${target.switchNumber}${target.side.label}", color = SoftText, fontSize = 9.sp)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    HorizontalDivider(color = Color(0xFF536570))
                    FootswitchPanel(
                        effects = effects,
                        scenes = scenes,
                        demoMode = demoMode,
                        busySwitches = busyFootswitches,
                        onPress = ::pressFootswitch,
                    )
                    HorizontalDivider(color = Color(0xFF536570))
                    Text("EFFECTS 1–14  ·  ${effects.rigName ?: if (demoMode) "Demo rig" else "not synced"}", color = SoftText, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                    effects.slots.chunked(7).forEach { row ->
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
                            row.forEach { slot ->
                                EffectButton(slot, Modifier.weight(1f)) {
                                    if (demoMode) {
                                        effects = effects.copy(slots = effects.slots.map {
                                            if (it.number == slot.number && it.state != SlotState.EMPTY) it.copy(
                                                state = if (it.state == SlotState.ON) SlotState.OFF else SlotState.ON,
                                                evidence = SlotEvidence.LAST_KNOWN,
                                            ) else it
                                        })
                                        status = "Demo effect ${slot.number} toggled"
                                    } else if (slot.state in listOf(SlotState.ON, SlotState.OFF) && slot.evidence == SlotEvidence.CONFIRMED) {
                                        val client = remoteClient
                                        val rigId = effects.rigId
                                        if (client == null || rigId == null) {
                                            status = "Connect HeadRush Prime Remote to change an effect and verify its state"
                                        } else scope.launch {
                                            val desired = if (slot.state == SlotState.ON) SlotState.OFF else SlotState.ON
                                            status = "Setting ${slot.name ?: "effect ${slot.number}"} ${desired.name.lowercase()} and checking Prime readback…"
                                            try {
                                                effects = client.setEffectState(slot.number, desired, rigId)
                                                status = "${slot.name ?: "Effect ${slot.number}"} ${desired.name.lowercase()} · confirmed by Prime readback"
                                            } catch (error: Exception) {
                                                val latest = runCatching { client.readEffects() }.getOrNull()
                                                if (latest?.rigId == rigId) effects = latest
                                                status = "Effect ${slot.number} change was not confirmed: ${error.message ?: "readback unavailable"}"
                                            }
                                        }
                                    } else {
                                        status = "Slot ${slot.number} is unread; sync from HeadRush Remote before toggling"
                                    }
                                }
                            }
                        }
                    }

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        Button(onClick = {
                            if (demoMode) {
                                effects = demoEffectsSnapshot()
                                scenes = null
                                status = "Demo slots refreshed · last-known states"
                            } else {
                                val client = remoteClient
                                if (client == null) {
                                    effects = EffectsSnapshot()
                                    scenes = null
                                    status = "Connect the read-only Prime Remote API in Device settings before syncing"
                                } else scope.launch {
                                    status = "Reading effects and footswitch assignments from HeadRush Remote…"
                                    try {
                                        effects = client.readEffects()
                                        scenes = client.readScenes()
                                        status = if (scenes == null) {
                                            "Effects synced · Prime switch assignments are unread"
                                        } else {
                                            "Synced effects and 8 switches · ${effects.rigName} · ${effects.deviceName} · ${effects.firmware}"
                                        }
                                    } catch (error: Exception) {
                                        effects = EffectsSnapshot()
                                        scenes = null
                                        status = "Effect sync failed: ${error.message ?: "unknown error"}"
                                    }
                                }
                            }
                        }, modifier = Modifier.weight(1f).height(36.dp)) { Text("Sync effects & switches") }
                        Button(onClick = {
                            overwritePlan = null
                            maintenanceStatus = ""
                            overwriteOpen = true
                        }, modifier = Modifier.weight(1f).height(36.dp)) { Text("Overwrite scenes…") }
                        Button(onClick = {
                            val client = remoteClient
                            if (client == null || demoMode) {
                                status = "Connect the full-size Prime Remote API before restoring a scene backup"
                            } else scope.launch {
                                maintenanceBusy = true
                                maintenanceStatus = "Preparing restore preview…"
                                try {
                                    val rigId = client.currentRigId() ?: error("The connected rig changed or is unavailable")
                                    val backup = sceneBackups.latestForRig(rigId) ?: error("No saved scene backup exists for this rig")
                                    val service = SceneOverwriteService(client, sceneBackups)
                                    val (result, plan) = service.prepareRestore(backup.id, rigId)
                                    maintenanceStatus = result.detail
                                    restorePlan = plan
                                    if (plan != null) status = "Restore preview ready · ${backup.snapshot.rigName} · backup ${backup.id}"
                                } catch (error: Exception) {
                                    maintenanceStatus = error.message ?: "Could not prepare restore preview"
                                    status = maintenanceStatus
                                    restorePlan = null
                                } finally {
                                    maintenanceBusy = false
                                }
                            }
                        }, enabled = remoteClient != null && !demoMode && !maintenanceBusy, modifier = Modifier.weight(1f).height(36.dp)) { Text("Restore backup") }
                    }
                }
            }
        }

        if (newSetlistOpen || setlistEditor != null) {
            SetlistEditorDialog(
                initial = setlistEditor,
                onDismiss = { newSetlistOpen = false; setlistEditor = null },
                onSave = { date, title ->
                    update { current ->
                        val editing = setlistEditor
                        if (editing == null) PerformanceActions.createSetlist(current, date, title)
                        else PerformanceActions.editSetlist(current, editing.id, date, title)
                    }
                    newSetlistOpen = false
                    setlistEditor = null
                },
            )
        }
        if (deleteSetlistOpen && activeSetlist != null) {
            AlertDialog(
                onDismissRequest = { deleteSetlistOpen = false },
                title = { Text("Delete setlist?") },
                text = { Text("${activeSetlist.date} ${activeSetlist.title} and ${activeSetlist.songs.size} song entries will be removed from this tablet.") },
                confirmButton = { Button(onClick = { update { PerformanceActions.deleteSetlist(it, activeSetlist.id) }; deleteSetlistOpen = false }) { Text("Delete") } },
                dismissButton = { Button(onClick = { deleteSetlistOpen = false }) { Text("Cancel") } },
            )
        }
        if (newSongOpen || songEditor != null) {
            SongEditorDialog(
                initial = songEditor,
                onDismiss = { newSongOpen = false; songEditor = null },
                onDelete = { songEditor?.let { songToDelete = it } },
                onSave = { name, roots ->
                    activeSetlist?.let { setlist ->
                        update { current ->
                            val editing = songEditor
                            if (editing == null) PerformanceActions.addSong(current, setlist.id, name, roots)
                            else PerformanceActions.editSong(current, setlist.id, editing.id, name, roots)
                        }
                    }
                    newSongOpen = false
                    songEditor = null
                },
            )
        }
        songToDelete?.let { song ->
            AlertDialog(
                onDismissRequest = { songToDelete = null },
                title = { Text("Delete song?") },
                text = { Text("Remove ${song.name} from ${activeSetlist?.title ?: "this setlist"}? This cannot be undone. Unsaved edits will be discarded.") },
                confirmButton = { Button(onClick = { activeSetlist?.let { list -> update { PerformanceActions.deleteSong(it, list.id, song.id) } }; songEditor = null; songToDelete = null }, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF8A3944), contentColor = Color.White)) { Text("Delete") } },
                dismissButton = { Button(onClick = { songToDelete = null }) { Text("Cancel") } },
            )
        }
        if (settingsOpen) {
            DeviceSettingsDialog(
                preferences = state.preferences,
                devices = midiDevices,
                connectedName = midi.availableDevices().firstOrNull { it.id == state.preferences.selectedMidiDeviceId }?.name.takeIf { midi.connected },
                remoteConnection = remoteClient?.let { "${it.connectedDeviceName} · ${it.connectedFirmware}" },
                onRefresh = { midiDevices = midi.availableDevices() },
                onConnect = { device, inputPort, outputPort ->
                    scope.launch {
                        midi.setChannel(state.preferences.midiChannel)
                        val result = midi.connect(device.id, inputPort, outputPort)
                        update { PerformanceActions.updatePreferences(it, it.preferences.copy(
                            selectedMidiDeviceId = device.id,
                            selectedMidiInputPort = inputPort,
                            selectedMidiOutputPort = outputPort,
                        )) }
                        status = result.fold({ "MIDI connected · no performance commands sent" }, { "MIDI connect failed: ${it.message}" })
                    }
                },
                onChange = { prefs ->
                    midi.setChannel(prefs.midiChannel)
                    val wasDemo = state.preferences.demoMode
                    update { PerformanceActions.updatePreferences(it, prefs) }
                    if (wasDemo && !prefs.demoMode) {
                        effects = EffectsSnapshot()
                        scenes = null
                        val client = remoteClient
                        if (client == null) status = "Demo disabled · connecting to HeadRush Prime Remote…"
                        else scope.launch {
                            status = "Reading the connected Prime rig…"
                            runCatching { client.readEffects() to client.readScenes() }
                                .onSuccess { (effectSnapshot, sceneSnapshot) ->
                                    effects = effectSnapshot
                                    scenes = sceneSnapshot
                                    status = "Prime Remote connected · ${effectSnapshot.rigName} · effects confirmed${if (sceneSnapshot == null) "; switches unread" else "; 8 switches synced"}"
                                }
                                .onFailure { error -> status = "Prime effect readback failed: ${error.message ?: "unknown error"}" }
                        }
                    } else if (!wasDemo && prefs.demoMode) {
                        effects = demoEffectsSnapshot()
                        scenes = null
                        status = "DEMO · no pedal connected"
                    }
                },
                onOpenEditor = {
                    runCatching { PrimeWebRemote.open(context, state.preferences.primeHost) }
                        .onFailure { status = it.message ?: "Could not open HeadRush Remote" }
                },
                onCheckEditor = { host ->
                    scope.launch {
                        val probe = PrimeWebRemote.check(host)
                        status = probe.detail
                    }
                },
                onConnectRemote = { host ->
                    scope.launch {
                        remoteClient?.disconnect()
                        remoteClient = null
                        effects = EffectsSnapshot()
                        scenes = null
                        status = "Connecting to HeadRush Remote API…"
                        try {
                            val session = connectPrimeRemote(host)
                            remoteClient = session.client
                            effects = session.effects
                            scenes = session.scenes
                            status = "Prime Remote connected · ${session.connection.deviceName} ${session.connection.firmware} · ${session.connection.rigName} · ${session.client.host}${if (session.scenes == null) " · switches unread" else " · 8 switches synced"}"
                        } catch (error: Exception) {
                            scenes = null
                            status = "Remote API connection failed: ${error.message ?: "unknown error"}"
                        }
                    }
                },
                onDisconnectRemote = {
                    remoteClient?.disconnect()
                    remoteClient = null
                    overwritePlan = null
                    restorePlan = null
                    effects = EffectsSnapshot()
                    scenes = null
                    status = "HeadRush Remote disconnected · live effect state is unread"
                },
                onDismiss = { settingsOpen = false },
            )
        }
        if (overwriteOpen) {
            PitchOverwriteDialog(
                rigName = remoteClient?.connectedDeviceName?.let { "$it · ${remoteClient?.connectedFirmware}" },
                playingRoot = state.preferences.playingRoot,
                connected = remoteClient != null && !demoMode,
                plan = overwritePlan,
                status = maintenanceStatus,
                busy = maintenanceBusy,
                onPreview = {
                    val client = remoteClient
                    if (client == null || demoMode) {
                        maintenanceStatus = "Connect a verified full-size Prime API before creating a backup"
                    } else scope.launch {
                        maintenanceBusy = true
                        maintenanceStatus = "Reading both scene states and verifying the active rig…"
                        try {
                            val snapshot = client.readScenes() ?: error("Prime scene assignments could not be read completely")
                            val effectSnapshot = client.readEffects()
                            effects = effectSnapshot
                            val proposed = PitchScenePlanBuilder.build(snapshot, state.preferences.playingRoot, effectSnapshot)
                            val service = SceneOverwriteService(client, sceneBackups)
                            val (result, plan) = service.prepare(proposed)
                            overwritePlan = plan
                            maintenanceStatus = result.detail
                            if (plan != null) status = "Backup verified · ${snapshot.rigName} · ${snapshot.firmware} · ${plan.backup.id}"
                        } catch (error: Exception) {
                            overwritePlan = null
                            maintenanceStatus = error.message ?: "Could not create a safe scene preview"
                        } finally {
                            maintenanceBusy = false
                        }
                    }
                },
                onApply = {
                    val client = remoteClient
                    val plan = overwritePlan
                    if (client == null || plan == null || demoMode) {
                        maintenanceStatus = "Reconnect the same full-size Prime and prepare a fresh preview"
                    } else scope.launch {
                        maintenanceBusy = true
                        maintenanceStatus = "Rechecking backup, rig identity and preview before writes…"
                        try {
                            val result = SceneOverwriteService(client, sceneBackups).apply(plan)
                            maintenanceStatus = result.detail
                            status = maintenanceSummary("Overwrite", result)
                            overwritePlan = null
                            overwriteOpen = false
                        } catch (error: Exception) {
                            maintenanceStatus = error.message ?: "Overwrite stopped; keep the backup for recovery"
                        } finally {
                            maintenanceBusy = false
                        }
                    }
                },
                onOpenEditor = {
                    overwriteOpen = false
                    runCatching { PrimeWebRemote.open(context, state.preferences.primeHost) }
                        .onFailure { status = it.message ?: "Could not open HeadRush Remote" }
                },
                onEditMapping = { overwritePlan = null; maintenanceStatus = "" },
                onDismiss = { overwritePlan = null; overwriteOpen = false },
            )
        }
        restorePlan?.let { plan ->
            RestoreSceneDialog(
                plan = plan,
                status = maintenanceStatus,
                busy = maintenanceBusy,
                onConfirm = {
                    val client = remoteClient
                    if (client == null || demoMode) {
                        maintenanceStatus = "Reconnect the matching full-size Prime before restoring"
                    } else scope.launch {
                        maintenanceBusy = true
                        maintenanceStatus = "Rechecking backup, rig identity and restore preview…"
                        try {
                            val result = SceneOverwriteService(client, sceneBackups).restore(plan)
                            maintenanceStatus = result.detail
                            status = maintenanceSummary("Restore", result)
                            restorePlan = null
                        } catch (error: Exception) {
                            maintenanceStatus = error.message ?: "Restore stopped; backup retained"
                        } finally {
                            maintenanceBusy = false
                        }
                    }
                },
                onDelete = {
                    if (maintenanceBusy) return@RestoreSceneDialog
                    maintenanceBusy = true
                    scope.launch {
                        val deletedBackupId = plan.backup.id
                        try {
                            check(sceneBackups.delete(deletedBackupId)) {
                                "Backup $deletedBackupId is needed for recovery or could not be removed"
                            }
                        } catch (error: Exception) {
                            maintenanceStatus = error.message ?: "Could not delete the selected backup"
                            maintenanceBusy = false
                            return@launch
                        }

                        restorePlan = null
                        val deletedMessage = "Deleted scene backup $deletedBackupId"
                        status = deletedMessage
                        maintenanceStatus = deletedMessage
                        try {
                            val client = remoteClient
                            val rigId = plan.backup.snapshot.rigId
                            val nextBackup = sceneBackups.latestForRig(rigId)
                            if (nextBackup == null) {
                                status = "$deletedMessage · no other backup exists for this rig"
                                maintenanceStatus = status
                            } else if (client == null || demoMode) {
                                status = "$deletedMessage · reconnect to check for another backup"
                                maintenanceStatus = status
                            } else {
                                val (result, nextPlan) = SceneOverwriteService(client, sceneBackups).prepareRestore(nextBackup.id, rigId)
                                if (nextPlan == null) {
                                    status = "$deletedMessage · next restore preview unavailable: ${result.detail}"
                                    maintenanceStatus = status
                                } else {
                                    restorePlan = nextPlan
                                    status = "Restore preview ready · ${nextBackup.snapshot.rigName} · backup ${nextBackup.id}"
                                    maintenanceStatus = result.detail
                                }
                            }
                        } catch (error: Exception) {
                            status = "$deletedMessage · next restore preview could not be prepared: ${error.message ?: "unknown error"}"
                            maintenanceStatus = status
                        } finally {
                            maintenanceBusy = false
                        }
                    }
                },
                onDismiss = { restorePlan = null },
            )
        }
    }
}

@Composable
private fun FootswitchPanel(
    effects: EffectsSnapshot,
    scenes: RigSceneSnapshot?,
    demoMode: Boolean,
    busySwitches: Set<Int>,
    onPress: (Int, SlotState?) -> Unit,
) {
    val demoNames = mapOf(1 to "D/D#", 2 to "E/F", 3 to "F#/G", 4 to "Acoust Sim", 5 to "G#/A", 6 to "A#/B", 7 to "C/C#", 8 to "D1 Dist")
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("PRIME FOOTSWITCHES", color = SoftText, fontSize = 12.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.weight(1f))
            Text("Direct over Wi-Fi · no MIDI output", color = SoftText, fontSize = 10.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val columnCount = when {
                maxWidth >= 600.dp -> 4
                maxWidth >= 320.dp -> 2
                else -> 1
            }
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                (1..8).toList().chunked(columnCount).forEach { switches ->
                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.fillMaxWidth()) {
                        switches.forEach { number ->
                            val configuration = scenes?.switches?.get(number)
                            val isScene = if (demoMode) number !in listOf(4, 8) else configuration?.mode == 2
                            val moduleName = if (demoMode) {
                                demoNames.getValue(number)
                            } else if (isScene) {
                                configuration?.userLabel?.ifBlank { configuration.module }?.ifBlank { "Unassigned" } ?: "Unassigned"
                            } else {
                                configuration?.module?.ifBlank { "Unassigned" } ?: "Unassigned"
                            }
                            val isToggle = if (demoMode) !isScene else configuration?.mode == 0
                            val effect = if (isToggle) effects.slots.firstOrNull { it.name?.equals(moduleName, ignoreCase = true) == true } else null
                            val desiredState = if (demoMode || effect?.evidence != SlotEvidence.CONFIRMED) null else when (effect.state) {
                                SlotState.ON -> SlotState.OFF
                                SlotState.OFF -> SlotState.ON
                                else -> null
                            }
                            val busy = number in busySwitches
                            val action = when {
                                busy -> "Checking…"
                                demoMode -> if (isScene) "Press scene" else "Toggle effect"
                                isScene -> "Press scene"
                                isToggle && desiredState == SlotState.ON -> "Turn on"
                                isToggle && desiredState == SlotState.OFF -> "Turn off"
                                configuration?.mode == 1 -> "Hold mode"
                                else -> "Unavailable"
                            }
                            val enabled = demoMode || !busy && (isScene || isToggle && desiredState != null)
                            val actionColor = when (desiredState) {
                                SlotState.ON -> Color(0xFF91F2BE)
                                SlotState.OFF -> Color(0xFFFFA1A8)
                                else -> SoftText
                            }
                            val containerColor = when (desiredState) {
                                SlotState.ON -> Color(0xFF285342)
                                SlotState.OFF -> Color(0xFF59373D)
                                else -> PanelRaised
                            }
                            Button(
                                onClick = { onPress(number, desiredState) },
                                modifier = Modifier.weight(1f).heightIn(min = 56.dp).semantics {
                                    contentDescription = "Press footswitch $number, $moduleName, $action"
                                },
                                enabled = enabled,
                                contentPadding = PaddingValues(horizontal = 6.dp, vertical = 4.dp),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = containerColor,
                                    contentColor = Color(0xFFF4F7F9),
                                    disabledContainerColor = Panel,
                                    disabledContentColor = SoftText,
                                ),
                            ) {
                                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Box(
                                        Modifier.size(28.dp).background(Ink, RoundedCornerShape(8.dp)),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        Text(number.toString(), fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                    }
                                    Column(Modifier.weight(1f), horizontalAlignment = Alignment.Start) {
                                        Text(moduleName, fontSize = 12.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        Text(action.uppercase(), fontSize = 9.sp, fontWeight = FontWeight.Bold, color = actionColor, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                }
                            }
                        }
                        repeat(columnCount - switches.size) { Spacer(Modifier.weight(1f)) }
                    }
                }
            }
        }
    }
}

@Composable
private fun SetlistPicker(
    setlists: List<Setlist>,
    selectedId: String?,
    onSelect: (String) -> Unit,
    onNew: () -> Unit,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    val selected = setlists.firstOrNull { it.id == selectedId }
    Box {
        Button(onClick = { expanded = true }, modifier = Modifier.fillMaxWidth().height(36.dp)) {
            Text(selected?.let { "${it.date} ${it.title}" } ?: "Choose setlist", maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            setlists.forEach { list ->
                DropdownMenuItem(text = { Text("${if (list.id == selectedId) "✓ " else ""}${list.date} ${list.title}") }, onClick = { expanded = false; onSelect(list.id) })
            }
            HorizontalDivider()
            DropdownMenuItem(text = { Text("New setlist…") }, onClick = { expanded = false; onNew() })
            if (selected != null) {
                DropdownMenuItem(text = { Text("Edit setlist…") }, onClick = { expanded = false; onEdit() })
                DropdownMenuItem(text = { Text("Delete setlist…") }, onClick = { expanded = false; onDelete() })
            }
        }
    }
}

@Composable
private fun SongRow(
    song: Song,
    selected: Boolean,
    canMoveUp: Boolean,
    canMoveDown: Boolean,
    onTap: () -> Unit,
    onEdit: () -> Unit,
    onMove: (Int) -> Unit,
) {
    val shape = RoundedCornerShape(8.dp)
    Row(
        Modifier.fillMaxWidth()
            .background(if (selected) Color(0xFF2B4947) else PanelRaised, shape)
            .border(2.dp, if (selected) Color(0xFF6DE0C4) else Color.Transparent, shape)
            .padding(start = 3.dp, end = 3.dp),
        horizontalArrangement = Arrangement.spacedBy(2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            song.name,
            Modifier.weight(1f).clickable(onClick = onTap).padding(horizontal = 3.dp, vertical = 2.dp),
            fontSize = 14.sp,
            lineHeight = 17.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        SongActionButton("▲", "Move ${song.name} up", enabled = canMoveUp) { onMove(-1) }
        SongActionButton("▼", "Move ${song.name} down", enabled = canMoveDown) { onMove(1) }
        SongActionButton("⋯", "Edit ${song.name}", onClick = onEdit)
    }
}

@Composable
private fun SongActionButton(label: String, description: String, enabled: Boolean = true, onClick: () -> Unit) {
    val shape = RoundedCornerShape(7.dp)
    Box(
        Modifier.size(36.dp)
            .clip(shape)
            .background(if (enabled) Color(0xFF435661) else Color(0xFF34434B))
            .clickable(enabled = enabled, role = Role.Button, onClickLabel = description, onClick = onClick)
            .semantics { contentDescription = description },
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = if (enabled) Color.White else SoftText.copy(alpha = .45f), fontSize = 15.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun EffectButton(slot: EffectSlot, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val stateText = when (slot.state) {
        SlotState.ON -> "ON"
        SlotState.OFF -> "OFF"
        SlotState.EMPTY -> "EMPTY"
        SlotState.UNKNOWN -> "UNKNOWN"
    }
    val evidence = when (slot.evidence) {
        SlotEvidence.CONFIRMED -> "CONFIRMED"
        SlotEvidence.LAST_KNOWN -> "LAST KNOWN"
        SlotEvidence.UNKNOWN -> "UNREAD"
    }
    val stateColor = when (slot.state) {
        SlotState.ON -> Accent
        SlotState.OFF -> Color(0xFFF0C36B)
        SlotState.EMPTY, SlotState.UNKNOWN -> SoftText
    }
    Button(
        onClick = onClick,
        modifier = modifier.height(60.dp),
        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 3.dp),
        enabled = slot.state != SlotState.EMPTY,
        colors = ButtonDefaults.buttonColors(containerColor = when (slot.state) {
            SlotState.ON -> Color(0xFF3C766C)
            SlotState.OFF -> PanelRaised
            SlotState.EMPTY -> Color(0xFF364650)
            SlotState.UNKNOWN -> Color(0xFF405560)
        },
            contentColor = Color(0xFFF4F7F9),
            disabledContainerColor = Color(0xFF394C58),
            disabledContentColor = Color(0xFFD0D9E0),
        ),
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().fillMaxHeight(),
            verticalArrangement = Arrangement.spacedBy(1.dp, Alignment.CenterVertically),
            horizontalAlignment = Alignment.Start,
        ) {
            Text("SLOT ${slot.number.toString().padStart(2, '0')}", fontSize = 9.sp, lineHeight = 10.sp, color = SoftText, fontWeight = FontWeight.Bold, maxLines = 1)
            Text(slot.name ?: "Unread slot", fontSize = 12.sp, lineHeight = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text("$stateText · $evidence", fontSize = 8.sp, lineHeight = 9.sp, color = stateColor, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun NotePicker(value: Note, onSelect: (Note) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        Button(onClick = { expanded = true }, modifier = Modifier.height(36.dp)) { Text(value.label) }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            Note.chromatic.forEach { note -> DropdownMenuItem(text = { Text(note.label) }, onClick = { expanded = false; onSelect(note) }) }
        }
    }
}

@Composable
private fun SmallButton(label: String, enabled: Boolean = true, onClick: () -> Unit) {
    Button(onClick = onClick, enabled = enabled, modifier = Modifier.height(36.dp)) { Text(label, fontSize = 12.sp) }
}

@Composable
private fun StatusChip(text: String, color: Color) {
    Surface(color = color.copy(alpha = .18f), shape = RoundedCornerShape(20.dp)) {
        Text(text, Modifier.padding(horizontal = 6.dp, vertical = 2.dp), color = color, fontSize = 10.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun PitchOverwriteDialog(
    rigName: String?,
    playingRoot: Note,
    connected: Boolean,
    plan: SceneOverwritePlan?,
    status: String,
    busy: Boolean,
    onPreview: () -> Unit,
    onApply: () -> Unit,
    onOpenEditor: () -> Unit,
    onEditMapping: () -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (plan == null) "Overwrite scene assignments" else "Review scene overwrite") },
        text = {
            Column(
                Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(rigName?.let { "Connected · $it" } ?: "No Prime Remote connection", color = if (connected) Accent else SoftText)
                Text("The app saves and reopens a full eight-switch backup before writing. Prime's Save Rig commits the whole rig, so save or discard any other pending editor changes first; this backup covers scene assignments only.", color = SoftText, fontSize = 12.sp)
                Text("Pitch switches · playing root ${playingRoot.label} · left 2×3", fontWeight = FontWeight.SemiBold)
                PITCH_SCENE_SWITCHES.forEachIndexed { index, switchNumber ->
                    val aOffset = -5 + index * 2
                    val bOffset = aOffset + 1
                    val aNote = Note.chromatic[Math.floorMod(playingRoot.midiSemitone + aOffset, 12)].label.replace('♯', '#')
                    val bNote = Note.chromatic[Math.floorMod(playingRoot.midiSemitone + bOffset, 12)].label.replace('♯', '#')
                    Text("Switch $switchNumber · $aNote/$bNote", fontSize = 12.sp)
                }
                if (plan == null) {
                    Text("Switch 4 is assigned to the detected Acoustic Sim. Switch 8 is assigned to the first distortion pedal by chain order. Their on/off state stays unchanged until a footswitch or control changes it.", color = SoftText, fontSize = 12.sp)
                    Text("Drop Tune and Up Tune are detected as separate slots. Preset names are generated from each note offset; neutral turns both tuners off. The first root is green and the second is lime.", color = SoftText, fontSize = 12.sp)
                } else {
                    Text("Rig · ${plan.before.rigName} · firmware ${plan.before.firmware}", fontWeight = FontWeight.SemiBold)
                    Text("Backup · ${plan.backup.id} · ${plan.backup.createdAt}", fontSize = 11.sp, color = SoftText)
                    Text("Review every changed assignment before applying. Pitch is on switches 1/2/3/5/6/7; switch 4 is Acoustic Sim and switch 8 is the first distortion.", fontSize = 12.sp, color = SoftText)
                    (1..8).forEach { switchNumber ->
                        val before = plan.before.switches.getValue(switchNumber)
                        val after = plan.after.switches.getValue(switchNumber)
                        Column(Modifier.fillMaxWidth().background(PanelRaised, RoundedCornerShape(8.dp)).padding(8.dp)) {
                            Text("Switch $switchNumber · ${before.userLabel} → ${after.userLabel}", fontWeight = FontWeight.Bold, fontSize = 12.sp)
                            if (switchNumber in PITCH_SCENE_SWITCHES) {
                                Text("A before: ${sceneStateSummary(before.a)}", fontSize = 10.sp, color = SoftText)
                                Text("A after:  ${sceneStateSummary(after.a)}", fontSize = 10.sp)
                                Text("B before: ${sceneStateSummary(before.b)}", fontSize = 10.sp, color = SoftText)
                                Text("B after:  ${sceneStateSummary(after.b)}", fontSize = 10.sp)
                                Text("MIDI-Out A/B: ${before.a.midiOutPresetName ?: "none"} / ${before.b.midiOutPresetName ?: "none"} (retained)", fontSize = 10.sp, color = SoftText)
                            } else {
                                Text("Latch assignment: ${before.module.ifBlank { "none" }} / ${before.operation.ifBlank { "none" }} → ${after.module.ifBlank { "none" }} / ${after.operation.ifBlank { "none" }}", fontSize = 10.sp)
                                Text("Previous mode ${before.mode} · proposed mode ${after.mode}", fontSize = 10.sp, color = SoftText)
                            }
                        }
                    }
                    Button(onClick = onOpenEditor, modifier = Modifier.fillMaxWidth().height(36.dp)) { Text("Open Web Editor") }
                }
                if (status.isNotBlank()) Text(status, color = if (busy) SoftText else Accent, fontSize = 12.sp)
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    if (plan == null) onPreview()
                    else onApply()
                },
                enabled = !busy && connected,
            ) { Text(if (plan == null) "Back up & preview" else "Apply and save") }
        },
        dismissButton = {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                if (plan != null) {
                    Button(onClick = onEditMapping, enabled = !busy) { Text("Edit mapping") }
                    Button(onClick = onDismiss, enabled = !busy) { Text("Close") }
                }
                else {
                    Button(onClick = onOpenEditor, enabled = !busy) { Text("Open Web Editor") }
                    Button(onClick = onDismiss, enabled = !busy) { Text("Close") }
                }
            }
        },
    )
}

@Composable
private fun RestoreSceneDialog(
    plan: SceneRestorePlan,
    status: String,
    busy: Boolean,
    onConfirm: () -> Unit,
    onDelete: () -> Unit,
    onDismiss: () -> Unit,
) {
    var confirmDelete by remember(plan.backup.id) { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Restore saved scene assignments?") },
        text = {
            Column(Modifier.heightIn(max = 480.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                Text("${plan.backup.snapshot.rigName} · ${plan.backup.snapshot.firmware}", fontWeight = FontWeight.SemiBold)
                Text("Backup ${plan.backup.id} · ${plan.backup.createdAt}", fontSize = 11.sp, color = SoftText)
                Text("Current assignments → saved assignments. All eight switches are included; only changes are written.", fontSize = 12.sp, color = SoftText)
                (1..8).forEach { switchNumber ->
                    val current = plan.before.switches.getValue(switchNumber)
                    val saved = plan.after.switches.getValue(switchNumber)
                    Column(Modifier.fillMaxWidth().background(PanelRaised, RoundedCornerShape(8.dp)).padding(8.dp)) {
                        Text("Switch $switchNumber · ${current.userLabel} → ${saved.userLabel}", fontWeight = FontWeight.Bold, fontSize = 12.sp)
                        if (switchNumber in PITCH_SCENE_SWITCHES) {
                            Text("A: ${sceneStateSummary(current.a)} → ${sceneStateSummary(saved.a)}", fontSize = 10.sp)
                            Text("B: ${sceneStateSummary(current.b)} → ${sceneStateSummary(saved.b)}", fontSize = 10.sp)
                        } else {
                            Text("Latch: ${current.module.ifBlank { "none" }} / ${current.operation.ifBlank { "none" }} → ${saved.module.ifBlank { "none" }} / ${saved.operation.ifBlank { "none" }}", fontSize = 10.sp)
                        }
                    }
                }
                if (status.isNotBlank()) Text(status, color = if (busy) SoftText else Accent, fontSize = 12.sp)
            }
        },
        confirmButton = { Button(onClick = onConfirm, enabled = !busy) { Text("Restore and save") } },
        dismissButton = {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Button(onClick = { confirmDelete = true }, enabled = !busy) { Text("Delete backup") }
                Button(onClick = onDismiss, enabled = !busy) { Text("Cancel") }
            }
        },
    )
    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text("Delete this scene backup?") },
            text = { Text("This permanently removes backup ${plan.backup.id}. No pedal assignments will be changed.") },
            confirmButton = { Button(onClick = { confirmDelete = false; onDelete() }, enabled = !busy) { Text("Delete backup") } },
            dismissButton = { Button(onClick = { confirmDelete = false }, enabled = !busy) { Text("Keep backup") } },
        )
    }
}

private fun sceneStateSummary(state: dev.kokizzu.headrushprime.domain.SceneStateConfig): String =
    state.blocks.joinToString(" · ") { block ->
        "${block.slot}:${block.blockId}/${block.presetId ?: "—"}/${block.mode.name}"
    }

private fun maintenanceSummary(action: String, result: SceneMaintenanceResult): String = buildString {
    append(action).append(' ').append(result.status).append(" · ").append(result.detail)
    result.backupId?.let { append(" · backup ").append(it) }
    if (result.completedWrites.isNotEmpty()) append(" · completed write calls ").append(result.completedWrites.sorted().joinToString(","))
    if (result.verifiedScenes.isNotEmpty()) append(" · verified switches ").append(result.verifiedScenes.sorted().joinToString(","))
    else if (result.status != dev.kokizzu.headrushprime.domain.SceneMaintenanceStatus.READY) append(" · no target switches verified")
}

@Composable
private fun SetlistEditorDialog(initial: Setlist?, onDismiss: () -> Unit, onSave: (LocalDate, String) -> Unit) {
    val context = LocalContext.current
    var date by remember(initial) { mutableStateOf(initial?.date ?: LocalDate.now()) }
    var title by remember(initial) { mutableStateOf(initial?.title ?: "") }
    var error by remember { mutableStateOf<String?>(null) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (initial == null) "New setlist" else "Edit setlist") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Button(onClick = {
                    DatePickerDialog(context, { _, year, month, day -> date = LocalDate.of(year, month + 1, day) }, date.year, date.monthValue - 1, date.dayOfMonth).show()
                }, modifier = Modifier.fillMaxWidth().height(36.dp)) { Text("Date · $date") }
                OutlinedTextField(value = title, onValueChange = { title = it }, label = { Text("Title") }, singleLine = true)
                error?.let { Text(it, color = Color(0xFFFF8A80)) }
            }
        },
        confirmButton = { Button(onClick = { if (title.isBlank()) error = "Enter a title" else onSave(date, title.trim()) }) { Text("Save") } },
        dismissButton = { Button(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
private fun SongEditorDialog(
    initial: Song?,
    onDismiss: () -> Unit,
    onDelete: () -> Unit,
    onSave: (String, List<Note>) -> Unit,
) {
    var name by remember(initial) { mutableStateOf(initial?.name ?: "") }
    val roots = remember(initial) { mutableStateListOf<Note>().apply { addAll(initial?.roots ?: listOf(Note.G)) } }
    var error by remember { mutableStateOf<String?>(null) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (initial == null) "Add song" else "Edit song") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("Song name") }, singleLine = true)
                Text("Target roots · order is preserved", color = SoftText, fontSize = 12.sp)
                roots.forEachIndexed { index, root ->
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("${index + 1}", color = SoftText, modifier = Modifier.width(20.dp))
                        RootSelect(root, onSelect = { roots[index] = it })
                        SmallButton("▲", enabled = index > 0) { val old = roots[index - 1]; roots[index - 1] = roots[index]; roots[index] = old }
                        SmallButton("▼", enabled = index < roots.lastIndex) { val old = roots[index + 1]; roots[index + 1] = roots[index]; roots[index] = old }
                        SmallButton("×", enabled = roots.size > 1) { if (roots.size > 1) roots.removeAt(index) }
                    }
                }
                SmallButton("+ Add root", enabled = roots.size < 3) { if (roots.size < 3) roots.add(Note.G) }
                error?.let { Text(it, color = Color(0xFFFF8A80)) }
                if (initial != null) {
                    Button(
                        onClick = onDelete,
                        modifier = Modifier.height(36.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF59343A), contentColor = Color(0xFFFFB4B7)),
                    ) { Text("Delete song…") }
                }
            }
        },
        confirmButton = { Button(onClick = {
            when {
                name.isBlank() -> error = "Enter a song name"
                roots.isEmpty() || roots.size > 3 -> error = "Choose one to three roots"
                else -> onSave(name.trim(), roots.toList())
            }
        }) { Text("Save") } },
        dismissButton = { Button(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
private fun RootSelect(value: Note, onSelect: (Note) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        Button(onClick = { expanded = true }, modifier = Modifier.height(36.dp).width(70.dp)) { Text(value.label) }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            Note.chromatic.forEach { note -> DropdownMenuItem(text = { Text(note.label) }, onClick = { expanded = false; onSelect(note) }) }
        }
    }
}

@Composable
private fun DeviceSettingsDialog(
    preferences: AppPreferences,
    devices: List<MidiDeviceSummary>,
    connectedName: String?,
    remoteConnection: String?,
    onRefresh: () -> Unit,
    onConnect: (MidiDeviceSummary, Int, Int?) -> Unit,
    onChange: (AppPreferences) -> Unit,
    onOpenEditor: () -> Unit,
    onCheckEditor: (String) -> Unit,
    onConnectRemote: (String) -> Unit,
    onDisconnectRemote: () -> Unit,
    onDismiss: () -> Unit,
) {
    var host by remember(preferences.primeHost) { mutableStateOf(preferences.primeHost) }
    var chosenDevice by remember { mutableStateOf<MidiDeviceSummary?>(null) }
    var showDevices by remember { mutableStateOf(false) }
    var inputPort by remember(preferences.selectedMidiInputPort) { mutableStateOf(preferences.selectedMidiInputPort) }
    var outputPort by remember(preferences.selectedMidiOutputPort) { mutableStateOf(preferences.selectedMidiOutputPort) }
    var showInputPorts by remember { mutableStateOf(false) }
    var showOutputPorts by remember { mutableStateOf(false) }
    var channel by remember(preferences.midiChannel) { mutableStateOf(preferences.midiChannel.toString()) }
    var message by remember { mutableStateOf<String?>(null) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Device settings") },
        text = {
            Column(
                Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(if (connectedName != null) "MIDI · connected to $connectedName" else "MIDI · ${devices.size} device(s) found; not connected", color = SoftText, fontSize = 12.sp)
                Text(
                    if (remoteConnection != null) "Pitch recall · Prime Remote over Wi-Fi is ready; USB MIDI is optional"
                    else "Connect Prime Remote to enable Wi-Fi pitch recall when USB MIDI is unavailable",
                    color = SoftText,
                    fontSize = 12.sp,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(value = channel, onValueChange = { channel = it.filter(Char::isDigit).take(2) }, label = { Text("Channel 1–16") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.weight(1f), singleLine = true)
                    SmallButton("Save") {
                        val parsed = channel.toIntOrNull()?.coerceIn(1, 16) ?: 1
                        channel = parsed.toString()
                        onChange(preferences.copy(midiChannel = parsed))
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Button(onClick = { onRefresh(); showDevices = true }, modifier = Modifier.height(36.dp)) { Text("Find MIDI") }
                    Box {
                        Button(onClick = { showDevices = true }, modifier = Modifier.height(36.dp)) { Text(chosenDevice?.name ?: "Choose device") }
                        DropdownMenu(expanded = showDevices, onDismissRequest = { showDevices = false }) {
                            devices.forEach { device -> DropdownMenuItem(text = { Text("${device.name} · to ${device.inputPorts}/from ${device.outputPorts}") }, onClick = {
                                chosenDevice = device
                                inputPort = 0
                                outputPort = if (device.outputPorts > 0) 0 else null
                                showDevices = false
                            }) }
                        }
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Box(Modifier.weight(1f)) {
                        Button(onClick = { showInputPorts = true }, enabled = (chosenDevice?.inputPorts ?: 0) > 0, modifier = Modifier.fillMaxWidth().height(36.dp)) { Text("To Prime · port $inputPort") }
                        DropdownMenu(expanded = showInputPorts, onDismissRequest = { showInputPorts = false }) {
                            repeat(chosenDevice?.inputPorts ?: 0) { port -> DropdownMenuItem(text = { Text("To Prime · port $port") }, onClick = { inputPort = port; showInputPorts = false }) }
                        }
                    }
                    Box(Modifier.weight(1f)) {
                        Button(onClick = { showOutputPorts = true }, enabled = chosenDevice != null, modifier = Modifier.fillMaxWidth().height(36.dp)) { Text(outputPort?.let { "From Prime · port $it" } ?: "From Prime · none") }
                        DropdownMenu(expanded = showOutputPorts, onDismissRequest = { showOutputPorts = false }) {
                            DropdownMenuItem(text = { Text("No MIDI feedback port") }, onClick = { outputPort = null; showOutputPorts = false })
                            repeat(chosenDevice?.outputPorts ?: 0) { port -> DropdownMenuItem(text = { Text("From Prime · port $port") }, onClick = { outputPort = port; showOutputPorts = false }) }
                        }
                    }
                    Button(onClick = { chosenDevice?.let { onConnect(it, inputPort, outputPort) } }, enabled = chosenDevice?.inputPorts?.let { inputPort in 0 until it } == true, modifier = Modifier.height(36.dp)) { Text("Connect") }
                }
                HorizontalDivider()
                Text("HeadRush Remote · browser editor + scene backup API", fontWeight = FontWeight.Bold)
                OutlinedTextField(value = host, onValueChange = { host = it }, label = { Text("headrushprime.local or private IP") }, singleLine = true)
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Button(onClick = {
                    onChange(preferences.copy(primeHost = host.trim()))
                    onOpenEditor()
                    }, modifier = Modifier.weight(1f).height(36.dp)) { Text("Open Web Editor") }
                    Button(onClick = {
                        onChange(preferences.copy(primeHost = host.trim()))
                        message = "Checking editor host…"
                        onCheckEditor(host)
                    }, modifier = Modifier.height(36.dp)) { Text("Check") }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Button(onClick = {
                        onChange(preferences.copy(primeHost = host.trim()))
                        onConnectRemote(host)
                    }, modifier = Modifier.weight(1f).height(36.dp)) { Text("Connect Prime API") }
                    Button(onClick = onDisconnectRemote, enabled = remoteConnection != null, modifier = Modifier.height(36.dp)) { Text("Disconnect") }
                }
                Text(remoteConnection ?: "Remote API · not connected", color = SoftText, fontSize = 12.sp)
                Text("The API uses an undocumented local HTTP interface. Effect sync and recall feedback only read from it. Scene writes occur only after a backed-up before/after preview and explicit confirmation; model/firmware compatibility still needs a full-size Prime test. Open the official editor to approve or inspect the connection. Reconnecting MIDI sends no performance messages.", color = SoftText, fontSize = 12.sp)
                if (preferences.demoMode) {
                    Button(onClick = { onChange(preferences.copy(demoMode = false)) }, modifier = Modifier.height(36.dp)) { Text("Exit demo mode") }
                } else {
                    Button(onClick = { onChange(preferences.copy(demoMode = true)) }, modifier = Modifier.height(36.dp)) { Text("Enter demo mode") }
                }
                message?.let { Text(it, color = SoftText) }
            }
        },
        confirmButton = { Button(onClick = onDismiss) { Text("Done") } },
    )
}

private class DemoPrime : dev.kokizzu.headrushprime.domain.MidiCommandTransport, SceneStateReader {
    private val sides = (1..6).associateWith { SceneSide.B }.toMutableMap()
    private var last: ScenePosition? = null
    override val connected: Boolean = true
    override suspend fun currentRigId(): String = "demo-rig"
    override suspend fun lastScenePosition(): ScenePosition? = last
    override suspend fun sendControlChange(controller: Int, value: Int): Boolean {
        if (controller !in 21..26 || value != 127) return false
        val scene = controller - 20
        if (scene == 3 && last?.scene != 3) (1..6).forEach { sides[it] = SceneSide.B }
        val side = if (sides[scene] == SceneSide.A) SceneSide.B else SceneSide.A
        sides[scene] = side
        last = ScenePosition(scene, side, "demo-rig")
        return true
    }
}
