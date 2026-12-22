extends SceneTree

# Parity oracle for web/packages/ai/src/eval/abilities.ts, the port of
# scripts/AIAbilityAnalyzer.gd. Checked by web/packages/ai/test/abilities-goldens.test.ts.
#
# Calls Godot's REAL AIAbilityAnalyzer over EVERY unit of EVERY army in
# res://armies/ (loaded through ArmyListManager.load_army_list(name, 1), the
# path a game uses) and records inputs and outputs:
#
#   ability_effects  UnitAbilityManager.ABILITY_EFFECTS as the analyzer reads it
#                    (the TS side is handed this table).
#   armies[]         {name, units (INPUT, before any query), cases[]}. A case is
#                    a `patch` (a list of [unit_id, [key path...], value] sets
#                    applied to a deep copy of the units, so both sides build the
#                    same board) and the units it queries. Cases:
#                      base          every unit as loaded
#                      lead:C>B      each CHARACTER C attached to the first 4
#                                    non-CHARACTER units B, and every other B led by
#                                    one character (attachment_data + attached_to)
#                      lead2         the first two characters on one bodyguard
#                      dead_leader   the first pair with the leader's models dead
#                      flags:*       effect_* flags, stats.fnp variants
#                      damaged       casualties and wounds on a multi-model unit
#                    Per queried unit: get_unit_ability_profile, and separately
#                    get_ability_names, get_ability_descriptions, unit_has_ability
#                    (own names + fixed probes), unit_has_ability_containing
#                    (probes), get_leader_bonuses, the four can_*,
#                    get_unit_fnp, has_stealth, has_lone_operative,
#                    is_lone_operative_protected, the three multipliers,
#                    has_deadly_demise, get_deadly_demise_value, is_unit_doomed.
#   fnp_multipliers  get_fnp_damage_multiplier(-1..8).
#
# Usage (from the repo root):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_ai_abilities_goldens.gd -- \
#       --out=/abs/path/godot-ai-abilities.json [--allow-dirty]
#   gzip -9 -n -c /abs/path/godot-ai-abilities.json > web/packages/ai/test/fixtures/godot-ai-abilities.json.gz
#
# Refuses a tree with tracked changes under 40k/ unless --allow-dirty (decision 9).
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib := preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-ai-abilities-goldens"
const FORMAT_VERSION := 1
const HAS_PROBES := ["Stealth", "Lone Operative", "Core", "Deadly Demise D3", "Leader", ""]
const CONTAINING_PROBES := ["fall back", "Advance", "charge", "shoot", "deadly demise", "feel no pain", "leader", "re-roll", ""]

var _out := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var AA

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out == "":
		_out = ProjectSettings.globalize_path("user://parity/godot-ai-abilities.json")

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
	if Lib.is_dirty() and not _allow_dirty:
		push_error("[AiAbilities] 40k/ has tracked changes: commit first or pass --allow-dirty")
		return 3
	GameConstants.edition = 11
	AA = load("res://scripts/AIAbilityAnalyzer.gd")
	var doc := Lib.header("ai_abilities", {"format_name": FORMAT, "format_version": FORMAT_VERSION})
	doc["ability_effects"] = AA._get_ability_effects()
	var fnp := []
	for v in range(-1, 9):
		fnp.append([v, AA.get_fnp_damage_multiplier(v)])
	doc["fnp_multipliers"] = fnp

	var names: Array = []
	var d := DirAccess.open("res://armies/")
	for f in d.get_files():
		if f.ends_with(".json"):
			names.append(f.get_basename())
	names.sort()
	var alm = root.get_node("ArmyListManager")
	var armies: Array = []
	var n_queries := 0
	for army_name in names:
		var army: Dictionary = alm.load_army_list(army_name, 1)
		var units: Dictionary = army.get("units", {}).duplicate(true)
		var rec := {"name": army_name, "units": units.duplicate(true), "cases": []}
		for c in _cases(units):
			var board := _apply_patch(units, c.patch)
			var results := {}
			for uid in c.query:
				results[uid] = _query(uid, board)
				n_queries += 1
			rec.cases.append({"label": c.label, "patch": c.patch, "query": c.query, "results": results})
		armies.append(rec)
		print("[AiAbilities] %s: %d units, %d cases" % [army_name, units.size(), rec.cases.size()])
	doc["armies"] = armies
	doc["query_count"] = n_queries
	if not Lib.write_text(_out, Lib.to_json(doc)):
		return 2
	print("[AiAbilities] wrote %s (%d queries)" % [_out, n_queries])
	return 0

func _is_character(u: Dictionary) -> bool:
	for kw in u.get("meta", {}).get("keywords", []):
		if str(kw).to_upper() == "CHARACTER":
			return true
	return false

func _cases(units: Dictionary) -> Array:
	var ids: Array = units.keys()
	var chars: Array = []
	var bodies: Array = []
	for uid in ids:
		if _is_character(units[uid]):
			chars.append(uid)
		else:
			bodies.append(uid)
	var cases: Array = [{"label": "base", "patch": [], "query": ids}]
	# every character on the first 4 bodyguards, and every bodyguard led by one character
	var pairs: Array = []
	for c in chars:
		for i in mini(4, bodies.size()):
			pairs.append([c, bodies[i]])
	for i in range(4, bodies.size()):
		if not chars.is_empty():
			pairs.append([chars[i % chars.size()], bodies[i]])
	for pr in pairs:
		var c = pr[0]
		var b = pr[1]
		cases.append({"label": "lead:%s>%s" % [c, b], "query": [b, c], "patch": [
			[b, ["attachment_data"], {"attached_characters": [c]}], [c, ["attached_to"], b]]})
	if chars.size() >= 2 and bodies.size() >= 1:
		cases.append({"label": "lead2", "query": [bodies[0], chars[0], chars[1]], "patch": [
			[bodies[0], ["attachment_data"], {"attached_characters": [chars[0], chars[1]]}],
			[chars[0], ["attached_to"], bodies[0]], [chars[1], ["attached_to"], bodies[0]]]})
	if chars.size() >= 1 and bodies.size() >= 1:
		var dead := [[bodies[0], ["attachment_data"], {"attached_characters": [chars[0], "NO_SUCH_UNIT"]}]]
		for i in units[chars[0]].get("models", []).size():
			dead.append([chars[0], ["models", i, "alive"], false])
		cases.append({"label": "dead_leader", "query": [bodies[0]], "patch": dead})
	if ids.size() > 0:
		var u0 = ids[0]
		for f in [["effect_fnp", 4], ["effect_fnp", 7], ["effect_stealth", true], ["effect_stealth", 1],
				["effect_fall_back_and_charge", true], ["effect_fall_back_and_shoot", true],
				["effect_advance_and_charge", true], ["effect_advance_and_shoot", true]]:
			cases.append({"label": "flags:%s=%s" % [f[0], str(f[1])], "query": [u0],
				"patch": [[u0, ["flags", f[0]], f[1]]]})
		for v in [5, "5+", 6.0, 0]:
			cases.append({"label": "stats.fnp=%s" % str(v), "query": [u0],
				"patch": [[u0, ["meta", "stats", "fnp"], v], [u0, ["flags", "effect_fnp"], 5]]})
		cases.append({"label": "attached_to empty string", "query": [u0], "patch": [[u0, ["attached_to"], ""]]})
	for uid in ids:
		var ms: Array = units[uid].get("models", [])
		if ms.size() >= 3:
			var p := []
			for i in ms.size():
				if i % 2 == 1:
					p.append([uid, ["models", i, "alive"], false])
				else:
					p.append([uid, ["models", i, "current_wounds"], 1])
			cases.append({"label": "damaged", "query": [uid], "patch": p})
			break
	return cases

func _apply_patch(units: Dictionary, patch: Array) -> Dictionary:
	var board: Dictionary = units.duplicate(true)
	for op in patch:
		var cur = board[op[0]]
		var path: Array = op[1]
		for i in range(path.size() - 1):
			var k = path[i]
			if cur is Dictionary and not cur.has(k):
				cur[k] = {}
			cur = cur[k]
		cur[path[path.size() - 1]] = op[2] if not (op[2] is Dictionary or op[2] is Array) else op[2].duplicate(true)
	return board

func _query(uid: String, board: Dictionary) -> Dictionary:
	var u: Dictionary = board[uid]
	var has := {}
	for n in AA.get_ability_names(u) + HAS_PROBES:
		has[n] = AA.unit_has_ability(u, n)
	var containing := {}
	for t in CONTAINING_PROBES:
		containing[t] = AA.unit_has_ability_containing(u, t)
	return {
		"profile": AA.get_unit_ability_profile(uid, u, board),
		"names": AA.get_ability_names(u),
		"descriptions": AA.get_ability_descriptions(u),
		"has": has,
		"containing": containing,
		"leader_bonuses": AA.get_leader_bonuses(uid, u, board),
		"can_fall_back_and_charge": AA.can_fall_back_and_charge(uid, u, board),
		"can_fall_back_and_shoot": AA.can_fall_back_and_shoot(uid, u, board),
		"can_advance_and_charge": AA.can_advance_and_charge(uid, u, board),
		"can_advance_and_shoot": AA.can_advance_and_shoot(uid, u, board),
		"fnp": AA.get_unit_fnp(u),
		"stealth": AA.has_stealth(u),
		"lone_operative": AA.has_lone_operative(u),
		"lone_operative_protected": AA.is_lone_operative_protected(u),
		"offensive_ranged": AA.get_offensive_multiplier_ranged(uid, u, board),
		"offensive_melee": AA.get_offensive_multiplier_melee(uid, u, board),
		"defensive": AA.get_defensive_multiplier(uid, u, board),
		"deadly_demise": AA.has_deadly_demise(u),
		"deadly_demise_value": AA.get_deadly_demise_value(u),
		"doomed": AA.is_unit_doomed(u),
	}
