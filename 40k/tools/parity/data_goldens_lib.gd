extends RefCounted

# Shared helpers for the data-layer parity oracles (web migration checklist 1.5,
# web/packages/engine/src/data/). Used by export_data_goldens.gd and the
# section scripts in tools/parity/datagoldens/ (not data_goldens/: .gitignore ignores data_*/).
#
# JSON writer differences from the other exporters' writers:
#   * Dictionary keys keep Godot's INSERTION ORDER (not sorted): the data layer
#     must reproduce iteration order, so the golden records it.
#   * Lossless floats: 17 significant digits and always a '.', so an int and a
#     float stay distinct in the text (the TS side reads them with a reviver,
#     test/support/godot-golden.ts). 1 and 1.0 are therefore different goldens.
#   * Non-string dictionary keys are written as str(key); non_string_keys()
#     lists them so a section can record where Godot keys are ints.
#   * NaN / +-Infinity are written as the strings "NaN" / "Infinity" / "-Infinity".
#   * Godot typed values (Vector2, Color, ...) as {"_type": ..} objects, like
#     the .w40ksave encoding.
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const SCHEMA := "w40k-data-goldens"
const SCHEMA_VERSION := 1

static func to_json(v) -> String:
	var out := PackedStringArray()
	_json(v, out)
	return "".join(out)

static func _json(v, out: PackedStringArray) -> void:
	match typeof(v):
		TYPE_NIL:
			out.append("null")
		TYPE_BOOL:
			out.append("true" if v else "false")
		TYPE_INT:
			out.append(str(v))
		TYPE_FLOAT:
			out.append(float_text(v))
		TYPE_STRING, TYPE_STRING_NAME, TYPE_NODE_PATH:
			out.append(quote(str(v)))
		TYPE_VECTOR2, TYPE_VECTOR2I:
			out.append("{\"_type\":\"Vector2\",\"x\":%s,\"y\":%s}" % [float_text(float(v.x)), float_text(float(v.y))])
		TYPE_VECTOR3:
			out.append("{\"_type\":\"Vector3\",\"x\":%s,\"y\":%s,\"z\":%s}" % [float_text(v.x), float_text(v.y), float_text(v.z)])
		TYPE_COLOR:
			out.append("{\"_type\":\"Color\",\"r\":%s,\"g\":%s,\"b\":%s,\"a\":%s}" % [float_text(v.r), float_text(v.g), float_text(v.b), float_text(v.a)])
		TYPE_RECT2:
			out.append("{\"_type\":\"Rect2\",\"x\":%s,\"y\":%s,\"w\":%s,\"h\":%s}" % [float_text(v.position.x), float_text(v.position.y), float_text(v.size.x), float_text(v.size.y)])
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
			for k in v.keys():  # insertion order
				if not first:
					out.append(",")
				first = false
				out.append(quote(str(k)))
				out.append(":")
				_json(v[k], out)
			out.append("}")
		TYPE_ARRAY, TYPE_PACKED_INT32_ARRAY, TYPE_PACKED_INT64_ARRAY, TYPE_PACKED_FLOAT32_ARRAY, \
				TYPE_PACKED_FLOAT64_ARRAY, TYPE_PACKED_STRING_ARRAY:
			out.append("[")
			var first := true
			for item in v:
				if not first:
					out.append(",")
				first = false
				_json(item, out)
			out.append("]")
		TYPE_OBJECT:
			out.append(quote("<Object %s>" % (v.get_class() if v != null else "null")))
		_:
			out.append(quote("<%s %s>" % [type_string(typeof(v)), str(v)]))

static func float_text(f: float) -> String:
	if is_nan(f):
		return "\"NaN\""
	if is_inf(f):
		return "\"Infinity\"" if f > 0 else "\"-Infinity\""
	if f == 0.0:
		return "-0.0" if 1.0 / f < 0 else "0.0"
	var p := maxi(1, 17 - int(floor(log(absf(f)) / log(10.0))))
	var s := String.num(f, mini(p, 32))
	if not ("." in s):
		s += ".0"
	return s

static func quote(s: String) -> String:
	var b := s.replace("\\", "\\\\").replace("\"", "\\\"")
	var parts: PackedStringArray = []
	for i in b.length():
		var c := b.unicode_at(i)
		if c < 0x20:
			parts.append("\\u%04x" % c)
		else:
			parts.append(b[i])
	return "\"" + "".join(parts) + "\""

## Every dictionary key whose Variant type is not String, as "path: type" (max 50).
static func non_string_keys(v, path: String = "", acc: Array = []) -> Array:
	if acc.size() >= 50:
		return acc
	if v is Dictionary:
		for k in v.keys():
			if typeof(k) != TYPE_STRING and typeof(k) != TYPE_STRING_NAME:
				acc.append("%s.%s: %s" % [path, str(k), type_string(typeof(k))])
			non_string_keys(v[k], "%s.%s" % [path, str(k)], acc)
	elif v is Array:
		for i in v.size():
			non_string_keys(v[i], "%s[%d]" % [path, i], acc)
	return acc

static func git_commit() -> String:
	var out := []
	var root := ProjectSettings.globalize_path("res://")
	var code := OS.execute("git", ["-C", root, "rev-parse", "HEAD"], out)
	var sha := str(out[0]).strip_edges() if code == 0 and not out.is_empty() else "unknown"
	if is_dirty():
		sha += "-dirty"
	return sha

## Tracked changes under 40k/ (untracked files such as fresh .uid files ignored).
static func is_dirty() -> bool:
	var st := []
	var root := ProjectSettings.globalize_path("res://")
	if OS.execute("git", ["-C", root, "status", "--porcelain", "--untracked-files=no", "--", "."], st) != 0:
		return true
	return not st.is_empty() and str(st[0]).strip_edges() != ""

static func header(section: String, extra: Dictionary = {}) -> Dictionary:
	var h := {
		"format": SCHEMA,
		"version": SCHEMA_VERSION,
		"section": section,
		"godot_version": Engine.get_version_info().get("string", ""),
		"git_commit": git_commit(),
		"edition": _edition(),
	}
	for k in extra:
		h[k] = extra[k]
	return h

static func _edition():
	return GameConstants.edition  # class_name static (scripts/rules/GameConstants.gd)

static func write_text(path: String, text: String) -> bool:
	var abs_path := path if path.is_absolute_path() else ProjectSettings.globalize_path(path)
	DirAccess.make_dir_recursive_absolute(abs_path.get_base_dir())
	var f := FileAccess.open(abs_path, FileAccess.WRITE)
	if f == null:
		push_error("[DataGoldens] cannot write %s" % abs_path)
		return false
	f.store_string(text)
	f.close()
	return true

## res:// JSON as Godot parses it (every number a float), or null.
static func read_json(path: String):
	if not FileAccess.file_exists(path):
		return null
	return JSON.parse_string(FileAccess.get_file_as_string(path))
