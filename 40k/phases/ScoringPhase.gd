extends BasePhase
class_name ScoringPhase

const BasePhase = preload("res://phases/BasePhase.gd")


# ScoringPhase - Handles end-of-turn scoring including secondary missions
# and provides "End Turn" functionality to switch between players
#
# P3-103: Objective Control Timing (10e Core Rules)
# ================================================
# Per 10th edition: "A player controls an objective marker at the end of any phase or turn."
# Objective control is rechecked at these key points:
#   1. CommandPhase entry — snapshot for secondary missions + OC state
#   2. MovementPhase — after each unit move/reinforcement (real-time UI feedback)
#   3. ShootingPhase exit — after unit casualties change OC balance
#   4. ChargePhase — after each successful charge move
#   5. FightPhase exit — after unit casualties change OC balance
#   6. ScoringPhase entry — final recheck before secondary mission scoring
#
# Primary scoring happens at the end of the Command phase (CommandPhase._handle_end_command()),
# which matches the rules: "Score VP by controlling objectives at the end of your Command phase."

# Store secondary mission scoring results for UI display
var _secondary_results: Array = []
# Track whether the phase should complete (only after END_TURN, not after discard)
var _turn_ended: bool = false

# Acrobatic Escape vanish state tracking
var _awaiting_acrobatic_escape_vanish: bool = false
var _acrobatic_escape_vanish_pending: Array = []  # [{unit_id, unit_name, player}]
var _acrobatic_escape_vanish_offered: bool = false  # Prevents re-checking after all resolved

signal acrobatic_escape_vanish_available(unit_id: String, unit_name: String, player: int)

# Generic end-of-turn redeploy to reserves (From Golden Light, Guerrilla Tactics, etc.)
# Each entry: { ability_name, distance_check (inches), once_per_battle }
const END_TURN_REDEPLOY_ABILITIES = [
	{"ability_name": "From Golden Light", "distance_check": 1.0, "once_per_battle": true},
	{"ability_name": "Guerrilla Tactics", "distance_check": 1.0, "once_per_battle": true},
	{"ability_name": "Webway Shunt Generator", "distance_check": 1.0, "once_per_battle": true},
	{"ability_name": "Teleportation Matrix", "distance_check": 1.0, "once_per_battle": true},
]

var _awaiting_end_turn_redeploy: bool = false
var _end_turn_redeploy_pending: Array = []  # [{unit_id, unit_name, player, ability_name}]
var _end_turn_redeploy_offered: bool = false

signal end_turn_redeploy_available(unit_id: String, unit_name: String, player: int, ability_name: String)

# ISS-042 follow-up / audit #16 (11e 03.03 "Regaining Coherency"): at the End
# of Turn step the PLAYER chooses which models to remove from units that are
# out of coherency. Human-owned incoherent units pause END_TURN behind this
# offer; AI owners (and anything left unresolved) fall through to the
# PhaseManager auto-pick hook, which remains the enforcement backstop.
var _awaiting_coherency_removal: bool = false
var _coherency_removal_pending: Array = []  # [{unit_id, unit_name, player, offenders: [model ids]}]

signal coherency_removal_required(pending: Array, player: int)

# 11e GDM primary card actions (Triangulate, Decoy, Booby Trap, ...): the
# real cards let the player pick the targets. A HUMAN active player pauses
# END_TURN behind this offer once per phase; AI owners (and anything left
# unresolved) fall through to the deterministic auto-pick inside
# MissionManager.score_primary_eot_11e, which remains the backstop.
var _awaiting_card_action: bool = false
var _card_action_pending: Dictionary = {}  # MissionManager.get_pending_card_action_11e shape
var _card_action_offered: bool = false

signal card_action_choice_required(pending: Dictionary, player: int)

func _on_phase_enter() -> void:
	_turn_ended = false
	_awaiting_acrobatic_escape_vanish = false
	_acrobatic_escape_vanish_pending.clear()
	_acrobatic_escape_vanish_offered = false
	_awaiting_end_turn_redeploy = false
	_end_turn_redeploy_pending.clear()
	_end_turn_redeploy_offered = false
	_awaiting_coherency_removal = false
	_coherency_removal_pending.clear()
	_awaiting_card_action = false
	_card_action_pending = {}
	_card_action_offered = false
	phase_type = GameStateData.Phase.SCORING
	var current_player = get_current_player()
	DebugLogger.info(str("ScoringPhase: Entering scoring phase for player ", current_player))
	DebugLogger.info(str("ScoringPhase: Current battle round ", GameState.get_battle_round()))

	# Update objective control before scoring (ensures secondary missions
	# that depend on objective control have accurate data)
	if MissionManager:
		MissionManager.check_all_objectives()
		DebugLogger.info("ScoringPhase: Updated objective control for scoring")

		# T7-57: Track objectives held per round for AI performance summary
		if AIPlayer and AIPlayer.enabled:
			var battle_round = GameState.get_battle_round()
			var obj_summary = MissionManager.get_objective_control_summary()
			for p in [1, 2]:
				if AIPlayer.is_ai_player(p):
					var held = obj_summary.get("player%d_controlled" % p, 0)
					AIPlayer.record_ai_objectives(p, battle_round, held)

	# Score secondary missions for the active player
	_secondary_results.clear()
	var game_event_log = get_node_or_null("/root/GameEventLog")
	var secondary_mgr = get_node_or_null("/root/SecondaryMissionManager")
	if secondary_mgr and secondary_mgr.is_initialized(current_player):
		# Score end-of-your-turn missions for active player.
		# 11e: on the game's FINAL turn (the round's last player, last battle
		# round) cards that say "at the end of your opponent's turn or the end
		# of the fifth battle round, whichever comes first" (Beacon, Burden of
		# Trust, Defend Stronghold) also score for the active player — they get
		# no further opponent-turn end.
		var is_final_turn: bool = GameConstants.edition >= 11 \
			and GameState.is_last_turn_of_round(current_player) \
			and GameState.get_battle_round() >= GameState.MAX_BATTLE_ROUNDS
		# 11e: scoring a met Tactical card is the player's CHOICE ("you can
		# gain the VP ... If you do ... discard that Secondary Mission") — a
		# human may hold a card to score it later (Display of Might: 2 VP now
		# vs 5 VP at the end of the opponent's turn). Offer the choice and
		# resolve it at END_TURN; AI players keep scoring immediately.
		if GameConstants.edition >= 11 and secondary_mgr.get_mode(current_player) == "tactical" \
				and _is_human_player_11e(current_player):
			var offers = secondary_mgr.offer_secondary_scoring_choices(current_player, is_final_turn)
			for offer in offers:
				DebugLogger.info(str("ScoringPhase: P%d may score %s for %d VP — Score or Hold (decided at End Turn)" % [
					current_player, offer["mission_name"], offer["vp"]]))
		else:
			_secondary_results = secondary_mgr.score_secondary_missions_for_player(current_player, is_final_turn)
		if _secondary_results.size() > 0:
			DebugLogger.info(str("ScoringPhase: Player %d scored secondary missions:" % current_player))
			for result in _secondary_results:
				DebugLogger.info(str("  - %s: %d VP" % [result["mission_name"], result["vp_earned"]]))
			if game_event_log:
				for result in _secondary_results:
					game_event_log.add_player_entry(current_player, "Scored %d VP from %s" % [result["vp_earned"], result["mission_name"]])

		# Also score end-of-opponent-turn missions for the opponent
		var opponent = 2 if current_player == 1 else 1
		if secondary_mgr.is_initialized(opponent):
			var opponent_results = secondary_mgr.score_secondary_missions_for_player(opponent)
			if opponent_results.size() > 0:
				DebugLogger.info(str("ScoringPhase: Player %d scored secondary missions (end of opponent turn):" % opponent))
				for result in opponent_results:
					DebugLogger.info(str("  - %s: %d VP" % [result["mission_name"], result["vp_earned"]]))
				if game_event_log:
					for result in opponent_results:
						game_event_log.add_player_entry(opponent, "Scored %d VP from %s" % [result["vp_earned"], result["mission_name"]])

	# Log VP totals summary
	if game_event_log and MissionManager:
		var vp = MissionManager.get_vp_summary()
		var p1 = vp["player1"]
		var p2 = vp["player2"]
		game_event_log.add_info_entry("VP Totals — P1: %d (Pri %d + Sec %d) | P2: %d (Pri %d + Sec %d)" % [
			p1["total"], p1["primary"], p1["secondary"],
			p2["total"], p2["primary"], p2["secondary"]])

func _on_phase_exit() -> void:
	DebugLogger.info("ScoringPhase: Exiting scoring phase")
	_secondary_results.clear()

func get_available_actions() -> Array:
	var actions = []
	var current_player = get_current_player()

	# 03.03 coherency removals when awaiting: one action per offender model.
	# Mandatory — nothing else (incl. END_TURN) is offered until resolved.
	# Only list actions for AI-owned entries: the AI turn loop consumes
	# whatever appears here, and at the end of an AI turn the pending units
	# belong to the HUMAN opponent — listing theirs let the AI answer the
	# 03.03 choice and delete the human's models within a second of the
	# CoherencyRemovalDialog opening (user report 2026-07-17). Human owners
	# act via the dialog, which dispatches REMOVE_MODEL_FOR_COHERENCY
	# directly; returning empty blocks the AI/harness from ending the turn
	# while the dialog is open (same pattern as the Acrobatic Escape and
	# card-action gates below).
	if _awaiting_coherency_removal and not _coherency_removal_pending.is_empty():
		var coh_ai_node = get_node_or_null("/root/AIPlayer")
		for entry in _coherency_removal_pending:
			if not (coh_ai_node and coh_ai_node.is_ai_player(int(entry.player))):
				continue
			for model_id in entry.offenders:
				actions.append({
					"type": "REMOVE_MODEL_FOR_COHERENCY",
					"unit_id": entry.unit_id,
					"model_id": model_id,
					"description": "Remove %s (%s) — unit out of coherency (03.03)" % [model_id, entry.unit_name],
					"player": entry.player,
				})
		return actions

	# Acrobatic Escape vanish actions when awaiting
	# Only list these if the pending unit is AI-controlled — human players
	# interact via the dialog (which dispatches the action directly).
	# Returning empty blocks the AI from ending the turn while the dialog is open.
	if _awaiting_acrobatic_escape_vanish and not _acrobatic_escape_vanish_pending.is_empty():
		var ae_unit = _acrobatic_escape_vanish_pending[0]
		var ai_player_node = get_node_or_null("/root/AIPlayer")
		if ai_player_node and ai_player_node.is_ai_player(ae_unit.player):
			actions.append({
				"type": "ACROBATIC_ESCAPE_VANISH",
				"unit_id": ae_unit.unit_id,
				"description": "Acrobatic Escape: Remove %s from battlefield" % ae_unit.unit_name,
				"player": ae_unit.player,
			})
			actions.append({
				"type": "DECLINE_ACROBATIC_ESCAPE_VANISH",
				"unit_id": ae_unit.unit_id,
				"description": "Keep %s on the battlefield" % ae_unit.unit_name,
				"player": ae_unit.player,
			})
		return actions

	# 11e card-action choice when awaiting: the gate only ever fires for a
	# human active player (AI keeps the auto-resolve), so return empty — the
	# human interacts via the CardActionDialog, and an empty list blocks the
	# AI/harness from ending the turn while the dialog is open.
	if _awaiting_card_action:
		return actions

	# End-of-turn redeploy to reserves actions (From Golden Light, etc.)
	if _awaiting_end_turn_redeploy and not _end_turn_redeploy_pending.is_empty():
		var rd_unit = _end_turn_redeploy_pending[0]
		var ai_player_node = get_node_or_null("/root/AIPlayer")
		if ai_player_node and ai_player_node.is_ai_player(rd_unit.player):
			actions.append({
				"type": "END_TURN_REDEPLOY",
				"unit_id": rd_unit.unit_id,
				"description": "%s: Remove %s to Strategic Reserves" % [rd_unit.ability_name, rd_unit.unit_name],
				"player": rd_unit.player,
			})
			actions.append({
				"type": "DECLINE_END_TURN_REDEPLOY",
				"unit_id": rd_unit.unit_id,
				"description": "Keep %s on the battlefield" % rd_unit.unit_name,
				"player": rd_unit.player,
			})
		return actions

	# Offer voluntary discard of active secondary missions. SecondaryMissionManager
	# .can_voluntarily_discard is the gate: Fixed cards are never discardable, and
	# a card you scored VP from THIS turn was already discarded as achieved
	# ("first ... discard that Secondary Mission card — it is achieved. Then, you
	# can discard one or more of your active Secondary Mission cards"), so it
	# cannot also be cashed in for CP.
	var secondary_mgr = get_node_or_null("/root/SecondaryMissionManager")
	if secondary_mgr and secondary_mgr.is_initialized(current_player):
		# Score-or-hold toggles for met Tactical cards (11e — scoring is optional)
		for pending in secondary_mgr.get_pending_secondary_scores(current_player):
			actions.append({
				"type": "HOLD_SECONDARY",
				"mission_id": pending["mission_id"],
				"hold": not pending["held"],
				"description": ("Score %s (%d VP)" if pending["held"] else "Hold %s — don't score its %d VP this turn") % [pending["mission_name"], pending["vp"]],
				"player": current_player,
			})
		var active_missions = secondary_mgr.get_active_missions(current_player)
		var can_gain_cp = GameState.can_gain_bonus_cp(current_player)
		for i in range(active_missions.size()):
			var mission = active_missions[i]
			if not secondary_mgr.can_voluntarily_discard(current_player, i)["allowed"]:
				continue
			var cp_text = "gain 1 CP" if can_gain_cp else "no CP — bonus cap reached"
			actions.append({
				"type": "DISCARD_SECONDARY",
				"mission_index": i,
				"description": "Discard %s (%s)" % [mission["name"], cp_text],
				"player": current_player,
			})

	actions.append({
		"type": "END_SCORING",
		"description": "End Turn",
		"player": current_player,
	})

	return actions

func validate_action(action: Dictionary) -> Dictionary:
	var errors = []
	var action_type = action.get("type", "")

	match action_type:
		"END_SCORING", "END_TURN":  # Support both for backward compatibility
			if _awaiting_coherency_removal:
				errors.append("Out-of-coherency removals must be resolved first (03.03)")
			if _awaiting_card_action:
				errors.append("The primary mission card action must be resolved or skipped first")
		"RESOLVE_CARD_ACTION":
			if not _awaiting_card_action:
				errors.append("No card action choice is pending")
			elif not (action.get("targets", null) is Array):
				errors.append("RESOLVE_CARD_ACTION requires a targets array")
		"SKIP_CARD_ACTION":
			if not _awaiting_card_action:
				errors.append("No card action choice is pending")
		"REMOVE_MODEL_FOR_COHERENCY":
			if not _awaiting_coherency_removal:
				errors.append("No coherency removal is pending")
			else:
				var rm_unit_id = str(action.get("unit_id", ""))
				var rm_model_id = str(action.get("model_id", ""))
				var found := false
				for entry in _coherency_removal_pending:
					if entry.unit_id == rm_unit_id and rm_model_id in entry.offenders.map(func(o): return str(o)):
						found = true
						break
				if not found:
					errors.append("Model %s of %s is not an out-of-coherency offender" % [rm_model_id, rm_unit_id])
		"END_FIGHT":
			# Idempotent no-op: previous phase auto-advanced before END_FIGHT was dispatched.
			pass
		"DISCARD_SECONDARY":
			var mission_index = action.get("mission_index", -1)
			if mission_index < 0:
				errors.append("Invalid mission index")
		"HOLD_SECONDARY":
			var hold_mgr = get_node_or_null("/root/SecondaryMissionManager")
			var hold_id = str(action.get("mission_id", ""))
			var is_pending := false
			if hold_mgr:
				for pending in hold_mgr.get_pending_secondary_scores(get_current_player()):
					if pending["mission_id"] == hold_id:
						is_pending = true
			if not is_pending:
				errors.append("%s has no score pending to hold" % hold_id)
		"ACROBATIC_ESCAPE_VANISH":
			if not _awaiting_acrobatic_escape_vanish:
				errors.append("No Acrobatic Escape vanish is pending")
		"DECLINE_ACROBATIC_ESCAPE_VANISH":
			if not _awaiting_acrobatic_escape_vanish:
				errors.append("No Acrobatic Escape vanish is pending")
		"END_TURN_REDEPLOY":
			if not _awaiting_end_turn_redeploy:
				errors.append("No end-of-turn redeploy is pending")
		"DECLINE_END_TURN_REDEPLOY":
			if not _awaiting_end_turn_redeploy:
				errors.append("No end-of-turn redeploy is pending")
		_:
			errors.append("Unknown action type: %s" % action_type)

	return {
		"valid": errors.size() == 0,
		"errors": errors
	}

func process_action(action: Dictionary) -> Dictionary:
	match action.get("type", ""):
		"END_SCORING", "END_TURN":
			return _handle_end_turn()
		"REMOVE_MODEL_FOR_COHERENCY":
			return _handle_remove_model_for_coherency(action)
		"END_FIGHT":
			return {"success": true, "changes": []}
		"DISCARD_SECONDARY":
			return _handle_discard_secondary(action)
		"HOLD_SECONDARY":
			return _handle_hold_secondary(action)
		"ACROBATIC_ESCAPE_VANISH":
			return _handle_acrobatic_escape_vanish(action)
		"DECLINE_ACROBATIC_ESCAPE_VANISH":
			return _handle_decline_acrobatic_escape_vanish(action)
		"END_TURN_REDEPLOY":
			return _handle_end_turn_redeploy(action)
		"DECLINE_END_TURN_REDEPLOY":
			return _handle_decline_end_turn_redeploy(action)
		"RESOLVE_CARD_ACTION":
			return _handle_resolve_card_action(action)
		"SKIP_CARD_ACTION":
			return _handle_skip_card_action(action)
		_:
			return {"success": false, "error": "Unknown action type"}

func _handle_discard_secondary(action: Dictionary) -> Dictionary:
	var current_player = get_current_player()
	var mission_index = action.get("mission_index", -1)

	var secondary_mgr = get_node_or_null("/root/SecondaryMissionManager")
	if not secondary_mgr:
		return {"success": false, "error": "SecondaryMissionManager not available"}

	var result = secondary_mgr.voluntary_discard(current_player, mission_index)
	if result["success"]:
		DebugLogger.info(str("ScoringPhase: Player %d discarded %s (gained %d CP)" % [
			current_player, result["discarded"], result["cp_gained"]]))
		var game_event_log = get_node_or_null("/root/GameEventLog")
		if game_event_log:
			game_event_log.add_player_entry(current_player, "Discarded %s (gained %d CP)" % [result["discarded"], result["cp_gained"]])
	return result

func _handle_hold_secondary(action: Dictionary) -> Dictionary:
	var current_player = get_current_player()
	var secondary_mgr = get_node_or_null("/root/SecondaryMissionManager")
	if not secondary_mgr:
		return {"success": false, "error": "SecondaryMissionManager not available"}
	var result = secondary_mgr.set_secondary_score_held(current_player, str(action.get("mission_id", "")), bool(action.get("hold", true)))
	if result["success"]:
		DebugLogger.info(str("ScoringPhase: Player %d %s %s (%d VP)" % [
			current_player, "holds" if result["held"] else "will score", result["mission_name"], result["vp"]]))
		var game_event_log = get_node_or_null("/root/GameEventLog")
		if game_event_log and result["held"]:
			game_event_log.add_player_entry(current_player, "Held %s (not scoring %d VP this turn)" % [result["mission_name"], result["vp"]])
	result["changes"] = []
	return result

func _resolve_pending_secondary_scores(player: int) -> void:
	"""Award the score-or-hold offers the player did not hold (End Turn)."""
	var secondary_mgr = get_node_or_null("/root/SecondaryMissionManager")
	if not secondary_mgr or not secondary_mgr.is_initialized(player):
		return
	var results = secondary_mgr.resolve_pending_secondary_scores(player)
	var game_event_log = get_node_or_null("/root/GameEventLog")
	for result in results:
		DebugLogger.info(str("ScoringPhase: Player %d scored %s: %d VP" % [player, result["mission_name"], result["vp_earned"]]))
		if game_event_log:
			game_event_log.add_player_entry(player, "Scored %d VP from %s" % [result["vp_earned"], result["mission_name"]])
	_secondary_results.append_array(results)

func _handle_end_turn() -> Dictionary:
	var current_player = get_current_player()
	var next_player = 2 if current_player == 1 else 1

	# 11e 03.03 (audit #16): units out of coherency must remove models at the
	# End of Turn step — pause so a HUMAN owner chooses which. Re-checked on
	# every END_TURN (no offered-flag): removals below re-validate, and the
	# gate clears only when every human-owned unit is coherent.
	if GameConstants.edition >= 11 and not _awaiting_coherency_removal:
		var incoherent = _get_incoherent_human_units()
		if not incoherent.is_empty():
			_awaiting_coherency_removal = true
			_coherency_removal_pending = incoherent
			var names: Array = incoherent.map(func(e): return e.unit_name)
			DebugLogger.info(str("ScoringPhase: 03.03 coherency removal required for %s — offering model choice" % str(names)))
			emit_signal("coherency_removal_required", incoherent, current_player)
			return {
				"success": true,
				"changes": [],
				"message": "Out of coherency: choose models to remove (03.03): %s" % ", ".join(names),
				"trigger_coherency_removal": true,
				"coherency_removal_pending": incoherent,
			}

	# Check for Acrobatic Escape vanish eligibility before ending the turn
	# "At the end of your opponent's turn" — the opponent is the NON-active player
	var ae_eligible = _get_acrobatic_escape_vanish_eligible(current_player)
	if not ae_eligible.is_empty() and not _awaiting_acrobatic_escape_vanish and not _acrobatic_escape_vanish_offered:
		_awaiting_acrobatic_escape_vanish = true
		_acrobatic_escape_vanish_offered = true
		_acrobatic_escape_vanish_pending = ae_eligible.duplicate()

		var first = ae_eligible[0]
		DebugLogger.info(str("ScoringPhase: ACROBATIC ESCAPE VANISH: %s (player %d) eligible — offering choice" % [first.unit_name, first.player]))
		emit_signal("acrobatic_escape_vanish_available", first.unit_id, first.unit_name, first.player)

		return {
			"success": true,
			"changes": [],
			"message": "Acrobatic Escape: %s can vanish from the battlefield" % first.unit_name,
			"trigger_acrobatic_escape_vanish": true,
			"acrobatic_escape_vanish_unit_id": first.unit_id,
			"acrobatic_escape_vanish_player": first.player,
		}

	# Check for end-of-turn redeploy abilities (From Golden Light, etc.)
	var rd_eligible = _get_end_turn_redeploy_eligible(current_player)
	if not rd_eligible.is_empty() and not _awaiting_end_turn_redeploy and not _end_turn_redeploy_offered:
		_awaiting_end_turn_redeploy = true
		_end_turn_redeploy_offered = true
		_end_turn_redeploy_pending = rd_eligible.duplicate()

		var first = rd_eligible[0]
		DebugLogger.info(str("ScoringPhase: END-TURN REDEPLOY: %s (player %d) eligible via %s — offering choice" % [first.unit_name, first.player, first.ability_name]))
		emit_signal("end_turn_redeploy_available", first.unit_id, first.unit_name, first.player, first.ability_name)

		return {
			"success": true,
			"changes": [],
			"message": "%s: %s can redeploy to Strategic Reserves" % [first.ability_name, first.unit_name],
			"trigger_end_turn_redeploy": true,
			"end_turn_redeploy_unit_id": first.unit_id,
			"end_turn_redeploy_player": first.player,
			"end_turn_redeploy_ability": first.ability_name,
		}

	# 11e GDM primary card action (Triangulate / Consecrate / Decoy / Booby
	# Trap / Extract Intelligence / Sensor Sweep): the real cards let the
	# player pick the targets. Offer the choice to a HUMAN active player once
	# per phase; AI players (and headless direct calls, which never route
	# through this handler) keep the deterministic auto-pick inside
	# MissionManager.score_primary_eot_11e.
	if GameConstants.edition >= 11 and MissionManager and not _card_action_offered:
		_card_action_offered = true
		if _is_human_player_11e(current_player):
			# Refresh kill counts before enumerating: Consecrate's kill gate
			# must see kills only detected by the end-of-turn recount (e.g. a
			# unit wiped by Tank Shock, which no live hook records).
			MissionManager.count_destroyed_units_this_round()
			var pending_ca = MissionManager.get_pending_card_action_11e(current_player)
			if not pending_ca.is_empty():
				_awaiting_card_action = true
				_card_action_pending = pending_ca
				DebugLogger.info(str("ScoringPhase: 11e card action choice for P%d — %s (%d eligible targets)" % [
					current_player, pending_ca.get("action_name", "?"), pending_ca.get("targets", []).size()]))
				emit_signal("card_action_choice_required", pending_ca, current_player)
				return {
					"success": true,
					"changes": [],
					"message": "%s: choose your card action target(s)" % pending_ca.get("action_name", "Card action"),
					"trigger_card_action_prompt": true,
					"card_action_pending": pending_ca,
				}

	# 11e score-or-hold: award every met Tactical card the player did not hold.
	_resolve_pending_secondary_scores(current_player)

	_turn_ended = true

	DebugLogger.info(str("ScoringPhase: Player %d ending turn, switching to player %d" % [current_player, next_player]))

	# ISS-038: End of Turn step (07.02) — run registered hooks in 07.03
	# order (non-mission rules, then mission rules) before the player-switch
	# diffs are built.
	PhaseManager.run_turn_ending_hooks(current_player)

	# 11e GDM primary missions: EOT conditions score at the end of every turn,
	# and Command-phase conditions switch to end of turn in Round 5.
	if MissionManager and GameConstants.edition >= 11:
		MissionManager.count_destroyed_units_this_round()
		MissionManager.score_primary_eot_11e(current_player)

	# P3-128: Record VP snapshot at end of each player's turn for the timeline chart
	if MissionManager:
		var battle_round = GameState.get_battle_round()
		MissionManager.record_vp_snapshot(battle_round)

	# Detect end-of-game: the round's LAST player finishing the final battle
	# round (10e: 5 rounds). With P1 first that is P2's turn; when the roll-off
	# gave P2 the first turn it is P1's.
	# Set meta.game_ended/winner in state so saves, replays, MCP queries, and
	# PhaseManager._handle_game_end() (via is_game_complete()) all observe it.
	if GameState.is_last_turn_of_round(current_player) and GameState.get_battle_round() >= GameState.MAX_BATTLE_ROUNDS:
		return _handle_game_end_turn()

	# Reset unit flags for the player whose turn is starting
	var changes = _create_flag_reset_changes(next_player)
	# ...and the charge / fight "this turn" flags of the player whose turn just
	# ENDED, so they do not survive into the opponent's turn (a unit that
	# charged in its own turn was still Fights First, eligible to fight while
	# unengaged, and offered MOW 'EM DOWN / UNBRIDLED CARNAGE / KEEP IT RUNNIN'
	# in the opponent's Fight phase).
	changes.append_array(_create_ended_turn_flag_reset_changes(current_player))
	# ...and every unit's disembark markers: a disembark only blocks embarking
	# for the rest of THAT turn (18.02: set up on the battlefield this turn).
	changes.append_array(_create_disembark_marker_reset_changes())

	# Create state changes to switch player
	changes.append({
		"op": "set",
		"path": "meta.active_player",
		"value": next_player
	})

	# If the round's SECOND player just finished their turn, advance battle
	# round. NOT hardcoded to Player 2: the first-turn roll-off can give
	# Player 2 the first turn, in which case Player 1 closes each round.
	# (Hardcoding P2 ended Round 1 after one player turn whenever P2 went
	# first, letting reserves/deep strike arrive on P1's FIRST turn.)
	if GameState.is_last_turn_of_round(current_player):
		var current_battle_round = GameState.get_battle_round()
		# ISS-038: End of Battle Round step (07.03).
		PhaseManager.emit_signal("battle_round_ending", current_battle_round)
		var new_battle_round = current_battle_round + 1
		DebugLogger.info(str("ScoringPhase: Completing battle round, advancing to battle round %d" % new_battle_round))

		changes.append({
			"op": "set",
			"path": "meta.battle_round",
			"value": new_battle_round
		})

		# P1-37: Destroy reserves units not arrived by end of Round 3
		if current_battle_round == 3:
			var reserves_changes = _destroy_remaining_reserves()
			changes.append_array(reserves_changes)

	return {
		"success": true,
		"changes": changes,
		"message": "Turn ended, control switched to player %d" % next_player
	}

## 03.03 (audit #16): units with >1 positioned model, a HUMAN owner, and a
## failed coherency check. AI-owned units are left to the PhaseManager
## auto-pick hook.
##
## 19.03: the check runs over the whole ATTACHED unit (bodyguard + attached
## characters), the same membership FightPhase._validate_unit_coherency uses
## when it approves the pile-in / consolidate move that produced these
## positions. Measuring the bodyguard on its own reported models as
## out-of-coherency when they were in coherency via the attached character,
## and the player was asked to delete a model that was legally placed.
##
## Offenders are reported per COMPONENT unit (one pending entry each), so
## `entry.unit_id` always owns every model id in `entry.offenders`.
func _get_incoherent_human_units() -> Array:
	var out: Array = []
	var gc = GameState.state.get("meta", {}).get("game_config", {})
	var units = GameState.state.get("units", {})
	var ai_player_node = get_node_or_null("/root/AIPlayer")
	for unit_id in units:
		var unit = units[unit_id]
		# Attached characters are judged with their bodyguard's group, which
		# the bodyguard's own iteration covers — skip so they aren't measured
		# alone (and never twice).
		if unit.get("attached_to", null) != null:
			continue
		# 03.03 only applies to units ON THE BATTLEFIELD: embarked / reserve /
		# undeployed units have no positioned models to be incoherent with.
		if unit.get("embarked_in", null) != null:
			continue
		var owner := int(unit.get("owner", 0))
		var ptype := str(gc.get("player%d_type" % owner, "HUMAN")).to_upper()
		if ptype != "HUMAN":
			continue
		# game_config defaults to HUMAN when player types are missing (e.g.
		# older fixtures); if AIPlayer actually controls this owner there is
		# no human to make the 03.03 choice — leave the unit to the
		# PhaseManager auto-pick backstop instead of pausing the turn.
		if ai_player_node and ai_player_node.is_ai_player(owner):
			continue
		var coh = AttackSequence.check_attached_unit_coherency(str(unit_id), units)
		# Diagnostics: the two readings disagreeing means some validator let a
		# model reach a spot the other reading calls incoherent. Not fatal (the
		# player keeps the model), but it is the fingerprint of a move/pile-in/
		# consolidate solver placing models it should not.
		if coh.merged_offenders.size() != coh.solo_offenders.size():
			DebugLogger.info("ScoringPhase: 03.03 readings differ for %s — attached-unit(19.03) flags %s, standalone flags %s; only the intersection is treated as out of coherency" % [
				str(unit_id), str(coh.merged_offenders), str(coh.solo_offenders)])
		if coh.coherent:
			continue
		# Split the merged offender list back out per component unit so the
		# removal dialog / REMOVE_MODEL_FOR_COHERENCY validation keep their
		# "entry.unit_id owns entry.offenders" contract.
		var details := _describe_coherency_offenders(coh, units)
		var by_unit: Dictionary = {}
		for det in details:
			var oid := str(det.unit_id)
			if not by_unit.has(oid):
				by_unit[oid] = []
			by_unit[oid].append(det)
		for oid in by_unit:
			var ounit = units.get(oid, {})
			out.append({
				"unit_id": str(oid),
				"unit_name": ounit.get("meta", {}).get("name", str(oid)),
				"player": int(ounit.get("owner", owner)),
				"offenders": by_unit[oid].map(func(d): return str(d.model_id)),
				"offender_details": by_unit[oid],
				"group_ids": coh.group_ids.duplicate(),
			})
	return out

## Annotate each offender with how far it sits from the nearest OTHER model of
## its Attached unit, sorted most-isolated first.
##
## When the 9" envelope is what broke, EVERY model in the unit comes back as an
## offender (they are all >9" from the straggler), so an unordered list of ten
## identical "Remove mN" buttons tells the player nothing about which model is
## actually the problem. Sorting by isolation puts the straggler first, and the
## distance drives the button label + the emphasised board marker.
func _describe_coherency_offenders(coh: Dictionary, units: Dictionary) -> Array:
	var all_models: Array = []
	for gid in coh.get("group_ids", []):
		for m in units.get(gid, {}).get("models", []):
			if m.get("alive", true) and m.get("position") != null:
				all_models.append({"unit_id": str(gid), "model_id": str(m.get("id", "")), "model": m})

	var details: Array = []
	for off in coh.get("offenders", []):
		var oid := str(off.get("unit_id", ""))
		var mid := str(off.get("model_id", ""))
		var om = null
		for entry in all_models:
			if entry.unit_id == oid and entry.model_id == mid:
				om = entry.model
				break
		var nearest := -1.0
		if om != null:
			for entry in all_models:
				if entry.unit_id == oid and entry.model_id == mid:
					continue
				var d = Measurement.model_to_model_distance_inches(om, entry.model)
				if nearest < 0.0 or d < nearest:
					nearest = d
		details.append({"unit_id": oid, "model_id": mid, "nearest_inches": nearest})

	# §10 decision 2d: explicit tie-break (Godot sort_custom is unstable).
	details.sort_custom(func(a, b):
		if a.nearest_inches != b.nearest_inches:
			return a.nearest_inches > b.nearest_inches
		if str(a.unit_id) != str(b.unit_id):
			return str(a.unit_id) < str(b.unit_id)
		return str(a.model_id) < str(b.model_id))
	return details

func _is_human_player_11e(player: int) -> bool:
	var gc = GameState.state.get("meta", {}).get("game_config", {})
	return str(gc.get("player%d_type" % player, "HUMAN")).to_upper() == "HUMAN"

## Player-chosen card action targets: MissionManager validates the picks
## against the live eligibility and stands the auto-pick down; the UI then
## re-dispatches END_TURN to finish the turn the player asked for.
func _handle_resolve_card_action(action: Dictionary) -> Dictionary:
	var targets = action.get("targets", [])
	var res = MissionManager.resolve_card_action_11e(get_current_player(), targets)
	if not res.get("success", false):
		return {"success": false, "error": res.get("error", "Card action failed")}
	_awaiting_card_action = false
	_card_action_pending = {}
	log_phase_message("11e card action %s resolved: %s (player's choice)" % [
		res.get("action_name", "?"), str(res.get("applied", []))])
	return {
		"success": true,
		"changes": [],
		"message": "%s resolved" % res.get("action_name", "Card action"),
		"card_action_applied": res.get("applied", []),
		"awaiting_card_action": false,
	}

func _handle_skip_card_action(_action: Dictionary) -> Dictionary:
	var res = MissionManager.decline_card_action_11e(get_current_player())
	if not res.get("success", false):
		return {"success": false, "error": res.get("error", "Card action decline failed")}
	_awaiting_card_action = false
	_card_action_pending = {}
	log_phase_message("11e card action skipped (player's choice)")
	return {
		"success": true,
		"changes": [],
		"message": "Card action skipped",
		"awaiting_card_action": false,
	}

## Player-chosen 03.03 removal: destroy the chosen offender (no on-death
## triggers), then re-check — the gate clears when every human-owned unit
## is coherent again, and END_TURN can be re-dispatched.
func _handle_remove_model_for_coherency(action: Dictionary) -> Dictionary:
	var unit_id = str(action.get("unit_id", ""))
	var model_id = str(action.get("model_id", ""))
	var unit = GameState.state.get("units", {}).get(unit_id, {})
	var changes: Array = []
	for mi in range(unit.get("models", []).size()):
		if str(unit.models[mi].get("id", mi)) == model_id:
			changes.append({"op": "set", "path": StateSchema.path_model_field(unit_id, mi, "alive"), "value": false})
			changes.append({"op": "set", "path": StateSchema.path_model_field(unit_id, mi, "current_wounds"), "value": 0})
			break
	if changes.is_empty():
		return {"success": false, "errors": ["Model not found: %s in %s" % [model_id, unit_id]]}
	# Apply immediately so the re-check below sees the removal; the same
	# diffs also ride in the result for network sync (idempotent set ops,
	# so the pipeline re-apply is harmless).
	PhaseManager.apply_state_changes(changes)
	log_phase_message("03.03: removed %s from %s (player's choice, destroyed, no on-death triggers)" % [model_id, unit.get("meta", {}).get("name", unit_id)])

	_coherency_removal_pending = _get_incoherent_human_units()
	if _coherency_removal_pending.is_empty():
		_awaiting_coherency_removal = false
		DebugLogger.info("ScoringPhase: 03.03 coherency restored — END_TURN unblocked")
	return {
		"success": true,
		"changes": changes,
		"message": "Removed %s for coherency" % model_id,
		"coherency_removal_pending": _coherency_removal_pending,
		"awaiting_coherency_removal": _awaiting_coherency_removal,
	}

func _handle_game_end_turn() -> Dictionary:
	# Score Scorched Earth end-of-game burn bonuses BEFORE determining the winner
	# so the bonus VP counts toward the result.
	if MissionManager and MissionManager.has_method("score_end_of_game_burn_bonus"):
		MissionManager.score_end_of_game_burn_bonus()

	# 11e GDM primary missions: end-of-game conditions (e.g. "5VP enemy home
	# EOG") score before the winner is determined. Idempotent.
	if MissionManager and GameConstants.edition >= 11:
		MissionManager.score_primary_eog_11e()

	var winner := _determine_winner()

	DebugLogger.info(str("ScoringPhase: Final battle round complete — game ended. Winner: %s" % (
		"Draw" if winner == 0 else "Player %d" % winner)))

	var game_event_log = get_node_or_null("/root/GameEventLog")
	if game_event_log:
		var msg = "Game ended after %d battle rounds — %s" % [
			GameState.MAX_BATTLE_ROUNDS,
			"Draw" if winner == 0 else "Player %d wins" % winner,
		]
		game_event_log.add_info_entry(msg)

	var changes := [
		{"op": "set", "path": "meta.game_ended", "value": true},
		{"op": "set", "path": "meta.winner", "value": winner},
	]

	return {
		"success": true,
		"changes": changes,
		"message": "Game ended after %d battle rounds" % GameState.MAX_BATTLE_ROUNDS,
		"game_ended": true,
		"winner": winner,
	}

func _determine_winner() -> int:
	if not MissionManager or not MissionManager.has_method("get_vp_summary"):
		return 0
	var vp = MissionManager.get_vp_summary()
	var p1 = int(vp.get("player1", {}).get("total", 0))
	var p2 = int(vp.get("player2", {}).get("total", 0))
	if p1 > p2:
		return 1
	if p2 > p1:
		return 2
	return 0

func _create_flag_reset_changes(player: int) -> Array:
	"""Create state changes to reset per-turn action flags for a player's units"""
	var changes = []
	var units = game_state_snapshot.get("units", {})

	if units.is_empty():
		DebugLogger.info("ScoringPhase: No units found in game state, skipping flag reset")
		return changes

	var reset_count = 0
	var flags_to_reset = [
		"moved", "advanced", "fell_back", "remained_stationary",
		"cannot_shoot", "cannot_charge", "cannot_move",
		"has_shot", "has_fought", "charged_this_turn", "fights_first",
		"has_been_charged", "move_cap_inches",
		"is_engaged", "fight_priority",
		"burned_objective",
		"performed_ritual",
		"performed_terraform",
		# Turbo Boostas (Speedwaaagh!): the turbo's ASSAULT grant and hard
		# charge lock last until the end of the turn
		"turbo_boosted", "effect_advance_and_shoot",
		# 06_SYNTHESIS launch-blocker #5 / issue #365: Da Jump (Weirdboy psychic)
		# flag was never cleared across turn boundaries, permanently locking the
		# Weirdboy after one Da Jump. `awaiting_da_jump_placement` is also reset
		# as a safety net so a save mid-Da-Jump cannot strand the unit in
		# placement-pending state across a turn boundary. Mirrors the same
		# entries on the multiplayer path in `GameManager.process_end_scoring`.
		"da_jump_used_this_turn", "awaiting_da_jump_placement",
		"heroic_intervention",
		# 16.01 action lock from an advance / fall-back move or a shooting type
		# ("until the end of the turn / phase") — it was never cleared, so a unit
		# that advanced once could never start an action again (found with the
		# Codex: Orks (11e) MIND MOSTLY ON THE MISSION work).
		"cannot_start_action",
	]

	for unit_id in units:
		var unit = units[unit_id]

		# Only reset flags for units belonging to the player whose turn is starting
		if unit.get("owner", 0) != player:
			continue

		# Skip embarked units (they don't act while inside transports)
		if unit.get("embarked_in", null) != null:
			continue

		var flags = unit.get("flags", {})
		if flags.is_empty():
			continue

		var reset_flags_for_unit = []

		for flag in flags_to_reset:
			if flags.has(flag):
				changes.append({
					"op": "remove",
					"path": "units.%s.flags.%s" % [unit_id, flag]
				})
				reset_flags_for_unit.append(flag)

		if not reset_flags_for_unit.is_empty():
			reset_count += 1
			var unit_name = unit.get("meta", {}).get("name", unit_id)
			DebugLogger.info(str("ScoringPhase:   Reset flags for %s: %s" % [unit_name, reset_flags_for_unit]))

	if reset_count > 0:
		DebugLogger.info(str("ScoringPhase: Resetting flags for %d units owned by player %d" % [reset_count, player]))
	else:
		DebugLogger.info(str("ScoringPhase: No flags to reset for player %d units" % player))

	return changes

## Charge / fight flags that mean "this turn" and are read during the
## OPPONENT's turn too (FightSequencer eligibility + Fights First,
## made-a-charge-move stratagem gates, "has not fought" conditions). They are
## cleared for the player whose turn ENDED; _create_flag_reset_changes only
## covers the player whose turn is starting, so these used to survive the
## opponent's whole turn. Embarked units are included on purpose: a unit that
## charged and then embarked (KEEP IT RUNNIN') must not disembark next turn
## still "charged". Mirror: GameManager._create_ended_turn_flag_reset_diffs.
const ENDED_TURN_FLAGS := [
	"charged_this_turn", "fights_first", "heroic_intervention",
	"has_been_charged", "has_fought",
]

func _create_ended_turn_flag_reset_changes(player: int) -> Array:
	var changes: Array = []
	var units = game_state_snapshot.get("units", {})
	var cleared := 0
	for unit_id in units:
		var unit = units[unit_id]
		if int(unit.get("owner", 0)) != player:
			continue
		var flags = unit.get("flags", {})
		if flags.is_empty():
			continue
		var cleared_for_unit: Array = []
		for flag in ENDED_TURN_FLAGS:
			if flags.has(flag):
				changes.append({"op": "remove", "path": "units.%s.flags.%s" % [unit_id, flag]})
				cleared_for_unit.append(flag)
		if not cleared_for_unit.is_empty():
			cleared += 1
			DebugLogger.info(str("ScoringPhase:   End of P%d's turn — cleared %s on %s" % [player, cleared_for_unit, unit_id]))
	if cleared > 0:
		DebugLogger.info(str("ScoringPhase: Cleared end-of-turn charge/fight flags on %d unit(s) of player %d" % [cleared, player]))
	return changes

## A unit that disembarked (normal, emergency or assault) was "set up on the
## battlefield this turn" and cannot embark again THIS turn (18.02); the
## Blitz Brigade / Rollin' Deff "disembarked this turn" charge and advance
## bonuses read the same marker. Nothing ever cleared the top-level
## disembarked_this_phase field (TransportManager.reset_disembark_flags has no
## caller), so KEEP IT RUNNIN' and the normal Movement-phase embark refused
## the unit for the rest of the game. Cleared for ALL units at the end of every
## turn (an emergency disembark can happen in the opponent's turn), together
## with the 11e flags.disembarked_this_turn marker. Mirror:
## GameManager._create_disembark_marker_reset_diffs.
func _create_disembark_marker_reset_changes() -> Array:
	var changes: Array = []
	var units = game_state_snapshot.get("units", {})
	for unit_id in units:
		var unit = units[unit_id]
		if unit.get("disembarked_this_phase", false):
			changes.append({"op": "set", "path": "units.%s.disembarked_this_phase" % unit_id, "value": false})
			DebugLogger.info(str("ScoringPhase:   End of turn — %s may embark again (disembark marker cleared)" % unit_id))
		if unit.get("flags", {}).has("disembarked_this_turn"):
			changes.append({"op": "remove", "path": "units.%s.flags.disembarked_this_turn" % unit_id})
	return changes

func _destroy_remaining_reserves() -> Array:
	"""P1-37: At end of Round 3, destroy any units still IN_RESERVES.
	Per 10th Edition rules, reserves units not on the battlefield by end of
	Round 3 count as destroyed."""
	var changes = []
	var units = game_state_snapshot.get("units", {})
	var destroyed_units_by_player: Dictionary = {1: [], 2: []}
	var game_event_log = get_node_or_null("/root/GameEventLog")

	# First pass: find units directly in reserves
	var reserves_unit_ids: Array = []
	for unit_id in units:
		var unit = units[unit_id]
		if unit.get("status", -1) == GameStateData.UnitStatus.IN_RESERVES:
			# 11e 20.04 exception: repositioned units (20.02 — removed from the
			# battlefield into strategic reserves during the battle, e.g.
			# INSTINCTIVE HUNTERS) are not destroyed.
			if unit.get("flags", {}).get("repositioned_to_reserves", false):
				continue
			reserves_unit_ids.append(unit_id)

	# Second pass: also find units embarked in a reserves transport
	for unit_id in units:
		var unit = units[unit_id]
		var embarked_in = unit.get("embarked_in", null)
		if embarked_in != null and embarked_in in reserves_unit_ids:
			if unit_id not in reserves_unit_ids:
				reserves_unit_ids.append(unit_id)

	# Now destroy all identified units
	for unit_id in reserves_unit_ids:
		var unit = units[unit_id]
		var owner = unit.get("owner", 0)
		var unit_name = unit.get("meta", {}).get("name", unit_id)
		var models = unit.get("models", [])

		DebugLogger.info(str("ScoringPhase: P1-37 — Destroying reserves unit '%s' (player %d) — not arrived by end of Round 3" % [unit_name, owner]))

		# Mark all models as dead
		for i in range(models.size()):
			if models[i].get("alive", true):
				changes.append({
					"op": "set",
					"path": "units.%s.models.%d.alive" % [unit_id, i],
					"value": false
				})

		destroyed_units_by_player[owner].append(unit_name)

		# Report unit destruction for secondary mission scoring
		var secondary_mgr = get_node_or_null("/root/SecondaryMissionManager")
		if secondary_mgr:
			secondary_mgr.check_and_report_unit_destroyed(unit_id)

		# Report unit destruction for primary mission scoring
		# The "destroying player" is the opponent since they benefit from VP
		if MissionManager:
			var destroyed_by = 2 if owner == 1 else 1
			MissionManager.record_unit_destroyed(destroyed_by)

	# Notify both players via game event log and toast
	for player in [1, 2]:
		var destroyed_names = destroyed_units_by_player[player]
		if destroyed_names.size() > 0:
			var names_str = ", ".join(destroyed_names)
			var msg = "Player %d reserves destroyed (not arrived by Round 3): %s" % [player, names_str]
			DebugLogger.info(str("ScoringPhase: %s" % msg))
			if game_event_log:
				game_event_log.add_player_entry(player, "Reserves destroyed (not arrived by Round 3): %s" % names_str)

	# Show toast notification if any units were destroyed
	var total_destroyed = destroyed_units_by_player[1].size() + destroyed_units_by_player[2].size()
	if total_destroyed > 0:
		var toast_mgr = get_node_or_null("/root/ToastManager")
		if toast_mgr:
			var all_names = []
			for player in [1, 2]:
				for unit_name in destroyed_units_by_player[player]:
					all_names.append("P%d %s" % [player, unit_name])
			toast_mgr.show_warning("Reserves destroyed (Round 3 ended): %s" % ", ".join(all_names))
		DebugLogger.info(str("ScoringPhase: P1-37 — Total %d reserves unit(s) destroyed at end of Round 3" % total_destroyed))
	else:
		DebugLogger.info("ScoringPhase: P1-37 — No reserves units remaining at end of Round 3")

	return changes

func _should_complete_phase() -> bool:
	# Only complete after END_TURN, not after a discard action
	return _turn_ended

# ============================================================================
# ACROBATIC ESCAPE VANISH (End of opponent's turn)
# ============================================================================

func _get_acrobatic_escape_vanish_eligible(current_player: int) -> Array:
	"""Find units with Acrobatic Escape that belong to the opponent and are NOT within 3\" of enemies.
	The current_player is the active player whose turn is ending — the opponent's Callidus can vanish."""
	var eligible = []
	var all_units = game_state_snapshot.get("units", {})
	var opponent = 2 if current_player == 1 else 1

	for unit_id in all_units:
		var unit = all_units[unit_id]
		if int(unit.get("owner", 0)) != opponent:
			continue

		# Check if unit has Acrobatic Escape ability
		var abilities = unit.get("meta", {}).get("abilities", [])
		var has_ability = false
		for ability in abilities:
			if ability is Dictionary and ability.get("name", "") == "Acrobatic Escape":
				has_ability = true
				break
			elif ability is String and ability == "Acrobatic Escape":
				has_ability = true
				break

		if not has_ability:
			continue

		# Check if unit is alive and deployed
		var models = unit.get("models", [])
		var has_alive = false
		for model in models:
			if model.get("alive", true):
				has_alive = true
				break
		if not has_alive:
			continue

		if unit.get("status", 0) != GameStateData.UnitStatus.DEPLOYED:
			continue

		# Must NOT be within 3" of any enemy model
		if _is_unit_within_distance_of_enemies(unit, unit_id, 3.0):
			var unit_name = unit.get("meta", {}).get("name", unit_id)
			DebugLogger.info(str("ScoringPhase: ACROBATIC ESCAPE: %s is within 3\" of enemies — cannot vanish" % unit_name))
			continue

		var unit_name = unit.get("meta", {}).get("name", unit_id)
		eligible.append({
			"unit_id": unit_id,
			"unit_name": unit_name,
			"player": opponent,
		})
		DebugLogger.info(str("ScoringPhase: ACROBATIC ESCAPE: %s (player %d) eligible to vanish" % [unit_name, opponent]))

	return eligible

func _is_unit_within_distance_of_enemies(unit: Dictionary, unit_id: String, distance_inches: float) -> bool:
	"""Check if any enemy model is within the specified distance (edge-to-edge) of any model in the unit."""
	var all_units = game_state_snapshot.get("units", {})
	var unit_owner = int(unit.get("owner", 0))

	for other_unit_id in all_units:
		if other_unit_id == unit_id:
			continue
		var other_unit = all_units[other_unit_id]
		if int(other_unit.get("owner", 0)) == unit_owner:
			continue

		# Skip destroyed units
		var other_alive = false
		for m in other_unit.get("models", []):
			if m.get("alive", true):
				other_alive = true
				break
		if not other_alive:
			continue

		var models1 = unit.get("models", [])
		var models2 = other_unit.get("models", [])

		for model1 in models1:
			if not model1.get("alive", true):
				continue
			for model2 in models2:
				if not model2.get("alive", true):
					continue
				var dist = Measurement.model_to_model_distance_inches(model1, model2)
				if dist <= distance_inches:
					return true

	return false

func _handle_acrobatic_escape_vanish(action: Dictionary) -> Dictionary:
	"""Remove the Callidus from the battlefield and put into reserves."""
	var unit_id = action.get("unit_id", "")
	var unit = game_state_snapshot.get("units", {}).get(unit_id, {})
	var unit_name = unit.get("meta", {}).get("name", unit_id)
	var player = int(unit.get("owner", 0))

	DebugLogger.info(str("ScoringPhase: ACROBATIC ESCAPE: %s vanishing from battlefield — moving to reserves" % unit_name))

	var changes = []

	# Set unit status to IN_RESERVES
	changes.append({
		"op": "set",
		"path": "units.%s.status" % unit_id,
		"value": GameStateData.UnitStatus.IN_RESERVES
	})

	# Set flag so we know this is an Acrobatic Escape reserves (for destruction at battle end)
	changes.append({
		"op": "set",
		"path": "units.%s.flags.acrobatic_escape_reserves" % unit_id,
		"value": true
	})

	# Log the event
	var game_event_log = get_node_or_null("/root/GameEventLog")
	if game_event_log:
		game_event_log.add_player_entry(player, "Acrobatic Escape: %s vanished from the battlefield" % unit_name)

	# Show toast
	var toast_mgr = get_node_or_null("/root/ToastManager")
	if toast_mgr:
		toast_mgr.show_toast("Acrobatic Escape: %s vanished — will return next Movement phase" % unit_name)

	# Remove from pending list
	_acrobatic_escape_vanish_pending = _acrobatic_escape_vanish_pending.filter(
		func(u): return u.unit_id != unit_id
	)

	# Check for more pending units
	if not _acrobatic_escape_vanish_pending.is_empty():
		var next = _acrobatic_escape_vanish_pending[0]
		DebugLogger.info(str("ScoringPhase: ACROBATIC ESCAPE: Next eligible — %s (player %d)" % [next.unit_name, next.player]))
		emit_signal("acrobatic_escape_vanish_available", next.unit_id, next.unit_name, next.player)

		return {
			"success": true,
			"changes": changes,
			"message": "Acrobatic Escape: %s vanished" % unit_name,
			"trigger_acrobatic_escape_vanish": true,
			"acrobatic_escape_vanish_unit_id": next.unit_id,
			"acrobatic_escape_vanish_player": next.player,
		}

	# All resolved — now do the actual end turn
	_awaiting_acrobatic_escape_vanish = false

	# Process the actual end turn now
	var end_turn_result = _handle_end_turn()
	# Merge our changes with the end-turn changes
	var all_changes = changes.duplicate()
	all_changes.append_array(end_turn_result.get("changes", []))
	end_turn_result["changes"] = all_changes
	return end_turn_result

func _handle_decline_acrobatic_escape_vanish(action: Dictionary) -> Dictionary:
	"""Player chose not to vanish the Callidus."""
	var unit_id = action.get("unit_id", "")
	var unit_name = ""
	if not unit_id.is_empty():
		var unit = game_state_snapshot.get("units", {}).get(unit_id, {})
		unit_name = unit.get("meta", {}).get("name", unit_id)
	DebugLogger.info(str("ScoringPhase: ACROBATIC ESCAPE: %s declined vanish — staying on battlefield" % unit_name))

	# Remove from pending list
	_acrobatic_escape_vanish_pending = _acrobatic_escape_vanish_pending.filter(
		func(u): return u.unit_id != unit_id
	)

	# Check for more pending units
	if not _acrobatic_escape_vanish_pending.is_empty():
		var next = _acrobatic_escape_vanish_pending[0]
		DebugLogger.info(str("ScoringPhase: ACROBATIC ESCAPE: Next eligible — %s (player %d)" % [next.unit_name, next.player]))
		emit_signal("acrobatic_escape_vanish_available", next.unit_id, next.unit_name, next.player)

		return {
			"success": true,
			"changes": [],
			"message": "%s stays on the battlefield" % unit_name,
			"trigger_acrobatic_escape_vanish": true,
			"acrobatic_escape_vanish_unit_id": next.unit_id,
			"acrobatic_escape_vanish_player": next.player,
		}

	# All resolved — now do the actual end turn
	_awaiting_acrobatic_escape_vanish = false

	# Process the actual end turn
	return _handle_end_turn()

# ============================================================================
# END-OF-TURN REDEPLOY TO RESERVES (From Golden Light, Guerrilla Tactics, etc.)
# ============================================================================

func _get_end_turn_redeploy_eligible(current_player: int) -> Array:
	var eligible = []
	var all_units = game_state_snapshot.get("units", {})
	var opponent = 2 if current_player == 1 else 1
	var ability_mgr = get_node_or_null("/root/UnitAbilityManager")

	for unit_id in all_units:
		var unit = all_units[unit_id]
		if int(unit.get("owner", 0)) != opponent:
			continue

		if unit.get("status", 0) != GameStateData.UnitStatus.DEPLOYED:
			continue

		var models = unit.get("models", [])
		var has_alive = false
		for model in models:
			if model.get("alive", true):
				has_alive = true
				break
		if not has_alive:
			continue

		var abilities = unit.get("meta", {}).get("abilities", [])
		for ability_def in END_TURN_REDEPLOY_ABILITIES:
			var ability_name = ability_def["ability_name"]
			var has_ability = false
			for ability in abilities:
				if ability is Dictionary and ability.get("name", "") == ability_name:
					has_ability = true
					break
				elif ability is String and ability == ability_name:
					has_ability = true
					break

			if not has_ability:
				continue

			# Check once-per-battle usage
			if ability_def["once_per_battle"] and ability_mgr:
				if ability_mgr.is_once_per_battle_used(unit_id, ability_name):
					DebugLogger.info(str("ScoringPhase: END-TURN REDEPLOY: %s already used %s this battle" % [unit.get("meta", {}).get("name", unit_id), ability_name]))
					continue

			# Must NOT be within Engagement Range of enemies
			if _is_unit_within_distance_of_enemies(unit, unit_id, ability_def["distance_check"]):
				var unit_name = unit.get("meta", {}).get("name", unit_id)
				DebugLogger.info(str("ScoringPhase: END-TURN REDEPLOY: %s is within Engagement Range — cannot use %s" % [unit_name, ability_name]))
				continue

			var unit_name = unit.get("meta", {}).get("name", unit_id)
			eligible.append({
				"unit_id": unit_id,
				"unit_name": unit_name,
				"player": opponent,
				"ability_name": ability_name,
			})
			DebugLogger.info(str("ScoringPhase: END-TURN REDEPLOY: %s (player %d) eligible via %s" % [unit_name, opponent, ability_name]))
			break  # One ability per unit is enough

	return eligible

func _handle_end_turn_redeploy(action: Dictionary) -> Dictionary:
	var unit_id = action.get("unit_id", "")
	var unit = game_state_snapshot.get("units", {}).get(unit_id, {})
	var unit_name = unit.get("meta", {}).get("name", unit_id)
	var player = int(unit.get("owner", 0))

	# Find the ability name from pending list
	var ability_name = ""
	for pending in _end_turn_redeploy_pending:
		if pending.unit_id == unit_id:
			ability_name = pending.ability_name
			break

	DebugLogger.info(str("ScoringPhase: END-TURN REDEPLOY: %s using %s — moving to Strategic Reserves" % [unit_name, ability_name]))

	var changes = []

	changes.append({
		"op": "set",
		"path": "units.%s.status" % unit_id,
		"value": GameStateData.UnitStatus.IN_RESERVES
	})

	changes.append({
		"op": "set",
		"path": "units.%s.reserve_type" % unit_id,
		"value": "strategic_reserves"
	})

	changes.append({
		"op": "set",
		"path": "units.%s.flags.strategic_reserves_redeploy" % unit_id,
		"value": true
	})

	# Mark once-per-battle used
	var ability_mgr = get_node_or_null("/root/UnitAbilityManager")
	if ability_mgr:
		ability_mgr.mark_once_per_battle_used(unit_id, ability_name)

	var game_event_log = get_node_or_null("/root/GameEventLog")
	if game_event_log:
		game_event_log.add_player_entry(player, "%s: %s removed to Strategic Reserves" % [ability_name, unit_name])

	var toast_mgr = get_node_or_null("/root/ToastManager")
	if toast_mgr:
		toast_mgr.show_toast("%s: %s moved to Strategic Reserves — will return next Movement phase" % [ability_name, unit_name])

	# Remove from pending list
	_end_turn_redeploy_pending = _end_turn_redeploy_pending.filter(
		func(u): return u.unit_id != unit_id
	)

	# Check for more pending units
	if not _end_turn_redeploy_pending.is_empty():
		var next = _end_turn_redeploy_pending[0]
		DebugLogger.info(str("ScoringPhase: END-TURN REDEPLOY: Next eligible — %s (player %d) via %s" % [next.unit_name, next.player, next.ability_name]))
		emit_signal("end_turn_redeploy_available", next.unit_id, next.unit_name, next.player, next.ability_name)

		return {
			"success": true,
			"changes": changes,
			"message": "%s: %s moved to Strategic Reserves" % [ability_name, unit_name],
			"trigger_end_turn_redeploy": true,
			"end_turn_redeploy_unit_id": next.unit_id,
			"end_turn_redeploy_player": next.player,
			"end_turn_redeploy_ability": next.ability_name,
		}

	_awaiting_end_turn_redeploy = false

	var end_turn_result = _handle_end_turn()
	var all_changes = changes.duplicate()
	all_changes.append_array(end_turn_result.get("changes", []))
	end_turn_result["changes"] = all_changes
	return end_turn_result

func _handle_decline_end_turn_redeploy(action: Dictionary) -> Dictionary:
	var unit_id = action.get("unit_id", "")
	var unit_name = ""
	if not unit_id.is_empty():
		var unit = game_state_snapshot.get("units", {}).get(unit_id, {})
		unit_name = unit.get("meta", {}).get("name", unit_id)
	DebugLogger.info(str("ScoringPhase: END-TURN REDEPLOY: %s declined — staying on battlefield" % unit_name))

	_end_turn_redeploy_pending = _end_turn_redeploy_pending.filter(
		func(u): return u.unit_id != unit_id
	)

	if not _end_turn_redeploy_pending.is_empty():
		var next = _end_turn_redeploy_pending[0]
		DebugLogger.info(str("ScoringPhase: END-TURN REDEPLOY: Next eligible — %s (player %d) via %s" % [next.unit_name, next.player, next.ability_name]))
		emit_signal("end_turn_redeploy_available", next.unit_id, next.unit_name, next.player, next.ability_name)

		return {
			"success": true,
			"changes": [],
			"message": "%s stays on the battlefield" % unit_name,
			"trigger_end_turn_redeploy": true,
			"end_turn_redeploy_unit_id": next.unit_id,
			"end_turn_redeploy_player": next.player,
			"end_turn_redeploy_ability": next.ability_name,
		}

	_awaiting_end_turn_redeploy = false
	return _handle_end_turn()
