package dev.kokizzu.headrushprime.midi

import android.content.Context
import android.media.midi.MidiDevice
import android.media.midi.MidiDeviceInfo
import android.media.midi.MidiManager
import android.media.midi.MidiReceiver
import android.os.Handler
import android.os.Looper
import dev.kokizzu.headrushprime.domain.MidiCommandTransport
import dev.kokizzu.headrushprime.domain.effectControlChange
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

data class MidiDeviceSummary(
    val id: Int,
    val name: String,
    val inputPorts: Int,
    val outputPorts: Int,
)

/** Android USB-MIDI endpoint. Opening/reopening a port never sends performance messages. */
class AndroidMidiController(context: Context) : MidiCommandTransport, AutoCloseable {
    private val manager = context.getSystemService(Context.MIDI_SERVICE) as MidiManager
    private val handler = Handler(Looper.getMainLooper())
    private var device: MidiDevice? = null
    private var inputPort: android.media.midi.MidiInputPort? = null
    private var outputPort: android.media.midi.MidiOutputPort? = null
    private var channel: Int = 1
    var receivedMessage: ((ByteArray) -> Unit)? = null

    override val connected: Boolean get() = inputPort != null

    fun availableDevices(): List<MidiDeviceSummary> = manager.devices.map { info ->
        MidiDeviceSummary(
            id = info.id,
            name = info.properties.getString(MidiDeviceInfo.PROPERTY_NAME) ?: "MIDI device ${info.id}",
            inputPorts = info.inputPortCount,
            outputPorts = info.outputPortCount,
        )
    }

    fun setChannel(value: Int) { channel = value.coerceIn(1, 16) }

    suspend fun connect(deviceId: Int, inputPortIndex: Int = 0, outputPortIndex: Int? = 0): Result<Unit> = runCatching {
        disconnect()
        val info = manager.devices.firstOrNull { it.id == deviceId }
            ?: error("MIDI device is no longer available")
        require(inputPortIndex in 0 until info.inputPortCount) { "Choose a valid MIDI port leading to the Prime" }
        require(outputPortIndex == null || outputPortIndex in 0 until info.outputPortCount) { "Choose a valid MIDI feedback port" }
        val opened = suspendCancellableCoroutine<MidiDevice?> { continuation ->
            manager.openDevice(info, { openedDevice ->
                if (continuation.isActive) continuation.resume(openedDevice)
            }, handler)
            continuation.invokeOnCancellation { disconnect() }
        } ?: error("Android could not open the MIDI device")

        val sender = opened.openInputPort(inputPortIndex)
        if (sender == null) {
            opened.close()
            error("This MIDI device has no app-to-pedal input port")
        }
        device = opened
        inputPort = sender
        outputPort = outputPortIndex?.let { opened.openOutputPort(it) }?.also { port ->
            port.connect(object : MidiReceiver() {
                override fun onSend(msg: ByteArray, offset: Int, count: Int, timestamp: Long) {
                    receivedMessage?.invoke(msg.copyOfRange(offset, offset + count))
                }
            })
        }
    }

    override suspend fun sendControlChange(controller: Int, value: Int): Boolean {
        if (controller !in 0..127 || value !in 0..127) return false
        val port = inputPort ?: return false
        val message = byteArrayOf((0xB0 + channel - 1).toByte(), controller.toByte(), value.toByte())
        return runCatching { port.send(message, 0, message.size); true }.getOrElse {
            disconnect()
            false
        }
    }

    suspend fun toggleEffect(slot: Int): Boolean {
        return sendControlChange(effectControlChange(slot), 127)
    }

    fun disconnect() {
        runCatching { outputPort?.disconnect(null) }
        runCatching { outputPort?.close() }
        runCatching { inputPort?.close() }
        runCatching { device?.close() }
        outputPort = null
        inputPort = null
        device = null
    }

    override fun close() = disconnect()
}
