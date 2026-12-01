package dev.kokizzu.headrushprime.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PitchScenePlanBuilderTest {
    @Test
    fun `builds the left 2x3 pitch layout with green lime states and effect latches on four and eight`() {
        val proposal = PitchScenePlanBuilder.build(snapshot(), Note.G)

        assertEquals((1..8).toSet(), proposal.keys)
        assertEquals(listOf("D/D#", "E/F", "F#/G", "G#/A", "A#/B", "C/C#"), PITCH_SCENE_SWITCHES.map { proposal.getValue(it).userLabel })
        PITCH_SCENE_SWITCHES.forEachIndexed { pairIndex, switchNumber ->
            val config = proposal.getValue(switchNumber)
            val firstOffset = -5 + pairIndex * 2
            assertEquals(2, config.numberOfStates)
            assertEquals(0, config.activeState)
            assertEquals(config.userLabel, config.a.label)
            assertEquals(config.userLabel, config.b.label)
            assertEquals(1, config.a.macroColour)
            assertEquals(2, config.b.macroColour)
            assertTunerState(config.a, 2, firstOffset)
            assertTunerState(config.b, 2, firstOffset + 1)
            assertTrue(config.a.blocks.filterNot { it.slot in 2..3 }.all {
                it.mode == SceneBlockMode.NO_CHANGE && (
                    (it.slot == 1 && it.presetId == "Comp preset") ||
                        (it.slot == 4 && it.presetId == "Delay preset") ||
                        (it.slot == 5 && it.blockId == "Acoust Sim") ||
                        (it.slot == 6 && it.blockId == "D1 Dist") ||
                        (it.slot == 7 && it.blockId == "DC Distort")
                    )
            })
            assertTrue(config.b.blocks.filterNot { it.slot in 2..3 }.all {
                it.mode == SceneBlockMode.NO_CHANGE && (
                    (it.slot == 1 && it.presetId == "Comp preset") ||
                        (it.slot == 4 && it.presetId == "Delay preset") ||
                        (it.slot == 5 && it.blockId == "Acoust Sim") ||
                        (it.slot == 6 && it.blockId == "D1 Dist") ||
                        (it.slot == 7 && it.blockId == "DC Distort")
                    )
            })
            assertEquals("Keep MIDI preset A", config.a.midiOutPresetName)
            assertEquals("Keep MIDI preset B", config.b.midiOutPresetName)
        }
        assertEquals(SceneBlockMode.OFF, proposal.getValue(3).b.blocks.single { it.slot == 2 }.mode)
        assertEquals(SceneBlockMode.OFF, proposal.getValue(3).b.blocks.single { it.slot == 3 }.mode)
        assertEquals("+ Up 6", proposal.getValue(7).b.blocks.single { it.slot == 3 }.presetId)
        assertEquals(0, proposal.getValue(4).mode)
        assertEquals("Acoust Sim", proposal.getValue(4).module)
        assertEquals("On", proposal.getValue(4).operation)
        assertEquals("D1 Dist", proposal.getValue(8).module)
        assertEquals(0, proposal.getValue(8).mode)
    }

    @Test
    fun `generated note pair labels follow the selected playing root`() {
        val proposal = PitchScenePlanBuilder.build(snapshot(), Note.A)

        assertEquals("E/F", proposal.getValue(1).userLabel)
        assertEquals("D/D#", proposal.getValue(7).userLabel)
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
                    SceneBlockAssignment(5, "Acoust Sim", null, SceneBlockMode.OFF),
                    SceneBlockAssignment(6, "D1 Dist", null, SceneBlockMode.OFF),
                    SceneBlockAssignment(7, "DC Distort", null, SceneBlockMode.OFF),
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
                activeState = if (switch == 1 || switch == 5) 1 else 0,
                a = state("A", second = false),
                b = state("B", second = true),
            )
        },
    )
}
