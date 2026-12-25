extends "res://tools/parity/export_movement_overwatch_goldens.gd"

# Ork / Custodes Movement-phase stratagem EFFECTS (session Z3, R1's never-fired stratagems,
# .llm/orks-custodes-rule-coverage.md): Y6's live MovementPhase oracle
# (export_movement_overwatch_goldens.gd) with scripted moves (BEGIN_NORMAL_MOVE / BEGIN_ADVANCE /
# BEGIN_FALL_BACK, a STAGE_MODEL_MOVE per model, CONFIRM_UNIT_MOVE), each stratagem USED and the
# same moves with its window DECLINED: STOMPING JUGGERNAUT (Dread Mob), MIND MOSTLY ON THE MISSION /
# WHILE THEIR BACKS ARE TURNED (Taktikal Brigade), WHERE D'YA FINK YOU'RE GOING? (Da Big Hunt),
# WHIRLIGIG EVASION (Flyboyz), DELICIOUS EATING SQUIGS (Kult of Speed), SWIFT AS THE EAGLE (Guardians
# of the Throne, Honoured Companions), UNCEASING ONSLAUGHT / UNSTOPPABLE MOMENTUM (Might of the
# Moritoi), INEXORABLE (Solar Watch).
#
# A case: "moves" [{unit, kind: normal|advance|fall_back, dx, dy (inches, every model)}], "use"
# {window_id: {csv | id, target?, variant?}}, "react" {unit: [dx, dy]} for a reactive normal move the
# used stratagem hands to the non-active player (staged per model, then CONFIRM_UNIT_MOVE), "actions"
# (scripted first, e.g. panel stratagems).
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty; --only=<prefix,...> to probe):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_movement_effects_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-movement-effects-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-movement-effects-goldens.json

var _only := ""

func _initialize() -> void:
	super._initialize()
	if _out_path.ends_with("godot-movement-overwatch-goldens.json"):
		_out_path = "user://parity/godot-movement-effects-goldens.json"
	for a in OS.get_cmdline_user_args():
		if str(a).begins_with("--only="):
			_only = str(a).split("=", true, 1)[1]

## Y6's prep plus detachments (first, as the other oracles) and move_to (a unit's centroid to inches).
func _apply_prep(prep: Dictionary) -> void:
	var dets: Dictionary = prep.get("detachments", {})
	for p in dets:
		GS.state.factions[str(p)]["detachment"] = str(dets[p])
		SM.load_faction_stratagems_for_player(int(p))
	var mv: Dictionary = prep.get("move_to", {})
	for uid in mv:
		# float (64-bit) scalars, as export_shooting_goldens.gd's move_to (Vector2 is 32-bit).
		var models: Array = GS.state.units[uid].get("models", [])
		var cx := 0.0
		var cy := 0.0
		var n := 0
		for m in models:
			if m.get("position") != null and m.get("alive", true):
				cx += float(m.position.x)
				cy += float(m.position.y)
				n += 1
		cx /= maxf(1.0, float(n))
		cy /= maxf(1.0, float(n))
		var dx := float(mv[uid][0]) * PX - cx
		var dy := float(mv[uid][1]) * PX - cy
		for m in models:
			if m.get("position") != null:
				m["position"] = {"x": float(m.position.x) + dx, "y": float(m.position.y) + dy}
	var stt: Dictionary = prep.get("status", {})
	for uid in stt:
		GS.state.units[uid]["status"] = int(stt[uid])
	var wl: Dictionary = prep.get("wounds_lost", {})
	for uid in wl:
		for m in GS.state.units[uid].get("models", []):
			if m.get("alive", true):
				m["current_wounds"] = maxi(1, int(m.get("current_wounds", m.get("wounds", 1))) - int(wl[uid]))
	super._apply_prep(prep)

func _pair(out: Array, name: String, fixture: String, prep: Dictionary, moves: Array, use: Dictionary, extra: Dictionary = {}) -> void:
	var used := {"name": name, "fixture": fixture, "prep": prep.duplicate(true), "moves": moves.duplicate(true), "use": use}
	var declined := {"name": name + "_declined", "fixture": fixture, "prep": prep.duplicate(true), "moves": moves.duplicate(true)}
	for k in extra:
		used[k] = extra[k]
		if k != "actions" and k != "react":
			declined[k] = extra[k]
	out.append(used)
	out.append(declined)

func _cases() -> Array:
	var out: Array = []
	# ── ork11e_orks_active (P1 Orks moving) ──
	# STOMPING JUGGERNAUT (Dread Mob): the Killa Kans (ORKS WALKER) selected to move: MOBILE.
	_pair(out, "stomping_juggernaut", "ork11e_orks_active", {"detachments": {"1": "Dread Mob"}},
		[{"unit": "U_KILLA_KANS_A", "kind": "normal", "dx": 0.0, "dy": -1.0}],
		{"unit_selected_to_move": {"csv": "stomping-juggernaut-dread-mob", "target": "U_KILLA_KANS_A"}})
	# MIND MOSTLY ON THE MISSION (Taktikal Brigade): the Kommandos selected to advance.
	_pair(out, "mind_mostly_on_the_mission", "ork11e_orks_active", {"detachments": {"1": "Taktikal Brigade"}},
		[{"unit": "U_KOMMANDOS_A", "kind": "advance", "dx": 0.0, "dy": 2.0}],
		{"unit_selected_to_move": {"csv": "mind-mostly-on-the-mission-taktikal-brigade", "target": "U_KOMMANDOS_A"}})
	# DELICIOUS EATING SQUIGS (Kult of Speed, panel): the Squigbuggies heal the Nobz (moved within 3", 1 wound lost each).
	var des := {"detachments": {"1": "Kult of Speed"}, "move_to": {"U_NOBZ_A": [25.0, 9.5]}, "wounds_lost": {"U_NOBZ_A": 1}}
	out.append({"name": "delicious_eating_squigs", "fixture": "ork11e_orks_active", "prep": des, "moves": [],
		"actions": [{"type": "USE_STRATAGEM", "player": 1, "stratagem_id": "faction_ork_kult_of_speed_delicious_eating_squigs", "target_unit_id": "U_RUKKATRUKK_SQUIGBUGGIES_A"}]})
	out.append({"name": "delicious_eating_squigs_declined", "fixture": "ork11e_orks_active", "prep": des, "moves": []})
	# ── ork11e_orks_reactive (P1 Custodes moving, P2 Orks reacting) ──
	# WHERE D'YA FINK YOU'RE GOING? (Da Big Hunt): the Allarus fall back from the Beast Snagga Boyz.
	_pair(out, "where_dya_fink", "ork11e_orks_reactive", {"detachments": {"2": "Da Big Hunt"}},
		[{"unit": "U_ALLARUS_CUSTODIANS_A", "kind": "fall_back", "dx": -4.5, "dy": -1.5}],
		{"enemy_selected_to_fall_back": {"csv": "where-dya-fink-youre-going-da-big-hunt"}})
	# WHILE THEIR BACKS ARE TURNED (Taktikal Brigade): Custodian Guard A fall back 5" from Boyz B, who were
	# engaged at the start of the phase; at its end the Boyz make a normal move (staged 1" back).
	_pair(out, "while_their_backs_are_turned", "ork11e_orks_reactive", {"detachments": {"2": "Taktikal Brigade"}},
		[{"unit": "U_CUSTODIAN_GUARD_A", "kind": "fall_back", "dx": 0.0, "dy": -5.0}],
		{"movement_phase_end": {"csv": "while-their-backs-are-turned-taktikal-brigade", "target": "U_BOYZ_B"}},
		{"react": {"U_BOYZ_B": [0.0, 1.0]}})
	# WHIRLIGIG EVASION (Flyboyz): the Deffkoptas moved to (31, 15); Custodian Guard F end a move ~6" from them.
	_pair(out, "whirligig_evasion", "ork11e_orks_reactive", {"detachments": {"2": "Flyboyz"}, "move_to": {"U_DEFFKOPTAS_A": [31.0, 15.0]}},
		[{"unit": "U_CUSTODIAN_GUARD_F", "kind": "normal", "dx": 1.0, "dy": 0.0}],
		{"enemy_ended_move": {"csv": "whirligig-evasion-flyboyz", "target": "U_DEFFKOPTAS_A"}},
		{"react": {"U_DEFFKOPTAS_A": [1.5, 0.0]}})
	# ── cus11e_c5_reactive (P1 Orks moving, P2 Custodes reacting): SWIFT AS THE EAGLE (both detachments) ──
	for d in [["guardians_of_the_throne", "Guardians of the Throne", "swift-as-the-eagle-guardians-of-the-throne"],
			["honoured_companions", "Honoured Companions", "swift-as-the-eagle-honoured-companions"]]:
		_pair(out, "swift_as_the_eagle_" + str(d[0]), "cus11e_c5_reactive", {"detachments": {"2": d[1]}, "move_to": {"U_NOBZ_A": [26.0, 36.0]}},
			[{"unit": "U_NOBZ_A", "kind": "normal", "dx": 0.0, "dy": 0.5}],
			{"enemy_ended_move": {"csv": d[2], "target": "U_CUSTODIAN_GUARD_B"}},
			{"react": {"U_CUSTODIAN_GUARD_B": [0.0, 1.5]}})
	# ── cus11e_c5_active (P1 Custodes moving): the Telemon (DREADNOUGHT) ──
	_pair(out, "unstoppable_momentum", "cus11e_c5_active", {"detachments": {"1": "Might of the Moritoi"}},
		[{"unit": "U_TELEMON_A", "kind": "normal", "dx": 0.0, "dy": -2.0}],
		{"unit_selected_to_move": {"csv": "unstoppable-momentum-might-of-the-moritoi", "target": "U_TELEMON_A"}})
	_pair(out, "unceasing_onslaught", "cus11e_c5_active", {"detachments": {"1": "Might of the Moritoi"}},
		[{"unit": "U_TELEMON_A", "kind": "advance", "dx": 0.0, "dy": -2.0}],
		{"unit_ended_advance_move": {"csv": "unceasing-onslaught-might-of-the-moritoi", "target": "U_TELEMON_A"}})
	# GOLDEN LIGHT OF THE MOIRAIDES (Dread Host): the Custodian Wardens (in reserves) selected to arrive,
	# then placed (candidate spots more than 9" from every enemy model).
	var gl := {"detachments": {"1": "Dread Host"}, "status": {"U_CUSTODIAN_WARDENS_A": 7}, "model_fields": {"U_CUSTODIAN_WARDENS_A": {"position": null}}}
	var arrive := [{"type": "CUS11E_SELECT_INGRESS_UNIT", "unit_id": "U_CUSTODIAN_WARDENS_A", "player": 1}]
	# Candidate placements in turn (each try recorded; the ones after the first accepted are refused: not in reserves).
	for spot in [[1.5, 50.0, 0.0, 2.0], [42.5, 36.0, 0.0, 2.0], [22.0, 8.0, 2.0, 0.0]]:
		var mp: Array = []
		for i in range(3):
			mp.append({"x": (float(spot[0]) + i * float(spot[2])) * PX, "y": (float(spot[1]) + i * float(spot[3])) * PX})
		arrive.append({"type": "PLACE_REINFORCEMENT", "unit_id": "U_CUSTODIAN_WARDENS_A", "player": 1, "model_positions": mp})
	out.append({"name": "golden_light_of_the_moiraides", "fixture": "cus11e_c5_active", "prep": gl, "moves": [], "actions": arrive.duplicate(true),
		"use": {"unit_selected_to_ingress": {"csv": "golden-light-of-the-moiraides-dread-host", "target": "U_CUSTODIAN_WARDENS_A"}}})
	out.append({"name": "golden_light_of_the_moiraides_declined", "fixture": "cus11e_c5_active", "prep": gl, "moves": [], "actions": arrive.duplicate(true)})
	# INEXORABLE (Solar Watch): the Custodian Wardens selected to advance.
	_pair(out, "inexorable", "cus11e_c5_active", {"detachments": {"1": "Solar Watch"}},
		[{"unit": "U_CUSTODIAN_WARDENS_A", "kind": "advance", "dx": 0.0, "dy": 2.0}],
		{"unit_selected_to_move": {"csv": "inexorable-solar-watch", "target": "U_CUSTODIAN_WARDENS_A"}})
	if _only != "":
		return out.filter(func(c): return Array(_only.split(",")).any(func(pre): return str(c.name).begins_with(pre)))
	return out

func _next_actions(phase, c: Dictionary) -> Array:
	if phase.has_pending_stratagem_window():
		var pend: Dictionary = phase.get_pending_stratagem_window()
		var wid := str(pend.get("window_id", ""))
		var player := int(pend.get("player", 0))
		var want = c.get("use", {}).get(wid, null)
		if want is Dictionary:
			for o in pend.get("offers", []):
				var sid := str(o.get("stratagem_id", ""))
				var s = SM.get_stratagem(sid)
				if want.has("id") and sid != str(want.id):
					continue
				if want.has("csv") and str(s.get("csv_id", "")) != str(want.csv):
					continue
				for t in o.get("targets", []):
					var tgt := str(t.get("unit_id", ""))
					if str(want.get("target", "")) != "" and tgt != str(want.target):
						continue
					c.use.erase(wid)  # once per case
					var use := {"type": "USE_WINDOW_STRATAGEM", "player": player, "window_id": wid, "stratagem_id": sid, "target_unit_id": tgt}
					if want.has("variant"):
						use["context"] = {"variant_id": str(want.variant)}
					var vs: Array = t.get("variants", [])
					if not want.has("variant") and bool(t.get("require_variant", false)) and not vs.is_empty():
						var with_variant := use.duplicate(true)
						with_variant["context"] = {"variant_id": str(vs[0].get("id", ""))}
						return [use, with_variant]
					var sec = t.get("secondary", null)
					if sec is Dictionary and not sec.get("options", []).is_empty():
						var with_choice := use.duplicate(true)
						var cx: Dictionary = with_choice.get("context", {})
						cx["secondary_id"] = str(sec.options[0].get("id", ""))
						with_choice["context"] = cx
						return [use, with_choice]
					return [use]
		return [{"type": "DECLINE_WINDOW_STRATAGEM", "player": player, "window_id": wid}]
	# A reactive normal move handed to a player (the paused follow-up): stage its models, confirm.
	var rm: Dictionary = phase._ork11e_reactive_move
	if bool(phase._window_followup_pending) and not rm.is_empty():
		var ruid := str(rm.get("unit_id", ""))
		var rp := int(rm.get("player", phase._reactive_move_owner))
		if not c.has("_react_done"):
			c["_react_done"] = true
			var d: Array = c.get("react", {}).get(ruid, [0.0, 0.0])
			var acts := _stage(ruid, rp, float(d[0]), float(d[1]))
			acts.append({"type": "CONFIRM_UNIT_MOVE", "actor_unit_id": ruid, "player": rp, "payload": {}})
			return acts
	if phase._awaiting_rapid_ingress:
		return [{"type": "DECLINE_RAPID_INGRESS", "player": int(phase._rapid_ingress_player)}]
	if phase._awaiting_reroll_decision:
		return [{"type": "DECLINE_COMMAND_REROLL", "actor_unit_id": str(phase._reroll_pending_unit_id), "player": int(GS.get_active_player())}]
	# Scripted actions (panel stratagems), once each.
	if not c.has("_acted"):
		c["_acted"] = 0
	var scripted: Array = c.get("actions", [])
	if int(c._acted) < scripted.size():
		var sa: Dictionary = scripted[int(c._acted)].duplicate(true)
		c["_acted"] = int(c._acted) + 1
		return [sa]
	# The case's moves, in order: BEGIN_<kind> (its window answered above), then the staged models + CONFIRM.
	var active := int(GS.get_active_player())
	if not c.has("_mv"):
		c["_mv"] = 0
		c["_begun"] = false
	var moves: Array = c.get("moves", [])
	if int(c._mv) < moves.size():
		var mv: Dictionary = moves[int(c._mv)]
		var uid := str(mv.unit)
		if not bool(c._begun):
			c["_begun"] = true
			var kind: String = {"normal": "BEGIN_NORMAL_MOVE", "advance": "BEGIN_ADVANCE", "fall_back": "BEGIN_FALL_BACK"}[str(mv.get("kind", "normal"))]
			return [{"type": kind, "actor_unit_id": uid, "player": active}]
		c["_mv"] = int(c._mv) + 1
		c["_begun"] = false
		var acts := _stage(uid, active, float(mv.get("dx", 0.0)), float(mv.get("dy", 0.0)))
		acts.append({"type": "CONFIRM_UNIT_MOVE", "actor_unit_id": uid, "player": active, "payload": {}})
		return acts
	return super._next_actions(phase, c)

## A STAGE_MODEL_MOVE per alive model of `uid`, each moved (dx, dy) inches.
func _stage(uid: String, player: int, dx: float, dy: float) -> Array:
	var out: Array = []
	for m in GS.state.units[uid].get("models", []):
		if not m.get("alive", true) or m.get("position", null) == null:
			continue
		out.append({"type": "STAGE_MODEL_MOVE", "actor_unit_id": uid, "player": player,
			"payload": {"model_id": str(m.get("id", "")), "dest": [float(m.position.x) + dx * PX, float(m.position.y) + dy * PX]}})
	return out
