extends SceneTree

# Parity oracle (session Z1) for the faction stratagems a new game registers:
# ArmyListManager.apply_army_to_game_state ends each army with
# StratagemManager.load_faction_stratagems_for_player (ArmyListManager.gd:404-407).
# For every army list under res://armies (tutorial_* excluded) as Player 1 and
# Player 2, and for an Orks / Adeptus Custodes list re-pointed at each of its
# faction's detachments (FactionStratagemLoader.load_all_faction_stratagems keys),
# records the army as applied (GameState.state.factions[p]) and Godot's
# StratagemManager._player_faction_stratagems[p] after the call.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_new_game_faction_stratagems.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-new-game-faction-stratagems.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-new-game-faction-stratagems.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")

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
		_out_path = "user://parity/godot-new-game-faction-stratagems.json"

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
		push_error("[NewGameFactionStratagems] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	GameConstants.edition = 11
	var alm = root.get_node("ArmyListManager")
	var sm = root.get_node("StratagemManager")
	var gs = root.get_node("GameState")
	var cases: Array = []
	var names: Array = []
	for f in DirAccess.get_files_at("res://armies"):
		if f.ends_with(".json") and not f.begins_with("tutorial_"):
			names.append(f.get_basename())
	names.sort()
	for army_name in names:
		for player in [1, 2]:
			var data: Dictionary = alm.load_army_list(army_name, player)
			if data.is_empty():
				continue
			cases.append(_case(alm, sm, gs, "%s/P%d" % [army_name, player], data, player))
	# Every detachment of the two codex factions, on one list each.
	for pair in [["orks_taktikal", "Orks"], ["adeptus_custodes", "Adeptus Custodes"]]:
		var all: Dictionary = sm._faction_loader.load_all_faction_stratagems(pair[1])
		var dets: Array = all.keys()
		dets.sort()
		for det in dets:
			var data: Dictionary = alm.load_army_list(pair[0], 1)
			if data.is_empty() or not data.has("faction"):
				continue
			data.faction["detachment"] = str(det)
			data.faction["detachments"] = [str(det)]
			cases.append(_case(alm, sm, gs, "%s@%s/P1" % [pair[0], det], data, 1))
	var out := {"header": Lib.header("new_game_faction_stratagems", {"format": "w40k-new-game-faction-stratagems", "format_version": 1}),
		"cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[NewGameFactionStratagems] wrote %s (%d cases)" % [_out_path, cases.size()])
	return 0

func _case(alm, sm, gs, id: String, data: Dictionary, player: int) -> Dictionary:
	gs.state["factions"] = {}
	gs.state["units"] = {}
	sm._player_faction_stratagems = {"1": [], "2": []}
	alm.apply_army_to_game_state(data, player)
	return {"id": id, "player": player, "faction": gs.state.factions.get(str(player), {}).duplicate(true),
		"ids": sm._player_faction_stratagems.get(str(player), []).duplicate()}
