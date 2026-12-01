package dev.kokizzu.headrushprime.domain

/** Builds six two-state pitch pairs from the active rig's Drop Tune and Up Tune blocks. */
object PitchScenePlanBuilder {
    fun build(snapshot: RigSceneSnapshot, playingRoot: Note): Map<Int, FootswitchSceneConfig> {
        require(snapshot.switches.keys == (1..8).toSet()) { "A complete eight-switch snapshot is required" }
        val dropSlot = findBlockSlot(snapshot, "Drop Tune")
        val upSlot = findBlockSlot(snapshot, "Up Tune")
        require(dropSlot != upSlot) { "Drop Tune and Up Tune must occupy separate effect slots" }

        return (1..6).associateWith { scene ->
            val current = snapshot.switches.getValue(scene)
            val firstOffset = -5 + (scene - 1) * 2
            val firstNote = noteName(playingRoot.midiSemitone + firstOffset)
            val secondNote = noteName(playingRoot.midiSemitone + firstOffset + 1)
            val label = "$firstNote/$secondNote"

            fun configure(state: SceneStateConfig, offset: Int): SceneStateConfig = state.copy(
                blocks = state.blocks.map { block ->
                    when (block.slot) {
                        dropSlot -> block.copy(
                            presetId = if (offset < 0) "+ Down ${-offset}" else block.presetId,
                            mode = if (offset < 0) SceneBlockMode.ON else SceneBlockMode.OFF,
                        )
                        upSlot -> block.copy(
                            presetId = if (offset > 0) "+ Up $offset" else block.presetId,
                            mode = if (offset > 0) SceneBlockMode.ON else SceneBlockMode.OFF,
                        )
                        else -> block.copy(mode = SceneBlockMode.NO_CHANGE)
                    }
                },
            )

            current.copy(
                userLabel = label,
                mode = 2,
                numberOfStates = 2,
                a = configure(current.a, firstOffset).copy(label = label),
                b = configure(current.b, firstOffset + 1).copy(label = label),
            )
        }
    }

    private fun findBlockSlot(snapshot: RigSceneSnapshot, expectedName: String): Int {
        val foundSlots = (1..6).flatMap { scene ->
            val configuration = snapshot.switches.getValue(scene)
            listOf(configuration.a, configuration.b).map { state ->
                val matching = state.blocks.filter { normalizeBlockName(it.blockId) == expectedName }
                require(matching.size == 1) {
                    "$expectedName must appear exactly once in both states of switch $scene"
                }
                matching.single().slot
            }
        }
        require(foundSlots.distinct().size == 1) { "$expectedName moves between effect slots across scenes" }
        return foundSlots.first()
    }

    private fun normalizeBlockName(value: String): String = value
        .replace('_', ' ')
        .trim()
        .replace(Regex("\\s+"), " ")

    private fun noteName(semitone: Int): String =
        Note.chromatic[Math.floorMod(semitone, 12)].label.replace('♯', '#')
}
