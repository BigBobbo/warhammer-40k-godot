extends GameStateData

# Parity tooling only (used by tools/parity/export_diff_goldens.gd).
#
# A drop-in subclass of the GameState autoload script. The exporter swaps it
# onto the live GameState node (keeping every member value) so that every
# state change that goes through GameState's own write paths is reported to a
# recorder BEFORE it is applied, in call order:
#   * apply_state_changes(changes)  -- the action-pipeline diff applier
#     (PhaseManager.apply_state_changes forwards here)
#   * set_phase / set_active_player / advance_turn / advance_battle_round
#     -- direct setters, reported as equivalent "set" diffs
# Nothing else changes: each override calls the original implementation.
# Writes that bypass GameState (in-place dictionary writes elsewhere) are NOT
# seen here; the exporter catches those as a structural residual.

var _parity_recorder = null  # object with record_batch(src: String, changes: Array)

func apply_state_changes(changes: Array) -> void:
	if _parity_recorder != null:
		_parity_recorder.record_batch("apply_state_changes", changes.duplicate(true))
	super(changes)

func set_phase(new_phase: Phase) -> void:
	if _parity_recorder != null:
		_parity_recorder.record_batch("set_phase", [{"op": "set", "path": "meta.phase", "value": new_phase}])
	super(new_phase)

func set_active_player(player: int) -> void:
	if _parity_recorder != null:
		_parity_recorder.record_batch("set_active_player", [{"op": "set", "path": "meta.active_player", "value": player}])
	super(player)

func advance_turn() -> void:
	super()
	if _parity_recorder != null:
		_parity_recorder.record_batch("advance_turn", [{"op": "set", "path": "meta.turn_number", "value": state["meta"]["turn_number"]}], true)

func advance_battle_round() -> void:
	super()
	if _parity_recorder != null:
		_parity_recorder.record_batch("advance_battle_round", [{"op": "set", "path": "meta.battle_round", "value": state["meta"]["battle_round"]}], true)
