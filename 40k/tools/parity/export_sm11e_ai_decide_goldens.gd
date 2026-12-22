extends SceneTree

# Parity oracle for the Space Marines / Space Wolves free rule-card choosers
# AIDecisionMaker.decide_window_stratagem calls (AIDecisionMaker.gd:26968-26985):
# SWDetachments11e.ai_decide, SMDetachmentsA.ai_decide, SMDetachmentsB.ai_decide
# (session Z5; the TS ports are web/packages/engine/src/codex/space_marines/
# detachments-a.ts / -b.ts and space_wolves/detachments.ts, wired into the AI
# package's RULE_AI).
#
# For every SM / SW test fixture (res://tests/saves/sm11e_* and
# sw11e_s2_wolves_active), as the save holds it (no phase entered), for each
# player and each window the three modules answer (per own unit where the
# window is per unit), the offers the three window_offers functions build and
# each module's ai_decide on them. Cases with no offer are skipped. Each
# fixture runs twice: as saved, and with every Space Marine player's faction
# taking all SMDetachmentsA + B detachments (ALL_DETS).
#
# SHADOW MASTERS needs a unit that could be hidden: for every unit with a
# SHADOW MASTERS offer, the unit_has_shot case is also run with every alive
# model of its attached group moved to the centre of each dense terrain piece
# (the first 3, in TerrainManager order), and with them back where they were.
# The move is recorded in the row so the TS test makes the same one.
# Each case runs with meta.phase = the window's phase and meta.active_player =
# the deciding player (both recorded in the row), restored afterwards.
#
# Usage (refuses a dirty 40k/ unless --allow-dirty):
#   godot --headless --path 40k -s tools/parity/export_sm11e_ai_decide_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-sm11e-ai-decide-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-sm11e-ai-decide-goldens.json
#
# Pure tooling: changes no game behaviour; writes only the save copies the
# Godot tests also write (user://saves) and the output file.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const Common = preload("res://scripts/codex/space_wolves/SWCommon.gd")
# Loaded in _run (they name autoloads, so they cannot be preloaded by a SceneTree script).
var DetA
var DetB
var SWDet

## Windows that take the acting unit in ctx.unit_id.
const UNIT_WINDOWS := ["unit_selected_to_fight", "unit_has_shot", "unit_selected_to_shoot", "unit_selected_to_move", "unit_selected_to_charge"]
## Phase windows: [window_id, ctx.phase].
const PHASE_WINDOWS := [["phase_start", "command"], ["phase_start", "movement"], ["phase_start", "shooting"], ["phase_start", "charge"], ["phase_start", "fight"], ["fight_phase_start", "fight"]]
const DENSE_PIECES := 3
## ctx.phase -> GameStateData.Phase (meta.phase while the case runs).
var PHASE_OF := {}
## Variant "all_detachments": every Space Marine player's faction block takes all
## SMDetachmentsA + B detachments (the fixtures as saved carry only a few).
const ALL_DETS := ["gladius task force", "ironstorm spearhead", "stormlance task force", "gauntlet task force", "phobos shadow force", "tacticus attack force", "phobos shock force",
	"terminator storm force", "assault brethren", "gravis linebreaker force", "devastator brethren", "gravis siege force", "tactical brethren", "ironclad champions", "tacticus firestorm force"]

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
		_out_path = "user://parity/godot-sm11e-ai-decide-goldens.json"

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

func _fixture_variants() -> Array:
	var out: Array = []
	for fx in _fixtures():
		out.append([fx, "saved"])
		out.append([fx, "all_detachments"])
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
		push_error("[SM11eAiDecideGoldens] 40k/ has local changes (%s); refusing" % commit)
		return 3
	var gs = root.get_node("GameState")
	var slm = root.get_node("SaveLoadManager")
	var tm = root.get_node("TerrainManager")
	var ai = root.get_node_or_null("AIPlayer")
	if ai:
		ai.enabled = false
	gs.set_edition(11)
	PHASE_OF = {"command": GameStateData.Phase.COMMAND, "movement": GameStateData.Phase.MOVEMENT, "shooting": GameStateData.Phase.SHOOTING,
		"charge": GameStateData.Phase.CHARGE, "fight": GameStateData.Phase.FIGHT}
	DetA = load("res://scripts/codex/space_marines/SMDetachmentsA.gd")
	DetB = load("res://scripts/codex/space_marines/SMDetachmentsB.gd")
	SWDet = load("res://scripts/codex/space_wolves/SWDetachments11e.gd")
	var out := {"header": Lib.header("sm11e_ai_decide", {"format": "w40k-sm11e-ai-decide-goldens", "format_version": 1}), "fixtures": []}
	var totals := {"cases": 0, "picks": 0, "shadow_hidden": 0}
	for fv in _fixture_variants():
		var fx: String = fv[0]
		var variant: String = fv[1]
		if not _load(slm, fx):
			push_error("[SM11eAiDecideGoldens] %s does not load" % fx)
			return 4
		gs.set_edition(11)
		var set_dets := {}
		if variant == "all_detachments":
			for p in [1, 2]:
				if Common.is_sm_army(p):
					gs.state.factions[str(p)]["detachments"] = ALL_DETS.duplicate()
					gs.state.factions[str(p)]["detachment"] = ALL_DETS[0]
					set_dets[str(p)] = ALL_DETS.duplicate()
		var dense: Array = []
		for piece in tm.terrain_features:
			if tm.category_of(piece) == tm.CATEGORY_DENSE and dense.size() < DENSE_PIECES:
				dense.append(_centre(piece))
		var cases: Array = []
		var units: Dictionary = gs.state.get("units", {})
		var ids: Array = units.keys()
		ids.sort()
		for p in [1, 2]:
			var enemies: Array = []
			for uid in ids:
				if int(units[uid].get("owner", 0)) != p:
					enemies.append(str(uid))
			for pw in PHASE_WINDOWS:
				_case(cases, p, str(pw[0]), {"phase": str(pw[1]), "window_id": str(pw[0])}, null)
			for w in UNIT_WINDOWS:
				for uid in ids:
					if int(units[uid].get("owner", 0)) != p:
						continue
					var ctx := {"unit_id": str(uid), "window_id": w}
					match w:
						"unit_selected_to_fight":
							ctx["phase"] = "fight"
						"unit_has_shot", "unit_selected_to_shoot":
							ctx["phase"] = "shooting"
							if w == "unit_has_shot":
								ctx["hit_unit_ids"] = enemies
						"unit_selected_to_move":
							ctx["phase"] = "movement"
						"unit_selected_to_charge":
							ctx["phase"] = "charge"
					var row = _case(cases, p, w, ctx, null)
					if w == "unit_has_shot" and row != null and _has_offer(row.offers, DetA.RULE_SHADOW):
						for c in dense:
							_case(cases, p, w, ctx, {"unit_ids": Common.attached_group_ids(str(uid)), "x": c.x, "y": c.y})
		for c in cases:
			totals.cases += 1
			for k in ["sw", "a", "b"]:
				if not (c[k] as Dictionary).is_empty():
					totals.picks += 1
			if str(c.a.get("stratagem_id", "")) == DetA.RULE_SHADOW:
				totals.shadow_hidden += 1
		out.fixtures.append({"fixture": fx, "variant": variant, "set_detachments": set_dets, "dense_centres": dense.map(func(v): return {"x": v.x, "y": v.y}), "cases": cases})
		print("[SM11eAiDecideGoldens] %s/%s: %d cases" % [fx, variant, cases.size()])
	out["totals"] = totals
	print("[SM11eAiDecideGoldens] totals %s" % JSON.stringify(totals))
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[SM11eAiDecideGoldens] wrote %s" % _out_path)
	return 0

## Polygon vertex mean (px) of a terrain piece.
func _centre(piece: Dictionary) -> Vector2:
	var poly = piece.get("polygon", [])
	var s := Vector2.ZERO
	var n := 0
	for v in poly:
		s += Vector2(float(v.x), float(v.y))
		n += 1
	return s / float(max(n, 1))

func _has_offer(offers: Array, sid: String) -> bool:
	for o in offers:
		if str(o.get("stratagem_id", "")) == sid:
			return true
	return false

## One window case: offers of the three modules, then each module's ai_decide on
## all of them (Godot passes the same offer list to each). With `move`, every
## alive model of move.unit_ids sits at (move.x, move.y) for the case and is put
## back afterwards. Returns the row, or null when no module offers anything.
func _case(cases: Array, p: int, w: String, ctx: Dictionary, move):
	var gs = root.get_node("GameState")
	# The window opens during its phase, on the deciding player's turn: meta.phase / active_player for the case.
	var meta: Dictionary = gs.state.meta
	var saved_meta := [meta.get("phase"), meta.get("active_player")]
	var phase_enum := int(PHASE_OF[str(ctx.get("phase", ""))])
	meta["phase"] = phase_enum
	meta["active_player"] = p
	var saved := {}
	if move != null:
		for gid in move.unit_ids:
			var u: Dictionary = gs.state.units.get(str(gid), {})
			saved[str(gid)] = (u.get("models", []) as Array).duplicate(true)
			for m in u.get("models", []):
				if m.get("alive", true) and m.get("position", null) != null:
					m["position"] = {"x": move.x, "y": move.y}
	var offers: Array = []
	offers.append_array(SWDet.window_offers(p, w, ctx))
	offers.append_array(DetA.window_offers(p, w, ctx))
	offers.append_array(DetB.window_offers(p, w, ctx))
	var row = null
	if not offers.is_empty():
		row = {"player": p, "window": w, "phase": phase_enum, "active_player": p, "ctx": ctx.duplicate(true), "move": move, "offers": offers,
			"sw": SWDet.ai_decide(p, w, offers, ctx), "a": DetA.ai_decide(p, w, offers, ctx), "b": DetB.ai_decide(p, w, offers, ctx)}
		cases.append(row)
	for gid in saved:
		gs.state.units[gid]["models"] = saved[gid]
	meta["phase"] = saved_meta[0]
	meta["active_player"] = saved_meta[1]
	return row
