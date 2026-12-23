extends SceneTree

# Inventory of the Space Marines / Space Wolves 11e rules Godot implements (session Z5, the
# SM / SW parity audit: .llm/sm-sw-parity-audit.md). Reads each codex script's constant map
# (get_script_constant_map) — no game state, no behaviour — and writes, per module, the rule
# ids it registers: ability slugs (NAMES / ABILITIES + DISPLAY), stratagem csv ids (IDS /
# IMPLEMENTED / AI_KIND), detachments, detachment rules, enhancements, window abilities.
#
# Usage (refuses a dirty 40k/ unless --allow-dirty):
#   godot --headless --path 40k -s tools/parity/export_sm_sw_inventory.gd -- --out=/tmp/sm-sw-inventory.json
#
# Pure tooling: changes no game behaviour, writes only the output file.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")

const MODULES := [
	"res://scripts/codex/space_marines/SMAbilitiesA.gd",
	"res://scripts/codex/space_marines/SMAbilitiesB.gd",
	"res://scripts/codex/space_marines/SMAbilitiesC.gd",
	"res://scripts/codex/space_marines/SMCodexACombat.gd",
	"res://scripts/codex/space_marines/SMCodexACommand.gd",
	"res://scripts/codex/space_marines/SMCodexAMovement.gd",
	"res://scripts/codex/space_marines/SMCodexBAction.gd",
	"res://scripts/codex/space_marines/SMCodexBCombat.gd",
	"res://scripts/codex/space_marines/SMDetachmentsA.gd",
	"res://scripts/codex/space_marines/SMDetachmentsB.gd",
	"res://scripts/codex/space_wolves/SWAbilities11e.gd",
	"res://scripts/codex/space_wolves/SWArmyRules11e.gd",
	"res://scripts/codex/space_wolves/SWCodexCombat.gd",
	"res://scripts/codex/space_wolves/SWCodexCommand.gd",
	"res://scripts/codex/space_wolves/SWCodexMovement.gd",
	"res://scripts/codex/space_wolves/SWCommon.gd",
	"res://scripts/codex/space_wolves/SWDetachments11e.gd",
	"res://scripts/codex/space_wolves/SWEnhancements11e.gd",
]
## Constants worth recording (anything else in the map is ignored).
const KEYS := ["NAMES", "ABILITIES", "DISPLAY", "DATASHEETS", "SHEETS", "WARGEAR_ABILITIES", "WARGEAR_ITEMS", "WINDOW_ABILITIES",
	"IDS", "IMPLEMENTED", "AI_KIND", "DETACHMENTS", "RULE_NAMES", "ENHANCEMENTS", "MASTERY", "DOCTRINES", "DOCTRINE_TEXT",
	"PSYCHIC_LEVELS", "LIBRARIUS_PSYCHIC_LEVELS", "PHASE_SCOPED"]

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
		_out_path = "user://parity/sm-sw-inventory.json"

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
		push_error("[SmSwInventory] 40k/ has local changes (%s); refusing" % commit)
		return 3
	var out := {"header": Lib.header("sm_sw_inventory", {"format": "w40k-sm-sw-inventory", "format_version": 1}), "modules": {}}
	for path in MODULES:
		var scr = load(path)
		if scr == null:
			push_error("[SmSwInventory] cannot load %s" % path)
			return 2
		var consts: Dictionary = scr.get_script_constant_map()
		var rec := {}
		for k in KEYS:
			if consts.has(k):
				rec[k] = _plain(consts[k])
		var funcs: Array = []
		for m in scr.get_script_method_list():
			funcs.append(str(m.get("name", "")))
		funcs.sort()
		rec["static_funcs"] = funcs
		out.modules[path.get_file().get_basename()] = rec
		print("[SmSwInventory] %s: %s" % [path.get_file(), str(rec.keys())])
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[SmSwInventory] wrote %s" % _out_path)
	return 0

## Constants can hold preloaded scripts or other objects: keep only plain data.
func _plain(v):
	match typeof(v):
		TYPE_DICTIONARY:
			var d := {}
			for k in v:
				d[str(k)] = _plain(v[k])
			return d
		TYPE_ARRAY:
			var a := []
			for x in v:
				a.append(_plain(x))
			return a
		TYPE_OBJECT:
			return "<object>"
		_:
			return v
