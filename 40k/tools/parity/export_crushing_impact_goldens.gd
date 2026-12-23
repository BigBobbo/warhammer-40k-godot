extends SceneTree

# Parity oracle (session C1, GODOT DEFECT D-STRAT-3): the core 11e CRUSHING IMPACT
# (15.06) applied by StratagemManager._apply_stratagem_effects. When its T dice do
# no damage (no diffs) Godot falls through the 11e branch into the 10e Bully Boyz
# sweep case "CRUSHING IMPACT" and rolls again (RulesEngine.resolve_krunchin_descent:
# D6 per model in Engagement Range of the enemy, 5+ = 1 MW, 4+ while a Waaagh! is
# active, max 6). The TS port (web/packages/engine/src/stratagems/apply.ts) must
# reproduce both rolls exactly.
#
# One fixture save (--save=), one attacker (the first player-1 unit by id with 2..5
# alive placed models) and one enemy (the first player-2 unit by id with an alive
# placed model). Pokes (recorded as diffs, the TS test applies the same): every
# attacker model placed 0.5" from the enemy's first model at its own angle (all in
# Engagement Range), attacker meta.stats.toughness = 2 (2 T dice, so a quarter of the
# first rolls do nothing), and in the "waaagh" variant attacker flags.waaagh_active.
# Per variant, --cases= consecutive RNG test counters (RNGService.test_mode_seed =
# TEST_SEED): the counter before / after, the diffs, and the 11e first roll's diffs
# (RulesEngine.resolve_crushing_impact_11e at the same counter, to tell which cases
# fell through).
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_crushing_impact_goldens.gd -- \
#       --save=$PWD/40k/tests/saves/asym_orks_vs_custodes_postdeploy.w40ksave --cases=40 --out=/tmp/ci.json
#   gzip -9 -n -c /tmp/ci.json > web/packages/engine/test/fixtures/godot-crushing-impact-goldens.json.gz
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-crushing-impact-goldens"
const FORMAT_VERSION := 1
const TEST_SEED := 4242
const PX_PER_INCH := 40.0
const MM_PER_INCH := 25.4

var _out_path := ""
var _save := ""
var _cases := 40
var _allow_dirty := false
var _frames := 0
var _done := false

var _gs
var _sm
var _re

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--save="):
			_save = s.split("=", true, 1)[1]
		elif s.begins_with("--cases="):
			_cases = int(s.split("=", true, 1)[1])
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-crushing-impact-goldens.json"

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
		push_error("[CrushingImpactGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	_sm = root.get_node("StratagemManager")
	_re = root.get_node("RulesEngine")
	GameConstants.edition = 11
	var st: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(_save))
	if st.is_empty():
		push_error("[CrushingImpactGoldens] cannot deserialize %s" % _save)
		return 2
	var attacker := _pick(st, 1, 2, 5)
	var enemy := _pick(st, 2, 1, 1000)
	if attacker == "" or enemy == "":
		push_error("[CrushingImpactGoldens] no attacker / enemy unit in %s" % _save)
		return 2
	_gs.state = st.duplicate(true)
	_gs.load_from_snapshot(_gs.state.duplicate(true))
	var strat: Dictionary = _sm.get_stratagem("crushing_impact")
	var out := {
		"header": Lib.header("crushing_impact", {"format": FORMAT, "format_version": FORMAT_VERSION}),
		"test_seed": TEST_SEED,
		"save": _save.get_file(),
		"attacker": attacker,
		"enemy": enemy,
		"stratagem_id": str(strat.get("id", "")),
		"state": st,
		"variants": [],
	}
	for variant in ["base", "waaagh"]:
		var pokes := _pokes(st, attacker, enemy, variant == "waaagh")
		var cases: Array = []
		for c in range(_cases):
			_load(st, pokes)
			_re.RNGService.test_mode_seed = TEST_SEED
			_re.RNGService._test_seed_counter = c
			var first: Dictionary = _re.resolve_crushing_impact_11e(attacker, enemy, _gs.create_snapshot(), _re.make_rng())
			_load(st, pokes)
			_re.RNGService._test_seed_counter = c
			var diffs: Array = _sm._apply_stratagem_effects(str(strat.get("id", "")), attacker, strat, {"enemy_unit_id": enemy})
			cases.append({
				"counter": c,
				"counter_after": int(_re.RNGService._test_seed_counter),
				"first_roll_diffs": first.get("diffs", []).size(),
				"diffs": diffs,
			})
		out.variants.append({"variant": variant, "pokes": pokes, "cases": cases})
		var fell := 0
		for k in cases:
			if int(k.first_roll_diffs) == 0:
				fell += 1
		print("[CrushingImpactGoldens] %s: %d cases, %d fell through to the Bully Boyz roll" % [variant, cases.size(), fell])
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[CrushingImpactGoldens] wrote %s (%s -> %s)" % [_out_path, attacker, enemy])
	return 0

## The first unit id (sorted) of `owner` with min..max alive placed models.
func _pick(st: Dictionary, owner: int, lo: int, hi: int) -> String:
	var ids: Array = st.get("units", {}).keys()
	ids.sort()
	for uid in ids:
		var u: Dictionary = st.units[uid]
		if int(u.get("owner", 0)) != owner or u.get("attached_to", null) != null or u.get("embarked_in", null) != null:
			continue
		var n := 0
		for m in u.get("models", []):
			if m.get("alive", true) and m.get("position", null) != null:
				n += 1
		if n >= lo and n <= hi and n == u.get("models", []).size():
			return str(uid)
	return ""

func _pos(m: Dictionary) -> Vector2:
	var p = m.get("position", null)
	if p is Vector2:
		return p
	if p is Dictionary:
		return Vector2(float(p.get("x", 0.0)), float(p.get("y", 0.0)))
	return Vector2.ZERO

func _pokes(st: Dictionary, attacker: String, enemy: String, waaagh: bool) -> Array:
	var em: Dictionary = st.units[enemy].models[0]
	var centre := _pos(em)
	var er_px := float(em.get("base_mm", 32)) / 2.0 / MM_PER_INCH * PX_PER_INCH
	var models: Array = st.units[attacker].models
	var out: Array = [{"op": "set", "path": "units.%s.meta.stats.toughness" % attacker, "value": 2}]
	for i in range(models.size()):
		var r_px := float(models[i].get("base_mm", 32)) / 2.0 / MM_PER_INCH * PX_PER_INCH
		var ang := TAU * float(i) / float(models.size())
		var d := er_px + r_px + 0.5 * PX_PER_INCH
		var p := centre + Vector2(cos(ang), sin(ang)) * d
		out.append({"op": "set", "path": "units.%s.models.%d.position" % [attacker, i], "value": {"x": p.x, "y": p.y}})
	if waaagh:
		out.append({"op": "set", "path": "units.%s.flags.waaagh_active" % attacker, "value": true})
	return out

func _load(st: Dictionary, pokes: Array) -> void:
	_gs.state = st.duplicate(true)
	_gs.apply_state_changes(pokes.duplicate(true))
	_gs.load_from_snapshot(_gs.state.duplicate(true))
