extends SceneTree

# Parity oracle for AIDecisionMaker.decide_window_stratagem's datasheet-ability scoring
# fallback (session AI2): an ability offer (is_ability) whose id no codex ability module
# handles is scored by OrkAbilities11e.ai_score (AIDecisionMaker.gd:27031: CustodesAbilities
# when it handles the id, else OrkAbilities11e; SW / SM modules override only their own ids).
# For an unknown id that is 0.0, below the ability threshold, so the window is declined.
#
# Board: tests/saves/cus11e_c5_reactive.w40ksave (Orks P1, Custodes P2). Recorded per case:
# OrkAbilities11e.ai_score for the id and decide_window_stratagem's decision for a one-offer
# list (and the same offer next to a known Ork ability offer).
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_ai_unknown_ability_goldens.gd -- \
#       --out=$PWD/web/packages/ai/test/fixtures/godot-ai-unknown-ability.json
#   gzip -9 -n -f web/packages/ai/test/fixtures/godot-ai-unknown-ability.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const SAVE := "res://tests/saves/cus11e_c5_reactive.w40ksave"
const UNKNOWN_IDS := ["zz_ab_unknown", "ork11e_ab_not_a_real_ability", "ab_", "x"]
const WINDOWS := ["unit_selected_to_fight", "enemy_ended_move", "movement_phase_end"]

var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-ai-unknown-ability.json"

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[AiUnknownAbility] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	var gs = root.get_node("GameState")
	GameConstants.edition = 11
	var adm = load("res://scripts/AIDecisionMaker.gd")
	var ork_ab = load("res://scripts/codex/orks/OrkAbilities11e.gd")
	var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(SAVE))
	if base.is_empty():
		push_error("[AiUnknownAbility] cannot read %s" % SAVE)
		return 2
	gs.load_from_snapshot(base.duplicate(true))
	var ork_units: Array = []
	for uid in gs.state.units:
		if int(gs.state.units[uid].get("owner", 0)) == 1 and str(gs.state.units[uid].get("attached_to", "")) in ["", "<null>"]:
			ork_units.append(str(uid))
	ork_units.sort()
	var cases: Array = []
	for sid in UNKNOWN_IDS:
		for w in WINDOWS:
			for tid in ork_units.slice(0, 3):
				var offer := {"stratagem_id": sid, "name": "Unknown ability", "cp_cost": 0, "is_ability": true, "targets": [{"unit_id": tid}]}
				var ctx := {"phase": "fight", "unit_id": tid}
				cases.append({"sid": sid, "window_id": w, "target": tid, "player": 1, "ctx": ctx,
					"ork_ai_score": float(ork_ab.ai_score(1, sid, tid, w, ctx)),
					"offers": [offer], "decision": adm.decide_window_stratagem(1, w, [offer].duplicate(true), ctx.duplicate(true))})
	var out := {"header": Lib.header("ai_unknown_ability", {"format": "w40k-ai-unknown-ability", "format_version": 1}),
		"save": SAVE.get_file(), "state": gs.create_snapshot(), "cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[AiUnknownAbility] wrote %s (%d cases)" % [_out_path, cases.size()])
	return 0
