extends SceneTree
# export_breakdown_goldens.gd — Godot's AISuggestionBreakdownPanel.build_breakdown (the K card's text) on shared
# crafted cases, for the board's port (web/packages/board/src/ai-breakdown.ts, test/ai-breakdown-goldens.test.ts).
#
# Input: web/packages/board/test/fixtures/breakdown-cases.json — {cases: [{name, decision, meta, expanded: [keys],
# everything}]}. JSON numbers parse as floats; whole numbers are turned back into ints (a real decision dict carries
# its counts / indices as ints), so the cases use non-whole floats where Godot's float formatting matters.
# Output: {format, cases: [{name, text, records, candidates, subtitle}]}.
#
# Usage (from repo root; the godot shim provides xvfb):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_breakdown_goldens.gd -- \
#       --cases=/abs/path/breakdown-cases.json --out=/abs/path/godot-breakdown-goldens.json
#
# Pure tooling: no game code is changed, nothing is written into res://.

var _cases_path := ""
var _out_path := ""
var _frames := 0

# The autoloads (and the global class cache AISuggestionBreakdownPanel resolves through) are up after the first frames.
func _process(_delta: float) -> bool:
	_frames += 1
	if _frames < 3:
		return false
	_run()
	return true

func _run() -> void:
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--cases="):
			_cases_path = a.substr(8)
		elif a.begins_with("--out="):
			_out_path = a.substr(6)
	if _cases_path == "" or _out_path == "":
		push_error("usage: -- --cases=<json> --out=<json>")
		quit(2)
		return
	var f := FileAccess.open(_cases_path, FileAccess.READ)
	if f == null:
		push_error("cannot read %s" % _cases_path)
		quit(2)
		return
	var parsed = JSON.parse_string(f.get_as_text())
	# loaded at run time: the panel script names autoloads (KeybindingManager), which a -s script cannot see at compile time
	var panel = load("res://scripts/AISuggestionBreakdownPanel.gd")
	var out_cases: Array = []
	for c in parsed.get("cases", []):
		var expanded := {}
		for k in c.get("expanded", []):
			expanded[str(k)] = true
		var dec: Dictionary = _ints(c.get("decision", {}))
		var meta: Dictionary = _ints(c.get("meta", {}))
		var r: Dictionary = panel.build_breakdown(dec, meta, expanded, bool(c.get("everything", false)))
		out_cases.append({"name": c.get("name", ""), "text": r.text, "records": r.records, "candidates": r.candidates, "subtitle": r.subtitle})
	var w := FileAccess.open(_out_path, FileAccess.WRITE)
	w.store_string(JSON.stringify({"format": "w40k-breakdown-goldens", "godot_version": Engine.get_version_info().string, "cases": out_cases}, " "))
	w.close()
	print("export_breakdown_goldens: %d case(s) -> %s" % [out_cases.size(), _out_path])
	quit(0)

# Whole-number floats back to ints (JSON has no int type; Godot's own decision dicts keep their counts as ints).
func _ints(v):
	if v is Dictionary:
		var d := {}
		for k in v.keys():
			d[k] = _ints(v[k])
		return d
	if v is Array:
		var a := []
		for x in v:
			a.append(_ints(x))
		return a
	if v is float and is_equal_approx(v, round(v)) and absf(v) < 1e9:
		return int(v)
	return v
