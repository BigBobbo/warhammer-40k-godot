extends "res://tools/parity/export_shooting_goldens.gd"

# Parity oracle for the EFFECTS of the Ork shooting stratagems on the attacks they modify
# (session Z3, Orks / Custodes SHOOTING + COMMAND rule-effect parity). It is Y6's live
# ShootingPhase oracle (export_shooting_goldens.gd: the same fixtures staging, data-only
# prep, phase entry, scripted autoplay, digest — every unit's models / flags, CP, the
# pending window, the dice_log entries added, the RNG counter) with other cases: each Ork
# shooting stratagem USED on the unit selected to shoot (or, for the defensive ones, on the
# unit an enemy shoots), then the atomic SHOOT whose dice the stratagem changes
# (RulesEngine.gd:10608-10830 — Rapid Fire +1, sustained / lethal hits, +1 to wound,
# +1 AP within 9", hazardous, -1 to wound, the 1-3 hit fail band), and the same shot with
# the window DECLINED (the unmodified baseline, same seed). VINDICTIVE ARTILLERISTS: every
# option, and a USE without one (require_variant: refused).
#
# Not reachable on these fixtures (recorded as gaps, not cases): DRIVE-BY BUSTIN' (needs a
# Firing Deck transport with an embarked unit; the Trukk carries none), LONG, UNCONTROLLED
# BURSTS' re-roll (only against a FLY target; the Custodes of ork11e_orks_active have none).
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_shooting_effects_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-shooting-effects-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-shooting-effects-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const CSV_CRD := "close-range-dakka-war-horde"
const CSV_VA := "vindictive-artillerists-madcap-meks"
const CSV_KUSTOM := "kustom-dakka-shoota-boyz"
const CSV_GLOWIN := "glowin-dakka-shoota-boyz"
const CSV_NED := "never-enough-dakka-shoota-boyz"
const CSV_LUB := "long-uncontrolled-bursts-flyboyz"
const CSV_DAKKASTORM := "dakkastorm-kult-of-speed"
const CSV_HB := "hulking-brutes-bully-boyz"
const CSV_SPF := "speediest-freeks-kult-of-speed"

func _initialize() -> void:
	super._initialize()
	if _out_path == "user://parity/godot-shooting-goldens.json":
		_out_path = "user://parity/godot-shooting-effects-goldens.json"

## A used case and its declined twin (same prep, same shot, same seed).
func _pair(out: Array, name: String, fixture: String, det: Dictionary, shot: Dictionary, use: Dictionary, extra: Dictionary = {}) -> void:
	var used := {"name": name, "fixture": fixture, "prep": {"detachments": det, "unready": true}, "shots": [shot]}
	for k in extra:
		used[k] = extra[k]
	for k in use:
		used[k] = use[k]
	out.append(used)
	var declined := {"name": name + "_declined", "fixture": fixture, "prep": {"detachments": det, "unready": true}, "shots": [shot]}
	for k in extra:
		declined[k] = extra[k]
	out.append(declined)

func _cases() -> Array:
	var out: Array = []
	# ── ork11e_orks_active: P1 Orks (active), P2 Custodes ──
	# Boyz B (19, 28.9) shoot Custodian Guard A (20.2, 31.3): within half range (Rapid Fire) and 9" (GLOWIN').
	var boyz := {"unit": "U_BOYZ_B", "target": "U_CUSTODIAN_GUARD_A", "rng_seed": 101}
	_pair(out, "close_range_dakka", "ork11e_orks_active", {"1": "War Horde"}, boyz,
		{"use": {"unit_selected_to_shoot": {"csv": CSV_CRD, "target": "U_BOYZ_B"}}})
	_pair(out, "kustom_dakka", "ork11e_orks_active", {"1": "Shoota Boyz"}, boyz,
		{"use": {"unit_selected_to_shoot": {"csv": CSV_KUSTOM, "target": "U_BOYZ_B"}}})
	out.append({"name": "glowin_dakka", "fixture": "ork11e_orks_active", "prep": {"detachments": {"1": "Shoota Boyz"}, "unready": true},
		"shots": [boyz], "use": {"unit_selected_to_shoot": {"csv": CSV_GLOWIN, "target": "U_BOYZ_B"}}})
	out.append({"name": "never_enough_dakka", "fixture": "ork11e_orks_active", "prep": {"detachments": {"1": "Shoota Boyz"}, "unready": true},
		"shots": [boyz], "use": {"unit_selected_to_shoot": {"csv": CSV_NED, "target": "U_BOYZ_B"}}})
	# Mek Gunz (15.5, 11.9) shoot Custodian Guard C (6.2, 38.8): every VINDICTIVE ARTILLERISTS option,
	# a USE without one (require_variant), and declined.
	var mek := {"unit": "U_MEK_GUNZ_A", "target": "U_CUSTODIAN_GUARD_C", "rng_seed": 202}
	for v in ["lethal_hits", "sustained_hits", "overcharge"]:
		out.append({"name": "vindictive_artillerists_" + v, "fixture": "ork11e_orks_active", "prep": {"detachments": {"1": "Madcap Meks"}, "unready": true},
			"shots": [mek], "use": {"unit_selected_to_shoot": {"csv": CSV_VA, "target": "U_MEK_GUNZ_A", "variant": v}}})
	out.append({"name": "vindictive_artillerists_no_option", "fixture": "ork11e_orks_active", "prep": {"detachments": {"1": "Madcap Meks"}, "unready": true},
		"shots": [mek], "use": {"unit_selected_to_shoot": {"csv": CSV_VA, "target": "U_MEK_GUNZ_A"}}})
	out.append({"name": "vindictive_artillerists_declined", "fixture": "ork11e_orks_active", "prep": {"detachments": {"1": "Madcap Meks"}, "unready": true},
		"shots": [mek]})
	# The Trukk (SPEED FREEKS, 17.5, 5.5) shoots Custodian Guard D (20.2, 38.8): DAKKASTORM (sustained hits).
	_pair(out, "dakkastorm", "ork11e_orks_active", {"1": "Kult of Speed"}, {"unit": "U_TRUKK_A", "target": "U_CUSTODIAN_GUARD_D", "rng_seed": 303},
		{"use": {"unit_selected_to_shoot": {"csv": CSV_DAKKASTORM, "target": "U_TRUKK_A"}}})
	# The Dakkajet (32, 6.1) shoots Custodian Guard E (34.2, 38.8): LONG, UNCONTROLLED BURSTS used (no FLY target here:
	# the re-roll does not apply, the use and its CP are what is compared).
	_pair(out, "long_uncontrolled_bursts", "ork11e_orks_active", {"1": "Flyboyz"}, {"unit": "U_DAKKAJET_A", "target": "U_CUSTODIAN_GUARD_E", "rng_seed": 404},
		{"use": {"unit_selected_to_shoot": {"csv": CSV_LUB, "target": "U_DAKKAJET_A"}}})
	# ── ork11e_orks_reactive: P1 Custodes (active), P2 Orks ──
	# The Nobz moved to (38, 36), in sight of Custodian Guard C (37.8, 21.2), who shoot them: HULKING
	# BRUTES (-1 to wound when S > T; the +1 CP option for every ranged attack).
	var cgb := {"unit": "U_CUSTODIAN_GUARD_C", "target": "U_NOBZ_A", "rng_seed": 505}
	out.append({"name": "hulking_brutes", "fixture": "ork11e_orks_reactive", "prep": {"detachments": {"2": "Bully Boyz"}, "unready": true, "move_to": {"U_NOBZ_A": [38.0, 36.0]}},
		"shots": [cgb], "reactive": {"csv": CSV_HB, "target": "U_NOBZ_A"}})
	out.append({"name": "hulking_brutes_all_ranged", "fixture": "ork11e_orks_reactive", "prep": {"detachments": {"2": "Bully Boyz"}, "unready": true, "move_to": {"U_NOBZ_A": [38.0, 36.0]}},
		"shots": [cgb], "reactive": {"csv": CSV_HB, "target": "U_NOBZ_A", "variant": "all_ranged"}})
	out.append({"name": "hulking_brutes_declined", "fixture": "ork11e_orks_reactive", "prep": {"detachments": {"2": "Bully Boyz"}, "unready": true, "move_to": {"U_NOBZ_A": [38.0, 36.0]}},
		"shots": [cgb], "reactive": {"decline": true}})
	# The Warbikers moved to (38, 36), shot by Custodian Guard C: SPEEDIEST FREEKS (hit rolls of 1-3 fail).
	var allarus := {"unit": "U_CUSTODIAN_GUARD_C", "target": "U_WARBIKERS_A", "rng_seed": 606}
	out.append({"name": "speediest_freeks", "fixture": "ork11e_orks_reactive", "prep": {"detachments": {"2": "Kult of Speed"}, "unready": true, "move_to": {"U_WARBIKERS_A": [38.0, 36.0]}},
		"shots": [allarus], "reactive": {"csv": CSV_SPF, "target": "U_WARBIKERS_A"}})
	out.append({"name": "speediest_freeks_declined", "fixture": "ork11e_orks_reactive", "prep": {"detachments": {"2": "Kult of Speed"}, "unready": true, "move_to": {"U_WARBIKERS_A": [38.0, 36.0]}},
		"shots": [allarus], "reactive": {"decline": true}})
	return out

## Y6's autoplay, plus the reactive dialog's variant pick (USE_REACTIVE_STRATAGEM context.variant_id,
## ShootingPhase._process_use_reactive_stratagem: "the action may carry the dialog's variant/secondary
## picks in action.context").
func _next_actions(phase, c: Dictionary) -> Array:
	var actions: Array = super._next_actions(phase, c)
	var rw: Dictionary = c.get("reactive", {})
	if rw.has("variant"):
		for a in actions:
			if str(a.get("type", "")) == "USE_REACTIVE_STRATAGEM":
				a["context"] = {"variant_id": str(rw.variant)}
	return actions
