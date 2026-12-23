extends RefCounted

# AI suggestion goldens (AI4, @w40k/ai/suggest oracle): helpers the derived
# scenarios written by tools/parity/export_ai_suggestion_goldens.py call from
# their execute_script steps. Every AIPlayer.request_suggestion() the setup
# or the final K press makes is recorded with its meta, the phase / active
# player and NetworkManager.compute_state_hash() at the call; dump() writes the
# rows as JSON. Values go through NetworkManager's transport normalization
# (Vector2 -> {x,y}, integral floats -> ints), as the state hash does.
#
# Not used by the game.

const META_KEY := "ai_suggestion_golden_rows"


static func _norm(v):
	var nm = Engine.get_main_loop().root.get_node("/root/NetworkManager")
	return nm._canonicalize_numbers(nm._sanitize_for_json(v))


static func suggest(tag: String, focus: String = "") -> Dictionary:
	var ai = Engine.get_main_loop().root.get_node("/root/AIPlayer")
	var gs = Engine.get_main_loop().root.get_node("/root/GameState")
	var nm = Engine.get_main_loop().root.get_node("/root/NetworkManager")
	var before := int(nm.compute_state_hash())
	# suggest_action's unseeded preview seed hashes JSON.stringify(snapshot.units) (AIDecisionMaker.gd:3509)
	var units_json := JSON.stringify(gs.create_snapshot(false).get("units", {}))
	var d: Dictionary = ai.request_suggestion(focus)
	var rows: Array = Engine.get_meta(META_KEY, [])
	rows.append({
		"tag": tag,
		"focus": focus,
		"phase": int(gs.get_current_phase()),
		"active_player": int(gs.get_active_player()),
		"battle_round": int(gs.get_battle_round()),
		"state_hash": before,
		"state_hash_after": int(nm.compute_state_hash()),
		"units_json_hash": units_json.hash(),
		# the preview seed of an unseeded AI: hash("%d|%d|%s" % [phase, player, units json])
		"board_seed": hash("%d|%d|%s" % [int(gs.get_current_phase()), int(ai.last_suggestion_meta.get("player", gs.get_active_player())), units_json]),
		"decision": _norm(d),
		"meta": _norm(ai.last_suggestion_meta),
	})
	if OS.get_environment("W40K_SG_UNITS_JSON") == "1":
		rows[-1]["units_json"] = units_json
	# debugging a state-hash mismatch: the hashed sections at the call
	if OS.get_environment("W40K_SG_SNAPSHOT") == "1":
		var snap: Dictionary = gs.create_snapshot(false)
		rows[-1]["snapshot"] = _norm({"units": snap.get("units", {}), "players": snap.get("players", {}), "factions": snap.get("factions", {}), "meta": snap.get("meta", {})})
	Engine.set_meta(META_KEY, rows)
	print("[SuggestionGolden] %s: %s (P%s) %s" % [tag, str(d.get("type", "-")), str(ai.last_suggestion_meta.get("player", "?")), str(d.get("_ai_description", ""))])
	return d


# Suggest, then AIPlayer.accept_suggestion (the card's Accept button); the result rides on the row.
static func accept(tag: String) -> Dictionary:
	var ai = Engine.get_main_loop().root.get_node("/root/AIPlayer")
	var d := suggest(tag)
	var r: Dictionary = ai.accept_suggestion(d)
	var rows: Array = Engine.get_meta(META_KEY, [])
	rows[-1]["accept_result"] = _norm(r)
	Engine.set_meta(META_KEY, rows)
	print("[SuggestionGolden] %s: accept -> %s" % [tag, str(r)])
	return r


static func decline_windows() -> int:
	var pi = Engine.get_main_loop().root.get_node("/root/PhaseManager").get_current_phase_instance()
	var n := 0
	while pi.has_method("get_pending_stratagem_window") and not pi.get_pending_stratagem_window().is_empty() and n < 6:
		var w = pi.get_pending_stratagem_window()
		pi.execute_action({"type": "DECLINE_WINDOW_STRATAGEM", "player": int(pi.get_pending_stratagem_window_decider()), "window_id": w.get("window_id", "")})
		n += 1
	return n


static func dump(path: String, case_id: String) -> bool:
	var gs = Engine.get_main_loop().root.get_node("/root/GameState")
	var out := {
		"id": case_id,
		"rows": Engine.get_meta(META_KEY, []),
		"final_phase": int(gs.get_current_phase()),
	}
	var f := FileAccess.open(path, FileAccess.WRITE)
	if f == null:
		push_error("[SuggestionGolden] could not write %s" % path)
		return false
	f.store_string(JSON.stringify(out))
	f.close()
	print("[SuggestionGolden] wrote %s (%d rows)" % [path, out.rows.size()])
	return true
