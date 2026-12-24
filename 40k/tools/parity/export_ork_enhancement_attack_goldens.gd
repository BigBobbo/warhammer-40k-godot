extends "res://tools/parity/export_ork_enhancement_goldens.gd"

# Every Codex: Orks (11e) enhancement through the REAL attack pipeline (session AI2): the board,
# bearer and attachment of export_ork_enhancement_goldens.gd (this script extends it and reuses
# _board / _enhancement), then tools/parity/enh_attack_cases.gd's cases (own shooting, own fight
# with and without a charge, the group shot and fought by a P2 unit) through RulesEngine.resolve_shoot
# / resolve_melee_attacks, so a bonus that the hooks compute but the attack path never applies
# (Z1 9323921be: attack_mods dropped merge_attack_mods) cannot pass.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_ork_enhancement_attack_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-ork-enhancement-attack-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-ork-enhancement-attack-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Cases = preload("res://tools/parity/enh_attack_cases.gd")

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[OrkEnhAttack] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	OA = load("res://scripts/codex/orks/OrkAbilities11e.gd")
	E = load("res://scripts/codex/orks/OrkEnhancements11e.gd")
	GameConstants.edition = 11
	var rng_script = load("res://tools/parity/attack_golden_rng.gd")
	var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(SAVE))
	var alm = root.get_node("ArmyListManager")
	var rosters := {}
	for r in ROSTERS:
		rosters[r] = alm._process_army_data(_json(r), 1)
	var board := _board(base, rosters)
	var enhs: Array = []
	var slugs: Array = E.NAMES.keys()
	slugs.sort()
	var n := 0
	for slug in slugs:
		var e := _enhancement(board, str(slug))
		var rec := {"key": str(slug), "name": e.get("name", ""), "bearer": e.bearer, "cases": []}
		if e.bearer != "":
			var group: Array = [e.bodyguard, e.bearer] if e.has("bodyguard") else [e.bearer]
			rec["group"] = group
			rec["state"] = e.state
			rec.cases = Cases.cases(self, rng_script, e.state, group, true)
			n += rec.cases.size()
		enhs.append(rec)
	var out := {"header": Lib.header("ork_enhancement_attacks", {"format": "w40k-enhancement-attack-goldens", "format_version": 1}),
		"faction": "orks", "enhancements": enhs}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[OrkEnhAttack] wrote %s (%d enhancements, %d cases)" % [_out_path, enhs.size(), n])
	return 0
