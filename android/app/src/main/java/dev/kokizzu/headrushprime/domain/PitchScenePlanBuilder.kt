package dev.kokizzu.headrushprime.domain

/** Builds the left 2×3 pitch layout and the two right-side effect latches. */
object PitchScenePlanBuilder {
    fun build(
        snapshot: RigSceneSnapshot,
        playingRoot: Note,
        effects: EffectsSnapshot? = null,
    ): Map<Int, FootswitchSceneConfig> {
        require(snapshot.switches.keys == (1..8).toSet()) { "A complete eight-switch snapshot is required" }
        val dropSlot = findEffectSlot(snapshot, effects, "Drop Tune")
        val upSlot = findEffectSlot(snapshot, effects, "Up Tune")
        require(dropSlot != upSlot) { "Drop Tune and Up Tune must occupy separate effect slots" }
        val acousticSim = findNamedEffect(snapshot, effects) { it.equals("Acoust Sim", ignoreCase = true) || it.equals("Acoustic Sim", ignoreCase = true) }
        val firstDistortion = findNamedEffect(snapshot, effects) { it.contains("dist", ignoreCase = true) }

        val proposal = linkedMapOf<Int, FootswitchSceneConfig>()
        PITCH_SCENE_SWITCHES.forEachIndexed { pairIndex, switchNumber ->
            val current = snapshot.switches.getValue(switchNumber)
            val firstOffset = -5 + pairIndex * 2
            val firstNote = noteName(playingRoot.midiSemitone + firstOffset)
            val secondNote = noteName(playingRoot.midiSemitone + firstOffset + 1)
            val label = "$firstNote/$secondNote"

            fun configure(state: SceneStateConfig, offset: Int, color: Int): SceneStateConfig = state.copy(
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
                macroColour = color,
            )

            proposal[switchNumber] = current.copy(
                userLabel = label,
                mode = 2,
                numberOfStates = 2,
                activeState = 0,
                a = configure(current.a, firstOffset, color = 1).copy(label = label),
                b = configure(current.b, firstOffset + 1, color = 2).copy(label = label),
            )
        }
        proposal[4] = toggleAssignment(snapshot.switches.getValue(4), acousticSim)
        proposal[8] = toggleAssignment(snapshot.switches.getValue(8), firstDistortion)
        return proposal
    }

    private fun toggleAssignment(current: FootswitchSceneConfig, effect: EffectSlot): FootswitchSceneConfig = current.copy(
        userLabel = effect.name ?: error("Effect name is unavailable"),
        mode = 0,
        module = effect.name,
        operation = "On",
        numberOfStates = 1,
    )

    private fun findEffectSlot(snapshot: RigSceneSnapshot, effects: EffectsSnapshot?, expectedName: String): Int {
        val fromEffects = effects?.slots?.filter { it.name.equals(expectedName, ignoreCase = true) }
        if (fromEffects != null) {
            require(fromEffects.size == 1) { "$expectedName must appear exactly once in the active effect chain" }
            return fromEffects.single().number
        }
        return findSceneBlockSlot(snapshot, expectedName)
    }

    private fun findNamedEffect(
        snapshot: RigSceneSnapshot,
        effects: EffectsSnapshot?,
        matches: (String) -> Boolean,
    ): EffectSlot {
        val known = effects?.slots
            ?.filter { it.state != SlotState.EMPTY && it.name != null }
            ?.sortedBy { it.number }
            ?: snapshot.switches.values
                .flatMap { configuration -> configuration.a.blocks }
                .distinctBy { it.slot }
                .sortedBy { it.slot }
                .map { EffectSlot(it.slot, it.blockId) }
        return known.firstOrNull { it.name?.let(matches) == true }
            ?: throw IllegalArgumentException("The active rig does not contain the requested effect")
    }

    private fun findSceneBlockSlot(snapshot: RigSceneSnapshot, expectedName: String): Int {
        val foundSlots = PITCH_SCENE_SWITCHES.flatMap { switchNumber ->
            val configuration = snapshot.switches.getValue(switchNumber)
            listOf(configuration.a, configuration.b).map { state ->
                val matching = state.blocks.filter { normalizeBlockName(it.blockId).equals(expectedName, ignoreCase = true) }
                require(matching.size == 1) {
                    "$expectedName must appear exactly once in both states of switch $switchNumber"
                }
                matching.single().slot
            }
        }
        require(foundSlots.distinct().size == 1) { "$expectedName moves between effect slots across pitch switches" }
        return foundSlots.first()
    }

    private fun normalizeBlockName(value: String): String = value
        .replace('_', ' ')
        .trim()
        .replace(Regex("\\s+"), " ")

    private fun noteName(semitone: Int): String =
        Note.chromatic[Math.floorMod(semitone, 12)].label.replace('♯', '#')
}
