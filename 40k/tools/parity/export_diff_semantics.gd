extends SceneTree

# Parity oracle for the diff applier's edge semantics: runs crafted cases
# (web/packages/engine/test/support/diff-semantics-cases.ts) through Godot's
# real GameState.apply_state_changes and records the resulting state.
#
# Each case: GameState.state = <case state> (Godot types restored with
# StateSerializer._restore_complex_types), apply_state_changes(<case changes>),
# then the state is written with dictionary keys in INSERTION order (so key
# order after remove/set is part of the oracle), Godot types as {"_type": ...}
# and lossless floats. GameState.state is restored afterwards.
#
# Usage (from repo root):
#   node web/packages/engine/test/support/diff-semantics-cases.ts > /abs/cases.json
#   cd 40k && godot --headless --path . -s tools/parity/export_diff_semantics.gd -- \
#       --cases=/abs/cases.json --out=/abs/godot-diff-semantics.json
#
# Pure tooling: no game code is changed, nothing is written into res://.

var _cases_path := ""
var _out_path := ""
var _frames := 0

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--cases="):
			_cases_path = s.split("=", true, 1)[1]
		elif s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]

func _process(_d: float) -> bool:
	_frames += 1
	if _frames < 3:
		return false
	quit(_run())
	return true

func _run() -> int:
	var data = JSON.parse_string(FileAccess.get_file_as_string(_cases_path))
	if not data is Dictionary:
		printerr("[DiffSemantics] cannot read %s" % _cases_path)
		return 2
	var gs = root.get_node("GameState")
	var ser = root.get_node("StateSerializer")
	var saved = gs.state
	var results: Array = []
	for c in data.cases:
		gs.state = ser._restore_complex_types(c.state.duplicate(true))
		gs.apply_state_changes(ser._restore_complex_types(c.changes.duplicate(true)))
		results.append({"name": c.name, "state": gs.state})
	gs.state = saved
	var parts: PackedStringArray = []
	_json({
		"format": "w40k-diff-semantics",
		"godot_version": Engine.get_version_info().get("string", ""),
		"generated_by": "40k/tools/parity/export_diff_semantics.gd",
		"note": "dictionary keys in insertion order; numbers parsed by Godot JSON are floats",
		"results": results,
	}, parts)
	var f := FileAccess.open(_out_path, FileAccess.WRITE)
	if f == null:
		printerr("[DiffSemantics] cannot write %s" % _out_path)
		return 2
	f.store_string("".join(parts))
	f.close()
	print("[DiffSemantics] %d cases -> %s" % [results.size(), _out_path])
	return 0

func _json(v, out: PackedStringArray) -> void:
	match typeof(v):
		TYPE_NIL:
			out.append("null")
		TYPE_BOOL:
			out.append("true" if v else "false")
		TYPE_INT:
			out.append(str(v))
		TYPE_FLOAT:
			out.append(_float_text(v))
		TYPE_STRING, TYPE_STRING_NAME:
			out.append(_quote(str(v)))
		TYPE_VECTOR2:
			out.append("{\"_type\":\"Vector2\",\"x\":%s,\"y\":%s}" % [_float_text(v.x), _float_text(v.y)])
		TYPE_PACKED_VECTOR2_ARRAY:
			out.append("{\"_type\":\"PackedVector2Array\",\"data\":[")
			var first := true
			for p in v:
				if not first:
					out.append(",")
				first = false
				_json(p, out)
			out.append("]}")
		TYPE_DICTIONARY:
			out.append("{")
			var first := true
			for k in v:
				if not first:
					out.append(",")
				first = false
				out.append(_quote(str(k)))
				out.append(":")
				_json(v[k], out)
			out.append("}")
		TYPE_ARRAY:
			out.append("[")
			var first := true
			for item in v:
				if not first:
					out.append(",")
				first = false
				_json(item, out)
			out.append("]")
		_:
			out.append(_quote("<%s>%s" % [type_string(typeof(v)), str(v)]))

func _float_text(f: float) -> String:
	if is_nan(f) or is_inf(f):
		return "null"
	if f == 0.0:
		return "0.0"
	var p := maxi(1, 17 - int(floor(log(absf(f)) / log(10.0))))
	var s := String.num(f, mini(p, 32))
	if not ("." in s):
		s += ".0"
	return s

func _quote(s: String) -> String:
	var b := s.replace("\\", "\\\\").replace("\"", "\\\"")
	var parts: PackedStringArray = []
	for i in b.length():
		var c := b.unicode_at(i)
		if c < 0x20:
			parts.append("\\u%04x" % c)
		else:
			parts.append(b[i])
	return "\"" + "".join(parts) + "\""
