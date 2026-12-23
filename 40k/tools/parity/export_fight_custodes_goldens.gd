extends SceneTree

# Parity oracle for every Codex: Adeptus Custodes (11e) rule effect that acts in the
# Fight phase (session Y6 follow-up of .llm/fight-parity-audit.md §5): Godot's real
# FightPhase, entered through PhaseManager on the Custodes test save
# (cus11e_c5_active: P1 Custodes vs P2 Orks), driven by FightPhase.execute_action
# exactly as a player (or the network) drives it.
#
# Same harness as export_fight_goldens.gd (G-FIGHT): a case = the save, data-only prep,
# the phase entry (COMMAND -> FIGHT, phase completion held: PhaseManager._on_phase_completed
# disconnected, the Custodes phase_end window mirrored), a scripted prefix and a
# deterministic autoplay to the end of the phase. Recorded per action: the action,
# success / error and a digest (every unit's models + flags, CP, the pending window and
# its offers, the phase members, the dice blocks added (context, threshold, raw rolls,
# successes), the RNG test-seed counter, phase completion).
#
# Per case, also recorded but NOT compared (the coverage evidence the TS test checks so
# a regenerated golden cannot silently stop exercising its rule): the GameEventLog lines
# and every string of the dice blocks added (the modifier ledgers name their sources).
#
# Covered (one case or more each; the TS test's EXPECT table names the check):
#   - the 11 FIGHT-group stratagems (CustodesCodexFight.gd), the fight-window stratagems
#     of the other groups (VIGIL UNENDING, IN AURAMITE CLAD x2, SUPERHUMAN FOCUS
#     (Guardians of the Throne), GILDED CHAMPION, HONOURED INTERRED (S panel))
#   - the Martial Ka'tah stances used in the Fight phase (DACATARAI, KAPTARIS, RENDAX),
#     Master of Ka'tahs, and the Favoured Ka'tah extra effects (Dread Host, Shadowkeepers,
#     Emperor's Chosen)
#   - the detachment rules (Martial Mastery, Heralds of the Throne, Wardens of the Dark
#     Cells, Companion's Watch, Assemblage of Might, On Gilded Wings, Moritoi Ancients,
#     Magna Imperator)
#   - the datasheet abilities that act on melee or in the Fight phase
#   - the enhancements that act on melee or in the Fight phase
#   - Counter-Offensive, Epic Challenge, Fights First, the pile-in / consolidation caps
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_fight_custodes_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-fight-custodes-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-fight-custodes-goldens.json
# Optional: --only=<case name> (debugging; the golden then holds that case alone).
#
# Pure tooling: changes no game behaviour, writes nothing into res:// (the save fixture
# is staged into user://saves/ the way the Godot tests stage it).

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
var DM  # AIDecisionMaker.gd, loaded at run time (it names autoloads)
const PHASE_COMMAND := 6
const PHASE_FIGHT := 10
const PHASE_SCORING := 11
const PX := 40.0
const TEST_SEED := 4242
const MAX_STEPS := 160
const FX := "cus11e_c5_active"

const CSV_BM := "anathema-blademastery-null-maiden-vigil"
const CSV_DUTY := "duty-unto-death-auric-champions"
const CSV_GRIM := "grim-responsibility-shadowkeepers"
const CSV_SOH := "shield-of-honour-guardians-of-the-throne"
const CSV_AVENGE := "avenge-the-fallen-honoured-companions"
const CSV_DOMAIN := "emperors-domain-honoured-companions"
const CSV_BEARERS := "bearers-of-his-light-emissaries-imperatus"
const CSV_SLAYERS := "slayers-of-nightmares-emissaries-imperatus"
const CSV_INDOM := "indomitable-guardians-shadowkeepers"
const CSV_LW := "lightning-wrath-dread-host"
const CSV_HI := "honoured-interred-might-of-the-moritoi"
const CSV_VIGIL := "vigil-unending-lions-of-the-emperor"
const CSV_IAC_GOTT := "in-auramite-clad-guardians-of-the-throne"
const CSV_IAC_EC := "in-auramite-clad-emperors-chosen"
const CSV_SF_GOTT := "superhuman-focus-guardians-of-the-throne"
const CSV_GILDED := "gilded-champion-auric-champions"

const GOTT := "Guardians of the Throne"
const EC := "Emperor’s Chosen"

var _out_path := ""
var _only := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var GS
var PM
var SM
var RE
var GEL
var _phase_done := false
var _dice_seen := 0
var _evidence_strings: Dictionary = {}
var _signal_dice: Array = []
var _log_lines: Array = []
var _probe_strings: Dictionary = {}
# The Custodes modules, loaded at run time (a preload would compile them before the autoloads exist).
var CusAbilities
var CusDets
var CusCodex
var CusKatah
var CusEnh

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--only="):
			_only = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-fight-custodes-goldens.json"

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

# ── cases ────────────────────────────────────────────────────────────────
#
# Case keys (all optional but name):
#   prep     data-only writes between the COMMAND and FIGHT entries (export_fight_goldens.gd
#            keys + active_player, cp, enhancements, weapons_add)
#   use      {window_id: spec | [spec, ...]}; spec = csv id / offer id, or
#            {id, target?, variant?, secondary?, bare? (default true: first a USE without
#            the choice the target entry asks for — refused — then with it)}
#   targets  {attacker: preferred melee target}; weapons {attacker: melee weapon name}
#   step     {"pile_in" | "consolidate": {unit: {select: bool, inches: float, toward:
#            "enemy" | "objective"}}} — the unit is chosen with CUS11E_SELECT_*_UNIT when
#            select (its window answered by `use`), then moved towards its nearest enemy model
#            (pile-in) / objective by `inches`
#   panel    [{csv, target, player}] — USE_STRATAGEM sent before the first SELECT_FIGHTER
#   co       unit used with USE_COUNTER_OFFENSIVE when offered (else declined)
#   epic     unit that USEs EPIC CHALLENGE when selected to fight

func _cases() -> Array:
	var out: Array = []
	var ff_boyz := {"U_BOYZ_B": {"fights_first": true, "charged_this_turn": true}}
	# The Meganobz (Power Klaw S10 AP-2 D2: S > T7, AP and D for the defensive rules) moved south
	# of Custodian Guard A, engaged with it (the Boyz carry only S5 choppas).
	var mega_south := {"U_MEGANOBZ_A": {"x": 20.2, "y": 33.3, "dx": 1.8}}
	var ff_mega := {"U_MEGANOBZ_A": {"fights_first": true, "charged_this_turn": true}}
	var mega_vs_guard := {"U_MEGANOBZ_A": "U_CUSTODIAN_GUARD_A"}
	var klaw := {"U_MEGANOBZ_A": "Power Klaw"}
	# ── the FIGHT-group stratagems ──
	out.append({"name": "blademastery_sustained", "prep": {"detachments": {"1": "Null Maiden Vigil"}},
		"targets": {"U_VIGILATORS_A": "U_WARBOSS_A"},
		"use": {"unit_selected_to_fight": {"id": CSV_BM, "target": "U_VIGILATORS_A"}}})
	out.append({"name": "blademastery_lethal", "prep": {"detachments": {"1": "Null Maiden Vigil"}},
		"targets": {"U_VIGILATORS_A": "U_WARBOSS_A"},
		"use": {"unit_selected_to_fight": {"id": CSV_BM, "target": "U_VIGILATORS_A", "variant": "lethal_hits"}}})
	out.append({"name": "blademastery_no_cp", "prep": {"detachments": {"1": "Null Maiden Vigil"}, "cp": {"1": 0}},
		"targets": {"U_VIGILATORS_A": "U_WARBOSS_A"}})
	out.append({"name": "duty_unto_death", "prep": {"detachments": {"1": "Auric Champions"}, "flags": ff_boyz,
			"wounds": {"U_CUSTODIAN_GUARD_A": 1}},
		"targets": {"U_BOYZ_B": "U_CUSTODIAN_GUARD_A"},
		"use": {"enemy_targets_unit_fight": {"id": CSV_DUTY, "target": "U_CUSTODIAN_GUARD_A"}}})
	out.append({"name": "duty_unto_death_declined", "prep": {"detachments": {"1": "Auric Champions"}, "flags": ff_boyz,
			"wounds": {"U_CUSTODIAN_GUARD_A": 1}},
		"targets": {"U_BOYZ_B": "U_CUSTODIAN_GUARD_A"}})
	out.append({"name": "grim_responsibility", "prep": {"detachments": {"1": "Shadowkeepers"}},
		"targets": {"U_VIGILATORS_A": "U_WARBOSS_A"},
		"use": {"unit_selected_to_fight": {"id": CSV_GRIM, "target": "U_VIGILATORS_A"}}})
	# SHIELD OF HONOUR on Custodian Guard A; the Boyz (Fights First) are engaged with it AND
	# with the Vigilators (placed beside them) and attack the Vigilators: -1 hit / -1 wound.
	var soh_place := {"U_VIGILATORS_A": {"x": 26.5, "y": 30.4, "dx": 1.5}}
	out.append({"name": "shield_of_honour", "prep": {"detachments": {"1": GOTT}, "flags": ff_boyz, "place": soh_place},
		"targets": {"U_BOYZ_B": "U_VIGILATORS_A"},
		"use": {"fight_phase_start": {"id": CSV_SOH, "target": "U_CUSTODIAN_GUARD_A"}}})
	out.append({"name": "shield_of_honour_declined", "prep": {"detachments": {"1": GOTT}, "flags": ff_boyz, "place": soh_place},
		"targets": {"U_BOYZ_B": "U_VIGILATORS_A"}})
	out.append({"name": "avenge_the_fallen", "prep": {"detachments": {"1": "Honoured Companions"}, "alive": {"U_CUSTODIAN_GUARD_A": 2}},
		"targets": {"U_CUSTODIAN_GUARD_A": "U_BOYZ_B"},
		"use": {"unit_selected_to_fight": {"id": CSV_AVENGE, "target": "U_CUSTODIAN_GUARD_A"}}})
	# At starting strength: not offered (also the Companion's Watch case: TRUSTED SENTINEL on obj_center).
	out.append({"name": "avenge_not_offered_full_strength", "prep": {"detachments": {"1": "Honoured Companions"},
			"flags": {"U_CUSTODIAN_GUARD_A": {"fights_first": true, "charged_this_turn": true}}},
		"targets": {"U_CUSTODIAN_GUARD_A": "U_BOYZ_B"}})
	# EMPEROR'S DOMAIN: Custodian Guard A chosen in the Consolidate step, engaged with the Meganobz
	# south of it (the Boyz gone, the Meganobz kept alive), obj_center north of it in range: the
	# move north (away from the enemy) is legal only in the objective mode the stratagem allows.
	var domain_prep := {"detachments": {"1": "Honoured Companions"}, "place": mega_south, "alive": {"U_BOYZ_B": 0}, "wounds": {"U_MEGANOBZ_A": 50}}
	out.append({"name": "emperors_domain", "prep": domain_prep,
		"step": {"consolidate": {"U_CUSTODIAN_GUARD_A": {"select": true, "inches": 0.5, "toward": "objective"}}},
		"use": {"unit_selected_to_consolidate": {"id": CSV_DOMAIN, "target": "U_CUSTODIAN_GUARD_A"}}})
	out.append({"name": "emperors_domain_declined", "prep": domain_prep,
		"step": {"consolidate": {"U_CUSTODIAN_GUARD_A": {"select": true, "inches": 0.5, "toward": "objective"}}}})
	# BEARERS OF HIS LIGHT: the Boyz carry a KAPTARIS-style -1 to hit (flag), ignored.
	out.append({"name": "bearers_of_his_light", "prep": {"detachments": {"1": "Emissaries Imperatus"},
			"flags": {"U_BOYZ_B": {"cus11e_katah_kaptaris": true}}},
		"targets": {"U_CUSTODIAN_GUARD_A": "U_BOYZ_B"},
		"use": {"unit_selected_to_fight": {"id": CSV_BEARERS, "target": "U_CUSTODIAN_GUARD_A"}}})
	out.append({"name": "slayers_of_nightmares", "prep": {"detachments": {"1": "Emissaries Imperatus"}},
		"targets": {"U_BLADE_CHAMPION_A": "U_DEFF_DREAD_A"},
		"use": {"unit_selected_to_fight": {"id": CSV_SLAYERS, "target": "U_BLADE_CHAMPION_A"}}})
	# INDOMITABLE GUARDIANS: the Orks' Fight phase; the Boyz fight Custodian Guard A (on obj_center);
	# then it must be the next unit the Custodes select.
	out.append({"name": "indomitable_guardians", "prep": {"detachments": {"1": "Shadowkeepers"}, "active_player": 2},
		"targets": {"U_BOYZ_B": "U_CUSTODIAN_GUARD_A"}, "ai_probe": "enemy_has_fought",
		"use": {"enemy_has_fought": {"id": CSV_INDOM, "target": "U_CUSTODIAN_GUARD_A"}}})
	out.append({"name": "indomitable_guardians_declined", "prep": {"detachments": {"1": "Shadowkeepers"}, "active_player": 2},
		"targets": {"U_BOYZ_B": "U_CUSTODIAN_GUARD_A"}, "ai_probe": "enemy_has_fought"})
	# LIGHTNING WRATH: Custodian Guard A 3.3" from the Boyz; its pile-in towards them is legal
	# only with the D3+3" move (declined: the same move refused, 3" cap).
	# (charged_this_turn: eligible to pile in although unengaged, 12.03.)
	var lw_place := {"U_CUSTODIAN_GUARD_A": {"x": 20.2, "y": 33.6, "dx": 1.8}}
	var lw_flags := {"U_CUSTODIAN_GUARD_A": {"charged_this_turn": true}}
	out.append({"name": "lightning_wrath", "prep": {"detachments": {"1": "Dread Host"}, "place": lw_place, "flags": lw_flags},
		"step": {"pile_in": {"U_CUSTODIAN_GUARD_A": {"select": true, "inches": 4.0}}},
		"use": {"unit_selected_to_pile_in": {"id": CSV_LW, "target": "U_CUSTODIAN_GUARD_A"}}})
	out.append({"name": "lightning_wrath_declined", "prep": {"detachments": {"1": "Dread Host"}, "place": lw_place, "flags": lw_flags},
		"step": {"pile_in": {"U_CUSTODIAN_GUARD_A": {"select": true, "inches": 4.0}}}})
	# HONOURED INTERRED (S panel): refused on a non-DREADNOUGHT, used on the Contemptor.
	out.append({"name": "honoured_interred", "prep": {"detachments": {"1": "Might of the Moritoi"}},
		"targets": {"U_CONTEMPTOR_A": "U_MEGANOBZ_A"},
		"panel": [{"csv": CSV_HI, "target": "U_CUSTODIAN_GUARD_A", "player": 1}, {"csv": CSV_HI, "target": "U_CONTEMPTOR_A", "player": 1}]})
	# ── fight-window stratagems of the other groups ──
	# VIGIL UNENDING: the Meganobz (Fights First, Power Klaw D2) moved beside the Allarus Custodians.
	var mega_by_allarus := {"U_MEGANOBZ_A": {"x": 38.2, "y": 50.8, "dx": 1.8}}
	out.append({"name": "vigil_unending", "prep": {"detachments": {"1": "Lions of the Emperor"}, "flags": ff_mega, "place": mega_by_allarus},
		"targets": {"U_MEGANOBZ_A": "U_ALLARUS_CUSTODIANS_A"}, "weapons": klaw,
		"use": {"enemy_targets_unit_fight": {"id": CSV_VIGIL, "target": "U_ALLARUS_CUSTODIANS_A"}}})
	out.append({"name": "in_auramite_clad_gott", "prep": {"detachments": {"1": GOTT}, "flags": ff_mega, "place": mega_south},
		"targets": mega_vs_guard, "weapons": klaw,
		"use": {"enemy_targets_unit_fight": {"id": CSV_IAC_GOTT, "target": "U_CUSTODIAN_GUARD_A"}}})
	out.append({"name": "in_auramite_clad_ec", "prep": {"detachments": {"1": EC}, "flags": ff_mega, "place": mega_south},
		"targets": mega_vs_guard, "weapons": klaw,
		"use": {"enemy_targets_unit_fight": {"id": CSV_IAC_EC, "target": "U_CUSTODIAN_GUARD_A"}}})
	out.append({"name": "superhuman_focus_gott", "prep": {"detachments": {"1": GOTT},
			"flags": {"U_CUSTODIAN_GUARD_A": {"fights_first": true, "charged_this_turn": true, "cus11e_readied": false}}},
		"use": {"phase_end": {"id": CSV_SF_GOTT, "target": "U_CUSTODIAN_GUARD_A"}}})
	# GILDED CHAMPION (S panel, any phase): Trajann's spent Moment Shackle restored.
	out.append({"name": "gilded_champion", "prep": {"detachments": {"1": "Auric Champions"},
			"flags": {"U_TRAJANN_A": {"moment_shackle_used": true}}},
		"panel": [{"csv": CSV_GILDED, "target": "U_CUSTODIAN_GUARD_A", "player": 1}, {"csv": CSV_GILDED, "target": "U_TRAJANN_A", "player": 1}]})
	# ── Martial Ka'tah stances ──
	out.append({"name": "katah_dacatarai", "prep": {"detachments": {"1": GOTT}},
		"targets": {"U_CUSTODIAN_GUARD_A": "U_BOYZ_B"},
		"use": {"fight_phase_start": {"id": "cus11e_katah_dacatarai", "target": "U_CUSTODIAN_GUARD_A"}}})
	out.append({"name": "katah_kaptaris", "prep": {"detachments": {"1": GOTT}, "flags": ff_boyz},
		"targets": {"U_BOYZ_B": "U_CUSTODIAN_GUARD_A"},
		"use": {"fight_phase_start": {"id": "cus11e_katah_kaptaris", "target": "U_CUSTODIAN_GUARD_A"}}})
	out.append({"name": "katah_rendax", "prep": {"detachments": {"1": GOTT}},
		"targets": {"U_BLADE_CHAMPION_A": "U_DEFF_DREAD_A"},
		"use": {"unit_selected_to_fight": {"id": "cus11e_katah_rendax", "target": "U_BLADE_CHAMPION_A"}}})
	# Master of Ka'tahs: the Shield-Captain (not readied, beside the Boyz) readies and uses KAPTARIS.
	var sc_by_boyz := {"U_SHIELD_CAPTAIN_A": {"x": 26.8, "y": 28.9}}
	out.append({"name": "katah_master_of_katahs", "prep": {"detachments": {"1": GOTT}, "place": sc_by_boyz,
			"flags": {"U_BOYZ_B": {"fights_first": true, "charged_this_turn": true}, "U_SHIELD_CAPTAIN_A": {"cus11e_readied": false}}},
		"targets": {"U_BOYZ_B": "U_SHIELD_CAPTAIN_A"},
		"use": {"fight_phase_start": {"id": "cus11e_katah_kaptaris", "target": "U_SHIELD_CAPTAIN_A", "variant": "master_of_katahs"}}})
	# Favoured Ka'tahs. Dread Host DACATARAI: the Boyz' pile-in towards Custodian Guard A (the
	# Boyz in one row 1.8" from it, engaged) is 1" (the 1.5" move refused; control: accepted).
	var boyz_row := {"U_BOYZ_B": [[19.0, 28.1], [20.5, 28.1], [22.0, 28.1], [23.5, 28.1], [25.0, 28.1], [19.0, 26.6], [20.5, 26.6], [22.0, 26.6], [23.5, 26.6], [25.0, 26.6]]}
	out.append({"name": "favoured_dacatarai_dread_host", "prep": {"detachments": {"1": "Dread Host"}, "positions": boyz_row},
		"step": {"pile_in": {"U_BOYZ_B": {"select": false, "inches": 1.5}}},
		"use": {"fight_phase_start": {"id": "cus11e_katah_dacatarai", "target": "U_CUSTODIAN_GUARD_A"}}})
	out.append({"name": "dacatarai_not_favoured_control", "prep": {"detachments": {"1": GOTT}, "positions": boyz_row},
		"step": {"pile_in": {"U_BOYZ_B": {"select": false, "inches": 1.5}}},
		"use": {"fight_phase_start": {"id": "cus11e_katah_dacatarai", "target": "U_CUSTODIAN_GUARD_A"}}})
	out.append({"name": "favoured_kaptaris_shadowkeepers", "prep": {"detachments": {"1": "Shadowkeepers"}},
		"use": {"fight_phase_start": {"id": "cus11e_katah_kaptaris", "target": "U_CUSTODIAN_GUARD_A"}}})
	out.append({"name": "favoured_rendax_emperors_chosen", "prep": {"detachments": {"1": EC}},
		"targets": {"U_BLADE_CHAMPION_A": "U_DEFF_DREAD_A"},
		"use": {"unit_selected_to_fight": {"id": "cus11e_katah_rendax", "target": "U_BLADE_CHAMPION_A"}}})
	# ── detachment rules ──
	out.append({"name": "martial_mastery_sustained", "prep": {"detachments": {"1": GOTT}},
		"targets": {"U_CUSTODIAN_GUARD_A": "U_BOYZ_B"},
		"use": {"unit_selected_to_fight": {"id": "cus11e_rule_martial_mastery", "target": "U_CUSTODIAN_GUARD_A"}}})
	out.append({"name": "martial_mastery_lethal", "prep": {"detachments": {"1": GOTT}},
		"targets": {"U_BLADE_CHAMPION_A": "U_DEFF_DREAD_A"},
		"use": {"unit_selected_to_fight": {"id": "cus11e_rule_martial_mastery", "target": "U_BLADE_CHAMPION_A", "variant": "lethal"}}})
	# Heralds of the Throne: every Custodes unit has Fights First (the charging Boyz no longer
	# fight before them); control: the same board in Guardians of the Throne.
	out.append({"name": "heralds_of_the_throne_fights_first", "prep": {"detachments": {"1": "Emissaries Imperatus"}, "flags": ff_boyz}})
	out.append({"name": "fights_first_control_gott", "prep": {"detachments": {"1": GOTT}, "flags": ff_boyz}})
	out.append({"name": "wardens_of_the_dark_cells", "prep": {"detachments": {"1": "Shadowkeepers"}, "flags": ff_mega, "place": mega_south},
		"targets": mega_vs_guard, "weapons": klaw})
	out.append({"name": "assemblage_of_might", "prep": {"detachments": {"1": "Auric Champions"},
			"flags": {"U_DEFF_DREAD_A": {"cus11e_dreadful_foe_of": 1}}},
		"targets": {"U_BLADE_CHAMPION_A": "U_DEFF_DREAD_A"}})
	out.append({"name": "on_gilded_wings", "prep": {"detachments": {"1": "Lions of the Emperor"}, "active_player": 2},
		"use": {"fight_phase_end": {"id": "cus11e_rule_on_gilded_wings", "target": "U_ALLARUS_CUSTODIANS_A"}}})
	out.append({"name": "moritoi_ancients", "prep": {"detachments": {"1": "Might of the Moritoi"}, "wounds": {"U_CONTEMPTOR_A": 5}},
		"targets": {"U_CONTEMPTOR_A": "U_MEGANOBZ_A"}})
	out.append({"name": "magna_imperator", "prep": {"detachments": {"1": EC}}})
	# ── datasheet abilities ──
	out.append({"name": "deft_parry", "prep": {"detachments": {"1": GOTT}, "flags": {"U_WARBOSS_A": {"fights_first": true, "charged_this_turn": true}}},
		"targets": {"U_WARBOSS_A": "U_VIGILATORS_A"}})
	var allarus_by_dread := {"U_ALLARUS_CUSTODIANS_A": {"x": 10.5, "y": 26.2, "dx": 1.8}}
	out.append({"name": "slayer_of_tyrants", "prep": {"detachments": {"1": GOTT}, "place": allarus_by_dread},
		"targets": {"U_ALLARUS_CUSTODIANS_A": "U_DEFF_DREAD_A"}})
	out.append({"name": "impenetrable_defence", "prep": {"detachments": {"1": GOTT}},
		"targets": {"U_CUSTODIAN_GUARD_A": "U_BOYZ_B"}})
	for ab in ["Quicksilver Execution", "Death Blow", "Dread Foe", "Reap a Terrible Tally", "Stand Vigil"]:
		out.append({"name": "ability_" + str(ab).to_lower().replace(" ", "_"), "prep": {"detachments": {"1": GOTT},
				"abilities": {"U_CUSTODIAN_GUARD_A": [ab]}, "flags": {"U_CUSTODIAN_GUARD_A": {"charged_this_turn": true}}},
			"targets": {"U_CUSTODIAN_GUARD_A": "U_BOYZ_B"}})
	# Captain-General (aura) + Moment Shackle: Trajann beside the Boyz, 3.8" from Custodian Guard A.
	var trajann_by_boyz := {"U_TRAJANN_A": {"x": 26.8, "y": 28.9}}
	out.append({"name": "moment_shackle_attacks_captain_general", "prep": {"detachments": {"1": GOTT}, "place": trajann_by_boyz},
		"targets": {"U_TRAJANN_A": "U_BOYZ_B"},
		"use": {"phase_start": {"id": "cus11e_ab_moment_shackle", "target": "U_TRAJANN_A", "variant": "attacks"}}})
	# (The Meganobz' AP-2 Power Klaw against Trajann south of Custodian Guard A.)
	var south_of_mega := func(uid: String) -> Dictionary: return {"U_MEGANOBZ_A": mega_south.U_MEGANOBZ_A, uid: {"x": 22.0, "y": 35.3}}
	out.append({"name": "moment_shackle_invuln", "prep": {"detachments": {"1": GOTT}, "place": south_of_mega.call("U_TRAJANN_A"), "flags": ff_mega},
		"targets": {"U_MEGANOBZ_A": "U_TRAJANN_A"}, "weapons": klaw,
		"use": {"phase_start": {"id": "cus11e_ab_moment_shackle", "target": "U_TRAJANN_A", "variant": "invuln"}}})
	# Sword of the Throne: the Blade Champion's mark was destroyed (the Gretchin) -> a new mark.
	out.append({"name": "sword_of_the_throne", "prep": {"detachments": {"1": GOTT}, "alive": {"U_GRETCHIN_C": 0},
			"flags": {"U_BLADE_CHAMPION_A": {"cus11e_ab_mark": "U_GRETCHIN_C"}}},
		"targets": {"U_BLADE_CHAMPION_A": "U_DEFF_DREAD_A"},
		"use": {"phase_start": {"id": "cus11e_ab_sword_of_the_throne", "target": "U_BLADE_CHAMPION_A"}}})
	out.append({"name": "neutronium_cascade_mine", "prep": {"detachments": {"1": GOTT}, "abilities": {"U_CUSTODIAN_GUARD_A": ["Neutronium Cascade Mine"]}},
		"use": {"phase_start": {"id": "cus11e_ab_neutronium_cascade_mine", "target": "U_CUSTODIAN_GUARD_A"}}})
	out.append({"name": "take_wing", "prep": {"detachments": {"1": GOTT}, "active_player": 2, "abilities": {"U_ALLARUS_CUSTODIANS_A": ["Take Wing"]}},
		"use": {"fight_phase_end": {"id": "cus11e_ab_take_wing", "target": "U_ALLARUS_CUSTODIANS_A"}}})
	out.append({"name": "infernus_firebombs", "prep": {"detachments": {"1": GOTT}, "active_player": 2, "abilities": {"U_CUSTODIAN_GUARD_B": ["Infernus Firebombs"]}},
		"use": {"fight_phase_end": {"id": "cus11e_ab_infernus_firebombs", "target": "U_CUSTODIAN_GUARD_B"}}})
	for ab in ["Living Fortress", "Unyielding Ancient"]:
		out.append({"name": "ability_" + str(ab).to_lower().replace(" ", "_"), "prep": {"detachments": {"1": GOTT},
				"abilities": {"U_CUSTODIAN_GUARD_A": [ab]}, "flags": ff_mega, "place": mega_south},
			"targets": mega_vs_guard, "weapons": klaw})
	out.append({"name": "praesidium_shield", "prep": {"detachments": {"1": GOTT}, "place": south_of_mega.call("U_SHIELD_CAPTAIN_A"), "flags": ff_mega},
		"targets": {"U_MEGANOBZ_A": "U_SHIELD_CAPTAIN_A"}, "weapons": klaw})
	# ── enhancements ──
	out.append({"name": "bane_of_abominations", "prep": {"detachments": {"1": GOTT}, "enhancements": {"U_BLADE_CHAMPION_A": ["Bane of Abominations"]}},
		"targets": {"U_BLADE_CHAMPION_A": "U_DEFF_DREAD_A"}})
	out.append({"name": "eagles_eye", "prep": {"detachments": {"1": GOTT}, "place": south_of_mega.call("U_SHIELD_CAPTAIN_A"), "flags": ff_mega,
			"enhancements": {"U_SHIELD_CAPTAIN_A": ["Eagle's Eye"]}},
		"targets": {"U_MEGANOBZ_A": "U_SHIELD_CAPTAIN_A"}, "weapons": klaw,
		"use": {"enemy_targets_unit_fight": {"id": "cus11e_rule_enh_eagles_eye", "target": "U_SHIELD_CAPTAIN_A"}}})
	out.append({"name": "flawless_bladework", "prep": {"detachments": {"1": "Dread Host"}, "enhancements": {"U_BLADE_CHAMPION_A": ["Flawless Bladework"]}},
		"targets": {"U_BLADE_CHAMPION_A": "U_DEFF_DREAD_A"}})
	out.append({"name": "auric_exemplar", "prep": {"detachments": {"1": "Dread Host"}, "enhancements": {"U_BLADE_CHAMPION_A": ["Auric Exemplar"]}},
		"targets": {"U_BLADE_CHAMPION_A": "U_DEFF_DREAD_A"}})
	out.append({"name": "hall_of_armouries", "prep": {"detachments": {"1": EC}, "enhancements": {"U_BLADE_CHAMPION_A": ["From the Hall of Armouries"]}},
		"targets": {"U_BLADE_CHAMPION_A": "U_DEFF_DREAD_A"}})
	out.append({"name": "radiant_mantle", "prep": {"detachments": {"1": EC}, "flags": ff_boyz, "enhancements": {"U_CUSTODIAN_GUARD_A": ["Radiant Mantle"]}},
		"targets": {"U_BOYZ_B": "U_CUSTODIAN_GUARD_A"}})
	out.append({"name": "edge_of_the_blade", "prep": {"detachments": {"1": "Emissaries Imperatus"}, "enhancements": {"U_BLADE_CHAMPION_A": ["Edge of the Blade"]},
			"flags": {"U_BLADE_CHAMPION_A": {"charged_this_turn": true}}},
		"targets": {"U_BLADE_CHAMPION_A": "U_DEFF_DREAD_A"}})
	# Unstoppable Destroyer: the 3.3" pile-in is legal with the 4" move (control: refused).
	out.append({"name": "unstoppable_destroyer_pile_in", "prep": {"detachments": {"1": "Shadowkeepers"}, "place": lw_place, "flags": lw_flags,
			"enhancements": {"U_CUSTODIAN_GUARD_A": ["Unstoppable Destroyer"]}},
		"step": {"pile_in": {"U_CUSTODIAN_GUARD_A": {"select": false, "inches": 4.0}}}})
	out.append({"name": "pile_in_cap_control", "prep": {"detachments": {"1": "Shadowkeepers"}, "place": lw_place, "flags": lw_flags},
		"step": {"pile_in": {"U_CUSTODIAN_GUARD_A": {"select": false, "inches": 4.0}}}})
	# ... and any consolidation mode (the objective mode while engaged: the EMPEROR'S DOMAIN board;
	# control: emperors_domain_declined).
	out.append({"name": "unstoppable_destroyer_consolidate", "prep": {"detachments": {"1": "Shadowkeepers"}, "place": mega_south,
			"alive": {"U_BOYZ_B": 0}, "wounds": {"U_MEGANOBZ_A": 50}, "enhancements": {"U_CUSTODIAN_GUARD_A": ["Unstoppable Destroyer"]}},
		"step": {"consolidate": {"U_CUSTODIAN_GUARD_A": {"select": false, "inches": 0.5, "toward": "objective", "mode": "objective"}}}})
	out.append({"name": "genalchemic_warding", "prep": {"detachments": {"1": "Shadowkeepers"}, "flags": ff_mega, "place": mega_south,
			"enhancements": {"U_CUSTODIAN_GUARD_A": ["Genalchemic Warding"]}},
		"targets": mega_vs_guard, "weapons": klaw})
	out.append({"name": "memento_moritoi", "prep": {"detachments": {"1": "Might of the Moritoi"}, "enhancements": {"U_BLADE_CHAMPION_A": ["Memento Moritoi"]}},
		"targets": {"U_BLADE_CHAMPION_A": "U_DEFF_DREAD_A"}})
	out.append({"name": "augury_uplink", "prep": {"detachments": {"1": "Might of the Moritoi"}, "flags": ff_mega, "place": mega_south,
			"enhancements": {"U_CUSTODIAN_GUARD_A": ["Augury Uplink"]}},
		"targets": mega_vs_guard, "weapons": klaw})
	out.append({"name": "oblivion_knight", "prep": {"detachments": {"1": "Null Maiden Vigil"}, "enhancements": {"U_BLADE_CHAMPION_A": ["Oblivion Knight"]},
			"flags": {"U_DEFF_DREAD_A": {"battle_shocked": true}}},
		"targets": {"U_BLADE_CHAMPION_A": "U_DEFF_DREAD_A"}})
	out.append({"name": "emperors_light", "prep": {"detachments": {"1": GOTT}, "enhancements": {"U_BLADE_CHAMPION_A": ["Emperor's Light"]},
			"weapons_add": {"U_BLADE_CHAMPION_A": [{"name": "Emperor's Light", "type": "Melee", "range": "Melee", "attacks": "3", "weapon_skill": "2",
				"strength": "5", "ap": "-2", "damage": "2", "special_rules": "extra attacks", "abilities": [{"id": "extra_attacks"}], "granted_by": "Emperor's Light"}]}},
		"targets": {"U_BLADE_CHAMPION_A": "U_DEFF_DREAD_A"}, "weapons": {"U_BLADE_CHAMPION_A": "Emperor's Light"}})
	out.append({"name": "pareldors_caducatrix", "prep": {"detachments": {"1": "Aquilan Shield"}, "wounds": {"U_BLADE_CHAMPION_A": 2},
			"enhancements": {"U_BLADE_CHAMPION_A": ["Pareldor's Caducatrix"]}},
		"use": {"cus11e_phase_start": {"id": "cus11e_rule_enh_caducatrix", "target": "U_BLADE_CHAMPION_A"}}})
	out.append({"name": "inspirational_exemplar", "prep": {"detachments": {"1": "Auric Champions"},
			"enhancements": {"U_BLADE_CHAMPION_A": ["Inspirational Exemplar"]}, "flags": {"U_CUSTODIAN_GUARD_A": {"battle_shocked": true}}},
		"use": {"cus11e_phase_start": {"id": "cus11e_rule_enh_inspirational_exemplar", "target": "U_CUSTODIAN_GUARD_A"}}})
	# Superior Creation: the Blade Champion (1 wound left) destroyed by the Deff Dread (Fights First);
	# at the end of the phase (the exit to SCORING) it rolls its 2+ to be set back up.
	out.append({"name": "superior_creation", "exit": true, "prep": {"detachments": {"1": "Auric Champions"}, "wounds": {"U_BLADE_CHAMPION_A": 1},
			"enhancements": {"U_BLADE_CHAMPION_A": ["Superior Creation"]}, "flags": {"U_DEFF_DREAD_A": {"fights_first": true, "charged_this_turn": true}}},
		"targets": {"U_DEFF_DREAD_A": "U_BLADE_CHAMPION_A"}})
	# The end of the phase for a stratagem / ka'tah / rule flag set in it (expiry on the exit).
	out.append({"name": "fight_exit_expiry", "exit": true, "prep": {"detachments": {"1": GOTT}},
		"targets": {"U_CUSTODIAN_GUARD_A": "U_BOYZ_B"},
		"use": {"fight_phase_start": [{"id": "cus11e_katah_dacatarai", "target": "U_CUSTODIAN_GUARD_A"}, {"id": CSV_SOH, "target": "U_VIGILATORS_A"}],
			"unit_selected_to_fight": {"id": "cus11e_rule_martial_mastery", "target": "U_CUSTODIAN_GUARD_A"}}})
	# Aegis of the Emperor (FNP 5+ vs mortal wounds) / Daughters of the Abyss (FNP 3+ vs psychic
	# attacks): the Warboss given a test weapon with [DEVASTATING WOUNDS] / [PSYCHIC].
	var test_klaw := {"name": "Test Klaw", "type": "Melee", "range": "Melee", "attacks": "8", "weapon_skill": "2", "strength": "8",
		"ap": "-1", "damage": "2", "granted_by": "parity test"}  # granted_by: carried by every model (RulesEngine.get_unit_melee_weapons)
	var dev_klaw: Dictionary = test_klaw.duplicate()
	dev_klaw["special_rules"] = "devastating wounds"
	dev_klaw["abilities"] = [{"id": "devastating_wounds"}]
	var psy_klaw: Dictionary = test_klaw.duplicate()
	psy_klaw["special_rules"] = "psychic"
	psy_klaw["abilities"] = [{"id": "psychic"}]
	out.append({"name": "aegis_of_the_emperor", "prep": {"detachments": {"1": GOTT}, "place": {"U_WARBOSS_A": {"x": 22.0, "y": 33.3}},
			"flags": {"U_WARBOSS_A": {"fights_first": true, "charged_this_turn": true}}, "weapons_add": {"U_WARBOSS_A": [dev_klaw]}},
		"targets": {"U_WARBOSS_A": "U_CUSTODIAN_GUARD_A"}, "weapons": {"U_WARBOSS_A": "Test Klaw"}})
	out.append({"name": "daughters_of_the_abyss", "prep": {"detachments": {"1": GOTT},
			"flags": {"U_WARBOSS_A": {"fights_first": true, "charged_this_turn": true}}, "weapons_add": {"U_WARBOSS_A": [psy_klaw]}},
		"targets": {"U_WARBOSS_A": "U_VIGILATORS_A"}, "weapons": {"U_WARBOSS_A": "Test Klaw"}})
	# PSYCHIC NULL (Aura): the Blade Champion (no Daughters of the Abyss itself) within 6" of the
	# Vigilators: FNP 5+ against the Warboss' [PSYCHIC] test weapon.
	out.append({"name": "psychic_null_aura", "prep": {"detachments": {"1": GOTT}, "place": {"U_WARBOSS_A": {"x": 12.0, "y": 33.3}},
			"flags": {"U_WARBOSS_A": {"fights_first": true, "charged_this_turn": true}}, "weapons_add": {"U_WARBOSS_A": [psy_klaw]}},
		"targets": {"U_WARBOSS_A": "U_BLADE_CHAMPION_A"}, "weapons": {"U_WARBOSS_A": "Test Klaw"}})
	# BLINDING LIGHT (Auriferous Orb, Emissaries Imperatus): set in the Custodes' Shooting phase, the
	# blinded Boyz' melee attacks against the Orb player's units have -1 to hit "until the start of
	# that player's next turn" (the flag the Orb writes).
	out.append({"name": "blinding_light_melee", "prep": {"detachments": {"1": "Emissaries Imperatus"},
			"flags": {"U_BOYZ_B": {"fights_first": true, "charged_this_turn": true, "cus11e_blinding_light_by": 1}}},
		"targets": {"U_BOYZ_B": "U_CUSTODIAN_GUARD_A"}})
	# ── core flows with Custodes units ──
	out.append({"name": "counter_offensive", "prep": {"detachments": {"1": GOTT}, "active_player": 2},
		"targets": {"U_BOYZ_B": "U_CUSTODIAN_GUARD_A"}, "co": "U_CUSTODIAN_GUARD_A"})
	out.append({"name": "epic_challenge", "prep": {"detachments": {"1": GOTT}},
		"targets": {"U_BLADE_CHAMPION_A": "U_DEFF_DREAD_A"}, "epic": "U_BLADE_CHAMPION_A"})
	if _only != "":
		return out.filter(func(c): return str(c.name) == _only)
	return out

# ── run ──────────────────────────────────────────────────────────────────

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[FightCustodesGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	GameConstants.edition = 11
	GS = root.get_node("GameState")
	PM = root.get_node("PhaseManager")
	SM = root.get_node("StratagemManager")
	GEL = root.get_node_or_null("GameEventLog")
	RE = load("res://autoloads/RulesEngine.gd")
	CusAbilities = load("res://scripts/codex/custodes/CustodesAbilities.gd")
	CusDets = load("res://scripts/codex/custodes/CustodesDetachments.gd")
	CusCodex = load("res://scripts/codex/custodes/CustodesCodex11e.gd")
	CusKatah = load("res://scripts/codex/custodes/CustodesKatah.gd")
	CusEnh = load("res://scripts/codex/custodes/CustodesEnhancements.gd")
	if GEL != null:
		GEL.entry_added.connect(func(text, _kind): _log_lines.append(str(text)))
	var ai = root.get_node_or_null("AIPlayer")
	if ai != null:
		ai.enabled = false
	var ss = root.get_node_or_null("SettingsService")
	if ss != null:
		ss.auto_allocate_wounds = true
	var cases: Array = []
	for c in _cases():
		var rec := _run_case(c)
		cases.append(rec)
		_print_summary(rec)
	RE.set_test_seed(-1)
	var out := {"header": Lib.header("fight_custodes", {"format": "w40k-fight-custodes-goldens", "format_version": 1,
		"fixture": FX, "test_seed": TEST_SEED, "auto_allocate_wounds": true}), "cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[FightCustodesGoldens] wrote %s (%d cases)" % [_out_path, cases.size()])
	return 0

func _print_summary(rec: Dictionary) -> void:
	print("[FightCustodesGoldens] case %s: %d actions, phase_done=%s" % [rec.name, rec.steps.size(), str(rec.phase_done)])
	for s in rec.steps:
		var a: Dictionary = s.action
		var extra := ""
		if str(a.type) in ["USE_WINDOW_STRATAGEM", "USE_STRATAGEM", "DECLINE_WINDOW_STRATAGEM"]:
			extra = "%s %s %s %s" % [str(a.get("window_id", "")), str(a.get("stratagem_id", "")), str(a.get("target_unit_id", "")), str(a.get("context", ""))]
		elif a.has("unit_id"):
			extra = str(a.unit_id)
		var w: Dictionary = s.digest.window
		var wtxt := ""
		if not w.is_empty():
			wtxt = " | window %s P%d offers %s" % [w.window_id, w.player, str(w.offers.map(func(o): return "%s%s" % [o.stratagem_id, str(o.targets)]))]
		print("    %s %s ok=%s %s%s" % [str(a.type), extra, str(s.success), ("err=" + s.error) if not s.success else "", wtxt])

func _stage_fixture(fixture: String) -> bool:
	var slm = root.get_node("SaveLoadManager")
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(slm.save_directory))
	for ext in [".w40ksave", ".meta"]:
		var src = "res://tests/saves/" + fixture + ext
		if FileAccess.file_exists(src):
			DirAccess.copy_absolute(ProjectSettings.globalize_path(src), ProjectSettings.globalize_path(slm.save_directory + fixture + ext))
	return slm.load_game(fixture)

func _apply_prep(prep: Dictionary) -> void:
	if prep.has("active_player"):
		GS.state.meta["active_player"] = int(prep.active_player)
	var dets: Dictionary = prep.get("detachments", {})
	for p in dets:
		GS.state.factions[str(p)]["detachment"] = str(dets[p])
		SM.load_faction_stratagems_for_player(int(p))
	var cps: Dictionary = prep.get("cp", {})
	for p in cps:
		GS.state.players[str(p)]["cp"] = int(cps[p])
	var place: Dictionary = prep.get("place", {})
	for uid in place:
		var spec: Dictionary = place[uid]
		var models: Array = GS.state.units[uid].get("models", [])
		for i in range(models.size()):
			if i < int(spec.get("n", models.size())):
				models[i]["position"] = {"x": (float(spec.x) + i * float(spec.get("dx", 1.0))) * PX, "y": (float(spec.y) + i * float(spec.get("dy", 0.0))) * PX}
	var positions: Dictionary = prep.get("positions", {})
	for uid in positions:
		var pl: Array = positions[uid]
		var pms: Array = GS.state.units[uid].get("models", [])
		for i in range(mini(pl.size(), pms.size())):
			pms[i]["position"] = {"x": float(pl[i][0]) * PX, "y": float(pl[i][1]) * PX}
	var flags: Dictionary = prep.get("flags", {})
	for uid in flags:
		var f: Dictionary = GS.state.units[uid].get("flags", {})
		for k in flags[uid]:
			f[k] = flags[uid][k]
		GS.state.units[uid]["flags"] = f
	var alive: Dictionary = prep.get("alive", {})
	for uid in alive:
		var ms: Array = GS.state.units[uid].get("models", [])
		for i in range(ms.size()):
			if i >= int(alive[uid]):
				ms[i]["alive"] = false
				ms[i]["current_wounds"] = 0
	var wounds: Dictionary = prep.get("wounds", {})
	for uid in wounds:
		for m in GS.state.units[uid].get("models", []):
			if m.get("alive", true):
				m["current_wounds"] = int(wounds[uid])
	var kws: Dictionary = prep.get("keywords", {})
	for uid in kws:
		var kmeta: Dictionary = GS.state.units[uid].get("meta", {})
		var kl: Array = kmeta.get("keywords", [])
		for k in kws[uid]:
			if not str(k) in kl:
				kl.append(str(k))
		kmeta["keywords"] = kl
	var abilities: Dictionary = prep.get("abilities", {})
	for uid in abilities:
		var meta: Dictionary = GS.state.units[uid].get("meta", {})
		var abs: Array = meta.get("abilities", [])
		for name in abilities[uid]:
			abs.append({"name": str(name), "type": "Datasheet", "description": ""})
		meta["abilities"] = abs
		GS.state.units[uid]["meta"] = meta
	# meta.enhancements (CustodesEnhancements.unit_enhancements reads strings or {name}).
	var enh: Dictionary = prep.get("enhancements", {})
	for uid in enh:
		var emeta: Dictionary = GS.state.units[uid].get("meta", {})
		var el: Array = emeta.get("enhancements", [])
		for name in enh[uid]:
			el.append(str(name))
		emeta["enhancements"] = el
		GS.state.units[uid]["meta"] = emeta
	# A weapon the list build grants (Emperor's Light).
	var wadd: Dictionary = prep.get("weapons_add", {})
	for uid in wadd:
		var wmeta: Dictionary = GS.state.units[uid].get("meta", {})
		var wl: Array = wmeta.get("weapons", [])
		for w in wadd[uid]:
			wl.append(w.duplicate(true))
		wmeta["weapons"] = wl
		GS.state.units[uid]["meta"] = wmeta

func _run_case(c: Dictionary) -> Dictionary:
	_stage_fixture(FX)
	GameConstants.edition = 11
	SM._usage_history = {"1": [], "2": []}
	SM.active_effects = []
	GS.state.players["1"]["cp"] = 6
	GS.state.players["2"]["cp"] = 6
	RE.set_test_seed(TEST_SEED)
	PM.transition_to_phase(PHASE_COMMAND)
	_apply_prep(c.get("prep", {}))
	var pre_counter := _counter()
	_log_lines = []
	_evidence_strings = {}
	_probe_strings = {}
	PM.transition_to_phase(PHASE_FIGHT)
	var phase = PM.get_current_phase_instance()
	_phase_done = false
	if phase.phase_completed.is_connected(PM._on_phase_completed):
		phase.phase_completed.disconnect(PM._on_phase_completed)
	phase.phase_completed.connect(func(): _on_completed(phase))
	_dice_seen = phase.dice_log.size()
	# The dice blocks the phase reports (FightPhase.dice_rolled; the batch / fast-roll paths
	# return them in the result instead of dice_log) — from the first action on.
	_signal_dice = []
	phase.dice_rolled.connect(func(db): _signal_dice.append(db))
	var rec := {"name": str(c.name), "fixture": FX, "prep": c.get("prep", {}).duplicate(true), "use": c.get("use", {}).duplicate(true),
		"targets": c.get("targets", {}), "weapons": c.get("weapons", {}), "test_seed": TEST_SEED,
		"rng_counter_before_fight": pre_counter, "entry": _digest(phase), "steps": []}
	var steps: Array = rec.steps
	var guard := 0
	while guard < MAX_STEPS and not _phase_done:
		guard += 1
		_maybe_ai_probe(phase, c, rec)
		var actions: Array = _next_actions(phase, c)
		if actions.is_empty():
			break
		for action in actions:
			if str(action.get("type", "")) == "BATCH_FIGHT_ACTIONS":
				_probe_attack(action.sub_actions[0])
			var r: Dictionary = phase.execute_action(action.duplicate(true))
			var step := {"action": action, "success": bool(r.get("success", false)),
				"error": str(r.get("error", "")), "errors": r.get("errors", []), "digest": _digest(phase)}
			steps.append(step)
			if _phase_done:
				break
	rec["phase_done"] = _phase_done
	# The end of the phase (PhaseManager.transition_to_phase FIGHT -> SCORING): the Fight phase's
	# exit (stratagem / ka'tah / detachment expiry) and PhaseManager's Superior Creation roll.
	if bool(c.get("exit", false)) and _phase_done:
		PM.transition_to_phase(PHASE_SCORING)
		var eu := {}
		for uid in GS.state.units:
			var u: Dictionary = GS.state.units[uid]
			var ms: Array = []
			for m in u.get("models", []):
				ms.append({"alive": m.get("alive", true), "current_wounds": m.get("current_wounds", null), "position": m.get("position", null)})
			eu[str(uid)] = {"models": ms, "flags": u.get("flags", {}).duplicate(true)}
		rec["exit"] = {"units": eu, "cp": {"1": int(GS.state.players["1"].cp), "2": int(GS.state.players["2"].cp)},
			"rng_counter": _counter(), "phase": int(GS.state.meta.phase)}
	var log_lines: Array = _log_lines.duplicate()
	var strings: Array = _evidence_strings.keys()
	strings.sort()
	var probes: Array = _probe_strings.keys()
	probes.sort()
	rec["evidence"] = {"log": log_lines, "dice_strings": strings, "probes": probes}
	root.remove_child(phase) if phase.get_parent() == root else null
	return rec

func _sid_for(player: int, csv: String) -> String:
	for s in SM.get_faction_stratagems_for_player(player):
		if str(s.get("csv_id", "")) == csv:
			return str(s.id)
	return ""

func _queue(c: Dictionary, wid: String) -> Array:
	if not c.has("_q"):
		c["_q"] = {}
	if not c._q.has(wid):
		var raw = c.get("use", {}).get(wid, [])
		var arr: Array = raw if raw is Array else [raw]
		var q: Array = []
		for s in arr:
			q.append(s if s is Dictionary else {"id": str(s)})
		c._q[wid] = q
	return c._q[wid]

## The USE action(s) for the window's first queued spec when its stratagem / ability / rule
## offer (and the spec's target) is on offer; [] = decline.
func _window_use(phase, c: Dictionary, pend: Dictionary) -> Array:
	var wid := str(pend.get("window_id", ""))
	var player := int(pend.get("player", 0))
	var q: Array = _queue(c, wid)
	if q.is_empty():
		return []
	var spec: Dictionary = q[0]
	for o in pend.get("offers", []):
		var sid := str(o.get("stratagem_id", ""))
		var csv := str(SM.get_stratagem(sid).get("csv_id", ""))
		if str(spec.id) != sid and str(spec.id) != csv:
			continue
		var t0: Dictionary = {}
		for t in o.get("targets", []):
			if not spec.has("target") or str(t.get("unit_id", "")) == str(spec.target):
				t0 = t
				break
		if t0.is_empty():
			continue
		q.pop_front()
		var use := {"type": "USE_WINDOW_STRATAGEM", "player": player, "window_id": wid, "stratagem_id": sid, "target_unit_id": str(t0.get("unit_id", ""))}
		var ctx := {}
		if spec.has("variant"):
			ctx["variant_id"] = str(spec.variant)
		elif bool(t0.get("require_variant", false)) and not t0.get("variants", []).is_empty():
			ctx["variant_id"] = str(t0.variants[0].get("id", ""))
		var sec = t0.get("secondary", null)
		if sec is Dictionary and not sec.get("options", []).is_empty():
			ctx["secondary_id"] = str(spec.get("secondary", sec.options[0].get("id", "")))
		if ctx.is_empty():
			return [use]
		var with_ctx := use.duplicate(true)
		with_ctx["context"] = ctx
		if bool(spec.get("bare", true)) and (bool(t0.get("require_variant", false)) or sec is Dictionary):
			return [use, with_ctx]
		return [with_ctx]
	return []

## The next action(s) of the scripted autoplay (FightPhase members, Godot's own queries).
## AI1's probe (INDOMITABLE GUARDIANS is offerable only in a running Fight phase): at the case's first
## pending window `ai_probe`, Godot's offers + ctx, AIDecisionMaker.decide_window_stratagem's answer
## (AI statics reset first) and the GameState it saw. The AI call must not touch the RNG or the state:
## both are checked, and the case fails loudly if it did.
func _maybe_ai_probe(phase, c: Dictionary, rec: Dictionary) -> void:
	var want := str(c.get("ai_probe", ""))
	if want == "" or rec.has("ai_probe") or not phase.has_pending_stratagem_window():
		return
	var pend: Dictionary = phase.get_pending_stratagem_window()
	if str(pend.get("window_id", "")) != want:
		return
	var counter := _counter()
	var before := JSON.stringify(GS.state)
	if DM == null:
		DM = load("res://scripts/AIDecisionMaker.gd")
	DM.reset_caches()
	DM.clear_all_plans()
	DM.clear_all_profiles()
	DM.reset_army_archetype_cache()
	var d: Dictionary = DM.decide_window_stratagem(int(pend.player), want, pend.get("offers", []).duplicate(true), pend.get("ctx", {}).duplicate(true))
	if _counter() != counter or JSON.stringify(GS.state) != before:
		push_error("[FightCustodesGoldens] %s: the AI probe changed the RNG counter or the state" % str(c.name))
	rec["ai_probe"] = {"step": (rec.steps as Array).size(), "player": int(pend.player), "window_id": want,
		"offers": JSON.parse_string(JSON.stringify(pend.get("offers", []))), "ctx": JSON.parse_string(JSON.stringify(pend.get("ctx", {}))),
		"ai_decision": JSON.parse_string(JSON.stringify(d)), "game_state": JSON.parse_string(JSON.stringify(GS.state)),
		"sequencer_11e": _sequencer_dict(phase)}

## FightPhase.sequencer_11e's members (the engine keeps the same names in phase_state.fight.sequencer_11e).
func _sequencer_dict(phase) -> Dictionary:
	var sq = phase.sequencer_11e
	if sq == null:
		return {}
	return JSON.parse_string(JSON.stringify({"active_player": sq.active_player, "picker": sq.picker, "step": sq.step,
		"fought": sq.fought, "engaged_at_step_start": sq.engaged_at_step_start, "passed": sq.passed}))

func _next_actions(phase, c: Dictionary) -> Array:
	if phase.has_pending_stratagem_window():
		var pend: Dictionary = phase.get_pending_stratagem_window()
		var used := _window_use(phase, c, pend)
		if not used.is_empty():
			return used
		return [{"type": "DECLINE_WINDOW_STRATAGEM", "player": int(pend.get("player", 0)), "window_id": str(pend.get("window_id", ""))}]
	if phase.awaiting_sweeping_advance and not phase.sweeping_advance_pending_units.is_empty():
		var su: Dictionary = phase.sweeping_advance_pending_units[0]
		return [{"type": "DECLINE_SWEEPING_ADVANCE", "unit_id": str(su.unit_id), "player": int(su.player)}]
	if phase.awaiting_acrobatic_escape and not phase.acrobatic_escape_pending_units.is_empty():
		var au: Dictionary = phase.acrobatic_escape_pending_units[0]
		return [{"type": "DECLINE_ACROBATIC_ESCAPE", "unit_id": str(au.unit_id), "player": int(au.player)}]
	if phase.awaiting_counter_offensive:
		var cop := int(phase.counter_offensive_player)
		if str(c.get("co", "")) != "" and not c.get("_co_done", false):
			c["_co_done"] = true
			return [{"type": "USE_COUNTER_OFFENSIVE", "unit_id": str(c.co), "player": cop}]
		return [{"type": "DECLINE_COUNTER_OFFENSIVE", "player": cop}]
	if int(phase.pile_in_step_11e) == int(phase.PileInStep11e.ACTIVE):
		var piler := int(phase.piling_in_player_11e)
		var st = _step_actions(phase, c, "pile_in", piler)
		if not st.is_empty():
			return st
		return [{"type": "END_PILE_IN", "player": piler}]
	if int(phase.consolidation_step_11e) == int(phase.ConsolidationStep11e.ACTIVE):
		var cons := int(phase.consolidating_player_11e)
		var st2 = _step_actions(phase, c, "consolidate", cons)
		if not st2.is_empty():
			return st2
		return [{"type": "END_CONSOLIDATION", "player": cons}]
	# An activation is open (SELECT_FIGHTER ran; its window, if any, is answered): attack with
	# the unit's chosen (else first by name) melee weapon at its chosen (else first) eligible
	# target, or skip it.
	var open_uid := str(phase.active_fighter_id)
	if open_uid != "":
		var p0 := int(GS.state.units.get(open_uid, {}).get("owner", GS.get_active_player()))
		if str(c.get("epic", "")) == open_uid and not c.get("_epic_done", false):
			c["_epic_done"] = true
			return [{"type": "USE_EPIC_CHALLENGE", "unit_id": open_uid, "player": p0}]
		var targets: Array = phase._get_eligible_melee_targets(open_uid).keys()
		targets.sort()
		var prefer := str(c.get("targets", {}).get(open_uid, ""))
		if prefer != "" and prefer in targets:
			targets = [prefer]
		var weapons: Array = []
		var by_model: Dictionary = RE.get_unit_melee_weapons(open_uid, GS.state)
		for mid in by_model:
			for w in by_model[mid]:
				if not str(w) in weapons:
					weapons.append(str(w))
		weapons.sort()
		var wpref := str(c.get("weapons", {}).get(open_uid, ""))
		if wpref != "" and wpref in weapons:
			weapons = [wpref]
		if targets.is_empty() or weapons.is_empty() or c.get("_tried", {}).has(open_uid):
			return [{"type": "SKIP_UNIT", "unit_id": open_uid, "player": p0}]
		if not c.has("_tried"):
			c["_tried"] = {}
		c._tried[open_uid] = true
		return [{"type": "BATCH_FIGHT_ACTIONS", "player": p0, "sub_actions": [
			{"type": "ASSIGN_ATTACKS", "unit_id": open_uid, "target_id": str(targets[0]), "weapon_id": str(weapons[0]), "attacking_models": [], "player": p0},
			{"type": "CONFIRM_AND_RESOLVE_ATTACKS", "player": p0},
			{"type": "ROLL_DICE", "player": p0, "payload": {"fast_roll": true}}]}]
	if phase.sequencer_11e != null:
		var sel = phase.sequencer_11e.peek_selection(GS.state)
		if not sel.get("done", true) and not sel.get("candidates", []).is_empty():
			# S panel stratagems (USE_STRATAGEM) before the first unit is selected to fight.
			if not c.get("panel", []).is_empty() and not c.get("_panel_done", false):
				c["_panel_done"] = true
				var acts: Array = []
				for p in c.panel:
					acts.append({"type": "USE_STRATAGEM", "player": int(p.player), "stratagem_id": _sid_for(int(p.player), str(p.csv)), "target_unit_id": str(p.target)})
				return acts
			var cands: Array = sel.candidates.duplicate()
			cands.sort()
			return [{"type": "SELECT_FIGHTER", "unit_id": str(cands[0]), "player": int(sel.player)}]
	return [{"type": "END_FIGHT", "player": int(GS.get_active_player())}]

## The Pile In / Consolidate step spec of `kind` for `player`'s half: select the unit
## (CUS11E_SELECT_*_UNIT, its window answered by `use`), then one move.
func _step_actions(phase, c: Dictionary, kind: String, player: int) -> Array:
	var specs: Dictionary = c.get("step", {}).get(kind, {})
	if not c.has("_moved"):
		c["_moved"] = {}
	for uid in specs:
		var spec: Dictionary = specs[uid]
		if int(GS.state.units[uid].get("owner", 0)) != player or c._moved.has(kind + ":" + uid):
			continue
		if bool(spec.get("select", false)) and not phase.cus11e_step_unit_asked(kind, uid) and not c._moved.has("select:" + kind + ":" + uid):
			c._moved["select:" + kind + ":" + uid] = true
			var t := "CUS11E_SELECT_PILE_IN_UNIT" if kind == "pile_in" else "CUS11E_SELECT_CONSOLIDATION_UNIT"
			return [{"type": t, "unit_id": uid, "player": player}]
		c._moved[kind + ":" + uid] = true
		var t2 := "PILE_IN" if kind == "pile_in" else "CONSOLIDATE"
		var mv := _toward_action(t2, uid, player, float(spec.get("inches", 1.0)), str(spec.get("toward", "enemy")))
		if spec.has("mode"):
			mv["chosen_mode"] = str(spec.mode)  # FightPhase._validate_consolidate_11e: a free mode choice (Unstoppable Destroyer)
		return [mv]
	return []

## The unit translated as one (formation kept, so no model overlaps another): towards the
## nearest enemy model of any of its models (by up to `inches`, stopping just short of base
## contact) or towards the nearest objective's centre from its centroid (stopping 0.5" short).
func _toward_action(kind: String, uid: String, player: int, inches: float, toward: String) -> Dictionary:
	var meas = root.get_node("Measurement")
	var movements := {}
	var models: Array = GS.state.units[uid].get("models", [])
	var live: Array = []
	var centroid := Vector2.ZERO
	for i in range(models.size()):
		var m = models[i]
		if m.get("alive", true) and m.get("position", null) != null:
			live.append(i)
			centroid += Vector2(float(m.position.x), float(m.position.y))
	if live.is_empty():
		return {"type": kind, "unit_id": uid, "player": player, "movements": movements}
	centroid /= float(live.size())
	var dir := Vector2.ZERO
	var room := 0.0
	if toward == "objective":
		var best := INF
		for obj in GS.state.get("board", {}).get("objectives", []):
			var op = obj.get("position")
			var ov: Vector2 = op if op is Vector2 else Vector2(float(op.x), float(op.y))
			if centroid.distance_to(ov) < best:
				best = centroid.distance_to(ov)
				dir = (ov - centroid).normalized()
		room = best / PX - 0.5
	else:
		var best2 := INF
		for i in live:
			var m = models[i]
			var p := Vector2(float(m.position.x), float(m.position.y))
			var r := float(meas.base_radius_px(int(m.get("base_mm", 32))))
			for eid in GS.state.units:
				var eu: Dictionary = GS.state.units[eid]
				if int(eu.get("owner", 0)) == player:
					continue
				for em in eu.get("models", []):
					if not em.get("alive", true) or em.get("position", null) == null:
						continue
					var ep := Vector2(float(em.position.x), float(em.position.y))
					var gap := (p.distance_to(ep) - r - float(meas.base_radius_px(int(em.get("base_mm", 32))))) / PX
					if gap < best2:
						best2 = gap
						dir = (ep - p).normalized()
		room = best2 - 0.02
	var step := minf(inches, room)
	if dir == Vector2.ZERO or step <= 0.0:
		return {"type": kind, "unit_id": uid, "player": player, "movements": movements}
	for i in live:
		var m = models[i]
		movements[str(i)] = Vector2(float(m.position.x), float(m.position.y)) + dir * step * PX
	return {"type": kind, "unit_id": uid, "player": player, "movements": movements}

## PhaseManager._on_phase_completed (held): the Custodes phase_end window first
## (BasePhase.cus11e_open_phase_end_window); a window waiting for a decision keeps the phase
## open, and its resume completes the phase again.
func _on_completed(phase) -> void:
	if phase.cus11e_open_phase_end_window():
		return
	_phase_done = true

func _counter() -> int:
	return int(RE.RNGService._test_seed_counter)

## Coverage evidence for the passive rules (their sources are printed, not put in the dice
## blocks): Godot's own Custodes rule queries for the attack about to be made, read before the
## BATCH runs. Evidence only — never compared, never changes state.
func _probe_attack(assign: Dictionary) -> void:
	var a: Dictionary = GS.state.units.get(str(assign.unit_id), {})
	var t: Dictionary = GS.state.units.get(str(assign.target_id), {})
	var w: Dictionary = RE.get_weapon_profile(str(assign.weapon_id), GS.state)
	var strength := int(str(w.get("strength", "0")).to_int())
	var tough := int(t.get("meta", {}).get("stats", {}).get("toughness", 0))
	var out := []
	out.append(CusAbilities.attack_mods(a, t, w, true))
	out.append(CusAbilities.defence_mods(t, true))
	out.append(CusAbilities.incoming_wound_penalty_source(t, strength, tough))
	for m in t.get("models", []):
		if m.get("alive", true):
			out.append(CusAbilities.allocated_damage(2, t, m))
			break
	out.append(CusDets.hit_effects(a, t, true))
	out.append(CusDets.wound_effects(a, t, true, strength, tough))
	out.append(CusDets.melee_weapon_grants(a, t))
	out.append(CusEnh.melee_profile_bonus(a))
	out.append(CusCodex.hit_roll_effects(a, t, true))
	out.append(CusCodex.wound_roll_effects(a, t, true, strength, tough))
	var kh: Dictionary = CusKatah.melee_hit_effects(a, t)
	if bool(kh.get("reroll_ones", false)):
		out.append("Dacatarai")
	if bool(kh.get("minus_one", false)):
		out.append("Kaptaris")
	if CusKatah.rendax_lethal_hits(a, t):
		out.append("Rendax")
	if CusKatah.fnp_vs(t, false, true) > 0:
		out.append("Aegis of the Emperor: FNP %d+ vs mortal wounds" % CusKatah.fnp_vs(t, false, true))
	if CusKatah.fnp_vs(t, true, false) > 0:
		out.append("Daughters of the Abyss / Psychic Null: FNP %d+ vs psychic attacks" % CusKatah.fnp_vs(t, true, false))
	for x in out:
		var before := _evidence_strings.duplicate()
		_evidence_strings = {}
		_collect_strings(x)
		for k in _evidence_strings:
			_probe_strings[k] = true
		_evidence_strings = before

func _collect_strings(v) -> void:
	match typeof(v):
		TYPE_STRING, TYPE_STRING_NAME:
			if str(v) != "":
				_evidence_strings[str(v)] = true
		TYPE_DICTIONARY:
			for k in v:
				_collect_strings(v[k])
		TYPE_ARRAY:
			for x in v:
				_collect_strings(x)

func _digest(phase) -> Dictionary:
	var units := {}
	for uid in GS.state.units:
		var u: Dictionary = GS.state.units[uid]
		var models: Array = []
		for m in u.get("models", []):
			models.append({"alive": m.get("alive", true), "current_wounds": m.get("current_wounds", null), "position": m.get("position", null)})
		units[str(uid)] = {"models": models, "flags": u.get("flags", {}).duplicate(true)}
	var window := {}
	if phase.has_pending_stratagem_window():
		var pend: Dictionary = phase.get_pending_stratagem_window()
		var offers: Array = []
		for o in pend.get("offers", []):
			var tg: Array = []
			for t in o.get("targets", []):
				tg.append(str(t.get("unit_id", "")))
			offers.append({"stratagem_id": str(o.get("stratagem_id", "")), "targets": tg})
		window = {"window_id": str(pend.get("window_id", "")), "player": int(pend.get("player", 0)), "offers": offers}
	var dice: Array = []
	var dice_detail: Array = []
	for i in range(_dice_seen, phase.dice_log.size()):
		var d = phase.dice_log[i]
		if d is Dictionary:
			dice.append(str(d.get("context", "")))
			dice_detail.append({"context": str(d.get("context", "")), "threshold": d.get("threshold", null),
				"rolls_raw": d.get("rolls_raw", null), "successes": d.get("successes", null)})
			_collect_strings(d)
		else:
			dice.append("")
			dice_detail.append({})
	_dice_seen = phase.dice_log.size()
	var rolled: Array = []
	for d in _signal_dice:
		if d is Dictionary and d.has("rolls_raw"):
			rolled.append({"context": str(d.get("context", "")), "threshold": d.get("threshold", null),
				"rolls_raw": d.get("rolls_raw", null), "successes": d.get("successes", null)})
		_collect_strings(d)
	_signal_dice = []
	var members := {
		"active_fighter_id": str(phase.active_fighter_id),
		"units_that_fought": phase.units_that_fought.duplicate(),
		"current_selecting_player": int(phase.current_selecting_player),
		"awaiting_melee_saves": bool(phase.awaiting_melee_saves),
		"awaiting_sweeping_advance": bool(phase.awaiting_sweeping_advance),
		"awaiting_acrobatic_escape": bool(phase.awaiting_acrobatic_escape),
		"awaiting_counter_offensive": bool(phase.awaiting_counter_offensive),
		"pile_in_step_11e": int(phase.pile_in_step_11e),
		"consolidation_step_11e": int(phase.consolidation_step_11e),
	}
	return {"units": units, "cp": {"1": int(GS.state.players["1"].cp), "2": int(GS.state.players["2"].cp)},
		"window": window, "members": members, "dice": dice, "dice_detail": dice_detail, "dice_rolled": rolled, "rng_counter": _counter(), "phase_done": _phase_done,
		"phase": int(GS.state.meta.phase)}
