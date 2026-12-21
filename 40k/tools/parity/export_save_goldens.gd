extends SceneTree

# Parity oracle (web migration plan §3 "Save fixtures", Phase 1 item 3):
# load EVERY .w40ksave fixture under res:// through Godot's real load path and
# record what it produced, so web/packages/engine/test/save-parity.test.ts can
# check that the TypeScript serializer reproduces it exactly.
#
# Per file it records:
#   * deser_ok / deser_sections: _ss().deserialize_game_state(text)
#     (decompress, parse, validate, migrate, SAVE-18 repairs, Vector2 restore,
#     int normalisation) and, when it succeeds, a canonical hash of EVERY
#     top-level section of the result (same canonical form as
#     NetworkManager.compute_state_hash: _sanitize_for_json ->
#     _canonicalize_numbers -> JSON.stringify -> String.hash).
#   * load_ok / state_hash / loaded_sections: root.get_node("SaveLoadManager")._load_game_from_path
#     (the path the game's Load menu uses: deserialize -> StateSchema.validate ->
#     GameState.load_from_snapshot, incl. the manager restores), then
#     NetworkManager.compute_state_hash() of the live GameState.state, read
#     right after the call returns (before any phase re-entry Main would do),
#     plus per-section hashes of the live state.
#   * spot values: unit count, meta round/phase/turn/active player, and the
#     first placed model's position written as lossless doubles.
#
# Usage (from repo root; the godot shim provides xvfb):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_save_goldens.gd -- \
#       --out=/abs/path/godot-save-goldens.json
#   # round-trip check of files written by the TS serializer:
#   godot --headless --path 40k -s tools/parity/export_save_goldens.gd -- \
#       --manifest=/abs/path/manifest.json --out=/abs/path/result.json
#   (manifest: {"files": [{"id": "...", "path": "/abs/file.w40ksave"}, ...]})
#
# Pure tooling: no game code is changed, nothing is written into res://.

const FORMAT := "w40k-save-goldens"
const FORMAT_VERSION := 1

var _out_path := ""
var _manifest_path := ""
var _frames := 0
var _done := false

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--manifest="):
			_manifest_path = s.split("=", true, 1)[1]
	if _out_path == "":
		_out_path = "user://parity/save_goldens.json"
	print("[SaveGoldens] out=%s manifest=%s" % [_out_path, _manifest_path])

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false  # let every autoload finish _ready
	_done = true
	var code := _run()
	quit(code)
	return false

func _run() -> int:
	var t0 := Time.get_ticks_msec()
	var entries: Array = []  # [{id, path}]
	if _manifest_path != "":
		var mtext := FileAccess.get_file_as_string(_manifest_path)
		var m = JSON.parse_string(mtext)
		if not m is Dictionary:
			push_error("[SaveGoldens] cannot read manifest %s" % _manifest_path)
			return 2
		for f in m.get("files", []):
			entries.append({"id": str(f.get("id", "")), "path": str(f.get("path", ""))})
	else:
		var found: Array = []
		_walk("res://", found)
		found.sort()
		for p in found:
			entries.append({"id": p.trim_prefix("res://"), "path": p})
	print("[SaveGoldens] %d files" % entries.size())

	var records: Array = []
	var n_deser := 0
	var n_load := 0
	for i in entries.size():
		var e: Dictionary = entries[i]
		var rec := _record(e.path)
		rec["id"] = e.id
		if rec.deser_ok:
			n_deser += 1
		if rec.load_ok:
			n_load += 1
		records.append(rec)
		if i % 25 == 0:
			print("[SaveGoldens] %d/%d %s deser=%s load=%s" % [i + 1, entries.size(), e.id, str(rec.deser_ok), str(rec.load_ok)])

	var out := {
		"format": FORMAT,
		"version": FORMAT_VERSION,
		"godot_version": Engine.get_version_info().get("string", ""),
		"git_commit": _git_commit(),
		"mode": "manifest" if _manifest_path != "" else "fixtures",
		"serializer_version": _ss().CURRENT_VERSION,
		"max_history_entries": root.get_node("GameState")._max_history_entries,
		"hash_spec": "section hash = String.hash(JSON.stringify(NetworkManager._canonicalize_numbers(NetworkManager._sanitize_for_json(section)))); state_hash = NetworkManager.compute_state_hash()",
		"counts": {"files": entries.size(), "deser_ok": n_deser, "load_ok": n_load},
		"elapsed_ms": Time.get_ticks_msec() - t0,
		"files": records,
	}
	var parts: PackedStringArray = []
	_json(out, parts)
	var text := "".join(parts)
	if _out_path.begins_with("user://"):
		DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(_out_path.get_base_dir()))
	var f := FileAccess.open(_out_path, FileAccess.WRITE)
	if f == null:
		push_error("[SaveGoldens] cannot write %s (%s)" % [_out_path, str(FileAccess.get_open_error())])
		return 2
	f.store_string(text)
	f.close()
	print("[SaveGoldens] wrote %s: files=%d deser_ok=%d load_ok=%d in %d ms" % [
		_out_path, entries.size(), n_deser, n_load, Time.get_ticks_msec() - t0])
	return 0

func _ss():
	return root.get_node("StateSerializer")

func _walk(dir_path: String, acc: Array) -> void:
	var d := DirAccess.open(dir_path)
	if d == null:
		return
	d.include_hidden = false
	for sub in d.get_directories():
		if sub.begins_with("."):
			continue
		_walk(dir_path.path_join(sub), acc)
	for fn in d.get_files():
		if fn.ends_with(".w40ksave"):
			acc.append(dir_path.path_join(fn))

func _record(path: String) -> Dictionary:
	var rec := {"deser_ok": false, "load_ok": false}
	var text := FileAccess.get_file_as_string(path)
	rec["bytes"] = FileAccess.get_file_as_bytes(path).size()
	rec["sha256"] = FileAccess.get_sha256(path)
	rec["compressed"] = _ss()._is_compressed(text)

	var deser: Dictionary = _ss().deserialize_game_state(text)
	rec["deser_ok"] = not deser.is_empty()
	if rec.deser_ok:
		rec["deser_sections"] = _section_hashes(deser)

	var ok: bool = root.get_node("SaveLoadManager")._load_game_from_path(path)
	rec["load_ok"] = ok
	if ok:
		var s: Dictionary = root.get_node("GameState").state
		rec["state_hash"] = int(root.get_node("NetworkManager").compute_state_hash())
		rec["loaded_sections"] = _section_hashes(s)
		rec["spot"] = _spot(s)
	return rec

func _section_hashes(s: Dictionary) -> Dictionary:
	var nm = root.get_node("NetworkManager")
	var out := {}
	for k in s:
		var canon = nm._canonicalize_numbers(nm._sanitize_for_json(s[k]))
		out[str(k)] = int(JSON.stringify(canon).hash())
	return out

func _spot(s: Dictionary) -> Dictionary:
	var meta: Dictionary = s.get("meta", {})
	var out := {
		"units": s.get("units", {}).size(),
		"battle_round": meta.get("battle_round", null),
		"phase": meta.get("phase", null),
		"turn_number": meta.get("turn_number", null),
		"active_player": meta.get("active_player", null),
	}
	# Edge-case fixtures carry number-parse probes here (written lossless).
	if meta.has("parity_probe"):
		out["parity_probe"] = meta["parity_probe"]
	var ids: Array = s.get("units", {}).keys()
	ids.sort()
	for uid in ids:
		var models = s.units[uid].get("models", [])
		if not models is Array:
			continue
		for mi in models.size():
			var m = models[mi]
			if not m is Dictionary:
				continue
			var p = m.get("position", null)
			if p == null:
				continue
			var pm := {"unit": str(uid), "model": mi, "type": type_string(typeof(p))}
			if p is Vector2:
				pm["x"] = float(p.x)
				pm["y"] = float(p.y)
			elif p is Dictionary:
				pm["x"] = p.get("x", null)
				pm["y"] = p.get("y", null)
			else:
				pm["text"] = str(p)
			out["model_position"] = pm
			return out
	return out

func _git_commit() -> String:
	var o: Array = []
	var code := OS.execute("git", ["-C", ProjectSettings.globalize_path("res://"), "rev-parse", "HEAD"], o)
	if code != 0 or o.is_empty():
		return ""
	return str(o[0]).strip_edges()

# Lossless JSON (same writer as export_replay_bundle.gd): Godot 4.4
# JSON.stringify only applies full_precision to a top-level float, so nested
# doubles would lose digits. Floats get 17 significant digits and always a ".".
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
		TYPE_STRING, TYPE_STRING_NAME, TYPE_NODE_PATH:
			out.append(_quote(str(v)))
		TYPE_DICTIONARY:
			var keys: Array = v.keys()
			var skeys: Array = []
			var by_s := {}
			for k in keys:
				var ks := str(k)
				skeys.append(ks)
				by_s[ks] = k
			skeys.sort()
			out.append("{")
			var first := true
			for ks in skeys:
				if not first:
					out.append(",")
				first = false
				out.append(_quote(ks))
				out.append(":")
				_json(v[by_s[ks]], out)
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
		_:
			out.append(_quote(str(v)))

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
