extends SceneTree

# Parity oracle for Orks / Adeptus Custodes rule effects in the MOVEMENT phase
# (session AI3, the same shape as Y6's export_charge_goldens.gd): Godot's real
# MovementPhase, entered through PhaseManager (COMMAND -> MOVEMENT) on the
# codex test saves, driven by MovementPhase.execute_action exactly as a player
# (or the network) drives it. Per case: a save fixture, data-only prep
# (detachments, CP, explicit model positions, flags, enhancements), the phase
# entry (phase completion held like the Godot tests' _no_phase_advance, the
# Custodes phase_end window of PhaseManager._on_phase_completed mirrored), and
# a deterministic autoplay to the end of the phase:
#   - a pending stratagem window: the case's `use` answer for that window id
#     (the named offer on the named target, once; with a secondary choice the
#     action is first sent WITHOUT it — the refusal is recorded — then with it),
#     else DECLINE_WINDOW_STRATAGEM;
#   - a Command Re-roll / ability re-roll: declined;
#   - Fire Overwatch / Rapid Ingress / Krump and Run / Scatter! prompts: declined;
#   - READIED BRAWLERS' assault disembark: SKIP_ASSAULT_DISEMBARK unless scripted;
#   - otherwise the case's next scripted intent (BEGIN_*, every model of a unit
#     staged by a delta in inches, CONFIRM_UNIT_MOVE, a raw action), then
#     END_MOVEMENT.
# Recorded: every action MovementPhase.execute_action ran (concrete, so the
# engine replays the same list), its success / error, and after each a digest:
# every unit's models (alive, current_wounds, position), flags and status, the
# players' CP, the pending stratagem window (id, player, offers + targets), the
# MovementPhase members the rules turn on (MEMBERS, active_moves included), the
# dice_log entries added, the RNG test-seed counter and whether the phase
# completed.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_movement_rule_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-movement-rule-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-movement-rule-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res:// (the save
# fixtures are staged into user://saves/ the way the Godot tests stage them).

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const PHASE_COMMAND := 6
const PHASE_MOVEMENT := 7
const PX := 40.0
const TEST_SEED := 4242
const MAX_STEPS := 200

## MovementPhase members compared after every action (the engine keeps them in phase_state.movement, same names).
const MEMBERS := ["active_moves", "_awaiting_reroll_decision", "_reroll_pending_unit_id", "_normal_moves_this_phase",
	"_awaiting_fire_overwatch", "_fire_overwatch_player", "_awaiting_rapid_ingress", "_rapid_ingress_player",
	"_ork11e_stm_opened", "_ork11e_reactive_move", "_ork11e_assault_disembark", "_ork11e_phase_end_windows_done",
	"_cus11e_ingress_asked"]

var _out_path := ""
var _allow_dirty := false
var _only := ""
var _frames := 0
var _done := false
var GS
var PM
var SM
var RE
var _phase_done := false
var _dice_seen := 0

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
		_out_path = "user://parity/godot-movement-rule-goldens.json"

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

## Models of `uid` in a row from (x0, y) px, `dx` px apart (the scenarios' reposition loops), as explicit positions.
func _row(uid: String, x0: float, y: float, dx: float, wrap: int = 0, dy: float = 0.0) -> Array:
	var out: Array = []
	var i := 0
	for m in GS.state.units[uid].get("models", []):
		if wrap > 0:
			out.append([x0 + float(i % wrap) * dx, y + float(int(i / wrap)) * dy])
		else:
			out.append([x0 + float(i) * dx, y])
		i += 1
	return out

func _cases() -> Array:
	var out: Array = []
	# DA JUMP (Weirdboy, movement_phase_start; ork11e_ab_da_jump): used, then the re-opened window declined.
	out.append({"name": "da_jump_used", "fixture": "ork11e_ab_move_start", "prep": {},
		"use": {"movement_phase_start": {"offer": "ork11e_ab_da_jump", "target": "U_WEIRDBOY_A"}}, "script": []})
	out.append({"name": "da_jump_declined", "fixture": "ork11e_ab_move_start", "prep": {}, "script": []})
	# MAKARI (movement_phase_start, rile up; ork11e_ab_makari).
	out.append({"name": "makari_used", "fixture": "ork11e_ab_move_start", "prep": {},
		"use": {"movement_phase_start": {"offer": "ork11e_ab_makari", "target": "U_GHAZGHKULL_THRAKA_A"}}, "script": []})
	# FUNGUS-FUEL INJECTION (War Horde, unit_selected_to_move): +2" move; the Warbikers then move 13".
	var ffi_prep := func(): return {"place": {"U_ALLARUS_CUSTODIANS_A": _row("U_ALLARUS_CUSTODIANS_A", 80.0, 1840.0, 72.0)}}
	out.append({"name": "fungus_fuel_injection_used", "fixture": "ork11e_orks_active", "prep_fn": ffi_prep,
		"use": {"unit_selected_to_move": {"offer": "faction_ork_war_horde_fungus_fuel_injection", "target": "U_WARBIKERS_A"}},
		"script": [{"begin": "normal", "unit": "U_WARBIKERS_A"}, {"stage": "U_WARBIKERS_A", "deltas": [[0.0, -13.0], [0.0, 13.0], [13.0, 0.0], [-13.0, 0.0], [9.2, 9.2], [-9.2, 9.2], [9.2, -9.2], [-9.2, -9.2]]}, {"confirm": "U_WARBIKERS_A"}]})
	# Declined: the same 13" stage is past M (12") and is refused; the unit then confirms in place.
	out.append({"name": "fungus_fuel_injection_declined", "fixture": "ork11e_orks_active", "prep_fn": ffi_prep,
		"script": [{"begin": "normal", "unit": "U_WARBIKERS_A"}, {"stage": "U_WARBIKERS_A", "deltas": [[0.0, -13.0], [0.0, 13.0], [13.0, 0.0], [-13.0, 0.0], [9.2, 9.2], [-9.2, 9.2], [9.2, -9.2], [-9.2, -9.2]]}, {"confirm": "U_WARBIKERS_A"}]})
	# 'ERE WE GO (Green Tide, unit_selected_to_move on an Advance): +2 to the Advance roll.
	var ewg_prep := func(): return {"detachments": {"1": "Green Tide"},
		"place": {"U_CUSTODIAN_GUARD_A": _row("U_CUSTODIAN_GUARD_A", 808.0, 1420.0, 72.0, 3, 72.0)}}
	out.append({"name": "ere_we_go_used", "fixture": "ork11e_orks_active", "prep_fn": ewg_prep,
		"use": {"unit_selected_to_move": {"offer": "faction_ork_green_tide_ere_we_go", "target": "U_BOYZ_B"}},
		"script": [{"begin": "advance", "unit": "U_BOYZ_B"}, {"stage": "U_BOYZ_B", "deltas": [[-3.0, 0.0], [3.0, 0.0], [0.0, -3.0], [0.0, 3.0]]}, {"confirm": "U_BOYZ_B"}]})
	out.append({"name": "ere_we_go_declined", "fixture": "ork11e_orks_active", "prep_fn": ewg_prep,
		"script": [{"begin": "advance", "unit": "U_BOYZ_B"}, {"stage": "U_BOYZ_B", "deltas": [[-3.0, 0.0], [3.0, 0.0], [0.0, -3.0], [0.0, 3.0]]}, {"confirm": "U_BOYZ_B"}]})
	# MIND MOSTLY ON THE MISSION (Taktikal Brigade, unit_selected_to_move on an Advance).
	out.append({"name": "mind_mostly_on_the_mission_used", "fixture": "ork11e_orks_active", "prep": {"detachments": {"1": "Taktikal Brigade"}},
		"use": {"unit_selected_to_move": {"offer": "faction_ork_taktikal_brigade_mind_mostly_on_the_mission", "target": "U_KOMMANDOS_A"}},
		"script": [{"begin": "advance", "unit": "U_KOMMANDOS_A"}, {"stage": "U_KOMMANDOS_A", "deltas": [[0.0, -2.0], [0.0, 2.0], [2.0, 0.0], [-2.0, 0.0], [0.0, -4.0], [0.0, 4.0], [4.0, 0.0], [-4.0, 0.0]]}, {"confirm": "U_KOMMANDOS_A"}]})
	# SCARPER! (Runt Swarm, enemy_ended_move): the Gretchin's reactive move after the Custodians' move.
	var scarper_prep := func():
		var pl := {"U_CUSTODIAN_GUARD_C": _row("U_CUSTODIAN_GUARD_C", 1400.0, 1480.0, 72.0), "U_RUNTHERD_A": [[1720.0, 2120.0]]}
		return {"detachments": {"2": "Runt Swarm"}, "place": pl}
	out.append({"name": "scarper_used", "fixture": "ork11e_orks_reactive", "prep_fn": scarper_prep,
		"use": {"enemy_ended_move": {"offer": "faction_ork_runt_swarm_scarper", "target": "U_GRETCHIN_C"}},
		"script": [{"begin": "normal", "unit": "U_CUSTODIAN_GUARD_C"}, {"stage": "U_CUSTODIAN_GUARD_C", "toward": "U_GRETCHIN_C", "inches": [2.0, 1.0, 3.0, 4.0, 5.0]}, {"confirm": "U_CUSTODIAN_GUARD_C"},
			{"stage": "U_GRETCHIN_C", "away_from": "U_CUSTODIAN_GUARD_C", "inches": [1.5, 1.0, 2.0], "player": 2}, {"confirm": "U_GRETCHIN_C", "player": 2}]})
	out.append({"name": "scarper_declined", "fixture": "ork11e_orks_reactive", "prep_fn": scarper_prep,
		"script": [{"begin": "normal", "unit": "U_CUSTODIAN_GUARD_C"}, {"stage": "U_CUSTODIAN_GUARD_C", "toward": "U_GRETCHIN_C", "inches": [2.0, 1.0, 3.0, 4.0, 5.0]}, {"confirm": "U_CUSTODIAN_GUARD_C"}]})
	# WHERE D'YA FINK YOU'RE GOING? (Da Big Hunt, enemy_selected_to_fall_back): forced Desperate Escape.
	out.append({"name": "where_dya_fink_used", "fixture": "ork11e_orks_reactive", "prep": {"detachments": {"2": "Da Big Hunt"}},
		"use": {"enemy_selected_to_fall_back": {"offer": "faction_ork_da_big_hunt_where_dya_fink_youre_going?", "target": "U_BEAST_SNAGGA_BOYZ_A"}},
		"script": [{"begin": "fall_back", "unit": "U_ALLARUS_CUSTODIANS_A"}, {"stage": "U_ALLARUS_CUSTODIANS_A", "away_from": "U_BEAST_SNAGGA_BOYZ_A", "inches": [3.0, 4.0, 5.0, 6.0, 2.5]}, {"confirm": "U_ALLARUS_CUSTODIANS_A"}]})
	# Custodes (C5 saves, cus11e_c5_scen.gd setups: detachment + no CP for P2).
	out.append({"name": "unstoppable_momentum_used", "fixture": "cus11e_c5_active", "prep": {"detachments": {"1": "Might of the Moritoi"}, "cp": {"2": 0}, "unready": true},
		"use": {"unit_selected_to_move": {"offer": "faction_ac_might_of_the_moritoi_unstoppable_momentum", "target": "U_TELEMON_A"}},
		"script": [{"begin": "normal", "unit": "U_TELEMON_A"}, {"stage": "U_TELEMON_A", "delta": [0.0, -2.0]}, {"confirm": "U_TELEMON_A"}]})
	out.append({"name": "inexorable_used", "fixture": "cus11e_c5_active", "prep": {"detachments": {"1": "Solar Watch"}, "cp": {"2": 0}, "unready": true},
		"use": {"unit_selected_to_move": {"offer": "faction_ac_solar_watch_inexorable", "target": "U_CUSTODIAN_WARDENS_A"}},
		"script": [{"begin": "normal", "unit": "U_CUSTODIAN_WARDENS_A"}, {"stage": "U_CUSTODIAN_WARDENS_A", "delta": [0.0, -3.0]}, {"confirm": "U_CUSTODIAN_WARDENS_A"}]})
	out.append({"name": "preternatural_rapidity_used", "fixture": "cus11e_c5_active", "prep": {"detachments": {"1": "Dread Host"}, "cp": {"2": 0}, "unready": true},
		"use": {"unit_ended_advance_move": {"offer": "faction_ac_dread_host_preternatural_rapidity", "target": "U_CUSTODIAN_WARDENS_A"}},
		"script": [{"begin": "advance", "unit": "U_CUSTODIAN_WARDENS_A"}, {"stage": "U_CUSTODIAN_WARDENS_A", "delta": [0.0, -2.0]}, {"confirm": "U_CUSTODIAN_WARDENS_A"}]})
	out.append({"name": "swift_as_the_eagle_used", "fixture": "cus11e_c5_reactive", "prep": {"detachments": {"2": "Guardians of the Throne"}, "unready": true},
		"use": {"enemy_ended_move": {"offer": "faction_ac_guardians_of_the_throne_swift_as_the_eagle", "target": "U_CUSTODIAN_WARDENS_A"}},
		"script": [{"begin": "normal", "unit": "U_GRETCHIN_C"}, {"confirm": "U_GRETCHIN_C"},
			{"stage": "U_CUSTODIAN_WARDENS_A", "delta": [0.0, 1.0], "player": 2}, {"confirm": "U_CUSTODIAN_WARDENS_A", "player": 2}]})
	# ── batch 2 ──
	# WHILE THEIR BACKS ARE TURNED (Taktikal Brigade, movement_phase_end): the Custodians fall back from the
	# Boyz, then at the end of the phase the Boyz make a 6" reactive normal move.
	out.append({"name": "while_their_backs_are_turned_used", "fixture": "ork11e_orks_reactive", "prep": {"detachments": {"2": "Taktikal Brigade"}},
		"use": {"movement_phase_end": {"offer": "faction_ork_taktikal_brigade_while_their_backs_are_turned", "target": "U_BOYZ_B"}},
		"script": [{"begin": "fall_back", "unit": "U_CUSTODIAN_GUARD_A"}, {"stage": "U_CUSTODIAN_GUARD_A", "away_from": "U_BOYZ_B", "inches": [3.0, 4.0, 5.0, 2.5, 6.0]},
			{"confirm": "U_CUSTODIAN_GUARD_A"}, {"end": true},
			{"stage": "U_BOYZ_B", "deltas": [[0.0, 2.0], [0.0, -2.0], [2.0, 0.0], [-2.0, 0.0], [0.0, 1.0], [0.0, -1.0]], "player": "owner"}, {"confirm": "U_BOYZ_B", "player": "owner"}]})
	# READIED BRAWLERS (Blitz Brigade, unit_ended_normal_move): the follow-up assault disembark, skipped.
	out.append({"name": "readied_brawlers_used", "fixture": "ork11e_orks_active", "prep": {"detachments": {"1": "Blitz Brigade"}, "embark": {"U_FLASH_GITZ_A": "U_BATTLEWAGON_A", "U_TANKBUSTAS_A": "U_BATTLEWAGON_A"}},
		"use": {"unit_ended_normal_move": {"offer": "faction_ork_blitz_brigade_readied_brawlers", "target": "U_BATTLEWAGON_A"}},
		"script": [{"begin": "normal", "unit": "U_BATTLEWAGON_A"}, {"stage": "U_BATTLEWAGON_A", "deltas": [[0.0, -2.0], [0.0, 2.0], [2.0, 0.0], [-2.0, 0.0]]}, {"confirm": "U_BATTLEWAGON_A"}]})
	# DUBIOUS RESTRAINT (Taktikal Brigade, movement_phase_start, an objective choice).
	out.append({"name": "dubious_restraint_used", "fixture": "ork11e_orks_active", "prep": {"detachments": {"1": "Taktikal Brigade"}},
		"use": {"movement_phase_start": {"offer": "faction_ork_taktikal_brigade_dubious_restraint", "target": "U_BOYZ_B"}}, "script": []})
	# Datasheet abilities in the Movement phase windows (ork11e_ab_move board).
	out.append({"name": "intimidating_motivation_used", "fixture": "ork11e_ab_move", "prep": {},
		"use": {"unit_selected_to_move": {"offer": "ork11e_ab_intimidating_motivation", "target": "U_WARBOSS_A"}},
		"script": [{"begin": "normal", "unit": "U_WARBOSS_A"}, {"stage": "U_WARBOSS_A", "deltas": [[0.0, -2.0], [0.0, 2.0], [2.0, 0.0], [-2.0, 0.0]]}, {"confirm": "U_WARBOSS_A"}]})
	out.append({"name": "shokk_boosta_used", "fixture": "ork11e_ab_move", "prep": {},
		"use": {"unit_selected_to_move": {"offer": "ork11e_ab_shokk_boosta", "target": "U_BIG_MEK_A"}},
		"script": [{"begin": "advance", "unit": "U_BIG_MEK_A"}, {"stage": "U_BIG_MEK_A", "deltas": [[-3.0, 0.0], [3.0, 0.0], [0.0, -3.0], [0.0, 3.0]]}, {"confirm": "U_BIG_MEK_A"}]})
	out.append({"name": "shokk_boosta_declined", "fixture": "ork11e_ab_move", "prep": {},
		"script": [{"begin": "advance", "unit": "U_BIG_MEK_A"}, {"stage": "U_BIG_MEK_A", "deltas": [[-3.0, 0.0], [3.0, 0.0], [0.0, -3.0], [0.0, 3.0]]}, {"confirm": "U_BIG_MEK_A"}]})
	# SUPREME KUNNIN' (opponent's enemy_ended_move): the Custodians move, Nazdreg's reactive move.
	out.append({"name": "supreme_kunnin_used", "fixture": "ork11e_ab_enemy_move", "prep": {},
		"use": {"enemy_ended_move": {"offer": "ork11e_ab_supreme_kunnin", "target": "U_NAZDREG_A", "variant": "d6"}},
		"script": [{"begin": "normal", "unit": "U_CUSTODIAN_GUARD_B"}, {"stage": "U_CUSTODIAN_GUARD_B", "deltas": [[0.0, -5.0], [0.0, 5.0], [5.0, 0.0], [-5.0, 0.0]]}, {"confirm": "U_CUSTODIAN_GUARD_B"},
			{"stage": "U_NAZDREG_A", "deltas": [[0.0, 2.0], [0.0, -2.0], [2.0, 0.0], [-2.0, 0.0], [0.0, 1.0]], "player": "owner"}, {"confirm": "U_NAZDREG_A", "player": "owner"}]})
	# Enhancements: DA BOSS IS WATCHIN' (movement_phase_start), MORGOG'S FINKIN' CAP (movement_phase_end, D6" move).
	out.append({"name": "da_boss_is_watchin_used", "fixture": "ork11e_enh_war_horde_move", "prep": {},
		"use": {"movement_phase_start": {"offer": "ork11e_ab_enh_da_boss_is_watchin", "target": "U_BOYZ_C"}},
		"script": [{"begin": "normal", "unit": "U_BOYZ_C"}, {"stage": "U_BOYZ_C", "deltas": [[0.0, -2.0], [0.0, 2.0], [2.0, 0.0], [-2.0, 0.0]]}, {"confirm": "U_BOYZ_C"}]})
	out.append({"name": "morgogs_finkin_cap_used", "fixture": "ork11e_enh_brute_enemy_move", "prep": {},
		"use": {"movement_phase_end": {"offer": "ork11e_ab_enh_morgogs_finkin_cap", "target": "U_WARBOSS_A"}},
		"script": [{"end": true}, {"stage": "U_WARBOSS_A", "deltas": [[0.0, -1.0], [0.0, 1.0], [1.0, 0.0], [-1.0, 0.0]], "player": "owner"}, {"confirm": "U_WARBOSS_A", "player": "owner"}]})
	# Custodes (C5 saves).
	out.append({"name": "unceasing_onslaught_used", "fixture": "cus11e_c5_active", "prep": {"detachments": {"1": "Might of the Moritoi"}, "cp": {"2": 0}, "unready": true},
		"use": {"unit_ended_advance_move": {"offer": "faction_ac_might_of_the_moritoi_unceasing_onslaught", "target": "U_TELEMON_A"}},
		"script": [{"begin": "advance", "unit": "U_TELEMON_A"}, {"stage": "U_TELEMON_A", "deltas": [[0.0, -2.0], [0.0, 2.0], [2.0, 0.0], [-2.0, 0.0]]}, {"confirm": "U_TELEMON_A"}]})
	out.append({"name": "at_spears_length_used", "fixture": "cus11e_c5_active", "prep": {"detachments": {"1": "Solar Watch"}, "cp": {"2": 0}, "unready": true},
		"use": {"unit_selected_to_move": {"offer": "faction_ac_solar_watch_at_spears_length", "target": "U_CUSTODIAN_GUARD_A"}},
		"script": [{"begin": "fall_back", "unit": "U_CUSTODIAN_GUARD_A"}, {"stage": "U_CUSTODIAN_GUARD_A", "deltas": [[0.0, 2.5], [0.0, -2.5], [2.5, 0.0], [-2.5, 0.0], [0.0, 4.0]]}, {"confirm": "U_CUSTODIAN_GUARD_A"}]})
	out.append({"name": "impenetrable_bastion_used", "fixture": "cus11e_c5_active", "prep": {"detachments": {"1": "Emperor's Chosen"}, "cp": {"2": 0}, "unready": true},
		"use": {"movement_phase_end": {"offer": "faction_ac_emperor\u2019s_chosen_impenetrable_bastion", "target": "U_CUSTODIAN_GUARD_B"}}, "script": []})
	out.append({"name": "no_escape_used", "fixture": "cus11e_c5_reactive", "prep": {"detachments": {"2": "Shadowkeepers"}, "unready": true},
		"use": {"enemy_ended_move": {"offer": "faction_ac_shadowkeepers_no_escape", "target": "U_CUSTODIAN_GUARD_A"}},
		"script": [{"begin": "fall_back", "unit": "U_BOYZ_B"}, {"stage": "U_BOYZ_B", "deltas": [[0.0, -2.5], [0.0, 2.5], [2.5, 0.0], [-2.5, 0.0]]}, {"confirm": "U_BOYZ_B"}]})
	out.append({"name": "rapid_reactions_used", "fixture": "cus11e_c5_reactive", "prep": {"detachments": {"2": "Aquilan Shield"}, "unready": true},
		"use": {"enemy_ended_move": {"offer": "faction_ac_aquilan_shield_rapid_reactions", "target": "U_CUSTODIAN_GUARD_A"}},
		"script": [{"begin": "fall_back", "unit": "U_BOYZ_B"}, {"stage": "U_BOYZ_B", "deltas": [[0.0, -2.5], [0.0, 2.5], [2.5, 0.0], [-2.5, 0.0]]}, {"confirm": "U_BOYZ_B"}]})
	# ARCHEOTECH TELEPORT-SHUNTER (movement_phase_start -> reserves; END_MOVEMENT refused until it ingresses).
	out.append({"name": "teleport_shunter_used", "fixture": "cus11e_c7_move", "prep": {"cp": {"2": 0}},
		"use": {"movement_phase_start": {"offer": "cus11e_ab_archeotech_teleport_shunter", "target": "U_ALLARUS_A"}},
		"script": [{"end": true}, {"action": {"type": "PLACE_REINFORCEMENT", "unit_id": "U_ALLARUS_A", "model_positions": [{"x": 60.0, "y": 1180.0}, {"x": 60.0, "y": 1244.0}, {"x": 60.0, "y": 1308.0}], "player": 1}}]})
	# WAAAGH! army rule: a free advance re-roll (no CP), used / declined on the same dice.
	out.append({"name": "waaagh_free_advance_reroll_used", "fixture": "ork11e_o34_active", "prep": {}, "reroll": true,
		"script": [{"begin": "advance", "unit": "U_KOMMANDOS_A"}, {"stage": "U_KOMMANDOS_A", "deltas": [[0.0, -6.0], [0.0, 6.0], [6.0, 0.0], [-6.0, 0.0], [0.0, -4.0], [0.0, 4.0]]}, {"confirm": "U_KOMMANDOS_A"}]})
	out.append({"name": "waaagh_free_advance_reroll_declined", "fixture": "ork11e_o34_active", "prep": {},
		"script": [{"begin": "advance", "unit": "U_KOMMANDOS_A"}, {"stage": "U_KOMMANDOS_A", "deltas": [[0.0, -6.0], [0.0, 6.0], [6.0, 0.0], [-6.0, 0.0], [0.0, -4.0], [0.0, 4.0]]}, {"confirm": "U_KOMMANDOS_A"}]})
	# ── batch 4 ──
	# GOLDEN LIGHT OF THE MOIRAIDES (Dread Host, unit_selected_to_ingress): the Allarus arrive from Deep Strike.
	var gl_prep := {"detachments": {"1": "Dread Host"}, "unready": true, "cp": {"2": 0}, "reserves": {"U_ALLARUS_CUSTODIANS_A": "deep_strike"}}
	var gl_script := [{"action": {"type": "CUS11E_SELECT_INGRESS_UNIT", "unit_id": "U_ALLARUS_CUSTODIANS_A", "player": 1}},
		{"action": {"type": "PLACE_REINFORCEMENT", "unit_id": "U_ALLARUS_CUSTODIANS_A", "player": 1,
			"model_positions": [{"x": 240.0, "y": 2280.0}, {"x": 320.0, "y": 2280.0}, {"x": 400.0, "y": 2280.0}]}}]
	out.append({"name": "golden_light_used", "fixture": "cus11e_c5_active", "prep": gl_prep,
		"use": {"unit_selected_to_ingress": {"offer": "faction_ac_dread_host_golden_light_of_the_moiraides", "target": "U_ALLARUS_CUSTODIANS_A"}}, "script": gl_script})
	out.append({"name": "golden_light_declined", "fixture": "cus11e_c5_active", "prep": gl_prep, "script": gl_script})
	# CALISTUS ka'tah (Martial Ka'tah, 0 CP, unit_selected_to_move): Witchseekers C behind the Telemon.
	var cal_script := [{"begin": "normal", "unit": "U_WITCHSEEKERS_C"}, {"stage": "U_WITCHSEEKERS_C", "deltas": [[3.0, 0.0], [-3.0, 0.0], [0.0, 3.0], [0.0, -3.0], [2.0, 0.0]]}, {"confirm": "U_WITCHSEEKERS_C"}]
	out.append({"name": "calistus_used", "fixture": "cus11e_c3_custodes_active", "prep": {"cp": {"2": 0}},
		"use": {"unit_selected_to_move": {"offer": "cus11e_katah_calistus", "target": "U_WITCHSEEKERS_C"}}, "script": cal_script})
	out.append({"name": "calistus_declined", "fixture": "cus11e_c3_custodes_active", "prep": {"cp": {"2": 0}}, "script": cal_script})
	# GET BACK IN DA RACE! (Deffkilla Wartrike) / KEEP HUNTIN'! (Beastboss): unit_selected_to_move, a unit choice.
	out.append({"name": "get_back_in_da_race_used", "fixture": "ork11e_ab_move", "prep": {},
		"use": {"unit_selected_to_move": {"offer": "ork11e_ab_get_back_in_da_race", "target": "U_DEFFKILLA_WARTRIKE_A", "secondary": "U_WARBIKERS_A"}},
		"script": [{"begin": "normal", "unit": "U_DEFFKILLA_WARTRIKE_A"}, {"stage": "U_DEFFKILLA_WARTRIKE_A", "deltas": [[0.0, 3.0], [3.0, 0.0], [-3.0, 0.0]]}, {"confirm": "U_DEFFKILLA_WARTRIKE_A"}]})
	out.append({"name": "keep_huntin_used", "fixture": "ork11e_ab_move", "prep": {},
		"use": {"unit_selected_to_move": {"offer": "ork11e_ab_keep_huntin", "target": "U_BEASTBOSS_A", "secondary": "U_BEAST_SNAGGA_BOYZ_B"}},
		"script": [{"begin": "normal", "unit": "U_BEASTBOSS_A"}, {"stage": "U_BEASTBOSS_A", "deltas": [[3.0, 0.0], [-3.0, 0.0], [0.0, 2.0]]}, {"confirm": "U_BEASTBOSS_A"}]})
	# DREAD POWER (Dread Mob, 1 CP, the Stratagem panel): the Deff Dread riled up.
	out.append({"name": "dread_power_used", "fixture": "ork11e_orks_active", "prep": {"detachments": {"1": "Dread Mob"}},
		"script": [{"action": {"type": "USE_STRATAGEM", "stratagem_id": "faction_ork_dread_mob_dread_power", "target_unit_id": "U_KILLA_KANS_A", "player": 1}},
			{"action": {"type": "USE_STRATAGEM", "stratagem_id": "faction_ork_dread_mob_dread_power", "target_unit_id": "U_DEFF_DREAD_A", "player": 1}}]})
	# DELICIOUS EATING SQUIGS (Kult of Speed, 1 CP, the Stratagem panel): damaged ORKS INFANTRY within 3" of the Squigbuggies heal / revive.
	var tb_pos: Array = []
	for i in range(6):
		tb_pos.append([i, {"position": {"x": (21.5 + i * 1.6) * PX, "y": 1.2 * PX}}])
	tb_pos[0][1]["current_wounds"] = 1
	tb_pos[1][1]["current_wounds"] = 1
	var ko_pos: Array = []
	for i in range(10):
		ko_pos.append([i, {"position": {"x": (19.0 + i * 1.3) * PX, "y": 9.3 * PX}}])
	ko_pos[0][1]["alive"] = false
	ko_pos[0][1]["current_wounds"] = 0
	ko_pos[1][1]["alive"] = false
	ko_pos[1][1]["current_wounds"] = 0
	out.append({"name": "delicious_eating_squigs_used", "fixture": "ork11e_orks_active",
		"prep": {"detachments": {"1": "Kult of Speed"}, "models": {"U_TANKBUSTAS_A": tb_pos, "U_KOMMANDOS_A": ko_pos, "U_BREAKA_BOYZ_A": [[0, {"current_wounds": 1}]]}},
		"script": [{"action": {"type": "USE_STRATAGEM", "stratagem_id": "faction_ork_kult_of_speed_delicious_eating_squigs", "target_unit_id": "U_RUKKATRUKK_SQUIGBUGGIES_A", "player": 1}}]})
	# WHIRLIGIG EVASION (Flyboyz, enemy_ended_move): Custodian Guard F ends 3" closer; the Deffkoptas' D6" move.
	var dk: Array = []
	for i in range(3):
		dk.append([1140.0 + i * 128.0, 560.0])
	out.append({"name": "whirligig_evasion_used", "fixture": "ork11e_orks_reactive", "prep": {"detachments": {"2": "Flyboyz"}, "place": {"U_DEFFKOPTAS_A": dk}},
		"use": {"enemy_ended_move": {"offer": "faction_ork_flyboyz_whirligig_evasion", "target": "U_DEFFKOPTAS_A"}},
		"script": [{"begin": "normal", "unit": "U_CUSTODIAN_GUARD_F"}, {"stage": "U_CUSTODIAN_GUARD_F", "deltas": [[1.0, 0.0], [0.5, 0.0], [0.0, 1.0]]}, {"confirm": "U_CUSTODIAN_GUARD_F"},
			{"stage": "U_DEFFKOPTAS_A", "deltas": [[0.95, 0.0], [0.0, -0.95], [0.0, 0.95]], "player": "owner"}, {"confirm": "U_DEFFKOPTAS_A", "player": "owner"}]})
	out.append({"name": "whirligig_evasion_declined", "fixture": "ork11e_orks_reactive", "prep": {"detachments": {"2": "Flyboyz"}, "place": {"U_DEFFKOPTAS_A": dk}},
		"script": [{"begin": "normal", "unit": "U_CUSTODIAN_GUARD_F"}, {"stage": "U_CUSTODIAN_GUARD_F", "deltas": [[1.0, 0.0], [0.5, 0.0], [0.0, 1.0]]}, {"confirm": "U_CUSTODIAN_GUARD_F"}]})
	# ARAE-SHRIKE (Honoured Companions enhancement): an enemy ingress within 12" of the bearer's unit is refused;
	# the same Deep Strike arrival 14" away is set up (the Kommandos, two rows of five).
	var cge: Array = []
	for x in [34.4, 36.2, 38.0, 39.8, 41.6]:
		cge.append([x * PX, 58.5 * PX])
	var ds_rows := func(y0: float) -> Array:
		var pts: Array = []
		for r in range(2):
			for x in [37.2, 38.6, 40.0, 41.4, 42.8]:
				pts.append({"x": x * PX, "y": (y0 + r * 1.4) * PX})
		return pts
	out.append({"name": "arae_shrike_ingress_refused", "fixture": "ork11e_orks_active",
		"prep": {"detachments": {"2": "Honoured Companions"}, "place": {"U_CUSTODIAN_GUARD_E": cge},
			"enhancements": {"U_CUSTODIAN_GUARD_E": ["Arae-Shrike"]}, "reserves": {"U_KOMMANDOS_A": "deep_strike"}},
		"script": [{"action": {"type": "PLACE_REINFORCEMENT", "unit_id": "U_KOMMANDOS_A", "player": 1, "model_positions": ds_rows.call(47.0)}},
			{"action": {"type": "PLACE_REINFORCEMENT", "unit_id": "U_KOMMANDOS_A", "player": 1, "model_positions": ds_rows.call(42.0)}}]})
	out.append({"name": "deep_strike_arrival_no_arae_shrike", "fixture": "ork11e_orks_active",
		"prep": {"detachments": {"2": "Honoured Companions"}, "place": {"U_CUSTODIAN_GUARD_E": cge}, "reserves": {"U_KOMMANDOS_A": "deep_strike"}},
		"script": [{"action": {"type": "PLACE_REINFORCEMENT", "unit_id": "U_KOMMANDOS_A", "player": 1, "model_positions": ds_rows.call(47.0)}}]})
	# Huntress' Eye (Null Maiden Vigil enhancement, start of the Movement phase).
	out.append({"name": "huntress_eye_used", "fixture": "cus11e_c3_custodes_active",
		"prep": {"detachments": {"1": "Null Maiden Vigil"}, "cp": {"1": 0, "2": 0}, "enhancements": {"U_WITCHSEEKERS_D": ["Huntress' Eye"]}},
		"use": {"movement_phase_end": {"offer": "cus11e_rule_enh_huntress_eye", "target": "U_WITCHSEEKERS_D"}}, "script": []})
	if _only != "":
		var keep: Array = []
		for c in out:
			if str(c.name).contains(_only):
				keep.append(c)
		return keep
	return out

# ── run ──────────────────────────────────────────────────────────────────

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[MovementRuleGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	GameConstants.edition = 11
	GS = root.get_node("GameState")
	PM = root.get_node("PhaseManager")
	SM = root.get_node("StratagemManager")
	RE = load("res://autoloads/RulesEngine.gd")
	var ai = root.get_node_or_null("AIPlayer")
	if ai != null:
		ai.enabled = false
	var ss = root.get_node_or_null("SettingsService")
	if ss != null:
		ss.auto_allocate_wounds = true
	var cases: Array = []
	for c in _cases():
		cases.append(_run_case(c))
	RE.set_test_seed(-1)
	var out := {"header": Lib.header("movement_rules", {"format": "w40k-movement-rule-goldens", "format_version": 1,
		"test_seed": TEST_SEED, "auto_allocate_wounds": true, "members": MEMBERS}), "cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[MovementRuleGoldens] wrote %s (%d cases)" % [_out_path, cases.size()])
	return 0

func _stage_fixture(fixture: String) -> bool:
	var slm = root.get_node("SaveLoadManager")
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(slm.save_directory))
	for ext in [".w40ksave", ".meta"]:
		var src = "res://tests/saves/" + fixture + ext
		if FileAccess.file_exists(src):
			DirAccess.copy_absolute(ProjectSettings.globalize_path(src), ProjectSettings.globalize_path(slm.save_directory + fixture + ext))
	return slm.load_game(fixture)

## Data-only writes, applied in this order (the engine test mirrors it exactly).
func _apply_prep(prep: Dictionary) -> void:
	var dets: Dictionary = prep.get("detachments", {})
	for p in dets:
		GS.state.factions[str(p)]["detachment"] = str(dets[p])
		SM.load_faction_stratagems_for_player(int(p))
	if bool(prep.get("unready", false)):
		var rnd := int(GS.state.meta.get("battle_round", 1))
		for uid in GS.state.units:
			var u: Dictionary = GS.state.units[uid]
			if not (u.get("flags", null) is Dictionary):
				u["flags"] = {}
			u.flags.erase("cus11e_readied")
			u.flags["cus11e_master_of_katahs_round"] = rnd
		if GS.state.units.has("U_TRAJANN_A"):
			GS.state.units.U_TRAJANN_A.flags["moment_shackle_used"] = true
	var cp: Dictionary = prep.get("cp", {})
	for p in cp:
		GS.state.players[str(p)]["cp"] = int(cp[p])
	# Explicit positions (px, 64-bit floats), model by model in the unit's order.
	var place: Dictionary = prep.get("place", {})
	for uid in place:
		var pts: Array = place[uid]
		var models: Array = GS.state.units[uid].get("models", [])
		for i in range(mini(pts.size(), models.size())):
			models[i]["position"] = {"x": float(pts[i][0]), "y": float(pts[i][1])}
	# Into reserves (status IN_RESERVES, reserve_type, positions cleared), as tests/helpers/cus11e_c5_scen.gd to_reserves.
	var res: Dictionary = prep.get("reserves", {})
	for uid in res:
		var ru: Dictionary = GS.state.units[uid]
		ru["status"] = GameStateData.UnitStatus.IN_RESERVES
		ru["reserve_type"] = str(res[uid])
		for m in ru.get("models", []):
			m["position"] = null
	# Per-model field writes: {uid: [[index, {field: value}], ...]} (positions as {x, y} px).
	var mset: Dictionary = prep.get("models", {})
	for uid in mset:
		var ms: Array = GS.state.units[uid].get("models", [])
		for e in mset[uid]:
			var fields: Dictionary = e[1]
			for k in fields:
				ms[int(e[0])][k] = fields[k].duplicate(true) if fields[k] is Dictionary else fields[k]
	# Embarked before the phase (raw data, as TransportManager.embark_unit leaves it; no attached characters).
	var emb: Dictionary = prep.get("embark", {})
	for uid in emb:
		var tid := str(emb[uid])
		var u: Dictionary = GS.state.units[uid]
		u["embarked_in"] = tid
		u["status"] = GameStateData.UnitStatus.DEPLOYED
		for m in u.get("models", []):
			m["position"] = null
		var td: Dictionary = GS.state.units[tid].get("transport_data", {})
		var lst: Array = td.get("embarked_units", []).duplicate()
		if not uid in lst:
			lst.append(uid)
		td["embarked_units"] = lst
		GS.state.units[tid]["transport_data"] = td
	var enh: Dictionary = prep.get("enhancements", {})
	for uid in enh:
		GS.state.units[uid].meta["enhancements"] = enh[uid].duplicate()
	var flags: Dictionary = prep.get("flags", {})
	for uid in flags:
		var f: Dictionary = GS.state.units[uid].get("flags", {})
		for k in flags[uid]:
			f[k] = flags[uid][k]
		GS.state.units[uid]["flags"] = f

func _run_case(c: Dictionary) -> Dictionary:
	_stage_fixture(str(c.fixture))
	GameConstants.edition = 11
	SM._usage_history = {"1": [], "2": []}
	SM.active_effects = []
	GS.state.players["1"]["cp"] = 6
	GS.state.players["2"]["cp"] = 6
	RE.set_test_seed(TEST_SEED)
	PM.transition_to_phase(PHASE_COMMAND)
	var prep: Dictionary = c.get("prep", {})
	if c.has("prep_fn"):
		prep = c.prep_fn.call()
	_apply_prep(prep)
	var pre_counter := _counter()
	PM.transition_to_phase(PHASE_MOVEMENT)
	var phase = PM.get_current_phase_instance()
	_phase_done = false
	if phase.phase_completed.is_connected(PM._on_phase_completed):
		phase.phase_completed.disconnect(PM._on_phase_completed)
	phase.phase_completed.connect(func(): _on_completed(phase))
	_dice_seen = phase.dice_log.size()
	var rec := {"name": str(c.name), "fixture": str(c.fixture), "prep": prep.duplicate(true),
		"use": c.get("use", {}).duplicate(true), "script": c.get("script", []).duplicate(true),
		"test_seed": TEST_SEED, "rng_counter_before_movement": pre_counter, "entry": _digest(phase), "steps": []}
	var steps: Array = rec.steps
	c["_i"] = 0
	c["_used"] = {}
	var ended := 0
	var guard := 0
	while guard < MAX_STEPS and not _phase_done:
		guard += 1
		var actions: Array = _next_actions(phase, c)
		if actions.is_empty():
			break
		for action in actions:
			if str(action.get("type", "")) == "END_MOVEMENT":
				ended += 1
			var r: Dictionary = phase.execute_action(action.duplicate(true))
			steps.append({"action": action, "success": bool(r.get("success", false)),
				"error": str(r.get("error", "")), "errors": r.get("errors", []), "digest": _digest(phase)})
			if _phase_done:
				break
		if ended > 3:
			break
	rec["phase_done"] = _phase_done
	if not _phase_done:
		push_error("[MovementRuleGoldens] case %s: the Movement phase did not complete (%d steps)" % [str(c.name), steps.size()])
	return rec

## The next action(s) of the scripted autoplay (MovementPhase members, Godot's own queries).
func _next_actions(phase, c: Dictionary) -> Array:
	var active := int(GS.get_active_player())
	if phase.has_pending_stratagem_window():
		var pend: Dictionary = phase.get_pending_stratagem_window()
		var wid := str(pend.get("window_id", ""))
		var player := int(pend.get("player", 0))
		var want: Dictionary = c.get("use", {}).get(wid, {})
		if not want.is_empty() and not c._used.has(wid):
			for o in pend.get("offers", []):
				if str(o.get("stratagem_id", "")) != str(want.offer):
					continue
				for t in o.get("targets", []):
					if str(t.get("unit_id", "")) != str(want.target):
						continue
					c._used[wid] = true
					var use := {"type": "USE_WINDOW_STRATAGEM", "player": player, "window_id": wid, "stratagem_id": str(o.stratagem_id), "target_unit_id": str(want.target)}
					var vars: Array = t.get("variants", [])
					if want.has("variant") or (bool(t.get("require_variant", false)) and not vars.is_empty()):
						var with_var := use.duplicate(true)
						with_var["context"] = {"variant_id": str(want.get("variant", vars[0].get("id", "") if not vars.is_empty() else ""))}
						if bool(t.get("require_variant", false)):
							return [use, with_var]
						return [with_var]
					var sec = t.get("secondary", null)
					if sec is Dictionary and not sec.get("options", []).is_empty():
						var with_choice := use.duplicate(true)
						with_choice["context"] = {"secondary_id": str(want.get("secondary", sec.options[0].get("id", "")))}
						return [use, with_choice]
					return [use]
		return [{"type": "DECLINE_WINDOW_STRATAGEM", "player": player, "window_id": wid}]
	if phase._awaiting_reroll_decision:
		if bool(c.get("reroll", false)) and not c.has("_rerolled"):
			c["_rerolled"] = true
			return [{"type": "USE_COMMAND_REROLL", "actor_unit_id": str(phase._reroll_pending_unit_id), "player": active}]
		return [{"type": "DECLINE_COMMAND_REROLL", "actor_unit_id": str(phase._reroll_pending_unit_id), "player": active}]
	if phase._awaiting_fire_overwatch:
		return [{"type": "DECLINE_FIRE_OVERWATCH", "player": int(phase._fire_overwatch_player)}]
	if phase._awaiting_rapid_ingress:
		return [{"type": "DECLINE_RAPID_INGRESS", "player": int(phase._rapid_ingress_player)}]
	if phase._awaiting_krump_and_run:
		return [{"type": "DECLINE_KRUMP_AND_RUN", "player": int(phase._krump_and_run_player)}]
	if phase._awaiting_scatter:
		return [{"type": "DECLINE_SCATTER", "player": int(phase._scatter_player)}]
	var script: Array = c.get("script", [])
	if int(c._i) < script.size():
		var it: Dictionary = script[int(c._i)]
		c._i = int(c._i) + 1
		var player := active
		if str(it.get("player", "")) == "owner":
			var ou := str(it.get("stage", it.get("confirm", it.get("unit", ""))))
			player = int(GS.state.units[ou].get("owner", active))
		elif it.has("player"):
			player = int(it.player)
		if it.has("end"):
			return [{"type": "END_MOVEMENT", "player": active}]
		if it.has("begin"):
			var t := {"normal": "BEGIN_NORMAL_MOVE", "advance": "BEGIN_ADVANCE", "fall_back": "BEGIN_FALL_BACK", "remain": "REMAIN_STATIONARY"}
			return [{"type": t[str(it.begin)], "actor_unit_id": str(it.unit), "player": player}]
		if it.has("stage"):
			# Candidate deltas (inches): the first whose every model stage Godot's validate_action accepts
			# (a dry check; only the chosen concrete actions are recorded), else the first (its refusal recorded).
			var uid := str(it.stage)
			var cands: Array = it.get("deltas", [it.get("delta", [0.0, 0.0])])
			if it.has("toward") or it.has("away_from"):
				# Along the line between the two units' centroids, each candidate distance (inches).
				var other := str(it.get("toward", it.get("away_from", "")))
				var a: Array = _centroid(uid)
				var b: Array = _centroid(other)
				var dx: float = float(b[0]) - float(a[0])
				var dy: float = float(b[1]) - float(a[1])
				var n := sqrt(dx * dx + dy * dy)
				var sgn := 1.0 if it.has("toward") else -1.0
				cands = []
				for inches in it.get("inches", [1.0]):
					cands.append([sgn * dx / n * float(inches), sgn * dy / n * float(inches)])
			var chosen: Array = _stage_actions(uid, cands[0], player)
			for d in cands:
				var acts := _stage_actions(uid, d, player)
				if _all_valid(phase, acts):
					chosen = acts
					break
			return chosen
		if it.has("confirm"):
			return [{"type": "CONFIRM_UNIT_MOVE", "actor_unit_id": str(it.confirm), "player": player}]
		if it.has("action"):
			return [it.action.duplicate(true)]
	if not phase._ork11e_assault_disembark.is_empty():
		var rem: Array = phase._ork11e_assault_disembark.get("remaining", [])
		return [{"type": "SKIP_ASSAULT_DISEMBARK", "actor_unit_id": str(rem[0]) if not rem.is_empty() else "",
			"player": int(phase._ork11e_assault_disembark.get("player", active))}]
	return [{"type": "END_MOVEMENT", "player": active}]

## A unit's centroid (alive, placed models), px.
func _centroid(uid: String) -> Array:
	var cx := 0.0
	var cy := 0.0
	var n := 0
	for m in GS.state.units[uid].get("models", []):
		if m.get("alive", true) and m.get("position", null) != null:
			cx += float(m.position.x)
			cy += float(m.position.y)
			n += 1
	return [cx / maxf(1.0, float(n)), cy / maxf(1.0, float(n))]

## Leading model first (the one furthest along the move), so no model is staged onto a
## spot a squad-mate has not yet left; ties keep the unit's model order (stable).
func _stage_actions(uid: String, d: Array, player: int) -> Array:
	var acts: Array = []
	var ms: Array = []
	for m in GS.state.units[uid].get("models", []):
		if not m.get("alive", true) or m.get("position", null) == null:
			continue
		ms.append(m)
	var keyed: Array = []
	for i in range(ms.size()):
		var q = ms[i].position
		keyed.append([-(float(q.x) * float(d[0]) + float(q.y) * float(d[1])), i])
	keyed.sort()
	for k in keyed:
		var m: Dictionary = ms[int(k[1])]
		var p = m.position
		acts.append({"type": "STAGE_MODEL_MOVE", "player": player, "actor_unit_id": uid,
			"payload": {"model_id": str(m.id), "dest": [float(p.x) + float(d[0]) * PX, float(p.y) + float(d[1]) * PX], "rotation": float(m.get("rotation", 0.0))}})
	return acts

## Every model's stage valid on its own (models do not see each other's staged spots here; the real run does).
func _all_valid(phase, acts: Array) -> bool:
	for a in acts:
		var v: Dictionary = phase.validate_action(a.duplicate(true))
		if not bool(v.get("valid", false)):
			return false
	return true

## PhaseManager._on_phase_completed (held): the Custodes phase_end window first.
func _on_completed(phase) -> void:
	if phase.has_method("cus11e_open_phase_end_window") and phase.cus11e_open_phase_end_window():
		return
	_phase_done = true

func _counter() -> int:
	return int(RE.RNGService._test_seed_counter)

func _digest(phase) -> Dictionary:
	var units := {}
	for uid in GS.state.units:
		var u: Dictionary = GS.state.units[uid]
		var models: Array = []
		for m in u.get("models", []):
			models.append({"alive": m.get("alive", true), "current_wounds": m.get("current_wounds", null), "position": m.get("position", null)})
		units[str(uid)] = {"models": models, "flags": u.get("flags", {}).duplicate(true), "status": u.get("status", null)}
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
	for i in range(_dice_seen, phase.dice_log.size()):
		dice.append(phase.dice_log[i])
	_dice_seen = phase.dice_log.size()
	var members := {}
	for k in MEMBERS:
		var v = phase.get(k)
		members[k] = v.duplicate(true) if (v is Dictionary or v is Array) else v
	return {"units": units, "cp": {"1": int(GS.state.players["1"].cp), "2": int(GS.state.players["2"].cp)},
		"window": window, "members": members, "dice": dice, "rng_counter": _counter(), "phase_done": _phase_done,
		"phase": int(GS.state.meta.phase)}
