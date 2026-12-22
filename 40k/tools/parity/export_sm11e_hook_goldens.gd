extends SceneTree

# Parity oracle for checklist 3.5 / 3.6 (Codex: Space Marines, session Z5):
# every Astartes / Space Marines codex QUERY function that takes one unit (dict
# or id) — the implementations behind the unary ctx.codex hooks — called on
# every unit of every Space Marines test fixture (res://tests/saves/sm11e_*
# and sw11e_s2_wolves_active), in the state the save holds (no phase entered),
# plus the per-player army gates and the per-unit doctrine / Librarius reads.
# The TS test (web/packages/engine/test/sm11e-hook-goldens.test.ts) loads the
# same fixtures with the TS serializer, registers only the answering module
# and calls the hook.
#
# With --bundles=<abs dir>, also every 5th snapshot (and the final one) of each
# recorded replay bundle in that directory (the SM / SW games of session R1:
# real mid-game states), unary rows only.
#
# Usage (refuses a dirty 40k/ unless --allow-dirty):
#   godot --headless --path 40k -s tools/parity/export_sm11e_hook_goldens.gd -- \
#       --bundles=$PWD/web/packages/engine/test/fixtures/replay-astartes \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-sm11e-hook-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-sm11e-hook-goldens.json
#
# Pure tooling: changes no game behaviour; writes only the save copies the
# Godot tests also write (user://saves) and the output file.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const SWC = preload("res://scripts/codex/space_wolves/SWCommon.gd")
const SMC = preload("res://scripts/codex/space_marines/SMCodex11e.gd")

## [script, Godot function, argument kind ("unit" dict | "unit_id")].
const QUERIES := [
	["res://scripts/codex/space_marines/SMAbilitiesB.gd", "action_ignores_engaged_and_shocked", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesB.gd", "action_keeps_shooting", "unit"],
	["res://scripts/codex/space_wolves/SWArmyRules11e.gd", "advance_allows_charge", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesC.gd", "advance_allows_charge", "unit"],
	["res://scripts/codex/space_marines/SMCodex11e.gd", "advance_roll_six", "unit_id"],
	["res://scripts/codex/space_marines/SMCodexB.gd", "ap_worsen", "unit"],
	["res://scripts/codex/space_marines/SMDetachmentsB.gd", "battle_shock_reroll_source", "unit_id"],
	["res://scripts/codex/space_marines/SMAbilitiesC.gd", "blocks_charge", "unit"],
	["res://scripts/codex/space_marines/SMDetachmentsB.gd", "can_ingress_first_round", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesA.gd", "can_ingress_first_round", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesC.gd", "charge_reroll_source", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesA.gd", "charge_reroll_source", "unit"],
	["res://scripts/codex/space_marines/SMDetachmentsA.gd", "charge_reroll_source", "unit"],
	["res://scripts/codex/space_marines/SMDetachmentsB.gd", "charge_roll_bonus", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesA.gd", "conditional_lone_operative", "unit"],
	["res://scripts/codex/space_marines/SMDetachmentsB.gd", "damage_minus", "unit"],
	["res://scripts/codex/space_marines/SMCodexB.gd", "damage_minus", "unit"],
	["res://scripts/codex/space_marines/SMDetachmentsA.gd", "detection_range_bonus", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesB.gd", "detection_range_bonus", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesC.gd", "detection_range_bonus", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesA.gd", "detection_range_bonus", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesA.gd", "drop_pod_landed", "unit_id"],
	["res://scripts/codex/space_marines/SMCodexB.gd", "embark_blocked", "unit"],
	["res://scripts/codex/space_wolves/SWArmyRules11e.gd", "fall_back_allows_charge", "unit"],
	["res://scripts/codex/space_wolves/SWArmyRules11e.gd", "fall_back_allows_shoot", "unit"],
	["res://scripts/codex/space_marines/SMCodex11e.gd", "fnp_vs_mortal", "unit"],
	["res://scripts/codex/space_marines/SMDetachmentsA.gd", "free_advance_reroll_source", "unit"],
	["res://scripts/codex/space_marines/SMDetachmentsB.gd", "free_advance_reroll_source", "unit"],
	["res://scripts/codex/space_marines/SMCodexB.gd", "grants_close_quarters", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesC.gd", "grants_deep_strike", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesC.gd", "grants_stealth", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesC.gd", "group_fights_first", "unit"],
	["res://scripts/codex/space_marines/SMCodex11e.gd", "ignores_move_penalties", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesC.gd", "ignores_vertical_distance", "unit_id"],
	["res://scripts/codex/space_marines/SMAbilitiesC.gd", "incoming_minus_one_wound", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesC.gd", "melee_cleave", "unit"],
	["res://scripts/codex/space_marines/SMDetachmentsA.gd", "move_bonus_inches", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesB.gd", "move_keeps_action_eligibility", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesC.gd", "moves_through_models", "unit_id"],
	["res://scripts/codex/space_marines/SMDetachmentsB.gd", "oc_bonus", "unit"],
	["res://scripts/codex/space_marines/SMCodexB.gd", "oc_bonus", "unit"],
	["res://scripts/codex/space_wolves/SWArmyRules11e.gd", "oc_bonus", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesA.gd", "omni_scramblers_denial_retired", "unit"],
	["res://scripts/codex/space_wolves/SWArmyRules11e.gd", "ranged_attacks_have_assault", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesC.gd", "ranged_attacks_have_assault", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesC.gd", "roll_bonus", "unit_id"],
	["res://scripts/codex/space_marines/SMAbilitiesA.gd", "roll_bonus", "unit_id"],
	["res://scripts/codex/space_marines/SMAbilitiesB.gd", "save_roll_bonus", "unit"],
	["res://scripts/codex/space_marines/SMDetachmentsA.gd", "scouts_distance", "unit"],
	["res://scripts/codex/space_marines/SMDetachmentsB.gd", "scouts_distance", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesC.gd", "scouts_distance", "unit"],
	["res://scripts/codex/space_marines/SMDetachmentsA.gd", "snap_block_reason", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesA.gd", "snap_hit_threshold", "unit"],
	["res://scripts/codex/space_wolves/SWArmyRules11e.gd", "transport_space_per_model", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesC.gd", "unit_fnp", "unit"],
	["res://scripts/codex/space_marines/SMAbilitiesB.gd", "veil_of_time_active", "unit_id"],
]

var _out_path := ""
var _allow_dirty := false
var _bundles_dir := ""
var _frames := 0
var _done := false

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
		elif s.begins_with("--bundles="):
			_bundles_dir = s.split("=", true, 1)[1]
	if _out_path == "":
		_out_path = "user://parity/godot-sm11e-hook-goldens.json"

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

func _fixtures() -> Array:
	var out: Array = []
	var dir := DirAccess.open("res://tests/saves")
	for f in dir.get_files():
		if f.ends_with(".w40ksave") and (f.begins_with("sm11e_") or f == "sw11e_s2_wolves_active.w40ksave"):
			out.append(f.get_basename())
	out.sort()
	return out

func _load(slm, fixture: String) -> bool:
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(slm.save_directory))
	for ext in [".w40ksave", ".meta"]:
		var src = "res://tests/saves/" + fixture + ext
		if FileAccess.file_exists(src):
			DirAccess.copy_absolute(ProjectSettings.globalize_path(src), ProjectSettings.globalize_path(slm.save_directory + fixture + ext))
	return slm.load_game(fixture)

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[SM11eHookGoldens] 40k/ has local changes (%s); refusing" % commit)
		return 3
	var gs = root.get_node("GameState")
	var slm = root.get_node("SaveLoadManager")
	var ai = root.get_node_or_null("AIPlayer")
	if ai:
		ai.enabled = false
	gs.set_edition(11)
	var scripts := {}
	for q in QUERIES:
		if not scripts.has(q[0]):
			scripts[q[0]] = load(q[0])
	var out := {"header": Lib.header("sm11e_hooks", {"format": "w40k-sm11e-hook-goldens", "format_version": 1}), "queries": QUERIES, "fixtures": []}
	for fx in _fixtures():
		if not _load(slm, fx):
			push_error("[SM11eHookGoldens] %s does not load" % fx)
			return 4
		gs.set_edition(11)
		var units: Dictionary = gs.state.get("units", {})
		var ids: Array = units.keys()
		ids.sort()
		var rows: Array = _query_rows(gs, scripts)
		var players := {}
		for p in [1, 2]:
			players[str(p)] = {"is_sm_army": SWC.is_sm_army(p), "is_sw_army": SWC.is_sw_army(p)}
		var per_unit := {}
		for uid in ids:
			var u: Dictionary = units[uid]
			per_unit[str(uid)] = {"active_doctrines": SWC.active_doctrines(u), "has_combat_doctrines": SWC.has_combat_doctrines(u),
				"librarius_psyker_level": SWC.librarius_psyker_level(u), "librarius_levels_used": SWC.librarius_levels_used(u)}
		var strats: Array = _strat_rows(ids)
		out.fixtures.append({"fixture": fx, "players": players, "units": per_unit, "rows": rows, "strats": strats})
		print("[SM11eHookGoldens] %s: %d units, %d rows, %d stratagem rows" % [fx, ids.size(), rows.size(), strats.size()])
	out["bundle_states"] = _bundle_rows(gs, scripts) if _bundles_dir != "" else []
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[SM11eHookGoldens] wrote %s" % _out_path)
	return 0

## The SMCodex11e dispatcher on every custom:sm11e row each player has loaded
## (StratagemManager.get_faction_stratagems_for_player, csv_id order): for each
## of its windows, eligible_targets(strat, p, window, {}) and, for every own
## unit, validate(strat, p, unit, {"window_id": window}); plus cp_cost_for and
## is_implemented. Read-only queries.
func _strat_rows(ids: Array) -> Array:
	var sm = root.get_node("StratagemManager")
	var units: Dictionary = root.get_node("GameState").state.get("units", {})
	var out: Array = []
	for p in [1, 2]:
		var rows: Array = sm.get_faction_stratagems_for_player(p).filter(func(x): return SMC.handles(x))
		rows.sort_custom(func(a, b): return str(a.get("csv_id", "")) < str(b.get("csv_id", "")))
		for st in rows:
			var windows: Array = st.get("timing", {}).get("windows", []).duplicate()
			if windows.is_empty():
				windows = [""]
			for w in windows:
				var vals := {}
				for uid in ids:
					if int(units[uid].get("owner", 0)) == p:
						vals[str(uid)] = SMC.validate(st, p, str(uid), {"window_id": str(w)})
				out.append({"player": p, "csv_id": str(st.get("csv_id", "")), "window": str(w), "implemented": SMC.is_implemented(st),
					"cp_cost": SMC.cp_cost_for(st, {}), "targets": SMC.eligible_targets(st, p, str(w), {}), "validate": vals})
	return out

## Every QUERY on every unit of the live GameState.
func _query_rows(gs, scripts: Dictionary) -> Array:
	var units: Dictionary = gs.state.get("units", {})
	var ids: Array = units.keys()
	ids.sort()
	var rows: Array = []
	for q in QUERIES:
		var sc = scripts[q[0]]
		for uid in ids:
			var arg = units[uid] if str(q[2]) == "unit" else str(uid)
			rows.append([str(q[0]).get_file().get_basename(), str(q[1]), str(uid), sc.call(str(q[1]), arg)])
	return rows

## Unary rows on sampled snapshots of each recorded bundle (state set as the bundle holds it).
func _bundle_rows(gs, scripts: Dictionary) -> Array:
	var out: Array = []
	var files: Array = []
	var dir := DirAccess.open(_bundles_dir)
	if dir == null:
		push_error("[SM11eHookGoldens] no bundle dir %s" % _bundles_dir)
		return out
	for f in dir.get_files():
		if f.ends_with(".json.gz"):
			files.append(f)
	files.sort()
	var saved: Dictionary = gs.state.duplicate(true)
	for f in files:
		var bytes := FileAccess.get_file_as_bytes(_bundles_dir.path_join(f))
		var b = JSON.parse_string(bytes.decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP).get_string_from_utf8())
		if typeof(b) != TYPE_DICTIONARY:
			push_error("[SM11eHookGoldens] %s does not parse" % f)
			continue
		var keys: Array = b.get("snapshots", {}).keys()
		keys.sort_custom(func(x, y): return int(x) < int(y))
		var picks: Array = []
		for i in range(0, keys.size(), 5):
			picks.append([str(keys[i]), b.snapshots[keys[i]]])
		picks.append(["final", b.final_snapshot])
		for pk in picks:
			gs.state = (pk[1] as Dictionary).duplicate(true)
			var rows := _query_rows(gs, scripts)
			out.append({"bundle": f, "snapshot": pk[0], "rows": rows})
			print("[SM11eHookGoldens] %s @%s: %d rows" % [f, pk[0], rows.size()])
	gs.state = saved
	return out
