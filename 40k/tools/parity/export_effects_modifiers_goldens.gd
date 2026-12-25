extends SceneTree
## Parity oracle for checklist 2.1 (effects / modifiers share): EffectPrimitives,
## ModifierLedger, ModifierStack, RulesEngine hit/wound modifiers, AttackSequence
## (per-die evaluation, probabilities, gather) and the threshold / keyword /
## weapon-stat helpers of RulesEngine.gd 6261-6606, 10951-11410, 12916-13119,
## computed by the REAL Godot functions over generated inputs.
## Web side: web/packages/engine/test/effects-modifiers-goldens.test.ts.
##
## Usage (from the repo root; the godot shim provides xvfb):
##   godot --headless --path 40k -s tools/parity/export_effects_modifiers_goldens.gd -- \
##       --out=/abs/path/godot-effects-modifiers-goldens.json [--require-clean]
## then gzip -9 -n.
##
## Encoding: data_goldens_lib.gd (insertion-ordered dictionaries, lossless
## floats always written with a '.', so ints and floats stay distinct).
##
## Dependencies outside the ported code (functions session H or item 2.2 port:
## get_weapon_profile, AbilityRegistry.from_weapon, unit_has, unit_has_keyword,
## get_anti_keyword_data, engagement / range / LoS queries, resolve_bearer_model,
## CharacterAttachmentManager.attached_unit_keywords) are recorded per case under
## `deps`, keyed by their arguments: the TS test answers from them and fails on
## any question the case did not record.
##
## RNG: cases that roll pass RNGService.new(seed) (direct mode) and record
## `next` = rng.randi() after the call, so the number of draws is checked too.
##
## Global context pinned: GameConstants.edition = 11, TerrainManager features
## cleared (cover then depends on STEALTH / visibility only), RNGService test
## mode off. Every group uses its own fixed generator seed.
##
## Pure tooling: no game code is changed, nothing is written into res://.

const DGL := preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-effects-modifiers-goldens"
const VERSION := 1

var _out_path := ""
var _require_clean := false
var _frames := 0
var _done := false
var R = null  # RulesEngine autoload

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--require-clean":
			_require_clean = true
	if _out_path == "":
		_out_path = "user://parity/godot-effects-modifiers-goldens.json"

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

func _rng(seed_value: int) -> RandomNumberGenerator:
	var r := RandomNumberGenerator.new()
	r.seed = seed_value
	return r

func _pick(r: RandomNumberGenerator, arr: Array):
	return arr[r.randi_range(0, arr.size() - 1)]

# ── run ──────────────────────────────────────────────────────────────────────

func _run() -> int:
	var commit := DGL.git_commit()
	if _require_clean and commit.ends_with("-dirty"):
		push_error("[EffectsGoldens] 40k/ has local changes (%s); refusing (--require-clean)" % commit)
		return 3
	R = root.get_node_or_null("RulesEngine")
	if R == null:
		push_error("[EffectsGoldens] RulesEngine autoload missing")
		return 2
	if R.RNGService.test_mode_seed != -1:
		push_error("[EffectsGoldens] RNGService.test_mode_seed is set")
		return 2
	GameConstants.edition = 11
	var tm = root.get_node_or_null("TerrainManager")
	if tm != null:
		tm.terrain_features = []
	var out := {
		"format": FORMAT,
		"version": VERSION,
		"godot_version": Engine.get_version_info().get("string", ""),
		"git_commit": commit,
		"edition": GameConstants.edition,
		"context": {"terrain_manager": tm != null, "terrain_features": 0,
			"character_attachment_manager": root.get_node_or_null("CharacterAttachmentManager") != null},
	}
	out["effects_apply"] = _effects_apply()
	out["effects_clear"] = _effects_clear()
	out["effects_query"] = _effects_query()
	out["effects_classify"] = _effects_classify()
	out["hit_modifiers"] = _hit_modifiers()
	out["wound_modifiers"] = _wound_modifiers()
	out["non_crit_bits"] = _non_crit_bits()
	out["evaluate"] = _evaluate()
	out["probabilities"] = _probabilities()
	out["ledger"] = _ledger()
	out["stack"] = _stack()
	out["hit_context"] = _hit_context()
	out["toughness"] = _toughness()
	out["save_needed"] = _save_needed()
	out["small_thresholds"] = _small_thresholds()
	out["crit_wound"] = _crit_wound()
	out["crit_hit"] = _crit_hit()
	out["weapon_keywords"] = _weapon_keywords()
	out["weapon_stats"] = _weapon_stats()
	out["gather"] = _gather()
	if not DGL.write_text(_out_path, DGL.to_json(out) + "\n"):
		return 1
	print("[EffectsGoldens] wrote %s" % _out_path)
	return 0

# ── effects ──────────────────────────────────────────────────────────────────


func _all_effect_types() -> Array:
	var types: Array = []
	for t in EffectPrimitivesData._EFFECT_FLAG_MAP.keys():
		types.append(t)
	for t in EffectPrimitivesData._INSTANT_EFFECTS:
		if not t in types:
			types.append(t)
	for t in [EffectPrimitivesData.GRANT_KEYWORD, EffectPrimitivesData.GRANT_PRECISION, EffectPrimitivesData.PLUS_WOUNDS, "totally_unknown_effect", ""]:
		if not t in types:
			types.append(t)
	return types

const KEYWORDS := ["PRECISION", "precision", "LETHAL HITS", "LETHAL_HITS", "lethal hits", "SUSTAINED HITS",
	"SUSTAINED_HITS", "DEVASTATING WOUNDS", "DEVASTATING_WOUNDS", "IGNORES COVER", "IGNORES_COVER",
	"LANCE", "TWIN-LINKED", "TWIN_LINKED", "twin-linked", "UNKNOWN_ABILITY", ""]
const SCOPES := ["all", "ALL", "melee", "Melee", "ranged", "ones", "failed", "foo", ""]

## One effect pool: every type × value / scope / keyword / weapon filter variants.
func _effect_pool() -> Array:
	var pool: Array = []
	for t in _all_effect_types():
		pool.append({"type": t})
		pool.append({"type": t, "value": 2})
		pool.append({"type": t, "value": 5.0})
		pool.append({"type": t, "value": 3, "target_weapon_names": ["Bolt rifle", "Power fist"]})
		pool.append({"type": t, "value": 1, "target_weapon_names": []})
		for sc in ["melee", "ranged", "all", "ones", "foo"]:
			pool.append({"type": t, "scope": sc, "value": 2})
	for kw in KEYWORDS:
		for sc in SCOPES:
			pool.append({"type": EffectPrimitivesData.GRANT_KEYWORD, "keyword": kw, "scope": sc})
		pool.append({"type": EffectPrimitivesData.GRANT_KEYWORD, "keyword": kw})
	for sc in SCOPES:
		pool.append({"type": EffectPrimitivesData.GRANT_PRECISION, "scope": sc})
	pool.append({"type": EffectPrimitivesData.STICKY_OBJECTIVE_CONTROL, "objective_id": "obj_3"})
	pool.append({"type": EffectPrimitivesData.IMPROVE_AP})
	pool.append({"type": EffectPrimitivesData.IMPROVE_AP, "scope": "RANGED", "value": 1.0})
	pool.append({"value": 3})
	pool.append({"type": EffectPrimitivesData.GRANT_INVULN, "value": 4, "source": "Go to Ground"})
	return pool

func _effects_apply() -> Dictionary:
	var cases: Array = []
	for e in _effect_pool():
		cases.append({"effects": [e], "unit_id": "U_TEST", "diffs": EffectPrimitivesData.apply_effects([e], "U_TEST"),
			"flag_names": EffectPrimitivesData.get_flag_names_for_effects([e])})
	# multi-effect lists (duplicates included: flag names are de-duplicated)
	var r := _rng(101)
	var pool := _effect_pool()
	for i in range(120):
		var effs: Array = []
		for j in range(r.randi_range(2, 6)):
			effs.append(pool[r.randi_range(0, pool.size() - 1)])
		cases.append({"effects": effs, "unit_id": "U_%d" % i, "diffs": EffectPrimitivesData.apply_effects(effs, "U_%d" % i),
			"flag_names": EffectPrimitivesData.get_flag_names_for_effects(effs)})
	return {"cases": cases}

func _flags_universe() -> Array:
	var names: Array = []
	for n in EffectPrimitivesData.get_all_persistent_flag_names():
		names.append(n)
	for k in EffectPrimitivesData._EFFECT_FLAG_MAP:
		var m = EffectPrimitivesData._EFFECT_FLAG_MAP[k]
		if m is Array:
			for d in m:
				if not d.flag in names:
					names.append(d.flag)
	return names

func _effects_clear() -> Dictionary:
	var cases: Array = []
	var r := _rng(202)
	var universe := _flags_universe()
	var pool := _effect_pool()
	for i in range(400):
		var flags := {}
		for n in universe:
			if r.randf() < 0.3:
				flags[n] = true if r.randf() < 0.5 else r.randi_range(1, 6)
				if r.randf() < 0.4:
					flags[n + EffectPrimitivesData.WEAPON_FILTER_SUFFIX] = ["Bolt rifle"]
		flags["battle_shocked"] = r.randf() < 0.5
		flags["effect_custom_thing"] = 1
		var effs: Array = []
		for j in range(r.randi_range(1, 5)):
			effs.append(pool[r.randi_range(0, pool.size() - 1)])
		var before := flags.duplicate(true)
		var after := flags.duplicate(true)
		EffectPrimitivesData.clear_effects(effs, "U_C", after)
		var all_after := flags.duplicate(true)
		EffectPrimitivesData.clear_all_effect_flags(all_after)
		cases.append({"effects": effs, "flags": before, "after": after, "after_all": all_after})
	return {"cases": cases}

const VALUE_FLAGS := ["effect_invuln", "effect_fnp", "effect_fnp_psychic_mortal", "effect_worsen_ap",
	"effect_improve_ap", "effect_improve_ap_melee", "effect_improve_ap_ranged", "effect_minus_damage",
	"effect_crit_hit_on", "effect_plus_attacks", "effect_grant_rapid_fire", "effect_plus_attacks_vs_psyker",
	"effect_plus_charge"]

func _effects_query() -> Dictionary:
	var cases: Array = []
	var r := _rng(303)
	var universe := _flags_universe()
	var weapons := ["Bolt rifle", "Power fist", "Choppa"]
	for i in range(500):
		var flags := {}
		for n in universe:
			if r.randf() < 0.25:
				if n in VALUE_FLAGS:
					flags[n] = _pick(r, [0, 1, 2, 4, 5, 6, 3.0, 2.5, -1])
				else:
					flags[n] = _pick(r, [true, false, 1, 0, 2.0])
				if r.randf() < 0.3:
					flags[n + EffectPrimitivesData.WEAPON_FILTER_SUFFIX] = [] if r.randf() < 0.3 else [_pick(r, weapons)]
		if r.randf() < 0.3:
			flags[EffectPrimitivesData.FLAG_INVULN_SOURCE] = "Go to Ground"
		if r.randf() < 0.2:
			flags["battle_shocked"] = true
		var unit := {"id": "U_Q", "owner": 1, "meta": {"name": "Test Unit", "keywords": ["INFANTRY"]},
			"models": [{"alive": true, "wounds": 2, "current_wounds": 2}]}
		if r.randf() < 0.9:
			unit["flags"] = flags
		var q := {}
		q["has_effect_invuln"] = EffectPrimitivesData.has_effect_invuln(unit)
		q["get_effect_invuln"] = EffectPrimitivesData.get_effect_invuln(unit)
		q["get_effect_invuln_source"] = EffectPrimitivesData.get_effect_invuln_source(unit)
		q["has_effect_cover"] = EffectPrimitivesData.has_effect_cover(unit)
		q["has_effect_stealth"] = EffectPrimitivesData.has_effect_stealth(unit)
		q["has_effect_fnp"] = EffectPrimitivesData.has_effect_fnp(unit)
		q["get_effect_fnp"] = EffectPrimitivesData.get_effect_fnp(unit)
		q["has_effect_fnp_psychic_mortal"] = EffectPrimitivesData.has_effect_fnp_psychic_mortal(unit)
		q["get_effect_fnp_psychic_mortal"] = EffectPrimitivesData.get_effect_fnp_psychic_mortal(unit)
		q["has_effect_precision_melee"] = EffectPrimitivesData.has_effect_precision_melee(unit)
		q["has_effect_precision_ranged"] = EffectPrimitivesData.has_effect_precision_ranged(unit)
		q["has_effect_lethal_hits"] = EffectPrimitivesData.has_effect_lethal_hits(unit)
		q["has_effect_sustained_hits"] = EffectPrimitivesData.has_effect_sustained_hits(unit)
		q["has_effect_devastating_wounds"] = EffectPrimitivesData.has_effect_devastating_wounds(unit)
		q["has_effect_ignores_cover"] = EffectPrimitivesData.has_effect_ignores_cover(unit)
		q["has_effect_plus_one_hit"] = EffectPrimitivesData.has_effect_plus_one_hit(unit)
		q["has_effect_minus_one_hit"] = EffectPrimitivesData.has_effect_minus_one_hit(unit)
		q["has_effect_plus_one_wound"] = EffectPrimitivesData.has_effect_plus_one_wound(unit)
		q["has_effect_minus_one_wound"] = EffectPrimitivesData.has_effect_minus_one_wound(unit)
		q["has_effect_minus_one_wound_defense"] = EffectPrimitivesData.has_effect_minus_one_wound_defense(unit)
		q["has_effect_minus_one_hit_defense_melee"] = EffectPrimitivesData.has_effect_minus_one_hit_defense_melee(unit)
		q["has_effect_worsen_ap"] = EffectPrimitivesData.has_effect_worsen_ap(unit)
		q["get_effect_worsen_ap"] = EffectPrimitivesData.get_effect_worsen_ap(unit)
		q["has_effect_improve_ap"] = EffectPrimitivesData.has_effect_improve_ap(unit)
		q["get_effect_improve_ap"] = EffectPrimitivesData.get_effect_improve_ap(unit)
		q["get_effect_improve_ap_scoped.melee"] = EffectPrimitivesData.get_effect_improve_ap_scoped(unit, "melee")
		q["get_effect_improve_ap_scoped.ranged"] = EffectPrimitivesData.get_effect_improve_ap_scoped(unit, "ranged")
		q["get_effect_improve_ap_scoped.all"] = EffectPrimitivesData.get_effect_improve_ap_scoped(unit, "all")
		q["get_effect_grant_rapid_fire"] = EffectPrimitivesData.get_effect_grant_rapid_fire(unit)
		q["has_effect_grant_blast"] = EffectPrimitivesData.has_effect_grant_blast(unit)
		q["has_effect_lance"] = EffectPrimitivesData.has_effect_lance(unit)
		q["get_effect_plus_attacks_vs_psyker"] = EffectPrimitivesData.get_effect_plus_attacks_vs_psyker(unit)
		q["has_effect_minus_damage"] = EffectPrimitivesData.has_effect_minus_damage(unit)
		q["get_effect_minus_damage"] = EffectPrimitivesData.get_effect_minus_damage(unit)
		q["has_effect_crit_hit_on"] = EffectPrimitivesData.has_effect_crit_hit_on(unit)
		q["get_effect_crit_hit_on"] = EffectPrimitivesData.get_effect_crit_hit_on(unit)
		q["has_effect_fall_back_and_shoot"] = EffectPrimitivesData.has_effect_fall_back_and_shoot(unit)
		q["has_effect_fall_back_and_charge"] = EffectPrimitivesData.has_effect_fall_back_and_charge(unit)
		q["has_effect_advance_and_charge"] = EffectPrimitivesData.has_effect_advance_and_charge(unit)
		q["has_effect_advance_and_shoot"] = EffectPrimitivesData.has_effect_advance_and_shoot(unit)
		q["has_effect_reroll_charge"] = EffectPrimitivesData.has_effect_reroll_charge(unit)
		q["has_effect_reroll_advance"] = EffectPrimitivesData.has_effect_reroll_advance(unit)
		q["has_effect_counts_as_10"] = EffectPrimitivesData.has_effect_counts_as_10(unit)
		q["get_effect_plus_charge"] = EffectPrimitivesData.get_effect_plus_charge(unit)
		q["has_effect_flat_advance"] = EffectPrimitivesData.has_effect_flat_advance(unit)
		q["has_effect_auto_advance_6"] = EffectPrimitivesData.has_effect_auto_advance_6(unit)
		q["has_effect_plus_attacks"] = EffectPrimitivesData.has_effect_plus_attacks(unit)
		q["get_effect_plus_attacks"] = EffectPrimitivesData.get_effect_plus_attacks(unit)
		q["has_any_effect_flag"] = EffectPrimitivesData.has_any_effect_flag(unit)
		var wq: Array = []
		for fname in ["effect_lethal_hits", "effect_plus_attacks", "effect_sustained_hits", "effect_twin_linked"]:
			for w in weapons:
				wq.append([fname, w, EffectPrimitivesData.get_weapon_filter_for_flag(unit, fname), EffectPrimitivesData.effect_applies_to_weapon(unit, fname, w)])
		q["weapon_filters"] = wq
		cases.append({"unit": unit, "q": q})
	return {"cases": cases}

func _effects_classify() -> Dictionary:
	var rows: Array = []
	for t in _all_effect_types():
		rows.append([t, EffectPrimitivesData.is_instant_effect(t), EffectPrimitivesData.is_persistent_effect(t)])
	return {"rows": rows, "all_persistent_flag_names": EffectPrimitivesData.get_all_persistent_flag_names()}

# ── hit / wound modifiers ────────────────────────────────────────────────────

func _hit_modifiers() -> Dictionary:
	var rows: Array = []
	var seed := 1000
	for roll in range(1, 7):
		for bits in range(32):
			for thr in [0, 2, 3, 4, 5, 6, 7]:
				for band in [1, 3, 5]:
					for crit in [4, 5, 6]:
						seed += 1
						var rng = R.RNGService.new(seed)
						var res: Dictionary = R.apply_hit_modifiers(roll, bits, rng, thr, band, crit)
						rows.append([roll, bits, thr, band, crit, seed, res, rng.randi()])
	# default parameters (hit_threshold 0, band 1, crit 6)
	var defaults: Array = []
	for roll in range(1, 7):
		for bits in range(32):
			seed += 1
			var rng2 = R.RNGService.new(seed)
			defaults.append([roll, bits, seed, R.apply_hit_modifiers(roll, bits, rng2), rng2.randi()])
	return {"rows": rows, "defaults": defaults,
		"enum": {"NONE": R.HitModifier.NONE, "REROLL_ONES": R.HitModifier.REROLL_ONES, "PLUS_ONE": R.HitModifier.PLUS_ONE,
			"MINUS_ONE": R.HitModifier.MINUS_ONE, "REROLL_FAILED": R.HitModifier.REROLL_FAILED, "REROLL_NON_CRIT": R.HitModifier.REROLL_NON_CRIT}}

func _wound_modifiers() -> Dictionary:
	var rows: Array = []
	var seed := 50000
	for roll in range(1, 7):
		for bits in range(32):
			for thr in [0, 2, 3, 4, 5, 6, 7]:
				seed += 1
				var rng = R.RNGService.new(seed)
				rows.append([roll, bits, thr, seed, R.apply_wound_modifiers(roll, bits, thr, rng), rng.randi()])
	return {"rows": rows,
		"enum": {"NONE": R.WoundModifier.NONE, "REROLL_ONES": R.WoundModifier.REROLL_ONES, "REROLL_FAILED": R.WoundModifier.REROLL_FAILED,
			"PLUS_ONE": R.WoundModifier.PLUS_ONE, "MINUS_ONE": R.WoundModifier.MINUS_ONE, "REROLL_ONES_TWOS": R.WoundModifier.REROLL_ONES_TWOS}}

func _weapon(name: String, rules: String, type: String = "Ranged", extra: Dictionary = {}) -> Dictionary:
	var w := {"name": name, "type": type, "range": "Melee" if type == "Melee" else "24", "attacks": "2",
		"ballistic_skill": "3", "weapon_skill": "3", "strength": "4", "ap": "-1", "damage": "1", "special_rules": rules}
	for k in extra:
		w[k] = extra[k]
	return w

func _non_crit_bits() -> Dictionary:
	var cases: Array = []
	var rules_pool := ["", "lethal hits", "sustained hits 1", "sustained hits d3", "lethal hits, twin-linked", "heavy"]
	var flag_pool := [{}, {"effect_lethal_hits": true}, {"effect_sustained_hits": true}, {"effect_lethal_hits_melee": true},
		{"effect_sustained_hits_melee": true}, {"effect_lethal_hits": 0}]
	for rules in rules_pool:
		for flags in flag_pool:
			for melee in [false, true]:
				var w := _weapon("Gun", rules, "Melee" if melee else "Ranged")
				var unit := {"id": "U_A", "owner": 1, "flags": flags, "meta": {"weapons": [w]}, "models": []}
				var board := {"units": {"U_A": unit}}
				var wid := "Gun"
				cases.append({"unit": unit, "weapon_id": wid, "is_melee": melee,
					"deps": {"has_lethal_hits": {wid: R.has_lethal_hits(wid, board)}, "has_sustained_hits": {wid: R.has_sustained_hits(wid, board)}},
					"bits": R._non_crit_hit_reroll_bits(unit, wid, board, melee)})
	return {"cases": cases, "scope": R.REROLL_HITS_SCOPE_NON_CRIT}

func _evaluate() -> Dictionary:
	var hit: Array = []
	var seed := 90000
	for roll in range(1, 7):
		for bits in range(32):
			for thr in [2, 3, 4, 5, 6, 7]:
				for crit in [4, 5, 6]:
					for band in [1, 3, 5]:
						seed += 1
						var rng = R.RNGService.new(seed)
						hit.append([roll, thr, bits, crit, band, seed, AttackSequence.evaluate_hit_roll(roll, thr, bits, crit, rng, band), rng.randi()])
	var hit_default: Array = []
	for roll in range(1, 7):
		for bits in [0, 1, 2, 4, 8, 16, 10, 26]:
			seed += 1
			var rng3 = R.RNGService.new(seed)
			hit_default.append([roll, 3, bits, 6, seed, AttackSequence.evaluate_hit_roll(roll, 3, bits, 6, rng3), rng3.randi()])
	var wound: Array = []
	for roll in range(1, 7):
		for bits in range(32):
			for thr in [2, 3, 4, 5, 6]:
				for crit in [2, 4, 5, 6]:
					seed += 1
					var rng2 = R.RNGService.new(seed)
					wound.append([roll, bits, thr, crit, seed, AttackSequence.evaluate_wound_roll(roll, bits, thr, crit, rng2), rng2.randi()])
	return {"hit": hit, "hit_default": hit_default, "wound": wound}

func _probabilities() -> Dictionary:
	var wt: Array = []
	for s in range(1, 25):
		for t in range(1, 15):
			wt.append([s, t, AttackSequence.wound_threshold(s, t), R._calculate_wound_threshold(s, t), AttackSequence.wound_probability(s, t)])
	var hp: Array = []
	for t in range(-1, 10):
		hp.append([t, AttackSequence.hit_probability(t)])
	var sp: Array = []
	for sv in range(1, 9):
		for ap in range(-5, 5):
			for inv in range(0, 8):
				sp.append([sv, ap, inv, AttackSequence.save_probability(sv, ap, inv)])
	var sp_default: Array = []
	for sv in range(1, 9):
		for ap in range(-5, 5):
			sp_default.append([sv, ap, AttackSequence.save_probability(sv, ap)])
	return {"wound_threshold": wt, "hit_probability": hp, "save_probability": sp, "save_probability_default": sp_default}

# ── ledger / stack ───────────────────────────────────────────────────────────


func _ledger() -> Dictionary:
	var ids := ["benefit_of_cover", "plunging_fire", "heavy", "close_quarters_monster_vehicle", "engaged_monster_vehicle_target",
		"against_all_odds", "oath_of_moment", "some_newSource", "camelCaseSource", "HTTPServer", "abc123def", "v2_rule", "rule2b",
		"_leading", "trailing_", "double__under", "  spaced  out ", "x", "", "ALLCAPS_ID", "mixed_CASE_id", "a1b2c3", "B2aa", "uRL"]
	var pretty: Array = []
	for id in ids:
		pretty.append([id, ModifierLedger.prettify_source(id)])
	var effects := [ModifierLedger.PLUS_ONE, ModifierLedger.MINUS_ONE, ModifierLedger.REROLL_ONES, ModifierLedger.REROLL_FAILED, ModifierLedger.IGNORED, ModifierLedger.WORSEN_BS, ModifierLedger.IMPROVE_BS, "custom_effect", ""]
	var texts: Array = []
	for kind in [ModifierLedger.KIND_HIT, ModifierLedger.KIND_WOUND, "save", ""]:
		for e in effects:
			texts.append([kind, e, ModifierLedger.effect_text(kind, e), ModifierLedger.color_for(e)])
	var sources := ["Against All Odds", "[TWIN-LINKED]", "Captain-General", "[LANCE]", "Oath of Moment", "Heavy"]
	var scripts: Array = []
	var r := _rng(404)
	for i in range(150):
		var led: Array = []
		var ops: Array = []
		for j in range(r.randi_range(1, 8)):
			var which := r.randi_range(0, 9)
			if which <= 5:
				var op := ["note", _pick(r, sources), _pick(r, [ModifierLedger.KIND_HIT, ModifierLedger.KIND_WOUND]), _pick(r, effects), _pick(r, ["", "within 6\"", "battle-shocked target"])]
				ModifierLedger.note(led, op[1], op[2], op[3], op[4])
				ops.append(op)
			elif which <= 7:
				var srcs: Array = []
				for k in range(r.randi_range(0, 3)):
					srcs.append(_pick(r, ids))
				var op2 := ["note_stack", srcs, _pick(r, [ModifierLedger.KIND_HIT, ModifierLedger.KIND_WOUND]), _pick(r, effects)]
				ModifierLedger.note_stack(led, op2[1], op2[2], op2[3])
				ops.append(op2)
			else:
				var strip: Array = [_pick(r, effects)]
				if r.randf() < 0.5:
					strip.append(_pick(r, effects))
				var op3 := ["mark_ignored", _pick(r, [ModifierLedger.KIND_HIT, ModifierLedger.KIND_WOUND]), strip]
				ModifierLedger.mark_ignored(led, op3[1], op3[2])
				ops.append(op3)
		scripts.append({"ops": ops, "ledger": led.duplicate(true),
			"lines": ModifierLedger.lines(led), "lines_hit": ModifierLedger.lines(led, ModifierLedger.KIND_HIT), "lines_wound": ModifierLedger.lines(led, ModifierLedger.KIND_WOUND),
			"compact": ModifierLedger.compact(led), "compact_hit": ModifierLedger.compact(led, ModifierLedger.KIND_HIT), "compact_wound": ModifierLedger.compact(led, ModifierLedger.KIND_WOUND),
			"has_source": [ModifierLedger.has_source(led, "Against All Odds"), ModifierLedger.has_source(led, "Benefit of cover"), ModifierLedger.has_source(led, "Nope")]})
	# null ledgers are no-ops
	ModifierLedger.note(null, "x", "hit", "plus_one")
	return {"prettify": pretty, "effect_text": texts, "scripts": scripts,
		"null_ledger": {"lines": ModifierLedger.lines(null), "compact": ModifierLedger.compact(null), "has_source": ModifierLedger.has_source(null, "x")}}

func _stack() -> Dictionary:
	var cases: Array = []
	var r := _rng(505)
	var types := ["hit_roll", "wound_roll", "save_roll", "charge_roll", "advance_roll", "bs", "ws", "ap", "other"]
	for i in range(200):
		var st := ModifierStack.new()
		var adds: Array = []
		for j in range(r.randi_range(0, 6)):
			var a := [_pick(r, types), r.randi_range(-3, 3), _pick(r, ["cover", "heavy", "a", "b", "plunging_fire"])]
			st.add(a[0], a[1], a[2])
			adds.append(a)
		var q := {}
		for t in types:
			q[t] = [st.raw_sum(t), st.net(t), st.sources(t)]
		cases.append({"adds": adds, "q": q, "describe": st.describe(), "entries": st.entries})
	return {"cases": cases, "dice_roll_types": ModifierStack.DICE_ROLL_TYPES}

## Boards for collect_hit_context_11e: positions in px (40 px / inch).
func _hit_context() -> Dictionary:
	var cases: Array = []
	var r := _rng(606)
	var rules_pool := ["", "heavy", "ignores cover", "pistol", "heavy, ignores cover", "close quarters", "assault"]
	for i in range(260):
		var atk_kw: Array = ["INFANTRY"]
		var tgt_kw: Array = ["INFANTRY"]
		if r.randf() < 0.25:
			atk_kw = [_pick(r, ["MONSTER", "VEHICLE", "TOWERING"])] + ([] if r.randf() < 0.5 else ["VEHICLE", "TOWERING"])
		if r.randf() < 0.3:
			tgt_kw = [_pick(r, ["MONSTER", "VEHICLE", "BEASTS"])]
		var aflags := {}
		for f in ["remained_stationary", "set_up_this_turn", "arrived_from_reserves", "deep_struck", "effect_ignores_cover"]:
			if r.randf() < 0.25:
				aflags[f] = r.randf() < 0.8
		if r.randf() < 0.3:
			aflags["moved_max_inches"] = _pick(r, [0.0, 2.5, 3.0, 3.5, 6.0])
		if r.randf() < 0.1:
			aflags["ork11e_ug"] = {"result": _pick(r, [5, 4])}
		var tflags := {}
		if r.randf() < 0.2:
			tflags["stratagem_cover"] = true
		var tgt_abilities: Array = []
		if r.randf() < 0.3:
			tgt_abilities.append(_pick(r, ["Stealth", {"name": "Stealth"}, "Deep Strike"]))
		# distance: engaged (touching), near (8"), far (20")
		var gap_in: float = _pick(r, [0.5, 8.0, 20.0])
		var ax := 200.0
		var tx := ax + 32.0 / 25.4 * 40.0 + gap_in * 40.0
		var amodels: Array = []
		for m in range(r.randi_range(1, 3)):
			var am := {"id": "a%d" % m, "position": {"x": ax, "y": 200.0 + m * 40.0}, "base_mm": 32, "base_type": "circular",
				"alive": r.randf() < 0.9, "wounds": 2, "current_wounds": 2}
			if r.randf() < 0.3:
				am["elevation_inches"] = _pick(r, [3.0, 2.0, 6.0])
			amodels.append(am)
		var tmodels: Array = []
		for m in range(r.randi_range(1, 3)):
			var tmod := {"id": "t%d" % m, "position": {"x": tx, "y": 200.0 + m * 40.0}, "base_mm": 32, "base_type": "circular",
				"alive": true, "wounds": 1, "current_wounds": 1}
			if r.randf() < 0.2:
				tmod["elevation_inches"] = _pick(r, [0.0, 3.0])
			tmodels.append(tmod)
		var w := _weapon("Test Gun", _pick(r, rules_pool))
		var attacker := {"id": "U_ATK", "owner": 1, "flags": aflags,
			"meta": {"name": "Shooters", "keywords": atk_kw, "stats": {"toughness": 4, "save": 4, "wounds": 2}, "weapons": [w]},
			"models": amodels}
		var target := {"id": "U_TGT", "owner": 2, "flags": tflags,
			"meta": {"name": "Targets", "keywords": tgt_kw, "stats": {"toughness": 4, "save": 5, "wounds": 1}, "abilities": tgt_abilities},
			"models": tmodels}
		var board := {"units": {"U_ATK": attacker, "U_TGT": target}, "meta": {"phase": 8, "active_player": 1, "battle_round": 2}}
		var profile: Dictionary = R.get_weapon_profile("Test Gun", board)
		var opts := {}
		var opt_kind := r.randi_range(0, 4)
		if opt_kind == 1:
			opts = {"attacker_models": amodels}
		elif opt_kind == 2:
			opts = {"attacker_models": amodels, "per_attack_cover": true}
		elif opt_kind == 3:
			opts = {"ignores_cover": true, "attacker_models": amodels}
		var st: ModifierStack = ModifierStack.collect_hit_context_11e(attacker, target, profile, board, opts)
		var tmgr = root.get_node_or_null("TerrainManager")
		var cover_attacker: Dictionary = {}
		for fm in opts.get("attacker_models", []):
			if fm is Dictionary and fm.get("alive", true):
				cover_attacker = fm
				break
		var plunge: Array = []
		for m in opts.get("attacker_models", []):
			plunge.append(tmgr.plunging_fire_applies(m, attacker, target))
		cases.append({"attacker": attacker, "target": target, "board_meta": board.meta, "profile": profile, "opts": opts,
			"deps": {"from_weapon": AbilityRegistry.from_weapon(profile), "unit_has_stealth": UnitAbilities.unit_has(target, "stealth"),
				"engaged_with_target": R.check_units_in_engagement_range(attacker, target, board),
				"attacker_engaged": R.is_unit_engaged("U_ATK", board), "target_engaged": R.is_unit_engaged("U_TGT", board),
				"attacker_unengaged": R.is_unit_unengaged("U_ATK", board),
				"terrain_cover": tmgr.unit_has_cover_11e(target, cover_attacker), "plunging": plunge},
			"ignores_cover": ModifierStack.attack_ignores_cover(attacker, profile, opts),
			"heavy_applies": ModifierStack.heavy_applies_11e(attacker, board),
			"entries": st.entries, "describe": st.describe(), "net_bs": st.net("bs"), "net_hit": st.net("hit_roll")})
	return {"cases": cases}

# ── thresholds ───────────────────────────────────────────────────────────────

func _model(id: String, x: float, y: float, alive := true, extra := {}) -> Dictionary:
	var m := {"id": id, "position": {"x": x, "y": y}, "base_mm": 32, "base_type": "circular", "alive": alive, "wounds": 3, "current_wounds": 3}
	for k in extra:
		m[k] = extra[k]
	return m

func _toughness() -> Dictionary:
	var cases: Array = []
	var r := _rng(707)
	for i in range(200):
		var units := {}
		var mk := func(uid: String) -> Dictionary:
			var models: Array = []
			for j in range(r.randi_range(0, 4)):
				var m := {"id": "m%d" % j, "alive": r.randf() < 0.8}
				var kind := r.randi_range(0, 3)
				if kind == 1:
					m["meta"] = {"stats": {"toughness": r.randi_range(2, 12)}}
				elif kind == 2:
					m["toughness"] = r.randi_range(2, 12)
				elif kind == 3:
					m["meta"] = {"stats": {"toughness": float(r.randi_range(2, 12))}}
				models.append(m)
			var u := {"id": uid, "models": models}
			if r.randf() < 0.8:
				u["meta"] = {"stats": {"toughness": r.randi_range(2, 10)}}
			return u
		units["U_BG"] = mk.call("U_BG")
		units["U_CH"] = mk.call("U_CH")
		var ch: Dictionary = units["U_CH"]
		var att_kind := r.randi_range(0, 3)
		if att_kind == 1:
			ch["attached_to"] = "U_BG"
		elif att_kind == 2:
			ch["attached_to"] = "U_MISSING"
		elif att_kind == 3:
			ch["attached_to"] = ""
		var board := {"units": units}
		cases.append({"board": board, "highest_bg": R._unit_highest_toughness(units["U_BG"]), "highest_ch": R._unit_highest_toughness(ch),
			"attached_ch": R._get_attached_unit_toughness(ch, board), "attached_bg": R._get_attached_unit_toughness(units["U_BG"], board)})
	return {"cases": cases}

func _save_needed() -> Dictionary:
	var rows: Array = []
	for base in range(1, 8):
		for ap in range(-5, 5):
			for cover in [false, true]:
				for inv in [0, 2, 3, 4, 5, 6, 7]:
					rows.append([base, ap, cover, inv, R._calculate_save_needed(base, ap, cover, inv, {})])
	return {"rows": rows}

func _small_thresholds() -> Dictionary:
	var snap: Array = []
	for c in range(0, 9):
		snap.append([c, R._snap_critical_hit_threshold_11e(c)])
	var indirect: Array = []
	for is_ind in [false, true]:
		for vis in [false, true]:
			for st in [null, "", "normal", "indirect", "INDIRECT"]:
				var a := {"weapon_id": "x"}
				if st != null:
					a["shooting_type"] = st
				indirect.append([is_ind, vis, a, R._indirect_consequences_apply(is_ind, vis, a)])
	var stamp: Array = []
	for st in [null, "", "normal", "indirect"]:
		var action := {"type": "SHOOT", "payload": {}}
		if st != null:
			action.payload["shooting_type"] = st
		var assignments: Array = [{"weapon_id": "a"}, {"weapon_id": "b", "shooting_type": "normal"}, "not a dict", 3]
		var before := assignments.duplicate(true)
		var res: Array = R._stamp_shooting_type(assignments, action)
		stamp.append([action, before, res, assignments == before])
	stamp.append([{"type": "SHOOT"}, [{"weapon_id": "a"}], R._stamp_shooting_type([{"weapon_id": "a"}], {"type": "SHOOT"}), true])
	# indirect fail band (LoS answers recorded per friendly unit)
	var band: Array = []
	var r := _rng(808)
	for i in range(80):
		var units := {}
		var actor := {"id": "U_A", "owner": 1, "flags": {}, "models": [_model("a0", 100, 100)]}
		if r.randf() < 0.6:
			actor.flags["remained_stationary"] = r.randf() < 0.8
		units["U_A"] = actor
		for k in range(r.randi_range(0, 3)):
			var uid := "U_F%d" % k
			units[uid] = {"id": uid, "owner": _pick(r, [1, 2]), "flags": {}, "models": [_model("f%d" % k, 100 + k * 50, 300)]}
		units["U_T"] = {"id": "U_T", "owner": 2, "flags": {}, "models": [_model("t0", 900, 100)]}
		var board := {"units": units}
		var los := {}
		for uid in units:
			los[uid] = R._has_los_to_target_unit(uid, "U_T", board)
		band.append({"board": board, "deps": {"los": los}, "band": R._indirect_hit_fail_band_11e("U_A", "U_T", board)})
	# stealth + damaged profile
	var stealth: Array = []
	for abil in [[], ["Stealth"], [{"name": "stealth"}], ["Deep Strike"]]:
		for flg in [{}, {"effect_stealth": true}, {"effect_stealth": false}]:
			var u := {"id": "U_S", "flags": flg, "meta": {"abilities": abil, "keywords": ["INFANTRY"]}, "models": []}
			stealth.append({"unit": u, "deps": {"unit_has_stealth": UnitAbilities.unit_has(u, "stealth")}, "result": R.has_stealth_ability(u)})
	var damaged: Array = []
	var names := ["Damaged: 1-5 Wounds Remaining", "Damaged: 1-4 wounds remaining", "Damaged: 1 - 10 Wounds Remaining", "Damaged:", "Damaged: 5",
		"Damaged: 1-0 Wounds", "Not Damaged: 1-5", "Deadly Demise D3"]
	for nm in names:
		for form in [0, 1]:
			for cw in [0, 1, 4, 5, 6, 11]:
				for alive in [true, false]:
					var ab = nm if form == 0 else {"name": nm}
					var u := {"meta": {"abilities": ["Deep Strike", ab, "Damaged: 1-9 Wounds Remaining"]},
						"models": [{"alive": alive, "current_wounds": cw}, {"alive": true, "current_wounds": 12}]}
					damaged.append([u, R.is_damaged_profile_active(u)])
	damaged.append([{"meta": {}, "models": []}, R.is_damaged_profile_active({"meta": {}, "models": []})])
	return {"snap": snap, "indirect_consequences": indirect, "stamp_shooting_type": stamp, "indirect_fail_band": band,
		"stealth": stealth, "damaged": damaged}

func _crit_wound() -> Dictionary:
	var cases: Array = []
	var r := _rng(909)
	var rules_pool := ["", "anti-infantry 4+", "anti-vehicle 2+, anti-monster 3+", "Anti-Psyker 2+", "anti-non-monster/vehicle 2+",
		"anti-infantry 5+, anti-infantry 3+", "anti-character 4+, devastating wounds", "anti-fly 2+"]
	var kw_pool := ["INFANTRY", "VEHICLE", "MONSTER", "PSYKER", "CHARACTER", "FLY", "Infantry"]
	var gs = root.get_node_or_null("GameState")
	var cam = root.get_node_or_null("CharacterAttachmentManager")
	var saved_units = gs.state.get("units", {})
	for i in range(220):
		var w := _weapon("Anti Gun", _pick(r, rules_pool), "Ranged",
			{"keywords": [] if r.randf() < 0.7 else [_pick(r, ["ANTI-VEHICLE 4+", "Anti-Infantry 2+", "anti-non-infantry 3+"])]})
		var tkw: Array = []
		for k in range(r.randi_range(0, 2)):
			tkw.append(_pick(r, kw_pool))
		var target := {"id": "U_T", "owner": 2, "flags": {}, "meta": {"keywords": tkw}, "models": [_model("t0", 400, 100)]}
		var units := {"U_A": {"id": "U_A", "owner": 1, "flags": {}, "meta": {"weapons": [w]}, "models": [_model("a0", 100, 100)]}, "U_T": target}
		var att := r.randi_range(0, 2)
		if att > 0:
			var ckw: Array = [_pick(r, kw_pool), "CHARACTER"]
			units["U_C"] = {"id": "U_C", "owner": 2, "flags": {}, "meta": {"keywords": ckw}, "models": [_model("c0", 400, 140)], "attached_to": "U_T"}
			target["attachment_data"] = {"attached_characters": ["U_C"]}
			if att == 2:
				# query from the character's side
				target = units["U_C"]
		var board := {"units": units}
		gs.state["units"] = units  # CharacterAttachmentManager reads GameState
		var anti: Array = R.get_anti_keyword_data("Anti Gun", board)
		var has_kw := {}
		for a in anti:
			if a.has("negated"):
				for nk in a.negated:
					has_kw[str(nk)] = R.unit_has_keyword(target, str(nk))
			else:
				has_kw[str(a.keyword)] = R.unit_has_keyword(target, a.keyword)
		var union = null
		if cam != null:
			union = cam.attached_unit_keywords(str(target.get("id", "")))
		cases.append({"board": board, "weapon_id": "Anti Gun", "target_id": str(target.id),
			"deps": {"anti": anti, "has_kw": has_kw, "attached_keywords": union},
			"result": R.get_critical_wound_threshold("Anti Gun", target, board)})
	gs.state["units"] = saved_units
	return {"cases": cases}

func _crit_hit() -> Dictionary:
	var cases: Array = []
	var r := _rng(1010)
	var rules_pool := ["", "conversion 4+", "Conversion 5+", "conversion 3", "conversion+", "heavy, conversion 4+", "conversions 4+"]
	for i in range(240):
		var w := _weapon("Conv Gun", _pick(r, rules_pool), "Ranged",
			{"keywords": [] if r.randf() < 0.7 else [_pick(r, ["CONVERSION 3+", "Conversion 2+", "BLAST"])]})
		var gap_in: float = _pick(r, [1.0, 8.5, 9.0, 11.9, 12.0, 12.1, 20.0])
		var ax := 100.0
		var tx := ax + 32.0 / 25.4 * 40.0 + gap_in * 40.0
		var amodels: Array = [_model("m0", ax, 100, r.randf() < 0.8), _model("m1", ax - 60, 100)]
		var aflags := {}
		if r.randf() < 0.4:
			aflags["effect_blitza_fire"] = r.randf() < 0.8
		var actor := {"id": "U_A", "owner": 1, "flags": aflags, "meta": {"weapons": [w]}, "models": amodels}
		var target := {"id": "U_T", "owner": 2, "flags": {}, "meta": {}, "models": [_model("t0", tx, 100, r.randf() < 0.9), _model("t1", tx + 50, 140)]}
		var units := {"U_A": actor, "U_T": target}
		var model_ids: Array = _pick(r, [["m0"], ["m1"], ["m0", "m1"], ["U_C:c0"], ["nope"], []])
		if "U_C:c0" in model_ids:
			units["U_C"] = {"id": "U_C", "owner": 1, "flags": {}, "meta": {}, "models": [_model("c0", ax, 160)]}
		var board := {"units": units}
		var bearers := {}
		for mid in model_ids:
			bearers[mid] = R.resolve_bearer_model(actor, mid, board)
		cases.append({"board": board, "weapon_id": "Conv Gun", "model_ids": model_ids,
			"deps": {"profile": R.get_weapon_profile("Conv Gun", board), "bearers": bearers,
				"within9": R.is_target_within_range_inches(actor, target, 9.0)},
			"conversion": R.get_conversion_threshold("Conv Gun", board), "has_conversion": R.has_conversion("Conv Gun", board),
			"min_distance": R._get_min_distance_to_target(actor, target, model_ids, board),
			"result": R.get_critical_hit_threshold("Conv Gun", actor, target, model_ids, board)})
	var parse: Array = []
	for s in ["conversion 4+", "conversion  12+", "conversion4+", "xconversion 3", "conversion 4+, conversion 2+", "", "conversion x+"]:
		parse.append([s, R._parse_conversion_from_string(s)])
	return {"cases": cases, "parse": parse}

func _weapon_keywords() -> Dictionary:
	var cases: Array = []
	var r := _rng(1111)
	var rules_pool := ["", "blast", "Blast, heavy", "torrent", "TORRENT", "ignores cover", "Ignores Cover, blast", "cleave 2", "Cleave 3, lance",
		"cleaver 2", "blasting", "torrential"]
	var kw_pool := ["BLAST", "Torrent", "IGNORES COVER", "CLEAVE 1", "cleave 4", "Blast", "HEAVY"]
	for i in range(200):
		var weapons: Array = []
		for k in range(r.randi_range(1, 3)):
			var extra := {}
			if r.randf() < 0.4:
				extra["keywords"] = [_pick(r, kw_pool)]
			weapons.append(_weapon("W%d" % k, _pick(r, rules_pool), _pick(r, ["Ranged", "Melee"]), extra))
		var amodels: Array = []
		for k in range(r.randi_range(1, 2)):
			amodels.append(_model("a%d" % k, 100, 100 + k * 40))
		var tmodels: Array = []
		for k in range(r.randi_range(0, 13)):
			tmodels.append(_model("t%d" % k, 600, 100 + k * 30, r.randf() < 0.85))
		var actor := {"id": "U_A", "owner": 1, "flags": {}, "meta": {"weapons": weapons}, "models": amodels}
		var target := {"id": "U_T", "owner": 2, "flags": {}, "meta": {}, "models": tmodels}
		var board := {"units": {"U_A": actor, "U_T": target}}
		var per_weapon := {}
		var profiles := {}
		for w in weapons + [{"name": "Missing"}]:
			var wid := str(w.name)
			profiles[wid] = R.get_weapon_profile(wid, board)
			var base_attacks := r.randi_range(1, 4)
			per_weapon[wid] = {"blast": R.is_blast_weapon(wid, board), "blast_bonus": R.calculate_blast_bonus(wid, target, board),
				"base_attacks": base_attacks, "blast_min": R.calculate_blast_minimum(wid, base_attacks, target, board),
				"blast_display": R.get_blast_display(wid, target, board), "cleave": R.get_cleave_value(wid, board),
				"ignores_cover": R.has_ignores_cover(wid, board), "torrent": R.is_torrent_weapon(wid, board)}
		var unit_weapons: Dictionary = R.get_unit_weapons("U_A", board)
		for mid in unit_weapons:
			for uwid in unit_weapons[mid]:
				if not profiles.has(uwid):
					profiles[uwid] = R.get_weapon_profile(uwid, board)
		cases.append({"board": board, "deps": {"profiles": profiles, "unit_weapons": {"U_A": unit_weapons}},
			"count_alive": R.count_alive_models(target), "per_weapon": per_weapon,
			"unit_has_torrent": R.unit_has_torrent_weapons("U_A", board), "unit_torrent": R.get_unit_torrent_weapons("U_A", board)})
	return {"cases": cases}

func _weapon_stats() -> Dictionary:
	var parse: Array = []
	var notations := ["1", "2", "D3", "D6", "D6+1", "D6+3", "2D6", "2D6+2", "D3+1", "d6", "0", "-2", "abc", "3x", "10", "D6+", ""]
	var r := _rng(1212)
	for i in range(160):
		var w := {"name": "W%d" % i}
		if r.randf() < 0.85:
			w["attacks"] = _pick(r, notations) if r.randf() < 0.8 else _pick(r, [2, 3.0])
		if r.randf() < 0.85:
			w["range"] = _pick(r, ["Melee", "24", "12\"", "0", "abc", "36"])
		if r.randf() < 0.5:
			w["weapon_skill"] = _pick(r, ["3", 3, null])
		if r.randf() < 0.5:
			w["ballistic_skill"] = _pick(r, ["4", 2])
		if r.randf() < 0.85:
			w["strength"] = _pick(r, ["4", "10", "0", "x", "-1", "User"])
		if r.randf() < 0.85:
			w["ap"] = _pick(r, ["0", "-1", "-3", "2", "abc", "+1", "-0"])
		if r.randf() < 0.85:
			w["damage"] = _pick(r, notations)
		if r.randf() < 0.5:
			w["special_rules"] = _pick(r, ["", "heavy", "blast, torrent"])
		if r.randf() < 0.5:
			w["type"] = _pick(r, ["Ranged", "Melee"])
		parse.append([w, R.parse_weapon_stats(w)])
	var unit := {"meta": {"weapons": [{"name": "Bolter", "attacks": "2"}, {"attacks": "D6"}]}}
	var gs = root.get_node_or_null("GameState")
	var saved_units = gs.state.get("units", {})
	gs.state["units"] = {"U_P": unit}
	var parsed_unit: Array = R.get_unit_parsed_weapons("U_P")
	gs.state["units"] = saved_units
	var rolls: Array = []
	var seed := 200000
	var var_notations := ["", "3", "-1", "D3", "d3", "D6", " d6 ", "2D6", "3D6", "10D6", "0D6", "XD6", "D6+1", "D6 + 2", "D3+3", "d3+x", "D6+",
		"2D6+1", "D3+1+1", "abc", "4abc", "D4", "+2", "D", "1D6"]
	for n in var_notations:
		for k in range(3):
			seed += 1
			var rng = R.RNGService.new(seed)
			rolls.append([n, seed, R.roll_variable_characteristic(n, rng), rng.randi()])
	var validate: Array = []
	for s in ["", "heavy", "Heavy, sustained hits 1", "anti-infantry 4+, weird rule", " , "]:
		validate.append([s, R.validate_weapon_special_rules(s)])
	return {"parse": parse, "unit_parsed": {"unit": unit, "result": parsed_unit}, "roll_variable": rolls, "validate": validate}

func _gather() -> Dictionary:
	var cases: Array = []
	var r := _rng(1313)
	var rules_pool := ["", "pistol", "assault", "lethal hits", "sustained hits 1", "pistol, lethal hits", "anti-infantry 4+", "rapid fire 1",
		"twin-linked, lethal hits", "extra attacks", "heavy"]
	for i in range(220):
		var weapons: Array = []
		for k in range(r.randi_range(1, 4)):
			var extra := {}
			if r.randf() < 0.3:
				extra["strength"] = _pick(r, ["4", "5"])
			if r.randf() < 0.3:
				extra["ap"] = _pick(r, ["-1", "0"])
			if r.randf() < 0.2:
				extra["damage"] = _pick(r, ["1", "D3"])
			if r.randf() < 0.2:
				extra["ballistic_skill"] = _pick(r, ["3", "4"])
			if r.randf() < 0.15:
				extra["abilities"] = [{"id": "lethal_hits"}, {"id": "anti", "keyword": "INFANTRY", "threshold": 4}]
			weapons.append(_weapon("Gun %d" % k, _pick(r, rules_pool), _pick(r, ["Ranged", "Ranged", "Melee"]), extra))
		var units := {"U_A": {"id": "U_A", "owner": 1, "flags": {}, "meta": {"weapons": weapons}, "models": [_model("a0", 100, 100)]},
			"U_T1": {"id": "U_T1", "owner": 2, "flags": {}, "meta": {}, "models": [_model("t0", 600, 100)]},
			"U_T2": {"id": "U_T2", "owner": 2, "flags": {}, "meta": {}, "models": [_model("t1", 600, 400)]}}
		var board := {"units": units}
		var assignments: Array = []
		for k in range(r.randi_range(1, 6)):
			var w: Dictionary = _pick(r, weapons)
			var wid: String = str(w.name) if r.randf() < 0.5 else R._generate_weapon_id(str(w.name), str(w.type))
			if r.randf() < 0.07:
				wid = "Unknown Gun"
			var a := {"weapon_id": wid, "target_unit_id": _pick(r, ["U_T1", "U_T2"]), "model_ids": ["a0"]}
			if r.randf() < 0.1:
				a["overwatch"] = true
			if r.randf() < 0.1:
				a["attacks_override"] = _pick(r, [null, 3])
			assignments.append(a)
		var profiles := {}
		var from_weapon := {}
		for a in assignments:
			var p: Dictionary = R.get_weapon_profile(a.weapon_id, board)
			profiles[a.weapon_id] = p
			from_weapon[a.weapon_id] = AbilityRegistry.from_weapon(p)
		var keys := {}
		for a in assignments:
			var p2: Dictionary = profiles[a.weapon_id]
			if not p2.is_empty():
				keys[a.weapon_id + "|" + a.target_unit_id] = AttackSequence.attack_identity_key(p2, a.target_unit_id)
		cases.append({"assignments": assignments, "deps": {"profiles": profiles, "from_weapon": from_weapon},
			"keys": keys, "groups": AttackSequence.gather_identical_attacks(assignments, board)})
	return {"cases": cases, "non_resolution": AttackSequence.NON_RESOLUTION_ABILITIES}
