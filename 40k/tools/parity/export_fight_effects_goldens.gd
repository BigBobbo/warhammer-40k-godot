extends "res://tools/parity/export_fight_goldens.gd"

# Ork / Custodes Fight-phase stratagem EFFECTS (session Z3, R1's never-fired stratagems,
# .llm/orks-custodes-rule-coverage.md): Y6's live FightPhase oracle (export_fight_goldens.gd)
# with each stratagem USED and the same fight with its window DECLINED (same seed, same board),
# so the engine test can prove the effect matches Godot used and unused: HIT 'EM HARDER /
# MOW 'EM DOWN (War Horde), UNBRIDLED CARNAGE (Green Tide), CRAZED RAMPAGE (Dread Mob),
# BEARERS OF HIS LIGHT / SLAYERS OF NIGHTMARES (Emissaries Imperatus), ANATHEMA BLADEMASTERY
# (Null Maiden Vigil, both options), LIGHTNING WRATH (Dread Host), EMPEROR'S DOMAIN (Honoured
# Companions), HONOURED INTERRED (Might of the Moritoi), KEEP IT RUNNIN' (Blitz Brigade).
#
# The case's "use" is {window_id: {csv | id, target?, variant?}} (variants: a try without the
# option, refused, then the case's option or the first one; secondary choices as Y6's).
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty; --only=<prefix,...> to probe):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_fight_effects_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-fight-effects-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-fight-effects-goldens.json

var _only := ""

func _initialize() -> void:
	super._initialize()
	if _out_path == "user://parity/godot-fight-goldens.json":
		_out_path = "user://parity/godot-fight-effects-goldens.json"
	for a in OS.get_cmdline_user_args():
		if str(a).begins_with("--only="):
			_only = str(a).split("=", true, 1)[1]

## A used case and its declined twin (same prep, same seed).
func _pair(out: Array, name: String, fixture: String, prep: Dictionary, use: Dictionary, extra: Dictionary = {}) -> void:
	var used := {"name": name, "fixture": fixture, "prep": prep.duplicate(true), "use": use}
	var declined := {"name": name + "_declined", "fixture": fixture, "prep": prep.duplicate(true)}
	for k in extra:
		used[k] = extra[k]
		declined[k] = extra[k]
	out.append(used)
	out.append(declined)

func _cases() -> Array:
	var out: Array = []
	# ── ork11e_orks_active (P1 Orks): Custodian Guard A (charged, Fights First) attack Boyz B; the Orks fight back. ──
	var cga := {"fights_first": true, "charged_this_turn": true}
	_pair(out, "hit_em_harder", "ork11e_orks_active", {"detachments": {"1": "War Horde"}, "flags": {"U_CUSTODIAN_GUARD_A": cga}},
		{"unit_selected_to_fight": {"csv": "hit-em-harder-war-horde"}})
	# UNBRIDLED CARNAGE: Boyz B (a BOYZ unit) charged this turn.
	_pair(out, "unbridled_carnage", "ork11e_orks_active", {"detachments": {"1": "Green Tide"},
		"flags": {"U_CUSTODIAN_GUARD_A": cga, "U_BOYZ_B": cga}},
		{"unit_selected_to_fight": {"csv": "unbridled-carnage-green-tide", "target": "U_BOYZ_B"}})
	# MOW 'EM DOWN: the Trukk (ORKS VEHICLE, not a WALKER) charged into Custodian Guard E.
	_pair(out, "mow_em_down", "ork11e_orks_active", {"detachments": {"1": "War Horde"},
		"place": {"U_TRUKK_A": {"x": 34.2, "y": 35.6, "n": 1}},
		"flags": {"U_CUSTODIAN_GUARD_A": cga, "U_TRUKK_A": {"charged_this_turn": true}}},
		{"unit_selected_to_fight": {"csv": "mow-em-down-war-horde", "target": "U_TRUKK_A"}}, {"targets": {"U_TRUKK_A": "U_CUSTODIAN_GUARD_E"}})
	# CRAZED RAMPAGE: the Prosecutors (Fights First) attack the Deff Dread (ORKS WALKER).
	_pair(out, "crazed_rampage", "ork11e_orks_active", {"detachments": {"1": "Dread Mob"},
		"flags": {"U_PROSECUTORS_A": cga}},
		{"enemy_targets_unit_fight": {"csv": "crazed-rampage-dread-mob", "target": "U_DEFF_DREAD_A"}}, {"targets": {"U_PROSECUTORS_A": "U_DEFF_DREAD_A"}})
	# KEEP IT RUNNIN': the Breaka Boyz (eligible to fight, unengaged) moved next to the Trukk, end of the phase.
	_pair(out, "keep_it_runnin", "ork11e_orks_active", {"detachments": {"1": "Blitz Brigade"},
		"place": {"U_BREAKA_BOYZ_A": {"x": 16.0, "y": 8.6, "dx": 1.0}},
		"flags": {"U_CUSTODIAN_GUARD_A": cga, "U_BREAKA_BOYZ_A": {"charged_this_turn": true}}},
		{"fight_phase_end": {"csv": "keep-it-runnin-blitz-brigade", "target": "U_BREAKA_BOYZ_A"}})
	# ── cus11e_c5_active (P1 Custodes): Custodian Guard A (charged, Fights First) fight Boyz B. ──
	var cus := {"U_CUSTODIAN_GUARD_A": cga}
	_pair(out, "bearers_of_his_light", "cus11e_c5_active", {"detachments": {"1": "Emissaries Imperatus"}, "flags": cus},
		{"unit_selected_to_fight": {"csv": "bearers-of-his-light-emissaries-imperatus"}})
	# SLAYERS OF NIGHTMARES: the Blade Champion (T6) against the Deff Dread (T higher).
	_pair(out, "slayers_of_nightmares", "cus11e_c5_active", {"detachments": {"1": "Emissaries Imperatus"}, "flags": cus},
		{"unit_selected_to_fight": {"csv": "slayers-of-nightmares-emissaries-imperatus", "target": "U_BLADE_CHAMPION_A"}},
		{"targets": {"U_BLADE_CHAMPION_A": "U_DEFF_DREAD_A"}})
	for v in ["lethal_hits", "sustained_hits"]:
		out.append({"name": "anathema_blademastery_" + v, "fixture": "cus11e_c5_active", "prep": {"detachments": {"1": "Null Maiden Vigil"}, "flags": cus},
			"use": {"unit_selected_to_fight": {"csv": "anathema-blademastery-null-maiden-vigil", "variant": v}}})
	out.append({"name": "anathema_blademastery_no_option", "fixture": "cus11e_c5_active", "prep": {"detachments": {"1": "Null Maiden Vigil"}, "flags": cus},
		"use": {"unit_selected_to_fight": {"csv": "anathema-blademastery-null-maiden-vigil"}}})
	out.append({"name": "anathema_blademastery_declined", "fixture": "cus11e_c5_active", "prep": {"detachments": {"1": "Null Maiden Vigil"}, "flags": cus}})
	# LIGHTNING WRATH: the Contemptor (charged) piles in toward the Meganobz placed ~6.5" away: a 4" pile-in
	# (D3+3 >= 4) used, refused without the stratagem (then 3").
	var lw := {"detachments": {"1": "Dread Host"}, "place": {"U_MEGANOBZ_A": {"x": 31.0, "y": 25.2, "dx": 1.6}},
		"flags": {"U_CUSTODIAN_GUARD_A": cga, "U_CONTEMPTOR_A": {"charged_this_turn": true}}}
	_pair(out, "lightning_wrath", "cus11e_c5_active", lw, {"unit_selected_to_pile_in": {"csv": "lightning-wrath-dread-host", "target": "U_CONTEMPTOR_A"}},
		{"pile_in": {"unit": "U_CONTEMPTOR_A", "inches": [4.0, 3.0]}})
	# EMPEROR'S DOMAIN: Custodian Guard A selected to consolidate.
	_pair(out, "emperors_domain", "cus11e_c5_active", {"detachments": {"1": "Honoured Companions"}, "flags": cus},
		{"unit_selected_to_consolidate": {"csv": "emperors-domain-honoured-companions", "target": "U_CUSTODIAN_GUARD_A"}},
		{"consolidate": "U_CUSTODIAN_GUARD_A"})
	# HONOURED INTERRED (panel stratagem, the Fight phase): the Contemptor's aura (re-roll hit rolls of 1).
	out.append({"name": "honoured_interred", "fixture": "cus11e_c5_active", "prep": {"detachments": {"1": "Might of the Moritoi"}, "flags": cus},
		"actions": [{"type": "USE_STRATAGEM", "player": 1, "stratagem_id": "faction_ac_might_of_the_moritoi_honoured_interred", "target_unit_id": "U_CONTEMPTOR_A"}]})
	out.append({"name": "honoured_interred_declined", "fixture": "cus11e_c5_active", "prep": {"detachments": {"1": "Might of the Moritoi"}, "flags": cus}})
	if _only != "":
		return out.filter(func(c): return Array(_only.split(",")).any(func(pre): return str(c.name).begins_with(pre)))
	return out

## Y6's autoplay, with the window answer named by csv or id, optional target and option (variant).
func _next_actions(phase, c: Dictionary) -> Array:
	if phase.has_pending_stratagem_window():
		var pend: Dictionary = phase.get_pending_stratagem_window()
		var wid := str(pend.get("window_id", ""))
		var player := int(pend.get("player", 0))
		var want = c.get("use", {}).get(wid, null)
		if want is Dictionary:
			for o in pend.get("offers", []):
				var sid := str(o.get("stratagem_id", ""))
				var s = SM.get_stratagem(sid)
				if want.has("id") and sid != str(want.id):
					continue
				if want.has("csv") and str(s.get("csv_id", "")) != str(want.csv):
					continue
				for t in o.get("targets", []):
					var tgt := str(t.get("unit_id", ""))
					if str(want.get("target", "")) != "" and tgt != str(want.target):
						continue
					c.use.erase(wid)  # once per case
					var use := {"type": "USE_WINDOW_STRATAGEM", "player": player, "window_id": wid, "stratagem_id": sid, "target_unit_id": tgt}
					if want.has("variant"):
						use["context"] = {"variant_id": str(want.variant)}
					var vs: Array = t.get("variants", [])
					if not want.has("variant") and bool(t.get("require_variant", false)) and not vs.is_empty():
						var with_variant := use.duplicate(true)
						with_variant["context"] = {"variant_id": str(vs[0].get("id", ""))}
						return [use, with_variant]
					var sec = t.get("secondary", null)
					if sec is Dictionary and not sec.get("options", []).is_empty():
						var with_choice := use.duplicate(true)
						var cx: Dictionary = with_choice.get("context", {})
						cx["secondary_id"] = str(sec.options[0].get("id", ""))
						with_choice["context"] = cx
						return [use, with_choice]
					return [use]
			return [{"type": "DECLINE_WINDOW_STRATAGEM", "player": player, "window_id": wid}]
		return super._next_actions(phase, c)
	# The case's scripted actions first (panel stratagems), once each.
	if not c.has("_acted"):
		c["_acted"] = 0
	var scripted: Array = c.get("actions", [])
	if int(c._acted) < scripted.size() and not phase.has_pending_stratagem_window():
		var a: Dictionary = scripted[int(c._acted)].duplicate(true)
		c["_acted"] = int(c._acted) + 1
		return [a]
	# A Custodes pile-in: select the unit (unit_selected_to_pile_in), then a move of each listed length
	# toward the closest enemy model until one is accepted.
	var pi: Dictionary = c.get("pile_in", {})
	if not pi.is_empty() and int(phase.pile_in_step_11e) == int(phase.PileInStep11e.ACTIVE) \
			and int(GS.state.units[str(pi.unit)].get("owner", 0)) == int(phase.piling_in_player_11e):
		if not c.has("_pi_selected"):
			c["_pi_selected"] = true
			return [{"type": "CUS11E_SELECT_PILE_IN_UNIT", "unit_id": str(pi.unit), "player": int(phase.piling_in_player_11e)}]
		var tries: Array = c.get("_pi_left", Array(pi.inches).duplicate())
		if not c.get("_pi_done", false) and not tries.is_empty():
			var k := float(tries.pop_front())
			c["_pi_left"] = tries
			return [_toward_enemy_action("PILE_IN", str(pi.unit), int(phase.piling_in_player_11e), k)]
	# A Custodes consolidation: select the unit (unit_selected_to_consolidate) once.
	var cu := str(c.get("consolidate", ""))
	if cu != "" and not c.has("_cu_selected") and int(phase.consolidation_step_11e) == int(phase.ConsolidationStep11e.ACTIVE) \
			and int(GS.state.units[cu].get("owner", 0)) == int(phase.consolidating_player_11e):
		c["_cu_selected"] = true
		return [{"type": "CUS11E_SELECT_CONSOLIDATION_UNIT", "unit_id": cu, "player": int(phase.consolidating_player_11e)}]
	return super._next_actions(phase, c)

## Every alive model of `uid` moved `inches` straight toward the closest enemy model.
func _toward_enemy_action(kind: String, uid: String, player: int, inches: float) -> Dictionary:
	var movements := {}
	var models: Array = GS.state.units[uid].get("models", [])
	var enemies: Array = []
	for eid in GS.state.units:
		var e: Dictionary = GS.state.units[eid]
		if int(e.get("owner", 0)) == player:
			continue
		for em in e.get("models", []):
			if em.get("alive", true) and em.get("position", null) != null:
				enemies.append(Vector2(float(em.position.x), float(em.position.y)))
	for i in range(models.size()):
		var m = models[i]
		if not m.get("alive", true) or m.get("position", null) == null:
			continue
		var p := Vector2(float(m.position.x), float(m.position.y))
		var best := p
		var bd := INF
		for ep in enemies:
			if p.distance_to(ep) < bd:
				bd = p.distance_to(ep)
				best = ep
		movements[str(i)] = p + (best - p).normalized() * inches * PX  # Vector2, as FightController sends
	return {"type": kind, "unit_id": uid, "player": player, "movements": movements}
