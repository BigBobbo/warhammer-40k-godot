extends "res://tools/parity/export_custodes_enhancement_goldens.gd"

# Every Codex: Adeptus Custodes (11e) enhancement through the REAL attack pipeline (session AI2): the
# board, bearer and attachment of export_custodes_enhancement_goldens.gd (this script extends it and
# reuses _enhancement), then tools/parity/enh_attack_cases.gd's cases (own shooting, own fight with
# and without a charge, the group shot and fought by a P2 unit) through RulesEngine.resolve_shoot /
# resolve_melee_attacks, so a bonus the hooks compute but the attack path never applies cannot pass.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_custodes_enhancement_attack_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-custodes-enhancement-attack-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-custodes-enhancement-attack-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Cases = preload("res://tools/parity/enh_attack_cases.gd")

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[CusEnhAttack] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	_re = root.get_node("RulesEngine")
	E = load("res://scripts/codex/custodes/CustodesEnhancements.gd")
	ER = load("res://scripts/codex/EnhancementRules11e.gd")
	GameConstants.edition = 11
	var rng_script = load("res://tools/parity/attack_golden_rng.gd")
	var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(SAVE))
	var keys: Array = E.ENHANCEMENTS.keys()
	keys.sort()
	var enhs: Array = []
	var n := 0
	for k in keys:
		var e := _enhancement(base, str(k))
		var rec := {"key": str(k), "name": e.get("name", ""), "bearer": e.bearer, "cases": []}
		if e.bearer != "":
			rec["group"] = e.group
			rec["state"] = e.state
			rec.cases = Cases.cases(self, rng_script, e.state, e.group, false)
			n += rec.cases.size()
		enhs.append(rec)
	var out := {"header": Lib.header("custodes_enhancement_attacks", {"format": "w40k-enhancement-attack-goldens", "format_version": 1}),
		"faction": "adeptus-custodes", "enhancements": enhs}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[CusEnhAttack] wrote %s (%d enhancements, %d cases)" % [_out_path, enhs.size(), n])
	return 0
