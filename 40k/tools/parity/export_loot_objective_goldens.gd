extends SceneTree

# Parity oracle for FactionAbilityManager.check_here_be_loot_sustained_hits and
# check_bash_and_grab_reroll_wounds (Freebooter Krew loot objective, called from
# RulesEngine's combat paths): generated boards with three objectives, the
# attacker's loot objective set (or not), attacker / target models at distances
# around the objective control range (3" + 20 mm, edge to edge), base sizes 25-60
# mm, and keyword sets with and without ORKS INFANTRY / MOUNTED / WALKER. Run with
# the autoloads up (MissionManager.model_in_objective_range, no terrain).
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_loot_objective_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-loot-objective-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-loot-objective-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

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

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

func _git_dirty() -> bool:
	var out := []
	OS.execute("git", ["-C", ProjectSettings.globalize_path("res://"), "status", "--porcelain", "--", "."], out, true)
	for line in out:
		for l in str(line).split("\n"):
			if l.strip_edges() != "" and not l.contains("tools/parity/"):
				return true
	return false

func _models(n: int, cx: float, cy: float, base_mm: int, alive_mask: int) -> Array:
	var out := []
	for i in range(n):
		var m := {"id": "m%d" % (i + 1), "alive": (alive_mask >> i) & 1 == 1, "base_mm": base_mm, "base_type": "circular",
			"position": {"x": cx + float(i) * 30.0, "y": cy}}
		out.append(m)
	return out

func _run() -> int:
	if _out_path == "":
		push_error("--out=PATH is required")
		return 1
	if not _allow_dirty and _git_dirty():
		push_error("40k/ has uncommitted changes (pass --allow-dirty to export anyway)")
		return 1
	var fam = load("res://autoloads/FactionAbilityManager.gd")
	var rng := RandomNumberGenerator.new()
	rng.seed = 4242
	var keyword_sets := [
		["ORKS", "INFANTRY"], ["ORKS", "MOUNTED"], ["Orks", "Walker"], ["ORKS", "VEHICLE"], ["INFANTRY"], ["ORKS", "INFANTRY", "CHARACTER"],
	]
	var objectives := [
		{"id": "obj_a", "position": {"x": 600.0, "y": 600.0}},
		{"id": "obj_b", "position": {"x": 1200.0, "y": 900.0}},
		{"id": "obj_c", "position": {"x": 1800.0, "y": 600.0}},
	]
	# MissionManager.model_in_objective_range reads the LIVE terrain (TerrainManager): cleared, so
	# every objective is open ground on both sides (the boards carry terrain_features: []).
	var tm = root.get_node_or_null("/root/TerrainManager")
	if tm != null:
		tm.terrain_features = []
	var tf := []
	var cases := []
	for i in range(240):
		var loot_choice := i % 5  # 0: none, 1: obj_a, 2: obj_b, 3: missing id, 4: obj_c
		var loot_id: String = ["", "obj_a", "obj_b", "obj_zz", "obj_c"][loot_choice]
		var target_obj: Dictionary = objectives[rng.randi_range(0, 2)]
		var tp: Dictionary = target_obj.position
		var a_base: int = [25, 32, 40, 60][rng.randi_range(0, 3)]
		var t_base: int = [25, 32, 40, 60][rng.randi_range(0, 3)]
		# distances (px, centre to objective) around the control radius (151.5 px + base radius)
		var a_d := rng.randf_range(0.0, 260.0)
		var t_d := rng.randf_range(0.0, 260.0)
		var ang := rng.randf_range(0.0, TAU)
		var attacker := {"id": "U_A", "owner": 1, "meta": {"keywords": keyword_sets[i % keyword_sets.size()]},
			"models": _models(1 + rng.randi_range(0, 2), tp.x + cos(ang) * a_d, tp.y + sin(ang) * a_d, a_base, rng.randi_range(1, 7))}
		if i % 11 == 10:
			attacker.owner = 0
		var target := {"id": "U_T", "owner": 2, "meta": {"keywords": ["INFANTRY"]},
			"models": _models(1 + rng.randi_range(0, 2), tp.x - cos(ang) * t_d, tp.y - sin(ang) * t_d, t_base, rng.randi_range(1, 7))}
		var board := {"board": {"objectives": objectives.duplicate(true), "loot_objective": {"1": loot_id, "2": ""}, "terrain_features": tf},
			"units": {"U_A": attacker, "U_T": target}}
		cases.append({
			"board": board,
			"here_be_loot": fam.check_here_be_loot_sustained_hits(attacker, target, board),
			"bash_and_grab": fam.check_bash_and_grab_reroll_wounds(attacker, target, board),
		})
	var f := FileAccess.open(_out_path, FileAccess.WRITE)
	if f == null:
		push_error("cannot write " + _out_path)
		return 1
	f.store_string(JSON.stringify({"header": {"source": "FactionAbilityManager.check_here_be_loot_sustained_hits / check_bash_and_grab_reroll_wounds", "count": cases.size()}, "cases": cases}))
	f.close()
	var hits := 0
	for c in cases:
		if c.here_be_loot or c.bash_and_grab:
			hits += 1
	print("loot goldens: %d cases, %d with a true answer -> %s" % [cases.size(), hits, _out_path])
	return 0
