extends "res://tools/parity/export_charge_goldens.gd"

# Ork / Custodes Charge-phase stratagem EFFECTS (session Z3, R1's never-fired stratagems,
# .llm/orks-custodes-rule-coverage.md): Y6's live ChargePhase oracle (export_charge_goldens.gd)
# with IMPENDING KRUNCH (Blitz Brigade, unit_ended_charge_move: each enemy unit engaged with the
# WAGON makes a battle-shock roll at -1) USED and the same charge with its window DECLINED.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_charge_effects_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-charge-effects-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-charge-effects-goldens.json

const CSV_KRUNCH := "impending-krunch-blitz-brigade"

func _initialize() -> void:
	super._initialize()
	if _out_path == "user://parity/godot-charge-goldens.json":
		_out_path = "user://parity/godot-charge-effects-goldens.json"

func _cases() -> Array:
	var out: Array = []
	# ork11e_orks_active (P1 Orks): the Battlewagon (WAGON) and Custodian Guard F moved
	# to an empty corner (8, 47-48) / (8, 57); the Battlewagon charges them.
	for yy in [[48.0, 11], [48.0, 12], [47.0, 13]]:
		var y: float = yy[0]
		var sd: int = yy[1]
		var prep := {"detachments": {"1": "Blitz Brigade"}, "unready": true, "move_to": {"U_BATTLEWAGON_A": [8.0, y], "U_CUSTODIAN_GUARD_F": [8.0, 57.0]}}
		var decl := [{"unit": "U_BATTLEWAGON_A", "targets": ["U_CUSTODIAN_GUARD_F"], "rng_seed": sd}]
		out.append({"name": "impending_krunch_y%d_s%d" % [int(y), sd], "fixture": "ork11e_orks_active", "prep": prep.duplicate(true), "declares": decl,
			"use": {"unit_ended_charge_move": {"csv": CSV_KRUNCH, "target": "U_BATTLEWAGON_A"}}})
		out.append({"name": "impending_krunch_y%d_s%d_declined" % [int(y), sd], "fixture": "ork11e_orks_active", "prep": prep.duplicate(true), "declares": decl})
	return out
