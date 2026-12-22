extends SceneTree

# Parity fixture for the TS port of the 11e primary missions (checklist 2.10,
# primary half): the autoload state the Godot oracle tests
# tests/test_primary_missions_11e.gd and tests/test_card_action_prompts_11e.gd
# start from (GameState.state, TerrainManager.terrain_features,
# MissionManager.get_state_for_save()), taken at the same point those tests run
# (root ready / the 0.1 s timer). The TS ports
# (web/packages/engine/test/primary-*.test.ts) replay every check against it.
# Vector2 -> {"__v2": [x, y]}, PackedVector2Array -> {"__pv2": [...]}.
#
# Usage (from a clean 40k/ tree):
#   godot --headless --path 40k -s tools/parity/export_primary_test_fixture.gd -- \
#       --out=/abs/primary-11e-test-fixture.json --require-clean
# then gzip -9 -n into web/packages/engine/test/fixtures/.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")

var _out_path := ""
var _require_clean := false
var _done := false

func _init():
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--require-clean":
			_require_clean = true
	if _out_path == "":
		_out_path = "user://parity/primary-11e-test-fixture.json"
	root.connect("ready", Callable(self, "_run"))
	create_timer(0.1).timeout.connect(_run)

func _conv(v):
	if v is Vector2:
		return {"__v2": [v.x, v.y]}
	if v is PackedVector2Array:
		var a = []
		for p in v:
			a.append({"__v2": [p.x, p.y]})
		return {"__pv2": a}
	if v is Dictionary:
		var d = {}
		for k in v:
			d[str(k)] = _conv(v[k])
		return d
	if v is Array:
		var a = []
		for x in v:
			a.append(_conv(x))
		return a
	return v

func _run():
	if _done:
		return
	_done = true
	if _require_clean and Lib.is_dirty():
		push_error("[PrimaryTestFixture] 40k/ has local changes; refusing (--require-clean)")
		quit(3)
		return
	var gs = root.get_node_or_null("GameState")
	var tm = root.get_node_or_null("TerrainManager")
	var mm = root.get_node_or_null("MissionManager")
	if gs == null or tm == null or mm == null:
		push_error("[PrimaryTestFixture] autoloads missing")
		quit(2)
		return
	var out = {
		"format": "w40k-primary-11e-test-fixture",
		"edition": GameConstants.edition,
		"state": _conv(gs.state),
		"terrain_features": _conv(tm.terrain_features),
		"mission_manager": _conv(mm.get_state_for_save()),
	}
	if _out_path.begins_with("user://"):
		DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(_out_path.get_base_dir()))
	var f = FileAccess.open(_out_path, FileAccess.WRITE)
	if f == null:
		push_error("[PrimaryTestFixture] cannot write %s" % _out_path)
		quit(2)
		return
	f.store_string(JSON.stringify(out, "", true, true))
	f.close()
	print("[PrimaryTestFixture] wrote %s" % _out_path)
	quit(0)
