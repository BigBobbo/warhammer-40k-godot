class_name ConsolidationMove
extends PileInMove

## 12.07-12.08 — Consolidation move (ISS-050). A GLOBAL step after the
## Fight step: both players move all eligible units (active player
## first), at most one consolidation per unit.
## MAXIMUM DISTANCE: 3"
## ELIGIBLE IF (fight phase): the unit was eligible to fight this phase.
## BEFORE — select consolidation mode (mandatory, assessed in order):
##   ▫ ONGOING: engaged — select every engaged enemy unit.
##   ▫ ENGAGING: otherwise, enemy units within 3" — select one or more.
##   ▫ OBJECTIVE: otherwise, objective within 3" — select one.
## WHILE: ongoing — base-contact models locked, moved models end closer
##   to the closest selected enemy; engaging — closer to closest selected
##   enemy; objective — within range of the objective if possible, else
##   closer to it.
## AFTER: ongoing — started-engaged pairs maintained; engaging — engaged
##   with ALL selected units, and engaged enemies that have not fought
##   are selected by the OPPONENT one at a time and fight (12.04);
##   objective — within range of the selected objective.

const ENGAGING_RANGE_INCHES := 3.0
# Objective range: 3" + 20mm marker radius (matches MissionManager). This is
# "within RANGE of / controls the objective" — the move's END condition.
const OBJECTIVE_RANGE_INCHES := 3.78740157
# Objective-mode ELIGIBILITY is "within 3" of one or more objectives" (12.08
# BEFORE) — a WIDER test than OBJECTIVE_RANGE_INCHES. For open ground the two
# coincide (both "within 3" of the 40mm marker"); they differ on a terrain
# objective, where eligibility is "within 3" of the AREA" while the end
# condition stays "a base ON the area".
const OBJECTIVE_WITHIN_INCHES := 3.0

func _init():
	id = "consolidation"
	display_name = "Consolidate"


func eligible(unit_id: String, board: Dictionary) -> Dictionary:
	var unit = board.get("units", {}).get(unit_id, {})
	if unit.is_empty():
		return {"eligible": false, "reasons": ["unit not found"]}
	if unit.get("flags", {}).get("was_eligible_to_fight", false):
		return {"eligible": true, "reasons": []}
	return {"eligible": false, "reasons": ["unit was not eligible to fight this phase (12.08)"]}


func mode_ids() -> Array:
	return ["ongoing", "engaging", "objective"]


## 12.08 BEFORE — modes are mandatory-if-applicable, assessed in order.
##
## Codex: Adeptus Custodes (11e) Unstoppable Destroyer (WP-C46): "You can
## select any consolidation mode for that consolidation move, regardless of
## that consolidation move's Before Moving restrictions" — the mandatory ORDER
## is lifted: every mode whose own condition holds (engaged / an enemy within
## 3" / an objective within 3") is available, `context.chosen_mode` picks one
## (default: the mandatory one). `context.any_mode` lets other free-choice
## rules reuse this. Ruling (RULINGS.md WP-C46): each mode's own selection
## condition still applies, as EMPEROR'S DOMAIN spells out for its objective
## mode ("provided it meets the conditions of the objective consolidation mode").
func select_mode(unit_id: String, board: Dictionary, _context: Dictionary = {}) -> Dictionary:
	var rules = _rules()
	var free_source := ""
	if bool(_context.get("any_mode", false)):
		free_source = str(_context.get("any_mode_source", "rule"))
	elif GameConstants.edition >= 11 and load("res://scripts/codex/custodes/CustodesDetachments.gd").any_consolidation_mode(unit_id):
		free_source = "Unstoppable Destroyer"
	if free_source != "":
		var applicable: Array = []
		if rules.is_unit_engaged(unit_id, board):
			applicable.append("ongoing")
		if not _enemies_within(unit_id, board, ENGAGING_RANGE_INCHES).is_empty():
			applicable.append("engaging")
		if not _objectives_within(unit_id, board, OBJECTIVE_WITHIN_INCHES).is_empty():
			applicable.append("objective")
		if applicable.is_empty():
			return {"mode": "", "mandatory": false, "available": []}
		var chosen := str(_context.get("chosen_mode", ""))
		var pick: String = chosen if chosen in applicable else str(applicable[0])
		return {"mode": pick, "mandatory": applicable.size() == 1, "available": applicable, "free_choice_source": free_source}
	# Codex: Adeptus Custodes EMPEROR'S DOMAIN (CustodesCodex11e.gd): the objective mode regardless of the BEFORE restrictions.
	if load("res://scripts/codex/custodes/CustodesCodex11e.gd").consolidation_objective_override(unit_id) \
			and not _objectives_within(unit_id, board, OBJECTIVE_WITHIN_INCHES).is_empty():
		return {"mode": "objective", "mandatory": false, "available": ["objective"]}
	if rules.is_unit_engaged(unit_id, board):
		return {"mode": "ongoing", "mandatory": true, "available": ["ongoing"]}
	if not _enemies_within(unit_id, board, ENGAGING_RANGE_INCHES).is_empty():
		return {"mode": "engaging", "mandatory": true, "available": ["engaging"]}
	if not _objectives_within(unit_id, board, OBJECTIVE_WITHIN_INCHES).is_empty():
		return {"mode": "objective", "mandatory": true, "available": ["objective"]}
	return {"mode": "", "mandatory": false, "available": []}


func before_moving(unit_id: String, board: Dictionary, _rng, context: Dictionary) -> Dictionary:
	var mode = str(context.get("mode", select_mode(unit_id, board).mode))
	var out = {"mode": mode, "started_engaged_with": _engaged_enemy_ids(unit_id, board)}
	match mode:
		"ongoing":
			out["targets"] = _engaged_enemy_ids(unit_id, board)
		"engaging":
			var candidates = _enemies_within(unit_id, board, ENGAGING_RANGE_INCHES)
			var chosen: Array = context.get("chosen_targets", [])
			var targets: Array = []
			for t in chosen:
				if t in candidates:
					targets.append(t)
			out["targets"] = targets if not targets.is_empty() else candidates
			out["candidates"] = candidates
		"objective":
			# 12.08 BEFORE: "select ONE of those objectives" — the player's pick
			# (context.chosen_objective) wins; the default is the objective the
			# unit is actually CLOSEST to. It used to be the first eligible
			# marker in board order, which on the official 11e layouts is
			# obj_home_1 -> obj_home_2 -> obj_nml_1 -> obj_nml_2 -> obj_center:
			# a unit within 3" of both its backfield marker and the centre was
			# marched backwards toward the corner with no way to say otherwise.
			var scored = objective_candidates_scored(unit_id, board)
			var objs: Array = []
			for entry in scored:
				objs.append(entry.id)
			var chosen_obj = str(context.get("chosen_objective", ""))
			out["objective_candidates"] = objs
			out["objective_distances_px"] = scored
			out["objective"] = chosen_obj if chosen_obj in objs else (objs[0] if not objs.is_empty() else "")
		_:
			out["error"] = "no consolidation mode applies — the unit cannot move (12.08)"
	return out


func model_move_allowed(unit_id: String, model: Dictionary, new_pos: Dictionary, board: Dictionary, context: Dictionary) -> Dictionary:
	var mode = str(context.get("mode", ""))
	if mode == "ongoing" and _model_in_base_contact_with_enemy(unit_id, model, board):
		return {"allowed": false, "reason": "models in base-contact with enemy models cannot be moved (12.08)"}
	if mode == "ongoing" or mode == "engaging":
		var before = _distance_to_closest_target(unit_id, model, board, context.get("targets", []))
		var moved = model.duplicate(true)
		moved["position"] = new_pos
		var after = _distance_to_closest_target(unit_id, moved, board, context.get("targets", []))
		if after >= before:
			return {"allowed": false, "reason": "each moved model must end closer to the closest selected enemy unit (12.08)"}
		return {"allowed": true, "reason": ""}
	if mode == "objective":
		var obj = _objective_by_id(board, str(context.get("objective", "")))
		if obj.is_empty():
			return {"allowed": false, "reason": "no objective selected"}
		var moved = model.duplicate(true)
		moved["position"] = new_pos
		# In range (terrain-aware) after the move — the goal is satisfied.
		if _model_in_objective_range(moved, obj):
			return {"allowed": true, "reason": ""}
		# Not in range yet: allow it only if it ends closer to the marker.
		var before_d = _model_to_objective_px(model, obj)
		var after_d = _model_to_objective_px(moved, obj)
		if after_d < before_d:
			return {"allowed": true, "reason": "closer (not yet in range)"}
		return {"allowed": false, "reason": "must end within range of the objective if possible, or closer to it (12.08)"}
	return {"allowed": false, "reason": "no consolidation mode"}


func after_moving_conditions(unit_id: String, board: Dictionary, context: Dictionary) -> Dictionary:
	var coh = AttackSequence.check_unit_coherency(board.get("units", {}).get(unit_id, {}))
	var violations: Array = []
	if not coh.coherent:
		violations.append("unit not in coherency: %s" % str(coh.offenders))
	var rules = _rules()
	var unit = board.get("units", {}).get(unit_id, {})
	match str(context.get("mode", "")):
		"ongoing":
			for enemy_id in context.get("started_engaged_with", []):
				var enemy = board.get("units", {}).get(enemy_id, {})
				if enemy.is_empty() or not _any_alive(enemy):
					continue
				if not rules.check_units_in_engagement_range(unit, enemy, board):
					violations.append("models that started engaged with %s must still be engaged with it (12.08)" % enemy_id)
		"engaging":
			for t in context.get("targets", []):
				var enemy = board.get("units", {}).get(t, {})
				if not rules.check_units_in_engagement_range(unit, enemy, board):
					violations.append("unit must be engaged with all selected units (12.08): not engaged with %s" % t)
		"objective":
			var obj = _objective_by_id(board, str(context.get("objective", "")))
			var in_range := false
			for m in unit.get("models", []):
				if m.get("alive", true) and m.get("position") != null \
						and _model_in_objective_range(m, obj):
					in_range = true
					break
			if not in_range:
				violations.append("unit must be within range of the selected objective (12.08)")
	return {"ok": violations.is_empty(), "violations": violations}


## 12.08 AFTER (engaging): enemy units now engaged with this unit that
## have NOT fought become eligible and are selected to fight by the
## opponent, one at a time. Returns those enemy unit ids.
func forced_fights_after_engaging(unit_id: String, board: Dictionary, fought: Dictionary) -> Array:
	var out: Array = []
	for enemy_id in _engaged_enemy_ids(unit_id, board):
		if not fought.get(enemy_id, false):
			out.append(enemy_id)
	return out


# ── helpers ──────────────────────────────────────────────────────────

## Objectives this unit is ELIGIBLE to consolidate onto — 12.08 BEFORE: "within
## 3" of one or more objectives". `margin_inches` is that 3" proximity, NOT the
## control radius: on a terrain objective a unit within 3" of the AREA qualifies
## (it can then move onto it), even though it does not yet control it.
func _objectives_within(unit_id: String, board: Dictionary, margin_inches: float) -> Array:
	var unit = board.get("units", {}).get(unit_id, {})
	var out: Array = []
	for obj in board.get("board", {}).get("objectives", []):
		for m in unit.get("models", []):
			if not m.get("alive", true) or m.get("position") == null:
				continue
			if _model_within_inches_of_objective(m, obj, margin_inches):
				out.append(str(obj.get("id", "")))
				break
	return out


## 12.08 BEFORE (Objective mode) — every objective this unit may select, CLOSEST
## FIRST, as [{id, distance_px}]. The rules let the player "select one of those
## objectives"; the head of this list is the default the UI opens on, so a unit
## sitting between two markers consolidates toward the near one instead of
## whichever happened to be authored first in the layout file.
##
## `distance_px` is the terrain-aware base-edge -> objective distance (0 when the
## model is on it), minimised over the unit's alive models — the same geometry
## the eligibility test uses, so "closest" means what the player would measure:
## for a terrain-hosted objective (14.01) the distance to the AREA, not to its
## centre dot.
func objective_candidates_scored(unit_id: String, board: Dictionary) -> Array:
	var unit = board.get("units", {}).get(unit_id, {})
	var scored: Array = []
	for obj in board.get("board", {}).get("objectives", []):
		var best := INF
		for m in unit.get("models", []):
			if not m.get("alive", true) or m.get("position") == null:
				continue
			if not _model_within_inches_of_objective(m, obj, OBJECTIVE_WITHIN_INCHES):
				continue
			best = minf(best, _model_distance_to_objective_px(m, obj))
		if best < INF:
			scored.append({"id": str(obj.get("id", "")), "distance_px": best})
	# §10 decision 2d: explicit tie-break (Godot sort_custom is unstable).
	scored.sort_custom(func(a, b):
		if a.distance_px != b.distance_px:
			return a.distance_px < b.distance_px
		return str(a.id) < str(b.id))
	return scored


## Ids only, closest first — the selectable set for 12.08 Objective mode.
func objective_candidates(unit_id: String, board: Dictionary) -> Array:
	var out: Array = []
	for entry in objective_candidates_scored(unit_id, board):
		out.append(entry.id)
	return out


## Terrain-aware "is this model within `margin_inches` of the objective?" —
## the Objective-mode ELIGIBILITY test (12.08 BEFORE). Defers to MissionManager
## so terrain objectives measure to the hosting AREA (a unit standing on, or
## within 3" of, the central ruin qualifies — the marker centre can sit several
## inches from its bases). Falls back to the open-ground 3"+20mm centre check
## when MissionManager is unavailable (headless without the autoload tree).
func _model_within_inches_of_objective(model: Dictionary, obj: Dictionary, margin_inches: float) -> bool:
	var root = Engine.get_main_loop().root
	var mm = root.get_node_or_null("/root/MissionManager")
	if mm != null and mm.has_method("model_within_inches_of_objective"):
		return mm.model_within_inches_of_objective(model, obj, margin_inches)
	var meas = root.get_node("/root/Measurement")
	return _model_to_objective_px(model, obj) <= meas.inches_to_px(margin_inches + 0.78740157)


## Terrain-aware "does this model END within RANGE of / control the objective?"
## — the move's END condition (12.08 WHILE/AFTER: "within range of the selected
## objective"). Stricter than eligibility: on a terrain objective the base must
## overlap the AREA, not merely sit within 3" of it. Defers to MissionManager;
## falls back to the open-ground 3"+20mm centre check when it is unavailable.
func _model_in_objective_range(model: Dictionary, obj: Dictionary, fallback_range_inches: float = OBJECTIVE_RANGE_INCHES) -> bool:
	var root = Engine.get_main_loop().root
	var mm = root.get_node_or_null("/root/MissionManager")
	if mm != null and mm.has_method("model_in_objective_range"):
		return mm.model_in_objective_range(model, obj)
	var meas = root.get_node("/root/Measurement")
	return _model_to_objective_px(model, obj) <= meas.inches_to_px(fallback_range_inches)


## Terrain-aware "how far is this model from the objective?" (px, 0 when on it)
## — the ordering key behind objective_candidates_scored(). Defers to
## MissionManager so it matches objective control and the eligibility test;
## falls back to the open-ground marker-edge distance headless.
func _model_distance_to_objective_px(model: Dictionary, obj: Dictionary) -> float:
	var root = Engine.get_main_loop().root
	var mm = root.get_node_or_null("/root/MissionManager")
	if mm != null and mm.has_method("model_distance_to_objective_px"):
		return mm.model_distance_to_objective_px(model, obj)
	var meas = root.get_node("/root/Measurement")
	return maxf(0.0, _model_to_objective_px(model, obj) - meas.inches_to_px(0.78740157))


func _objective_by_id(board: Dictionary, obj_id: String) -> Dictionary:
	for obj in board.get("board", {}).get("objectives", []):
		if str(obj.get("id", "")) == obj_id:
			return obj
	return {}


func _model_to_objective_px(model: Dictionary, obj: Dictionary) -> float:
	var meas = Engine.get_main_loop().root.get_node("/root/Measurement")
	var pos = obj.get("position")
	if pos is Dictionary:
		pos = Vector2(pos.get("x", 0), pos.get("y", 0))
	return meas.model_edge_to_point_distance_px(model, pos)
