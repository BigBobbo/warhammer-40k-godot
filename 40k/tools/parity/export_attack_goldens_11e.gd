extends SceneTree

# Parity oracle O6 (11e): dice-exact attack resolution goldens for the web
# engine port (.llm/web-migration-plan.md §3 + §10 decision 1,
# .llm/parity-oracles.md D1). Replaces the 10e-only
# tests/fixtures/attack_goldens.json as the gate.
#
# Drives Godot's REAL 11e attack resolution at GameConstants.edition = 11:
#   ranged  RulesEngine.resolve_shoot          (04.03 gather → _resolve_assignment
#           → hit / wound → _apply_saves_via_allocation_11e: 05.03-05.04 groups,
#           24.10 devastating wounds, FNP, CasualtyPreference)
#   melee   RulesEngine.resolve_melee_attacks  (_resolve_melee_assignment → the
#           same 11e allocation path)
# plus the pure helpers test_iss041b_resolution_11e.gd checks
# (AttackSequence.gather_identical_attacks, Allocation.apply_save_rolls).
#
# Sections of the output:
#   matrix   the 21 configurations of attack_goldens.json (14 ranged + 7 melee,
#            same boards) × seeds 11/22/33 × two allocation contexts
#            (ai_defender = AIPlayer controls both seats, as in AI-vs-AI
#            bundles; human_default = no AI, auto-allocate off → engine default
#            order)
#   abilities extra configurations covering every 11e weapon ability /
#            modifier the engine reads from the board (see ABILITY_CASES) ×
#            seeds 11/22/33, ai_defender context
#   iss041b  the 24 11e checks of tests/test_iss041b_resolution_11e.gd, each
#            with its inputs, outputs and pass/fail (the 25th check pins
#            edition 10 and is excluded: 11e only, §10.1)
#
# Every resolution case records:
#   input    {board, action} exactly as passed (deep copy taken before the call)
#   seed     the RNGService seed; seed mode "direct" = RNGService.new(seed) =
#            rng.seed = seed (web: new GodotRng(BigInt(seed)) = SeedSource.newRng(seed))
#   rng      every draw in order (see attack_golden_rng.gd), the final PCG
#            state, and log_complete (a fresh generator replaying `calls`
#            ends in the same state → no unlogged draw happened)
#   output   {success, dice, diffs, log_text} as RulesEngine returned them
#   board_delta  leaf values of the passed board that the call changed in
#            place ([path, before, after]); resolve_* mutates its board
#   summary  hits, wounds, saves, damage, models slain, wound allocation
#            (derived from output, for readability; output is the oracle)
#
# Global context the resolution reads besides the board (pinned, recorded
# under `context`): GameConstants.edition, TerrainManager.terrain_features
# (cleared: the default layout would otherwise put 44 real terrain pieces
# under the test boards; one case installs its own area and records it),
# AIPlayer.enabled/ai_players and SettingsService.auto_allocate_wounds
# (CasualtyPreference.engine_auto_preference), RulesEngine LoS memo (cleared
# before every case), RNGService.test_mode_seed (must stay -1: direct seeds).
#
# Usage (from repo root; the godot shim provides xvfb):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_attack_goldens_11e.gd -- \
#       --out=/abs/path/godot-attack-goldens-11e.json [--require-clean]
#
# Pure tooling: no game code is changed, nothing is written into res://.

const FORMAT := "w40k-attack-goldens-11e"
const FORMAT_VERSION := 1
const SEEDS := [11, 22, 33]

# Same 21 configurations as tests/test_iss012_attack_goldens.gd.
const RANGED_CONFIGS := [
	"",
	"sustained hits 1",
	"sustained hits d3",
	"lethal hits",
	"devastating wounds",
	"anti-infantry 4+",
	"anti-infantry 4+, devastating wounds",
	"rapid fire 1",
	"blast",
	"torrent",
	"melta 2",
	"twin-linked",
	"heavy",
	"sustained hits 1, lethal hits, twin-linked",
]
const MELEE_CONFIGS := [
	"",
	"sustained hits 1",
	"lethal hits",
	"devastating wounds",
	"twin-linked",
	"lance",
	"precision",
]

const FAR_X := 600.0  # 15" from the shooters: beyond half range of a 24" gun

const VEHICLE_TARGET := {
	"target_meta": {"keywords": ["VEHICLE"], "stats": {"toughness": 9, "save": 3, "wounds": 10}},
	"target_model_stats": {"toughness": 9, "save": 3},
	"target_count": 1,
	"target_models_all": {"wounds": 10, "current_wounds": 10, "base_mm": 100},
}

const CHARACTER_TARGET := {
	"target_models": {"0": {"is_character": true, "wounds": 3, "current_wounds": 3}},
	# mixed models: CasualtyPreference (ai_defender) and the engine default
	# order (human_default) can differ, so both contexts are recorded
	"contexts": ["ai_defender", "human_default"],
}

# Extra configurations ("abilities" section). They run on a richer base than
# the matrix so edge rolls actually occur: ranged A4 per model with no
# attacks_override (12 dice), melee A5 per model (10 dice). Keys (all optional):
#   kind ranged|melee, rules (special_rules), weapon {merge}, attacker_flags,
#   target_flags, attacker_meta, target_meta (deep merge), target_model_stats
#   (merged into every target model's per-model stats), target_count,
#   target_x, target_models {"<index>": {merge}}, target_models_all {merge},
#   attacker_models_all {merge}, assignment {merge; null deletes}, merge
#   {a spec fragment}, terrain "area_on_targets", multi (multi-weapon
#   assignments), contexts (default ["ai_defender"]), baseline (case id whose
#   dice + diffs this one is compared with, same seed, ai_defender),
#   expect_effect (default true), note.
# Ids are "<kind>.<name>" and do not clash with the matrix ids.
const W6 := {"target_models_all": {"wounds": 6, "current_wounds": 6}, "target_meta": {"stats": {"wounds": 6}}}

var ABILITY_CASES := [
	# --- reference boards (no baseline)
	{"id": "ranged.base", "kind": "ranged"},
	{"id": "ranged.base_far", "kind": "ranged", "target_x": FAR_X, "note": "targets 15\" away (outside half range of the 24\" gun)"},
	{"id": "ranged.base_vs_vehicle", "kind": "ranged", "merge": VEHICLE_TARGET},
	{"id": "ranged.base_vs_11", "kind": "ranged", "target_count": 11},
	{"id": "ranged.base_ap3", "kind": "ranged", "weapon": {"ap": "-3"}},
	{"id": "ranged.base_w6", "kind": "ranged", "merge": W6, "note": "W6 targets so damage changes are visible"},
	{"id": "ranged.base_d1", "kind": "ranged", "weapon": {"damage": "1"}},
	{"id": "ranged.base_character", "kind": "ranged", "merge": CHARACTER_TARGET},
	{"id": "ranged.base_devastating", "kind": "ranged", "rules": "devastating wounds"},
	{"id": "ranged.base_lethal", "kind": "ranged", "rules": "lethal hits"},
	{"id": "ranged.base_torrent", "kind": "ranged", "rules": "torrent"},
	# --- Anti-X (critical wounds on X+ vs the keyword)
	{"id": "ranged.anti_vehicle_4_vs_vehicle", "kind": "ranged", "rules": "anti-vehicle 4+", "merge": VEHICLE_TARGET, "baseline": "ranged.base_vs_vehicle"},
	{"id": "ranged.anti_vehicle_4_vs_infantry", "kind": "ranged", "rules": "anti-vehicle 4+", "baseline": "ranged.base", "expect_effect": false, "note": "keyword does not match"},
	{"id": "ranged.anti_infantry_2_devastating", "kind": "ranged", "rules": "anti-infantry 2+, devastating wounds", "baseline": "ranged.base_devastating"},
	# --- Blast / Rapid Fire / Melta
	{"id": "ranged.blast_vs_11", "kind": "ranged", "rules": "blast", "target_count": 11, "baseline": "ranged.base_vs_11"},
	{"id": "ranged.blast_vs_4", "kind": "ranged", "rules": "blast", "target_count": 4, "baseline": "ranged.base", "expect_effect": false, "note": "fewer than 5 models: no bonus attacks"},
	{"id": "ranged.rapid_fire_2_near", "kind": "ranged", "rules": "rapid fire 2", "baseline": "ranged.base"},
	{"id": "ranged.rapid_fire_2_far", "kind": "ranged", "rules": "rapid fire 2", "target_x": FAR_X, "baseline": "ranged.base_far", "expect_effect": false, "note": "outside half range: no bonus attacks"},
	{"id": "ranged.melta_2_near_w6", "kind": "ranged", "rules": "melta 2", "merge": W6, "baseline": "ranged.base_w6"},
	{"id": "ranged.melta_2_far", "kind": "ranged", "rules": "melta 2", "target_x": FAR_X, "baseline": "ranged.base_far", "expect_effect": false, "note": "outside half range: no melta damage"},
	# --- Heavy (24.16)
	{"id": "ranged.heavy_remained_stationary", "kind": "ranged", "rules": "heavy", "attacker_flags": {"remained_stationary": true}, "baseline": "ranged.base"},
	{"id": "ranged.heavy_moved_2", "kind": "ranged", "rules": "heavy", "attacker_flags": {"moved_max_inches": 2.0}, "baseline": "ranged.base"},
	{"id": "ranged.heavy_moved_5", "kind": "ranged", "rules": "heavy", "attacker_flags": {"moved_max_inches": 5.0}, "baseline": "ranged.base", "expect_effect": false, "note": "moved more than 3\": no bonus"},
	{"id": "ranged.heavy_no_movement_record", "kind": "ranged", "rules": "heavy", "baseline": "ranged.base", "expect_effect": false, "note": "no remained_stationary / moved_max_inches flag: no bonus"},
	# --- Cover (13.08 worsens BS) / Ignores Cover / Stealth / plunging fire (22.05)
	{"id": "ranged.cover_stratagem", "kind": "ranged", "target_flags": {"stratagem_cover": true}, "baseline": "ranged.base"},
	{"id": "ranged.cover_ignored", "kind": "ranged", "rules": "ignores cover", "target_flags": {"stratagem_cover": true}, "baseline": "ranged.cover_stratagem"},
	{"id": "ranged.cover_ignored_by_effect", "kind": "ranged", "attacker_flags": {"effect_ignores_cover": true}, "target_flags": {"stratagem_cover": true}, "baseline": "ranged.cover_stratagem"},
	{"id": "ranged.cover_terrain_area", "kind": "ranged", "terrain": "area_on_targets", "baseline": "ranged.base", "note": "INFANTRY wholly within a terrain area (the TerrainManager feature is recorded in context_overrides)"},
	{"id": "ranged.cover_terrain_area_torrent", "kind": "ranged", "rules": "torrent", "terrain": "area_on_targets", "baseline": "ranged.base_torrent", "expect_effect": false, "note": "torrent auto-hits: BS worsening irrelevant"},
	{"id": "ranged.stealth", "kind": "ranged", "target_meta": {"abilities": [{"name": "Stealth"}]}, "baseline": "ranged.base"},
	{"id": "ranged.plunging_fire", "kind": "ranged", "attacker_models_all": {"elevation_inches": 3.0}, "baseline": "ranged.base"},
	# --- re-rolls (twin-linked is in the matrix)
	{"id": "ranged.reroll_hits_ones", "kind": "ranged", "attacker_flags": {"effect_reroll_hits": "ones"}, "baseline": "ranged.base"},
	{"id": "ranged.reroll_hits_failed", "kind": "ranged", "attacker_flags": {"effect_reroll_hits": "failed"}, "baseline": "ranged.base"},
	{"id": "ranged.reroll_hits_all", "kind": "ranged", "attacker_flags": {"effect_reroll_hits": "all"}, "baseline": "ranged.base"},
	{"id": "ranged.reroll_wounds_ones", "kind": "ranged", "attacker_flags": {"effect_reroll_wounds": "ones"}, "baseline": "ranged.base"},
	{"id": "ranged.reroll_wounds_failed", "kind": "ranged", "attacker_flags": {"effect_reroll_wounds": "failed"}, "baseline": "ranged.base"},
	{"id": "ranged.reroll_saves_failed", "kind": "ranged", "target_flags": {"effect_reroll_saves": "failed"}, "baseline": "ranged.base", "expect_effect": false, "note": "Godot: effect_reroll_saves is not read by the attack resolution (copied as-is)"},
	# --- Feel No Pain
	{"id": "ranged.fnp_5_w6", "kind": "ranged", "target_flags": {"effect_fnp": 5}, "merge": W6, "baseline": "ranged.base_w6"},
	{"id": "ranged.fnp_5_devastating", "kind": "ranged", "rules": "devastating wounds", "target_flags": {"effect_fnp": 5}, "baseline": "ranged.base_devastating"},
	{"id": "ranged.psychic", "kind": "ranged", "rules": "psychic", "baseline": "ranged.base", "expect_effect": false},
	{"id": "ranged.fnp_psychic_vs_psychic", "kind": "ranged", "rules": "psychic", "target_flags": {"effect_fnp_psychic_mortal": 4}, "baseline": "ranged.psychic"},
	{"id": "ranged.fnp_psychic_vs_normal", "kind": "ranged", "target_flags": {"effect_fnp_psychic_mortal": 4}, "baseline": "ranged.base", "expect_effect": false, "note": "psychic/mortal-only FNP vs a normal attack"},
	# --- invulnerable saves
	{"id": "ranged.invuln_4_vs_ap3", "kind": "ranged", "weapon": {"ap": "-3"}, "target_meta": {"stats": {"invuln": 4}}, "baseline": "ranged.base_ap3"},
	{"id": "ranged.model_invuln_4_vs_ap3", "kind": "ranged", "weapon": {"ap": "-3"}, "target_models_all": {"invuln": 4}, "baseline": "ranged.base_ap3"},
	{"id": "ranged.effect_invuln_5_vs_ap3", "kind": "ranged", "weapon": {"ap": "-3"}, "target_flags": {"effect_invuln": 5}, "baseline": "ranged.base_ap3"},
	# --- damage modifiers (on W6 targets)
	{"id": "ranged.minus_damage_1_w6", "kind": "ranged", "target_flags": {"effect_minus_damage": 1}, "merge": W6, "baseline": "ranged.base_w6"},
	{"id": "ranged.minus_damage_1_on_d1", "kind": "ranged", "weapon": {"damage": "1"}, "target_flags": {"effect_minus_damage": 1}, "baseline": "ranged.base_d1", "expect_effect": false, "note": "damage cannot go below 1"},
	{"id": "ranged.half_damage_w6", "kind": "ranged", "target_meta": {"stats": {"half_damage": true}}, "merge": W6, "baseline": "ranged.base_w6"},
	{"id": "ranged.plus_damage_1_w6", "kind": "ranged", "attacker_flags": {"effect_plus_damage": 1}, "merge": W6, "baseline": "ranged.base_w6", "expect_effect": false, "note": "Godot: effect_plus_damage is read only on the 10e melee save path, not at edition 11 (copied as-is)"},
	{"id": "ranged.damage_d3_w6", "kind": "ranged", "weapon": {"damage": "D3"}, "merge": W6, "baseline": "ranged.base_w6"},
	{"id": "ranged.damage_d6_plus_1_w6", "kind": "ranged", "weapon": {"damage": "D6+1"}, "merge": W6, "baseline": "ranged.base_w6"},
	{"id": "ranged.attacks_d6", "kind": "ranged", "weapon": {"attacks": "D6"}, "baseline": "ranged.base"},
	{"id": "ranged.attacks_2d6", "kind": "ranged", "weapon": {"attacks": "2D6"}, "baseline": "ranged.base"},
	{"id": "ranged.attacks_d3_plus_1", "kind": "ranged", "weapon": {"attacks": "D3+1"}, "baseline": "ranged.base"},
	# --- hit / wound / AP / critical modifiers
	{"id": "ranged.plus_one_hit", "kind": "ranged", "attacker_flags": {"effect_plus_one_hit": true}, "baseline": "ranged.base"},
	{"id": "ranged.minus_one_hit", "kind": "ranged", "attacker_flags": {"effect_minus_one_hit": true}, "baseline": "ranged.base"},
	{"id": "ranged.plus_one_wound", "kind": "ranged", "attacker_flags": {"effect_plus_one_wound": true}, "baseline": "ranged.base"},
	{"id": "ranged.minus_one_wound_defense", "kind": "ranged", "target_flags": {"effect_minus_one_wound_defense": true}, "baseline": "ranged.base"},
	{"id": "ranged.improve_ap_1", "kind": "ranged", "attacker_flags": {"effect_improve_ap": 1}, "baseline": "ranged.base"},
	{"id": "ranged.conversion_4_lethal_far", "kind": "ranged", "rules": "conversion 4+, lethal hits", "target_x": FAR_X, "baseline": "ranged.lethal_far"},
	{"id": "ranged.lethal_far", "kind": "ranged", "rules": "lethal hits", "target_x": FAR_X},
	{"id": "ranged.effect_crit_hit_5_lethal", "kind": "ranged", "rules": "lethal hits", "attacker_flags": {"effect_crit_hit_on": 5}, "baseline": "ranged.base_lethal", "expect_effect": false, "note": "Godot: effect_crit_hit_on is read on the melee path only (copied as-is)"},
	{"id": "ranged.sustained_2_lethal_devastating", "kind": "ranged", "rules": "sustained hits 2, lethal hits, devastating wounds", "baseline": "ranged.base"},
	# --- strength vs toughness bands
	{"id": "ranged.s10_vs_t4", "kind": "ranged", "weapon": {"strength": "10"}, "baseline": "ranged.base"},
	{"id": "ranged.s2_vs_t5", "kind": "ranged", "weapon": {"strength": "2"}, "target_meta": {"stats": {"toughness": 5}}, "target_model_stats": {"toughness": 5}, "baseline": "ranged.base"},
	{"id": "ranged.s4_vs_t4", "kind": "ranged", "weapon": {"strength": "4"}, "baseline": "ranged.base"},
	# --- Precision (24.28) / Hazardous / Indirect Fire / Pistol
	{"id": "ranged.precision_lethal_vs_character_model", "kind": "ranged", "rules": "precision, lethal hits", "merge": CHARACTER_TARGET, "baseline": "ranged.base_character"},
	{"id": "ranged.precision_vs_character_model", "kind": "ranged", "rules": "precision", "merge": CHARACTER_TARGET, "baseline": "ranged.base_character"},
	{"id": "ranged.hazardous", "kind": "ranged", "rules": "hazardous", "baseline": "ranged.base"},
	{"id": "ranged.indirect_fire_visible", "kind": "ranged", "rules": "indirect fire", "baseline": "ranged.base", "expect_effect": false, "note": "visible target, normal shooting type: no 10.07 consequences"},
	{"id": "ranged.indirect_fire_selected", "kind": "ranged", "rules": "indirect fire", "assignment": {"shooting_type": "indirect"}, "baseline": "ranged.base"},
	{"id": "ranged.pistol", "kind": "ranged", "rules": "pistol", "baseline": "ranged.base", "expect_effect": false},
	# --- multi-weapon batches (04.03)
	{"id": "ranged.two_weapons_different_ap", "kind": "ranged", "multi": "different_ap", "baseline": "ranged.base"},
	{"id": "ranged.same_weapon_split_gathered", "kind": "ranged", "multi": "same_weapon_split", "baseline": "ranged.base", "expect_effect": false, "note": "04.03: the split assignments gather into one batch, so dice equal the single assignment"},

	# --- melee reference boards
	{"id": "melee.base", "kind": "melee"},
	{"id": "melee.base_ap3", "kind": "melee", "weapon": {"ap": "-3"}},
	{"id": "melee.base_d2_w6", "kind": "melee", "weapon": {"damage": "2"}, "merge": W6},
	{"id": "melee.base_character", "kind": "melee", "merge": CHARACTER_TARGET},
	{"id": "melee.base_lance", "kind": "melee", "rules": "lance"},
	{"id": "melee.base_devastating", "kind": "melee", "rules": "devastating wounds"},
	{"id": "melee.base_sustained_1", "kind": "melee", "rules": "sustained hits 1"},
	# --- melee abilities / modifiers
	{"id": "melee.lance_not_charged", "kind": "melee", "rules": "lance", "attacker_flags": {"charged_this_turn": false}, "baseline": "melee.base_lance"},
	{"id": "melee.anti_infantry_4_devastating", "kind": "melee", "rules": "anti-infantry 4+, devastating wounds", "baseline": "melee.base_devastating"},
	{"id": "melee.sustained_d3", "kind": "melee", "rules": "sustained hits d3", "baseline": "melee.base"},
	{"id": "melee.twin_linked", "kind": "melee", "rules": "twin-linked", "baseline": "melee.base"},
	{"id": "melee.fnp_5_w6", "kind": "melee", "target_flags": {"effect_fnp": 5}, "weapon": {"damage": "2"}, "merge": W6, "baseline": "melee.base_d2_w6"},
	{"id": "melee.fnp_5_devastating", "kind": "melee", "rules": "devastating wounds", "target_flags": {"effect_fnp": 5}, "baseline": "melee.base_devastating"},
	{"id": "melee.invuln_4_vs_ap3", "kind": "melee", "weapon": {"ap": "-3"}, "target_meta": {"stats": {"invuln": 4}}, "baseline": "melee.base_ap3"},
	{"id": "melee.reroll_hits_failed", "kind": "melee", "attacker_flags": {"effect_reroll_hits": "failed"}, "baseline": "melee.base"},
	{"id": "melee.reroll_wounds_ones", "kind": "melee", "attacker_flags": {"effect_reroll_wounds": "ones"}, "baseline": "melee.base"},
	{"id": "melee.minus_damage_1_w6", "kind": "melee", "weapon": {"damage": "2"}, "target_flags": {"effect_minus_damage": 1}, "merge": W6, "baseline": "melee.base_d2_w6"},
	{"id": "melee.half_damage_w6", "kind": "melee", "weapon": {"damage": "2"}, "target_meta": {"stats": {"half_damage": true}}, "merge": W6, "baseline": "melee.base_d2_w6"},
	{"id": "melee.precision_vs_character_model", "kind": "melee", "rules": "precision", "merge": CHARACTER_TARGET, "baseline": "melee.base_character"},
	{"id": "melee.effect_crit_hit_5_sustained", "kind": "melee", "rules": "sustained hits 1", "attacker_flags": {"effect_crit_hit_on": 5}, "baseline": "melee.base_sustained_1"},
	{"id": "melee.plus_one_hit", "kind": "melee", "attacker_flags": {"effect_plus_one_hit": true}, "baseline": "melee.base"},
	{"id": "melee.plus_one_wound", "kind": "melee", "attacker_flags": {"effect_plus_one_wound": true}, "baseline": "melee.base"},
	{"id": "melee.plus_damage_1_w6", "kind": "melee", "weapon": {"damage": "2"}, "attacker_flags": {"effect_plus_damage": 1}, "merge": W6, "baseline": "melee.base_d2_w6", "expect_effect": false, "note": "Godot: effect_plus_damage is read only on the 10e melee save path, not at edition 11 (copied as-is)"},
	{"id": "melee.damage_d3_w6", "kind": "melee", "weapon": {"damage": "D3"}, "merge": W6, "baseline": "melee.base_d2_w6"},
	{"id": "melee.attacks_d6", "kind": "melee", "weapon": {"attacks": "D6"}, "baseline": "melee.base"},
	{"id": "melee.s10_vs_t4", "kind": "melee", "weapon": {"strength": "10"}, "baseline": "melee.base"},
]

## Defaults for the abilities section (merged UNDER each spec).
const ABILITY_DEFAULTS := {
	"ranged": {"weapon": {"attacks": "4"}, "assignment": {"attacks_override": null}},
	"melee": {"weapon": {"attacks": "5"}},
}

var _out_path := ""
var _require_clean := false
var _frames := 0
var _done := false
var _rules = null
var _LoggingRNG = null
var _counter_violations: Array = []

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--require-clean":
			_require_clean = true
	if _out_path == "":
		_out_path = "user://parity/godot-attack-goldens-11e.json"
	print("[AttackGoldens11e] out=%s" % _out_path)

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false  # let every autoload finish _ready
	_done = true
	quit(_run())
	return false

# -- run -------------------------------------------------------------------------

func _run() -> int:
	var commit := _git_commit()
	if _require_clean and commit.ends_with("-dirty"):
		push_error("[AttackGoldens11e] 40k/ has local changes (%s); refusing (--require-clean)" % commit)
		return 3
	_rules = root.get_node_or_null("RulesEngine")
	if _rules == null:
		push_error("[AttackGoldens11e] RulesEngine autoload missing")
		return 2
	_LoggingRNG = load("res://tools/parity/attack_golden_rng.gd")
	var harness_edition: int = GameConstants.edition
	GameConstants.edition = 11
	var tm = root.get_node_or_null("TerrainManager")
	var replaced_layout := ""
	var replaced_features := 0
	if tm != null:
		replaced_layout = str(tm.current_layout)
		replaced_features = tm.terrain_features.size()
		tm.terrain_features = []
	if _rules.RNGService.test_mode_seed != -1:
		push_error("[AttackGoldens11e] RNGService.test_mode_seed is set; direct seeds would be wrong")
		return 2
	var ss = root.get_node_or_null("SettingsService")
	if ss != null:
		ss.auto_allocate_wounds = false  # in memory only (no _save_settings)

	var matrix: Array = []
	for ctx in ["ai_defender", "human_default"]:
		for cfg in RANGED_CONFIGS:
			for seed in SEEDS:
				matrix.append(_run_case({"id": "ranged." + _cfg_id(cfg), "kind": "ranged", "rules": cfg}, seed, ctx))
		for cfg in MELEE_CONFIGS:
			for seed in SEEDS:
				matrix.append(_run_case({"id": "melee." + _cfg_id(cfg), "kind": "melee", "rules": cfg}, seed, ctx))

	var abilities: Array = []
	for spec in ABILITY_CASES:
		var full: Dictionary = _deep_merge(ABILITY_DEFAULTS[spec.kind], spec)
		for ctx in _deep_merge(full, full.get("merge", {})).get("contexts", ["ai_defender"]):
			for seed in SEEDS:
				abilities.append(_run_case(full, seed, ctx))

	# Effect check: a configuration whose dice + diffs equal its baseline's on
	# every seed did not change anything observable (reported, not fatal).
	var by_key := {}
	for c in matrix + abilities:
		by_key["%s|%d|%s" % [c.id, c.seed, c.context]] = c
	var effect_report: Array = []
	for spec in ABILITY_CASES:
		var base_id := str(spec.get("baseline", ""))
		if base_id == "":
			continue
		var same := 0
		var missing := false
		for seed in SEEDS:
			var a = by_key.get("%s|%d|ai_defender" % [spec.id, seed], null)
			var b = by_key.get("%s|%d|ai_defender" % [base_id, seed], null)
			if a == null or b == null:
				missing = true
				continue
			if _canon([a.rng.calls, a.output.diffs]) == _canon([b.rng.calls, b.output.diffs]):
				same += 1
		var observed := same < SEEDS.size()
		var expect := bool(spec.get("expect_effect", true))
		effect_report.append({"id": spec.id, "baseline": base_id, "baseline_missing": missing,
			"seeds_identical_to_baseline": same, "effect_observed": observed,
			"expect_effect": expect, "as_expected": missing or observed == expect})

	var iss041b := _run_iss041b()

	var all_cases: Array = matrix + abilities + iss041b.cases
	var incomplete: Array = []
	var failed_success: Array = []
	for c in all_cases:
		if c.has("rng") and not c.rng.log_complete:
			incomplete.append(c.key)
	for c in matrix + abilities:
		if not c.output.success:
			failed_success.append(c.key)

	var unexpected: Array = []
	for e in effect_report:
		if not e.as_expected:
			unexpected.append(e.id)

	var doc := {
		"format": FORMAT,
		"version": FORMAT_VERSION,
		"godot_version": Engine.get_version_info().get("string", ""),
		"git_commit": commit,
		"edition": 11,
		"generator": "40k/tools/parity/export_attack_goldens_11e.gd",
		"seed_scheme": {
			"mode": "direct",
			"godot": "RulesEngine.RNGService.new(seed): rng.seed = seed (RandomNumberGenerator / PCG32); no test-mode counter is involved",
			"web": "new GodotRng(BigInt(seed)), i.e. SeedSource.newRng(seed) with seed >= 0 (web/packages/engine/src/rng/seeds.ts)",
			"seeds": SEEDS,
			"draws": "rng.calls lists every draw in order: [\"roll_d6\", n, [v...]] = n x randi_range(1, 6); [\"randi_range\", a, b, v]; [\"randi\", v]; [\"randf\", v]; [\"randf_range\", a, b, v]",
			"final_state": "rng.final_state = GDScript rng.state after the case (int64 as a decimal string; the web GodotRng.state is the same bits as uint64)",
		},
		"context": {
			"edition": 11,
			"harness_edition_before": harness_edition,
			"terrain": "TerrainManager.terrain_features cleared (replaced the default layout %s, %d pieces) unless a case sets context_overrides.terrain_features" % [replaced_layout, replaced_features],
			"ai_defender": "AIPlayer.enabled = true, ai_players = {1: true, 2: true} (CasualtyPreference.engine_auto_preference → compute_preferred_targets)",
			"human_default": "AIPlayer.enabled = false, SettingsService.auto_allocate_wounds = false (engine_auto_preference → [] = engine default order)",
			"los_memo": "RulesEngine.clear_los_memo() before every case",
			"test_mode_seed": -1,
		},
		"configs": {"ranged": RANGED_CONFIGS, "melee": MELEE_CONFIGS,
			"abilities": ABILITY_CASES.map(func(s): return s.id)},
		"stats": {
			"matrix_cases": matrix.size(), "ability_cases": abilities.size(),
			"iss041b_checks": iss041b.checks.size(),
			"iss041b_checks_failed": iss041b.checks.filter(func(c): return not c.pass).size(),
			"rng_logs_incomplete": incomplete, "resolutions_unsuccessful": failed_success,
			"counter_violations": _counter_violations,
			"effect_unexpected": unexpected,
		},
		"effect_report": effect_report,
		"matrix": matrix,
		"abilities": abilities,
		"iss041b": iss041b,
	}

	var out := PackedStringArray()
	_json(doc, out)
	var text := "".join(out) + "\n"
	var abs_out := ProjectSettings.globalize_path(_out_path) if _out_path.begins_with("user://") or _out_path.begins_with("res://") else _out_path
	DirAccess.make_dir_recursive_absolute(abs_out.get_base_dir())
	var f := FileAccess.open(abs_out, FileAccess.WRITE)
	if f == null:
		push_error("[AttackGoldens11e] cannot write %s" % abs_out)
		return 2
	f.store_string(text)
	f.close()
	print("[AttackGoldens11e] wrote %s (%d bytes): matrix=%d abilities=%d iss041b_checks=%d (failed %d) incomplete_logs=%d unsuccessful=%d counter_violations=%d effect_unexpected=%s" % [
		abs_out, text.length(), matrix.size(), abilities.size(), iss041b.checks.size(),
		doc.stats.iss041b_checks_failed, incomplete.size(), failed_success.size(),
		_counter_violations.size(), str(unexpected)])
	if not incomplete.is_empty() or not _counter_violations.is_empty():
		push_error("[AttackGoldens11e] RNG capture incomplete: %s %s" % [str(incomplete), str(_counter_violations)])
		return 1
	return 0

func _cfg_id(cfg: String) -> String:
	if cfg == "":
		return "plain"
	return cfg.replace(", ", "+").replace(" ", "_")

# -- context ------------------------------------------------------------------

func _set_context(ctx: String) -> void:
	var ai = root.get_node_or_null("AIPlayer")
	if ai != null:
		if ctx == "ai_defender":
			ai.enabled = true
			ai.ai_players = {1: true, 2: true}
		else:
			ai.enabled = false
			ai.ai_players = {}
	_rules.clear_los_memo()

func _clear_context() -> void:
	var ai = root.get_node_or_null("AIPlayer")
	if ai != null:
		ai.enabled = false
		ai.ai_players = {}
	var tm = root.get_node_or_null("TerrainManager")
	if tm != null:
		tm.terrain_features = []
	_rules.clear_los_memo()

# -- one resolution case ------------------------------------------------------

func _run_case(spec: Dictionary, seed: int, ctx: String) -> Dictionary:
	var kind := str(spec.get("kind", "ranged"))
	var full_spec := spec.duplicate(true)
	if spec.has("merge"):
		full_spec = _deep_merge(full_spec, spec.merge)
		full_spec.erase("merge")
	var built := _build(full_spec)
	var board: Dictionary = built.board
	var action: Dictionary = built.action
	var overrides := {}
	_set_context(ctx)
	var tm = root.get_node_or_null("TerrainManager")
	if str(full_spec.get("terrain", "")) == "area_on_targets" and tm != null:
		tm._add_terrain_piece("golden_area", Vector2(200, 105), Vector2(120, 330), tm.HeightCategory.LOW, 0.0, "area", [])
		overrides["terrain_features"] = tm.terrain_features.duplicate(true)
	var board_in: Dictionary = board.duplicate(true)
	var action_in: Dictionary = action.duplicate(true)
	var counter_before: int = _rules.RNGService._test_seed_counter
	var rng = _LoggingRNG.new(seed)
	var res: Dictionary
	if kind == "melee":
		res = _rules.resolve_melee_attacks(action, board, rng)
	else:
		res = _rules.resolve_shoot(action, board, rng)
	var key := "%s|seed%d|%s" % [spec.id, seed, ctx]
	if _rules.RNGService._test_seed_counter != counter_before:
		_counter_violations.append(key)
	_clear_context()
	var rec := {
		"key": key,
		"id": spec.id,
		"kind": kind,
		"special_rules": str(full_spec.get("rules", "")),
		"seed": seed,
		"seed_mode": "direct",
		"context": ctx,
		"input": {"board": board_in, "action": action_in},
		"rng": _rng_record(rng, seed),
		"output": {
			"success": res.get("success", false),
			"dice": res.get("dice", []),
			"diffs": res.get("diffs", []),
			"log_text": str(res.get("log_text", "")),
		},
		"board_delta": _delta(board_in, board, ""),
		"summary": _summarize(res, board_in),
	}
	if full_spec.has("note"):
		rec["note"] = full_spec.note
	if full_spec.has("baseline"):
		rec["baseline"] = full_spec.baseline
	if not overrides.is_empty():
		rec["context_overrides"] = overrides
	return rec

func _rng_record(rng, seed: int) -> Dictionary:
	var fresh := RandomNumberGenerator.new()
	fresh.seed = seed
	for c in rng.calls:
		match str(c[0]):
			"roll_d6":
				for i in int(c[1]):
					fresh.randi_range(1, 6)
			"randi_range":
				fresh.randi_range(int(c[1]), int(c[2]))
			"randi":
				fresh.randi()
			"randf":
				fresh.randf()
			"randf_range":
				fresh.randf_range(float(c[1]), float(c[2]))
	var draws := 0
	for c in rng.calls:
		draws += int(c[1]) if str(c[0]) == "roll_d6" else 1
	return {
		"seed": seed,
		"calls": rng.calls,
		"draw_count": draws,
		"final_state": str(rng.rng.state),
		"log_complete": fresh.state == rng.rng.state,
	}

# -- boards (the 10e golden boards, then the spec's patches) -------------------

func _build(spec: Dictionary) -> Dictionary:
	var kind := str(spec.get("kind", "ranged"))
	var board: Dictionary
	var action: Dictionary
	var att_id := "U_SHOOTER" if kind == "ranged" else "U_FIGHTER"
	var tgt_id := "U_TARGET" if kind == "ranged" else "U_DEFENDER"
	if kind == "ranged":
		board = _ranged_board(str(spec.get("rules", "")), int(spec.get("target_count", 7)), float(spec.get("target_x", 200.0)))
		action = {
			"type": "SHOOT", "actor_unit_id": "U_SHOOTER",
			"payload": {"assignments": [{
				"weapon_id": "Golden Test Gun", "target_unit_id": "U_TARGET",
				"model_ids": ["ms0", "ms1", "ms2"], "attacks_override": 5
			}]}
		}
	else:
		board = _melee_board(str(spec.get("rules", "")), int(spec.get("target_count", 5)))
		action = {
			"type": "FIGHT", "actor_unit_id": "U_FIGHTER",
			"payload": {"assignments": [{
				"attacker": "U_FIGHTER",
				"weapon": "Golden Test Blade", "target": "U_DEFENDER",
				"models": ["0", "1"]
			}]}
		}
	var att: Dictionary = board.units[att_id]
	var tgt: Dictionary = board.units[tgt_id]
	if spec.has("weapon"):
		att.meta.weapons[0] = _deep_merge(att.meta.weapons[0], spec.weapon)
	if spec.has("attacker_flags"):
		att.flags = _deep_merge(att.flags, spec.attacker_flags)
	if spec.has("target_flags"):
		tgt.flags = _deep_merge(tgt.flags, spec.target_flags)
	if spec.has("attacker_meta"):
		att.meta = _deep_merge(att.meta, spec.attacker_meta)
	if spec.has("target_meta"):
		tgt.meta = _deep_merge(tgt.meta, spec.target_meta)
	for i in tgt.models.size():
		var m: Dictionary = tgt.models[i]
		if spec.has("target_model_stats"):
			m["stats"] = _deep_merge(m.get("stats", {}), spec.target_model_stats)
		if spec.has("target_models_all"):
			m = _deep_merge(m, spec.target_models_all)
		if spec.has("target_models") and spec.target_models.has(str(i)):
			m = _deep_merge(m, spec.target_models[str(i)])
		tgt.models[i] = m
	if spec.has("attacker_models_all"):
		for i in att.models.size():
			att.models[i] = _deep_merge(att.models[i], spec.attacker_models_all)
	if spec.has("assignment"):
		action.payload.assignments[0] = _deep_merge(action.payload.assignments[0], spec.assignment)
	match str(spec.get("multi", "")):
		"different_ap":
			var w2: Dictionary = att.meta.weapons[0].duplicate(true)
			w2["name"] = "Golden Test Gun AP3"
			w2["ap"] = "-3"
			att.meta.weapons.append(w2)
			action.payload.assignments = [
				{"weapon_id": "Golden Test Gun", "target_unit_id": "U_TARGET", "model_ids": ["ms0", "ms1"]},
				{"weapon_id": "Golden Test Gun AP3", "target_unit_id": "U_TARGET", "model_ids": ["ms2"]},
			]
		"same_weapon_split":
			action.payload.assignments = [
				{"weapon_id": "Golden Test Gun", "target_unit_id": "U_TARGET", "model_ids": ["ms0", "ms1"]},
				{"weapon_id": "Golden Test Gun", "target_unit_id": "U_TARGET", "model_ids": ["ms2"]},
			]
	return {"board": board, "action": action}

func _ranged_board(special_rules: String, target_count: int, target_x: float) -> Dictionary:
	var weapon = {
		"name": "Golden Test Gun", "type": "Ranged", "range": "24",
		"attacks": "2", "ballistic_skill": "3", "strength": "5",
		"ap": "-1", "damage": "2", "special_rules": special_rules
	}
	var shooters = []
	for i in range(3):
		shooters.append({
			"id": "ms%d" % i, "position": {"x": 0, "y": float(i * 35)},
			"base_mm": 32, "base_type": "circular",
			"alive": true, "wounds": 2, "current_wounds": 2
		})
	var targets = []
	for i in range(target_count):
		targets.append({
			"id": "mt%d" % i, "position": {"x": target_x, "y": float(i * 35)},
			"base_mm": 32, "base_type": "circular",
			"alive": true, "wounds": 2, "current_wounds": 2,
			"stats": {"toughness": 4, "save": 4}
		})
	return {
		"units": {
			"U_SHOOTER": {
				"id": "U_SHOOTER", "owner": 1, "flags": {},
				"meta": {"name": "Shooters", "keywords": ["INFANTRY"],
					"stats": {"toughness": 4, "save": 4, "wounds": 2},
					"weapons": [weapon]},
				"models": shooters
			},
			"U_TARGET": {
				"id": "U_TARGET", "owner": 2, "flags": {},
				"meta": {"name": "Targets", "keywords": ["INFANTRY"],
					"stats": {"toughness": 4, "save": 4, "wounds": 2}},
				"models": targets
			}
		},
		"meta": {"phase": 8, "active_player": 1, "battle_round": 2}
	}

func _melee_board(special_rules: String, target_count: int) -> Dictionary:
	var weapon = {
		"name": "Golden Test Blade", "type": "Melee", "range": "Melee",
		"attacks": "3", "weapon_skill": "3", "strength": "5",
		"ap": "-1", "damage": "1", "special_rules": special_rules
	}
	var fighters = []
	for i in range(2):
		fighters.append({
			"id": "mf%d" % i, "position": {"x": 0, "y": float(i * 35)},
			"base_mm": 32, "base_type": "circular",
			"alive": true, "wounds": 2, "current_wounds": 2
		})
	var defenders = []
	for i in range(target_count):
		defenders.append({
			"id": "md%d" % i, "position": {"x": 36, "y": float(i * 35)},
			"base_mm": 32, "base_type": "circular",
			"alive": true, "wounds": 2, "current_wounds": 2,
			"stats": {"toughness": 4, "save": 4}
		})
	return {
		"units": {
			"U_FIGHTER": {
				"id": "U_FIGHTER", "owner": 1,
				"flags": {"charged_this_turn": true},
				"meta": {"name": "Fighters", "keywords": ["INFANTRY"],
					"stats": {"toughness": 4, "save": 4, "wounds": 2},
					"weapons": [weapon]},
				"models": fighters
			},
			"U_DEFENDER": {
				"id": "U_DEFENDER", "owner": 2, "flags": {},
				"meta": {"name": "Defenders", "keywords": ["INFANTRY", "CHARACTER"],
					"stats": {"toughness": 4, "save": 4, "wounds": 2}},
				"models": defenders
			}
		},
		"meta": {"phase": 10, "active_player": 1, "battle_round": 2}
	}

# -- summary (derived; `output` is the oracle) ----------------------------------

func _summarize(res: Dictionary, board_in: Dictionary) -> Dictionary:
	var per_context: Array = []
	var hits := 0
	var wounds := 0
	var saves_rolled := 0
	var saves_failed := 0
	var damage := 0
	var allocation: Array = []
	for d in res.get("dice", []):
		if not d is Dictionary:
			continue
		var ctx := str(d.get("context", ""))
		var raw = d.get("rolls_raw", [])
		per_context.append({"context": ctx, "rolls": raw.size() if raw is Array else 0,
			"successes": d.get("successes", null)})
		match ctx:
			"to_hit", "hit_roll_melee", "auto_hit":
				hits += int(d.get("total_hits_for_wounds", d.get("successes", 0)))
			"to_wound", "wound_roll_melee":
				wounds += int(d.get("successes", 0))
			"save", "save_roll_melee", "save_roll":
				saves_rolled += raw.size() if raw is Array else 0
				saves_failed += int(d.get("failed", d.get("fails", 0)))
		var al = d.get("allocation_11e", null)
		if al is Dictionary:
			for ev in al.get("events", []):
				allocation.append({"source": ctx, "event": ev})
				damage += int(ev.get("damage", 0))
		if ctx == "devastating_wounds_11e":
			for ev in d.get("events", []):
				allocation.append({"source": ctx, "event": ev})
				damage += int(ev.get("damage", 0))
	var slain: Array = []
	var final_wounds := {}
	for diff in res.get("diffs", []):
		var p := str(diff.get("path", ""))
		var parts := p.split(".")
		if parts.size() == 5 and parts[0] == "units" and parts[2] == "models":
			var unit = board_in.get("units", {}).get(parts[1], {})
			var idx := int(parts[3])
			var mid := str(unit.get("models", [])[idx].get("id", idx)) if idx < unit.get("models", []).size() else str(idx)
			if parts[4] == "alive" and diff.get("value") == false:
				slain.append("%s.%s" % [parts[1], mid])
			elif parts[4] == "current_wounds":
				final_wounds["%s.%s" % [parts[1], mid]] = diff.get("value")
	return {
		"hits": hits, "wounds": wounds,
		"saves_rolled": saves_rolled, "saves_failed": saves_failed,
		"damage_from_allocation_events": damage,
		"models_slain": slain, "final_wounds": final_wounds,
		"allocation": allocation, "dice_contexts": per_context,
	}

# -- test_iss041b_resolution_11e: the 24 11e checks with inputs and outputs -----

func _gun(name: String, ap: String = "0", special_rules: String = "", damage: String = "1") -> Dictionary:
	return {
		"name": name, "type": "Ranged", "range": "24",
		"attacks": "2", "ballistic_skill": "3", "strength": "8",
		"ap": ap, "damage": damage, "special_rules": special_rules
	}

func _b_board(weapons: Array, target_models: Array, attacks: String = "6", torrent: bool = true) -> Dictionary:
	var ws = []
	for w in weapons:
		var wd = w.duplicate(true)
		wd["attacks"] = attacks
		if torrent and wd.get("special_rules", "") == "":
			wd["special_rules"] = "torrent"
		ws.append(wd)
	var shooters = []
	for i in range(2):
		shooters.append({
			"id": "ms%d" % i, "position": {"x": 100, "y": 100 + float(i * 35)},
			"base_mm": 32, "base_type": "circular",
			"alive": true, "wounds": 2, "current_wounds": 2
		})
	return {
		"units": {
			"U_SHOOTER": {
				"id": "U_SHOOTER", "owner": 1, "flags": {},
				"meta": {"name": "Shooters", "keywords": ["INFANTRY"],
					"stats": {"toughness": 4, "save": 4, "wounds": 2},
					"weapons": ws},
				"models": shooters
			},
			"U_TARGET": {
				"id": "U_TARGET", "owner": 2, "flags": {},
				"meta": {"name": "Targets", "keywords": ["INFANTRY"],
					"stats": {"toughness": 4, "save": 7, "wounds": 1}},
				"models": target_models
			}
		},
		"meta": {"phase": 8, "active_player": 1, "battle_round": 2}
	}

func _attached_target_models() -> Array:
	return [
		{"id": "mt0", "position": {"x": 300, "y": 100}, "base_mm": 32,
			"base_type": "circular", "alive": true, "wounds": 1, "current_wounds": 1},
		{"id": "mt1", "position": {"x": 300, "y": 135}, "base_mm": 32,
			"base_type": "circular", "alive": true, "wounds": 1, "current_wounds": 1},
		{"id": "mt2", "position": {"x": 300, "y": 170}, "base_mm": 32,
			"base_type": "circular", "alive": true, "wounds": 3, "current_wounds": 3,
			"is_character": true},
	]

func _plain_target_models(count: int) -> Array:
	var out = []
	for i in range(count):
		out.append({"id": "mt%d" % i, "position": {"x": 300, "y": 100 + float(i * 35)},
			"base_mm": 32, "base_type": "circular",
			"alive": true, "wounds": 1, "current_wounds": 1})
	return out

func _dice_by_context(res: Dictionary, ctx: String) -> Array:
	var out = []
	for d in res.get("dice", []):
		if d.get("context", "") == ctx:
			out.append(d)
	return out

func _alive_false_indices(res: Dictionary) -> Array:
	var out = []
	for d in res.get("diffs", []):
		var p = str(d.get("path", ""))
		if p.ends_with(".alive") and d.get("value") == false:
			out.append(int(p.split(".")[3]))
	return out

func _run_iss041b() -> Dictionary:
	var checks: Array = []
	var cases: Array = []
	var chk = func(label: String, cond: bool, detail: String = "") -> void:
		checks.append({"label": label, "pass": cond, "detail": detail})
	var rules = _rules
	GameConstants.edition = 11
	_set_context("human_default")  # the GD test runs with no AI player configured

	chk.call("RulesEngine autoload present", rules != null)

	# 04.03 identical-attack gathering (pure: no RNG)
	var gboard = _b_board([_gun("Gun A"), _gun("Gun B"), _gun("Gun C", "-2"),
		_gun("Gun D", "0", "lethal hits")], _plain_target_models(3))
	var gather_inputs := [
		["identical profiles vs same target gather into ONE batch", [
			{"weapon_id": "Gun A", "target_unit_id": "U_TARGET", "model_ids": ["ms0"]},
			{"weapon_id": "Gun B", "target_unit_id": "U_TARGET", "model_ids": ["ms1"]}]],
		["different AP: NOT identical (04.03)", [
			{"weapon_id": "Gun A", "target_unit_id": "U_TARGET", "model_ids": ["ms0"]},
			{"weapon_id": "Gun C", "target_unit_id": "U_TARGET", "model_ids": ["ms1"]}]],
		["same stats, different abilities: NOT identical (04.03 box)", [
			{"weapon_id": "Gun A", "target_unit_id": "U_TARGET", "model_ids": ["ms0"]},
			{"weapon_id": "Gun D", "target_unit_id": "U_TARGET", "model_ids": ["ms1"]}]],
		["different targets: separate batches", [
			{"weapon_id": "Gun A", "target_unit_id": "U_TARGET", "model_ids": ["ms0"]},
			{"weapon_id": "Gun B", "target_unit_id": "U_SHOOTER", "model_ids": ["ms1"]}]],
		["overwatch resolves under different rules: separate batches", [
			{"weapon_id": "Gun A", "target_unit_id": "U_TARGET", "model_ids": ["ms0"]},
			{"weapon_id": "Gun B", "target_unit_id": "U_TARGET", "model_ids": ["ms1"], "overwatch": true}]],
	]
	for gi in gather_inputs:
		var gathered = AttackSequence.gather_identical_attacks(gi[1], gboard)
		var ok: bool
		if gi[0].begins_with("identical"):
			ok = gathered.size() == 1 and gathered[0].weapon_ids.size() == 2
		else:
			ok = gathered.size() == 2
		chk.call(gi[0], ok, str(gathered))
		cases.append({"key": "iss041b.gather|" + gi[0], "fn": "AttackSequence.gather_identical_attacks",
			"input": {"assignments": gi[1], "board": gboard}, "output": gathered})

	# pg-20 worked example
	var wboard = {
		"units": {
			"U_TACTICALS": {"id": "U_TACTICALS", "owner": 1, "flags": {},
				"meta": {"name": "Tacticals", "keywords": ["INFANTRY"],
					"stats": {"toughness": 4, "save": 3, "wounds": 2},
					"weapons": [
						{"name": "Boltgun", "type": "Ranged", "range": "24", "attacks": "2",
							"ballistic_skill": "3", "strength": "4", "ap": "0", "damage": "1",
							"special_rules": ""},
						{"name": "Bolt Pistol", "type": "Ranged", "range": "12", "attacks": "1",
							"ballistic_skill": "3", "strength": "4", "ap": "0", "damage": "1",
							"special_rules": "pistol"},
						{"name": "Heavy Bolter", "type": "Ranged", "range": "36", "attacks": "3",
							"ballistic_skill": "4", "strength": "5", "ap": "-1", "damage": "2",
							"special_rules": ""}]},
				"models": [
					{"id": "ms0", "position": {"x": 100, "y": 100}, "base_mm": 32,
						"base_type": "circular", "alive": true, "wounds": 2, "current_wounds": 2},
					{"id": "ms1", "position": {"x": 100, "y": 135}, "base_mm": 32,
						"base_type": "circular", "alive": true, "wounds": 2, "current_wounds": 2},
					{"id": "ms2", "position": {"x": 100, "y": 170}, "base_mm": 32,
						"base_type": "circular", "alive": true, "wounds": 2, "current_wounds": 2},
					{"id": "ms3", "position": {"x": 100, "y": 205}, "base_mm": 32,
						"base_type": "circular", "alive": true, "wounds": 2, "current_wounds": 2}]},
			"U_BLUE": {"id": "U_BLUE", "owner": 2, "flags": {},
				"meta": {"name": "Blue", "keywords": ["INFANTRY"],
					"stats": {"toughness": 3, "save": 3, "wounds": 1}},
				"models": _plain_target_models(5)}},
		"meta": {"phase": 8, "active_player": 1, "battle_round": 2}}
	var wassignments = [
		{"weapon_id": "Boltgun", "target_unit_id": "U_BLUE", "model_ids": ["ms0", "ms1"]},
		{"weapon_id": "Bolt Pistol", "target_unit_id": "U_BLUE", "model_ids": ["ms2"]},
		{"weapon_id": "Heavy Bolter", "target_unit_id": "U_BLUE", "model_ids": ["ms3"]},
	]
	var wgathered = AttackSequence.gather_identical_attacks(wassignments, wboard)
	chk.call("two batches: {boltguns + bolt pistol} and {heavy bolter}",
		wgathered.size() == 2 and wgathered[0].weapon_ids == ["Boltgun", "Bolt Pistol"]
		and wgathered[1].weapon_ids == ["Heavy Bolter"], str(wgathered))
	var batch_dice: Array = []
	for group in wgathered:
		var dice := 0
		for ai in group.assignment_indices:
			var prof = rules.get_weapon_profile(wassignments[ai].weapon_id, wboard)
			dice += wassignments[ai].model_ids.size() * int(str(prof.get("attacks_raw", prof.get("attacks", 1))))
		batch_dice.append(dice)
	chk.call("FIVE attack dice gathered for boltguns+pistol, THREE for the heavy bolter",
		batch_dice == [5, 3], str(batch_dice))
	cases.append({"key": "iss041b.gather|pg-20 worked example", "fn": "AttackSequence.gather_identical_attacks",
		"input": {"assignments": wassignments, "board": wboard},
		"output": wgathered, "batch_dice": batch_dice})

	# Allocation.apply_save_rolls opts (pure: the save rolls are inputs)
	var unit = {"id": "U", "owner": 2, "flags": {},
		"meta": {"stats": {"toughness": 4, "save": 3, "wounds": 1}},
		"models": [
			{"id": "m0", "alive": true, "wounds": 1, "current_wounds": 1},
			{"id": "m1", "alive": true, "wounds": 1, "current_wounds": 1}]}
	var asr := [
		["effect_invuln: 4 saves via 4++ where AP-3 armour would fail; 3 fails", [4, 3], -3, 1, {"effect_invuln": 4}],
		["save_modifier -1: raw 3 vs Sv3 fails", [3], 0, 1, {"save_modifier": -1}],
		["damage_provider 0: damage prevented, no casualties", [1, 1], 0, 1, {"damage_provider": "const_0"}],
	]
	for a in asr:
		var u = unit.duplicate(true)
		var groups = Allocation.build_groups(u)
		var order = Allocation.default_order(groups)
		var opts: Dictionary = a[4].duplicate()
		if opts.get("damage_provider", null) is String:
			opts["damage_provider"] = func(_roll: int, _mi: int) -> int: return 0
		var r = Allocation.apply_save_rolls(u, groups, order, a[1], a[2], a[3], opts)
		var ok: bool
		if a[0].begins_with("effect_invuln"):
			ok = r.casualties == 1 and r.events[1].result == "saved"
		elif a[0].begins_with("save_modifier"):
			ok = r.casualties == 1
		else:
			ok = r.casualties == 0 and r.events[0].result == "prevented"
		chk.call(a[0], ok, str(r.events))
		cases.append({"key": "iss041b.apply_save_rolls|" + a[0], "fn": "Allocation.apply_save_rolls",
			"input": {"unit": unit, "groups": groups, "order": order, "save_rolls": a[1],
				"ap": a[2], "damage": a[3], "opts": a[4]},
			"output": r, "unit_after": u})

	# 11e resolve_shoot: allocation groups, CHARACTERs last
	var seed := -1
	var exp_saves: Array = []
	for s in range(500):
		var rng = rules.RNGService.new(s)
		var wr = rng.roll_d6(6)
		var w := 0
		for roll in wr:
			if roll >= 2:
				w += 1
		if w == 4:
			seed = s
			exp_saves = rng.roll_d6(4)
			break
	chk.call("seed found (4 wounds from 6 attacks)", seed != -1, "seed=%d" % seed)
	var board = _b_board([_gun("Torrent Gun", "0", "torrent")], _attached_target_models())
	var action = {"type": "SHOOT", "actor_unit_id": "U_SHOOTER",
		"payload": {"assignments": [{
			"weapon_id": "Torrent Gun", "target_unit_id": "U_TARGET",
			"model_ids": ["ms0"]}]}}
	var c1 := _resolve_b("iss041b.resolve_shoot|allocation groups, CHARACTERs last", board, action, seed,
		"seed search: first s in 0..499 whose RNGService.new(s).roll_d6(6) has exactly four rolls >= 2")
	var res: Dictionary = c1.res
	chk.call("resolve succeeds", res.get("success", false))
	var save_entries = _dice_by_context(res, "save")
	chk.call("ONE batched save dice entry (05.03 step 3)",
		save_entries.size() == 1, "%d entries" % save_entries.size())
	chk.call("save batch matches the replicated dice stream",
		save_entries.size() == 1 and str(save_entries[0].rolls_raw) == str(exp_saves),
		str(save_entries))
	chk.call("allocation metadata exposed (order + per-roll events)",
		save_entries.size() == 1 and save_entries[0].has("allocation_11e")
		and save_entries[0].allocation_11e.order.size() == 2)
	var dead = _alive_false_indices(res)
	dead.sort()
	chk.call("both W1 bodyguards destroyed FIRST (non-CHARACTER group first)",
		dead == [0, 1], str(dead))
	chk.call("CHARACTER reached only after bodyguards: takes 2, survives on 1 wound",
		not 2 in dead and board.units["U_TARGET"].models[2].current_wounds == 1,
		"char wounds=%s" % str(board.units["U_TARGET"].models[2].get("current_wounds")))
	c1.rec["expected_save_rolls"] = exp_saves
	cases.append(c1.rec)

	# 11e devastating wounds: per-crit mortals, max one model each
	var dseed := -1
	var exp_crits := 0
	var exp_regular := 0
	for s in range(2000):
		var rng = rules.RNGService.new(s)
		var wr = rng.roll_d6(6)
		var c := 0
		var reg := 0
		for roll in wr:
			if roll == 6:
				c += 1
			elif roll >= 2:
				reg += 1
		if c >= 1 and reg >= 1 and c + reg <= 3:
			dseed = s
			exp_crits = c
			exp_regular = reg
			break
	chk.call("dev seed found (crits=%d regular=%d)" % [exp_crits, exp_regular], dseed != -1, "seed=%d" % dseed)
	var dboard = _b_board([_gun("Dev Gun", "0", "torrent, devastating wounds", "2")], _plain_target_models(4))
	action = {"type": "SHOOT", "actor_unit_id": "U_SHOOTER",
		"payload": {"assignments": [{
			"weapon_id": "Dev Gun", "target_unit_id": "U_TARGET",
			"model_ids": ["ms0"]}]}}
	var c2 := _resolve_b("iss041b.resolve_shoot|devastating wounds per crit", dboard, action, dseed,
		"seed search: first s in 0..1999 whose RNGService.new(s).roll_d6(6) has >= 1 six, >= 1 of 2..5, and at most 3 rolls >= 2")
	res = c2.res
	var dw_entries = _dice_by_context(res, "devastating_wounds_11e")
	chk.call("devastating_wounds_11e dice entry with one event per crit",
		dw_entries.size() == 1 and dw_entries[0].events.size() == exp_crits, str(dw_entries))
	var per_crit_ok := dw_entries.size() == 1
	for ev in (dw_entries[0].events if dw_entries.size() == 1 else []):
		if not (ev.get("destroyed", false) and ev.get("lost", -1) == 1 and ev.get("damage", -1) == 1):
			per_crit_ok = false
	chk.call("each crit damages AT MOST one model; excess lost (24.10 pg-80 semantics)",
		per_crit_ok, str(dw_entries))
	var ddead = _alive_false_indices(res)
	chk.call("casualties = regular fails + crits (saves impossible at Sv7)",
		ddead.size() == exp_regular + exp_crits,
		"dead=%d expected=%d" % [ddead.size(), exp_regular + exp_crits])
	c2.rec["expected"] = {"crits": exp_crits, "regular": exp_regular}
	cases.append(c2.rec)

	# 11e resolve_shoot merges identical same-weapon batches
	var mboard = _b_board([_gun("Torrent Gun", "0", "torrent")], _plain_target_models(4), "2")
	action = {"type": "SHOOT", "actor_unit_id": "U_SHOOTER",
		"payload": {"assignments": [
			{"weapon_id": "Torrent Gun", "target_unit_id": "U_TARGET", "model_ids": ["ms0"]},
			{"weapon_id": "Torrent Gun", "target_unit_id": "U_TARGET", "model_ids": ["ms1"]}]}}
	var c3 := _resolve_b("iss041b.resolve_shoot|identical same-weapon batches merged", mboard, action, 7, "fixed seed 7")
	res = c3.res
	var to_wound = _dice_by_context(res, "to_wound")
	chk.call("two identical assignments resolve as ONE gathered batch (04.03)",
		to_wound.size() == 1 and _dice_by_context(res, "save").size() <= 1,
		"%d wound batches" % to_wound.size())
	chk.call("gathered batch rolls all 4 attacks together",
		to_wound.size() == 1 and to_wound[0].rolls_raw.size() == 4, str(to_wound))
	cases.append(c3.rec)

	_clear_context()
	return {
		"source": "40k/tests/test_iss041b_resolution_11e.gd",
		"context": "human_default (no AI player, auto-allocate off), as when the GD test runs",
		"excluded": [{"label": "no 11e allocation artifacts at edition 10 (goldens pin the full path)",
			"reason": "pins edition 10; the web engine is 11e only (.llm/web-migration-plan.md §10.1)"}],
		"checks": checks,
		"cases": cases,
	}

func _resolve_b(key: String, board: Dictionary, action: Dictionary, seed: int, seed_note: String) -> Dictionary:
	_rules.clear_los_memo()
	var board_in: Dictionary = board.duplicate(true)
	var action_in: Dictionary = action.duplicate(true)
	var counter_before: int = _rules.RNGService._test_seed_counter
	var rng = _LoggingRNG.new(seed)
	var res: Dictionary = _rules.resolve_shoot(action, board, rng)
	if _rules.RNGService._test_seed_counter != counter_before:
		_counter_violations.append(key)
	return {"res": res, "rec": {
		"key": key, "fn": "RulesEngine.resolve_shoot", "kind": "ranged",
		"seed": seed, "seed_mode": "direct", "seed_note": seed_note,
		"context": "human_default",
		"input": {"board": board_in, "action": action_in},
		"rng": _rng_record(rng, seed),
		"output": {"success": res.get("success", false), "dice": res.get("dice", []),
			"diffs": res.get("diffs", []), "log_text": str(res.get("log_text", ""))},
		"board_delta": _delta(board_in, board, ""),
		"summary": _summarize(res, board_in),
	}}

# -- helpers ----------------------------------------------------------------------

## Deep merge: dictionaries merge recursively; a null value deletes the key.
func _deep_merge(base, patch):
	if not (base is Dictionary and patch is Dictionary):
		return patch.duplicate(true) if (patch is Dictionary or patch is Array) else patch
	var out: Dictionary = base.duplicate(true)
	for k in patch:
		var v = patch[k]
		if v == null:
			out.erase(k)
		elif out.has(k) and out[k] is Dictionary and v is Dictionary:
			out[k] = _deep_merge(out[k], v)
		else:
			out[k] = v.duplicate(true) if (v is Dictionary or v is Array) else v
	return out

## Leaf values of `after` that differ from `before`: [[path, before, after], ...].
func _delta(before, after, path: String) -> Array:
	var out: Array = []
	if before is Dictionary and after is Dictionary:
		var keys: Array = []
		for k in before:
			keys.append(k)
		for k in after:
			if not before.has(k):
				keys.append(k)
		keys.sort_custom(func(a, b): return str(a) < str(b))
		for k in keys:
			var p := (path + "." + str(k)) if path != "" else str(k)
			if not before.has(k):
				out.append([p, null, after[k]])
			elif not after.has(k):
				out.append([p, before[k], null])
			else:
				out.append_array(_delta(before[k], after[k], p))
	elif before is Array and after is Array:
		for i in maxi(before.size(), after.size()):
			var p := path + "." + str(i)
			if i >= before.size():
				out.append([p, null, after[i]])
			elif i >= after.size():
				out.append([p, before[i], null])
			else:
				out.append_array(_delta(before[i], after[i], p))
	elif typeof(before) != typeof(after) or before != after:
		out.append([path, before, after])
	return out

func _canon(v) -> String:
	var out := PackedStringArray()
	_json(v, out)
	return "".join(out)

func _git_commit() -> String:
	var o: Array = []
	var code := OS.execute("git", ["-C", ProjectSettings.globalize_path("res://"), "rev-parse", "HEAD"], o)
	if code != 0 or o.is_empty():
		return ""
	var sha := str(o[0]).strip_edges()
	var st := []
	if OS.execute("git", ["-C", ProjectSettings.globalize_path("res://"), "status", "--porcelain", "--", "."], st) == 0 \
			and not st.is_empty() and str(st[0]).strip_edges() != "":
		sha += "-dirty"
	return sha

# Lossless JSON (same writer as export_save_goldens.gd / export_replay_bundle.gd):
# Godot 4.4 JSON.stringify only applies full_precision to a top-level float, so
# nested doubles would lose digits. Floats get 17 significant digits and always
# a "."; dictionary keys sorted as strings. Vector2 → {"x","y"} and
# PackedVector2Array → [{"x","y"}] like NetworkManager._sanitize_for_json.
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
		TYPE_VECTOR2:
			_json({"x": v.x, "y": v.y}, out)
		TYPE_PACKED_VECTOR2_ARRAY:
			var arr: Array = []
			for p in v:
				arr.append({"x": p.x, "y": p.y})
			_json(arr, out)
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
		TYPE_CALLABLE:
			out.append(_quote("<Callable>"))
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
