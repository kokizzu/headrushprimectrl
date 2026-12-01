package dev.kokizzu.headrushprime.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PitchScenePlanBuilderTest {
    @Test
    fun `auto detects both tuner slots and generates all down up presets and note pair labels`() {
        val proposal = PitchScenePlanBuilder.build(snapshot(), Note.G)

        assertEquals((1..6).toSet(), proposal.keys)
        assertEquals(listOf("D/D#", "E/F", "F#/G", "G#/A", "A#/B", "C/C#"), proposal.values.map { it.userLabel })
        proposal.forEach { (scene, config) ->
            val firstOffset = -5 + (scene - 1) * 2
            assertEquals(2, config.numberOfStates)
            assertEquals(config.userLabel, config.a.label)
            assertEquals(config.userLabel, config.b.label)
            assertTunerState(config.a, 2, firstOffset)
            assertTunerState(config.b, 2, firstOffset + 1)
            assertTrue(config.a.blocks.filterNot { it.slot in 2..3 }.all {
                it.mode == SceneBlockMode.NO_CHANGE && (
                    (it.slot == 1 && it.presetId == "Comp preset") ||
                        (it.slot == 4 && it.presetId == "Delay preset")
                    )
            })
            assertTrue(config.b.blocks.filterNot { it.slot in 2..3 }.all {
                it.mode == SceneBlockMode.NO_CHANGE && (
                    (it.slot == 1 && it.presetId == "Comp preset") ||
                        (it.slot == 4 && it.presetId == "Delay preset")
                    )
            })
            assertEquals("Keep MIDI preset A", config.a.midiOutPresetName)
            assertEquals("Keep MIDI preset B", config.b.midiOutPresetName)
        }
        assertEquals(SceneBlockMode.OFF, proposal.getValue(3).b.blocks.single { it.slot == 2 }.mode)
        assertEquals(SceneBlockMode.OFF, proposal.getValue(3).b.blocks.single { it.slot == 3 }.mode)
        assertEquals("+ Up 6", proposal.getValue(6).b.blocks.single { it.slot == 3 }.presetId)
    }

    @Test
    fun `generated note pair labels follow the selected playing root`() {
        val proposal = PitchScenePlanBuilder.build(snapshot(), Note.A)

        assertEquals("E/F", proposal.getValue(1).userLabel)
        assertEquals("D/D#", proposal.getValue(6).userLabel)
    }

    @Test(expected = IllegalArgumentException::class)
    fun `refuses a missing Drop Tune block before preview`() {
        PitchScenePlanBuilder.build(snapshot(emptyDropSlot = true), Note.G)
    }

    @Test(expected = IllegalArgumentException::class)
    fun `refuses an Up Tune block that moves to another slot between scene states`() {
        PitchScenePlanBuilder.build(snapshot(mismatchedUpSlot = true), Note.G)
    }

    private fun assertTunerState(state: SceneStateConfig, dropSlot: Int, offset: Int) {
        val drop = state.blocks.single { it.slot == dropSlot }
        val up = state.blocks.single { it.slot == dropSlot + 1 }
        when {
            offset < 0 -> {
                assertEquals("+ Down ${-offset}", drop.presetId)
                assertEquals(SceneBlockMode.ON, drop.mode)
                assertEquals("+ Up 2", up.presetId)
                assertEquals(SceneBlockMode.OFF, up.mode)
            }
            offset > 0 -> {
                assertEquals("+ Down 5", drop.presetId)
                assertEquals(SceneBlockMode.OFF, drop.mode)
                assertEquals("+ Up $offset", up.presetId)
                assertEquals(SceneBlockMode.ON, up.mode)
            }
            else -> {
                assertEquals("+ Down 5", drop.presetId)
                assertEquals(SceneBlockMode.OFF, drop.mode)
                assertEquals("+ Up 2", up.presetId)
                assertEquals(SceneBlockMode.OFF, up.mode)
            }
        }
    }

    private fun snapshot(emptyDropSlot: Boolean = false, mismatchedUpSlot: Boolean = false): RigSceneSnapshot = RigSceneSnapshot(
        rigId = "rig-a",
        rigName = "Test rig",
        firmware = "simulator",
        switches = (1..8).associateWith { switch ->
            fun state(label: String, second: Boolean): SceneStateConfig = SceneStateConfig(
                label = label,
                blocks = listOf(
                    SceneBlockAssignment(1, "Compressor", "Comp preset", SceneBlockMode.ON),
                    SceneBlockAssignment(2, if (emptyDropSlot) "Empty Slot" else "Drop Tune", "+ Down 5", SceneBlockMode.OFF),
                    SceneBlockAssignment(
                        if (mismatchedUpSlot && second && switch == 2) 5 else 3,
                        "Up Tune",
                        "+ Up 2",
                        SceneBlockMode.OFF,
                    ),
                    SceneBlockAssignment(4, "Delay", "Delay preset", SceneBlockMode.ON),
                ),
                midiActions = listOf(SceneMidiAction(1, 1, 0, 0, 20, 127)),
                midiOutPresetName = "Keep MIDI preset ${if (second) "B" else "A"}",
                macroColour = 3,
                doubleSwitch = 0,
                pathSwitch = 0,
            )
            FootswitchSceneConfig(
                userLabel = "Existing $switch",
                mode = 2,
                module = "",
                operation = "",
                numberOfStates = 2,
                activeState = 0,
                a = state("A", second = false),
                b = state("B", second = true),
            )
        },
    )
}
