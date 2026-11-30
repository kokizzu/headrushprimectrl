package dev.kokizzu.headrushprime.domain

data class PitchPresetMap(
    val blockSlot: Int,
    val presetsByOffset: Map<Int, String>,
)

/** Builds a reviewable 1–6 scene proposal while making every unrelated block no-change. */
object PitchScenePlanBuilder {
    fun build(snapshot: RigSceneSnapshot, presetMap: PitchPresetMap): Map<Int, FootswitchSceneConfig> {
        require(snapshot.switches.keys == (1..8).toSet()) { "A complete eight-switch snapshot is required" }
        require(presetMap.blockSlot in 1..14) { "Pitch block slot must be 1 through 14" }
        require(presetMap.presetsByOffset.keys == (-5..6).toSet()) { "Provide one preset for every offset from −5 through +6" }
        val presets = presetMap.presetsByOffset.mapValues { (_, name) -> name.trim() }
        require(presets.values.all(String::isNotBlank)) { "Every pitch offset needs a preset name" }

        val configurations = (1..6).associateWith { scene ->
            val current = snapshot.switches.getValue(scene)
            val pitchBlock = current.a.blocks.firstOrNull { it.slot == presetMap.blockSlot }
                ?: current.b.blocks.firstOrNull { it.slot == presetMap.blockSlot }
                ?: throw IllegalArgumentException("Pitch slot ${presetMap.blockSlot} is missing from switch $scene")
            require(pitchBlock.blockId.isNotBlank() && !pitchBlock.blockId.equals("Empty Slot", true)) {
                "Pitch slot ${presetMap.blockSlot} is empty on switch $scene"
            }
            val secondPitchBlock = current.b.blocks.firstOrNull { it.slot == presetMap.blockSlot }
                ?: throw IllegalArgumentException("Pitch slot ${presetMap.blockSlot} is missing from switch $scene state B")
            require(secondPitchBlock.blockId == pitchBlock.blockId) {
                "Pitch slot ${presetMap.blockSlot} refers to different blocks on switch $scene"
            }

            val firstOffset = -5 + (scene - 1) * 2
            fun configure(state: SceneStateConfig, offset: Int): SceneStateConfig {
                val hasPitchSlot = state.blocks.any { it.slot == presetMap.blockSlot }
                val blocks = state.blocks.map { block ->
                    if (block.slot == presetMap.blockSlot) {
                        block.copy(presetId = presets.getValue(offset), mode = SceneBlockMode.ON)
                    } else {
                        block.copy(mode = SceneBlockMode.NO_CHANGE)
                    }
                }.let { existing ->
                    if (hasPitchSlot) existing else existing + pitchBlock.copy(
                        presetId = presets.getValue(offset),
                        mode = SceneBlockMode.ON,
                    )
                }
                return state.copy(blocks = blocks)
            }

            current.copy(
                userLabel = "Pitch $firstOffset/${firstOffset + 1}",
                mode = 2,
                numberOfStates = 2,
                a = configure(current.a, firstOffset),
                b = configure(current.b, firstOffset + 1),
            )
        }
        return configurations
    }
}
