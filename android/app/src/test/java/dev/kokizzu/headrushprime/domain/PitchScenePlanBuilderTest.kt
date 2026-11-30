package dev.kokizzu.headrushprime.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PitchScenePlanBuilderTest {
    @Test
    fun `builds six A B pairs from minus five through plus six and leaves other blocks no change`() {
        val proposal = PitchScenePlanBuilder.build(snapshot(), PitchPresetMap(2, (-5..6).associateWith { "  Shift $it  " }))

        assertEquals((1..6).toSet(), proposal.keys)
        proposal.forEach { (scene, config) ->
            val firstOffset = -5 + (scene - 1) * 2
            assertEquals("Pitch $firstOffset/${firstOffset + 1}", config.userLabel)
            assertEquals(2, config.numberOfStates)
            assertEquals("Shift $firstOffset", config.a.blocks.single { it.slot == 2 }.presetId)
            assertEquals("Shift ${firstOffset + 1}", config.b.blocks.single { it.slot == 2 }.presetId)
            assertEquals(SceneBlockMode.ON, config.a.blocks.single { it.slot == 2 }.mode)
            assertEquals(SceneBlockMode.ON, config.b.blocks.single { it.slot == 2 }.mode)
            assertTrue(config.a.blocks.filterNot { it.slot == 2 }.all {
                it.mode == SceneBlockMode.NO_CHANGE && (
                    (it.slot == 1 && it.presetId == "Comp preset") ||
                        (it.slot == 3 && it.presetId == "Delay preset")
                    )
            })
            assertTrue(config.b.blocks.filterNot { it.slot == 2 }.all {
                it.mode == SceneBlockMode.NO_CHANGE && (
                    (it.slot == 1 && it.presetId == "Comp preset") ||
                        (it.slot == 3 && it.presetId == "Delay preset")
                    )
            })
        }
    }

    @Test(expected = IllegalArgumentException::class)
    fun `refuses a missing pitch preset before preview`() {
        PitchScenePlanBuilder.build(snapshot(), PitchPresetMap(2, (-5..5).associateWith { "Shift $it" }))
    }

    @Test(expected = IllegalArgumentException::class)
    fun `refuses a slot that is empty in the active rig`() {
        PitchScenePlanBuilder.build(snapshot(emptyPitchSlot = true), PitchPresetMap(2, (-5..6).associateWith { "Shift $it" }))
    }

    private fun snapshot(emptyPitchSlot: Boolean = false): RigSceneSnapshot = RigSceneSnapshot(
        rigId = "rig-a",
        rigName = "Test rig",
        firmware = "simulator",
        switches = (1..8).associateWith { switch ->
            fun state(label: String): SceneStateConfig = SceneStateConfig(
                label = label,
                blocks = listOf(
                    SceneBlockAssignment(1, "Compressor", "Comp preset", SceneBlockMode.ON),
                    SceneBlockAssignment(2, if (emptyPitchSlot) "Empty Slot" else "Pitch", null, SceneBlockMode.OFF),
                    SceneBlockAssignment(3, "Delay", "Delay preset", SceneBlockMode.ON),
                ),
                midiActions = listOf(SceneMidiAction(1, 1, 0, 0, 20, 127)),
                midiOutPresetName = "Keep MIDI preset",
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
                a = state("A"),
                b = state("B"),
            )
        },
    )
}
