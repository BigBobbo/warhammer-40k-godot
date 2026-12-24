extends "res://tools/parity/export_custodes_enhancement_goldens.gd"

# Codex: Adeptus Custodes enhancements whose attack effect needs a specific board (session AI2),
# through the REAL attack pipeline, as export_ork_enhancement_conditional_goldens.gd (with / baseline
# boards, recorded "use" calls, recording RNG):
#   eagle's eye                 the bearer alone shot with AP -4; the enemy_targets_unit_shooting offer
#                               is answered (3+ InSv until the end of the phase)
#   shroud of the hidden blade  the bearer alone shot (Stealth: every model of the unit has it)
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_custodes_enhancement_conditional_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-custodes-enhancement-conditional-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-custodes-enhancement-conditional-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Cases = preload("res://tools/parity/enh_attack_cases.gd")
const KEYS := ["eagle's eye", "shroud of the hidden blade"]

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[CusEnhCond] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	_re = root.get_node("RulesEngine")
	E = load("res://scripts/codex/custodes/CustodesEnhancements.gd")
	ER = load("res://scripts/codex/EnhancementRules11e.gd")
	GameConstants.edition = 11
	var rng_script = load("res://tools/parity/attack_golden_rng.gd")
	var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(SAVE))
	var out_e: Array = []
	var n := 0
	for k in KEYS:
		var e := _enhancement(base, str(k))
		var rec := {"key": k, "name": e.get("name", ""), "bearer": e.bearer, "cases": []}
		if e.bearer == "":
			out_e.append(rec)
			continue
		var group: Array = e.group
		var st: Dictionary = e.state
		var bl: Dictionary = st.duplicate(true)
		var bb: Dictionary = e.bearer_before.duplicate(true)
		bb.meta["enhancements"] = []
		bl.units[e.bearer] = bb
		rec["group"] = group
		rec["state"] = st
		rec["baseline"] = bl
		var seed := 9300
		for tgt in TARGETS:
			if not st.units.has(tgt):
				continue
			var pk: Array = [{"op": "set", "path": "meta.phase", "value": 8}, {"op": "set", "path": "meta.active_player", "value": 2},
				{"op": "set", "path": "meta.battle_round", "value": 2}] + Cases.detach_pokes(group) + Cases._place(st, tgt, e.bearer, 6.0)
			if k == "eagle's eye":
				pk = pk + Cases.heavy_weapon_pokes(st, tgt)
			var uses: Array = []
			if k == "eagle's eye":
				uses = [{"player": 1, "window": "enemy_targets_unit_shooting", "ctx": {"phase": 8, "target_unit_ids": [e.bearer], "unit_id": tgt, "window_id": "enemy_targets_unit_shooting"}}]
			for a in Cases.shoot_actions(_re, Cases.poked(st, pk), tgt, e.bearer).slice(0, 1):
				for _s in range(3):
					seed += 1
					var c := {"name": "bearer_shot_by %s %s" % [tgt, a.payload.assignments[0].weapon_id], "pokes": pk, "uses": uses, "action": a, "seed": seed, "use_seed": 4242}
					c["with"] = Cases.run_conditional(self, rng_script, E, false, st, pk, uses, a, seed, 4242)
					c["base"] = Cases.run_conditional(self, rng_script, E, false, bl, pk, uses, a, seed, 4242)
					rec.cases.append(c)
					n += 1
		out_e.append(rec)
	var out := {"header": Lib.header("custodes_enhancement_conditional", {"format": "w40k-enhancement-conditional-goldens", "format_version": 1}),
		"faction": "adeptus-custodes", "enhancements": out_e}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[CusEnhCond] wrote %s (%d enhancements, %d cases)" % [_out_path, out_e.size(), n])
	return 0
