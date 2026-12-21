extends SceneTree

# Parity oracle for the engine data layer (web migration checklist 1.5):
# runs Godot's REAL data loaders and writes what they hold in memory, one JSON
# file per section, for web/packages/engine/test/data-*.test.ts.
#
# Sections are scripts in res://tools/parity/data_goldens/<name>.gd, each with
#   static func export(root: Window) -> Dictionary
# returning the section body (the driver adds the provenance header). The file
# is written as godot-data-<name>.json with data_goldens_lib.gd's writer:
# insertion-ordered keys, lossless floats ('.' always present on a float).
#
# Usage (from the repo root; the godot shim provides xvfb):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_data_goldens.gd -- \
#       --out-dir=/abs/dir [--only=stratagems,missions] [--allow-dirty]
#   then gzip -9 -n each file into web/packages/engine/test/fixtures/
#   (see web/packages/engine/src/data/README.md for the full command).
#
# The exporter refuses a tree with tracked changes under 40k/ unless
# --allow-dirty is given (decision 9 in .llm/web-migration-plan.md §10); the
# header's git_commit then ends in "-dirty".
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib := preload("res://tools/parity/data_goldens_lib.gd")
const SECTIONS_DIR := "res://tools/parity/data_goldens/"

var _out_dir := ""
var _only: Array = []
var _allow_dirty := false
var _frames := 0
var _done := false

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out-dir="):
			_out_dir = s.split("=", true, 1)[1]
		elif s.begins_with("--only="):
			for n in s.split("=", true, 1)[1].split(",", false):
				_only.append(n.strip_edges())
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_dir == "":
		_out_dir = ProjectSettings.globalize_path("user://parity/data_goldens")
	print("[DataGoldens] out-dir=%s only=%s" % [_out_dir, str(_only)])

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false  # let every autoload finish _ready
	_done = true
	quit(_run())
	return false

func _section_names() -> Array:
	var names: Array = []
	var d := DirAccess.open(SECTIONS_DIR)
	if d == null:
		return names
	for f in d.get_files():
		if f.ends_with(".gd"):
			names.append(f.get_basename())
	names.sort()
	return names

func _run() -> int:
	if Lib.is_dirty() and not _allow_dirty:
		push_error("[DataGoldens] 40k/ has tracked changes: commit first or pass --allow-dirty")
		return 3
	var names := _section_names()
	if not _only.is_empty():
		names = names.filter(func(n): return n in _only)
	var failed := 0
	for name in names:
		var t0 := Time.get_ticks_msec()
		var script = load(SECTIONS_DIR + name + ".gd")
		if script == null:
			push_error("[DataGoldens] cannot load section %s" % name)
			failed += 1
			continue
		var body = script.export(root)
		if not body is Dictionary:
			push_error("[DataGoldens] section %s returned %s" % [name, type_string(typeof(body))])
			failed += 1
			continue
		var doc := Lib.header(name)
		for k in body:
			doc[k] = body[k]
		var path := _out_dir.path_join("godot-data-%s.json" % name)
		if not Lib.write_text(path, Lib.to_json(doc)):
			failed += 1
			continue
		print("[DataGoldens] %s -> %s (%d ms)" % [name, path, Time.get_ticks_msec() - t0])
	print("[DataGoldens] DONE (%d sections, %d failed)" % [names.size(), failed])
	return 1 if failed > 0 else 0
