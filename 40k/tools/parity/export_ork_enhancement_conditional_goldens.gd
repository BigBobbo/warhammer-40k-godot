extends "res://tools/parity/export_ork_enhancement_goldens.gd"

# Codex: Orks enhancements whose attack effect needs a specific board (session AI2), through the
# REAL attack pipeline: boards / bearers of export_ork_enhancement_goldens.gd, then per enhancement
# its condition set up (pokes), its offer answered as the game's window does (explicit "use" call,
# RulesEngine test seed `use_seed` for its roll), and one RulesEngine attack with a recording RNG.
# Every case runs on the built board and on the baseline (bearer before the list build, no
# enhancement): the TS side replays both exactly and proves the enhancement changes the outcome.
#   targetin_gizmos      Big Mek embarked in the bearer wagon (riled up or not); the wagon shoots
#   blitzboss            the bearer's group embarked in a transport, shot with AP -4 (5+ InSv)
#   boss_boomer          a Warboss embarked in the bearer wagon; the wagon shoots and is shot
#   dreadherder          an ORKS WALKER within 3"; the walker is selected to shoot (offer used), shoots
#   temperamental_shokka the bearer is selected to shoot (offer used: the D6), shoots
#   warphead             the bearer alone killed by heavy shooting, then the destruction step
#                        (Deadly Demise D6: get_deadly_demise_value + resolve_deadly_demise)
# boss_boomer grants the embarked Warboss's Intimidating Motivation / Keep Huntin' (movement-window
# abilities): no attack effect; its cases are kept for exactness only.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_ork_enhancement_conditional_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-ork-enhancement-conditional-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-ork-enhancement-conditional-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Cases = preload("res://tools/parity/enh_attack_cases.gd")
const SLUGS := ["targetin_gizmos", "blitzboss", "boss_boomer", "dreadherder", "temperamental_shokka", "warphead"]

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[OrkEnhCond] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	OA = load("res://scripts/codex/orks/OrkAbilities11e.gd")
	E = load("res://scripts/codex/orks/OrkEnhancements11e.gd")
	GameConstants.edition = 11
	var rules = root.get_node("RulesEngine")
	var rng_script = load("res://tools/parity/attack_golden_rng.gd")
	var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(SAVE))
	var alm = root.get_node("ArmyListManager")
	var rosters := {}
	for r in ROSTERS:
		rosters[r] = alm._process_army_data(_json(r), 1)
	var board := _board(base, rosters)
	var out_e: Array = []
	var n := 0
	for slug in SLUGS:
		var e := _enhancement(board, str(slug))
		var rec := {"key": slug, "name": e.get("name", ""), "bearer": e.bearer, "cases": []}
		if e.bearer == "":
			out_e.append(rec)
			continue
		var group: Array = [e.bodyguard, e.bearer] if e.has("bodyguard") else [e.bearer]
		var st: Dictionary = e.state
		var bl: Dictionary = st.duplicate(true)
		var bb: Dictionary = e.bearer_before.duplicate(true)
		bb.meta["enhancements"] = []
		bl.units[e.bearer] = bb
		rec["group"] = group
		rec["state"] = st
		rec["baseline"] = bl
		var specs := _specs(rules, str(slug), st, group, e.bearer)
		var seed := 9100
		for sp in specs:
			for use_seed in sp.get("use_seeds", [4242]):
				for _k in range(int(sp.get("seeds", 2))):
					seed += 1
					var ak: String = str(sp.get("after_kill", ""))
					var c := {"name": "%s use_seed=%d" % [sp.name, use_seed], "pokes": sp.pokes, "uses": sp.get("uses", []), "action": sp.action, "seed": seed, "use_seed": use_seed, "after_kill": ak}
					c["with"] = Cases.run_conditional(self, rng_script, E, true, st, sp.pokes, c.uses, sp.action, seed, use_seed, ak)
					c["base"] = Cases.run_conditional(self, rng_script, E, true, bl, sp.pokes, c.uses, sp.action, seed, use_seed, ak)
					rec.cases.append(c)
					n += 1
		out_e.append(rec)
	var out := {"header": Lib.header("ork_enhancement_conditional", {"format": "w40k-enhancement-conditional-goldens", "format_version": 1}),
		"faction": "orks", "enhancements": out_e}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[OrkEnhCond] wrote %s (%d enhancements, %d cases)" % [_out_path, out_e.size(), n])
	return 0

func _meta(phase: int, active: int) -> Array:
	return [{"op": "set", "path": "meta.phase", "value": phase}, {"op": "set", "path": "meta.active_player", "value": active},
		{"op": "set", "path": "meta.battle_round", "value": 2}]

func _specs(rules, slug: String, st: Dictionary, group: Array, bearer: String) -> Array:
	var head: String = group[0]
	var tgt: String = KEEP_P2[0]
	var out: Array = []
	match slug:
		"targetin_gizmos":
			var mek := _first(st, func(u): return _has_kw(u, "BIG MEK") and int(u.get("owner", 0)) == 1, group)
			if mek == "":
				return out
			for riled in [false, true]:
				var pk: Array = _meta(8, 1) + Cases.embark_pokes(st, [mek], bearer) + Cases._place(st, tgt, bearer, 6.0)
				if riled:
					pk.append({"op": "set", "path": "units.%s.flags.ork11e_riled_up" % bearer, "value": true})
				for a in Cases.shoot_actions(rules, Cases.poked(st, pk), bearer, tgt):
					out.append({"name": "wagon_shoots%s %s" % [" riled" if riled else "", a.payload.assignments[0].weapon_id], "pokes": pk, "action": a, "seeds": 3})
		"boss_boomer":
			var boss := _first(st, func(u): return _has_kw(u, "WARBOSS") and int(u.get("owner", 0)) == 1, group)
			if boss == "":
				return out
			var pk: Array = _meta(8, 1) + Cases.embark_pokes(st, [boss], bearer) + Cases._place(st, tgt, bearer, 6.0)
			for a in Cases.shoot_actions(rules, Cases.poked(st, pk), bearer, tgt):
				out.append({"name": "wagon_shoots " + str(a.payload.assignments[0].weapon_id), "pokes": pk, "action": a, "seeds": 2})
			var ep: Array = _meta(8, 2) + Cases.embark_pokes(st, [boss], bearer) + Cases._place(st, tgt, bearer, 6.0) + Cases.heavy_weapon_pokes(st, tgt)
			for a in Cases.shoot_actions(rules, Cases.poked(st, ep), tgt, bearer).slice(0, 1):
				out.append({"name": "wagon_shot", "pokes": ep, "action": a, "seeds": 2})
		"blitzboss":
			var transport := _first(st, func(u): return _has_kw(u, "TRANSPORT") and not _has_kw(u, "WALKER") and int(u.get("owner", 0)) == 1, group)
			if transport == "":
				return out
			var ep: Array = _meta(8, 2) + Cases.embark_pokes(st, group, transport) + Cases._place(st, tgt, transport, 6.0) + Cases.heavy_weapon_pokes(st, tgt)
			for a in Cases.shoot_actions(rules, Cases.poked(st, ep), tgt, transport).slice(0, 1):
				out.append({"name": "transport_shot", "pokes": ep, "action": a, "seeds": 3})
		"dreadherder":
			var walker := _first(st, func(u): return _has_kw(u, "WALKER") and _has_kw(u, "ORKS") and not _has_kw(u, "BIG MEK"), group)
			if walker == "":
				return out
			var bp: Dictionary = _pos(st, bearer, 0)
			var pk: Array = _meta(8, 1)
			for i in range(st.units[walker].models.size()):
				pk.append({"op": "set", "path": "units.%s.models.%d.position" % [walker, i], "value": {"x": float(bp.x) + (2.6 + i * 3.0) * PX, "y": float(bp.y)}})
			var s1 := Cases.poked(st, pk)
			pk = pk + Cases._place(s1, tgt, walker, 6.0)
			var uses := [{"player": 1, "window": "unit_selected_to_shoot", "ctx": {"phase": 8, "unit_id": walker, "window_id": "unit_selected_to_shoot"}}]
			for a in Cases.shoot_actions(rules, Cases.poked(st, pk), walker, tgt):
				out.append({"name": "walker_shoots " + str(a.payload.assignments[0].weapon_id), "pokes": pk, "uses": uses, "action": a, "seeds": 3})
		"temperamental_shokka":
			var pk: Array = _meta(8, 1) + Cases._place(st, tgt, head, 6.0)
			var uses := [{"player": 1, "window": "unit_selected_to_shoot", "ctx": {"phase": 8, "unit_id": bearer, "window_id": "unit_selected_to_shoot"}}]
			for a in Cases.shoot_actions(rules, Cases.poked(st, pk), head, tgt):
				out.append({"name": "shoots " + str(a.payload.assignments[0].weapon_id), "pokes": pk, "uses": uses, "action": a, "seeds": 1, "use_seeds": [4242, 7, 99, 3, 11, 23]})
		"warphead":
			var pk: Array = _meta(8, 2) + Cases.detach_pokes(group) + Cases._place(st, tgt, bearer, 6.0) + Cases.heavy_weapon_pokes(st, tgt)
			for a in Cases.shoot_actions(rules, Cases.poked(st, pk), tgt, bearer).slice(0, 1):
				out.append({"name": "bearer_killed", "pokes": pk, "action": a, "seeds": 8, "after_kill": bearer})
	return out
