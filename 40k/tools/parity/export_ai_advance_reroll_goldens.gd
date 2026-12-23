extends SceneTree

# AI advance re-roll goldens (AI4, Z4-4): the answer AIPlayer._on_command_reroll_opportunity
# gives a paused Advance roll (roll_type "advance_roll"), for every roll 1-6, CP 0-4, both
# players, with and without a free advance re-roll source (Codex: Orks Waaagh!):
#   free source  -> OrkArmyRules11e.ai_take_free_advance_reroll(total)
#   else         -> AIDecisionMaker.evaluate_command_reroll_advance(player, total, snapshot)
# and the action type it submits (USE_COMMAND_REROLL / DECLINE_COMMAND_REROLL). The snapshot
# only carries what the decision reads (players.N.cp).
#
# Checked by web/packages/ai/test/advance-reroll-answer.test.ts (the driver's answer to a pending
# advance re-roll, through the same handler as the signal).
#
# Usage (repo root):
#   godot --headless --path 40k -s tools/parity/export_ai_advance_reroll_goldens.gd -- --out=/abs/out.json

func _initialize() -> void:
	var out := ""
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--out="):
			out = a.substr(6)
	if out == "":
		push_error("--out=<path> required")
		quit(2)
		return
	var ork_rules = load("res://scripts/codex/orks/OrkArmyRules11e.gd")
	var cases: Array = []
	for player in [1, 2]:
		for cp in range(0, 5):
			for roll in range(1, 7):
				for free in ["", "Waaagh!"]:
					var snapshot := {"players": {"1": {"cp": cp}, "2": {"cp": cp}}}
					var take := false
					if free != "":
						take = ork_rules.ai_take_free_advance_reroll(roll)
					else:
						take = AIDecisionMaker.evaluate_command_reroll_advance(player, roll, snapshot)
					cases.append({"player": player, "cp": cp, "roll": roll, "free_ability_name": free,
						"type": "USE_COMMAND_REROLL" if take else "DECLINE_COMMAND_REROLL"})
	var f := FileAccess.open(out, FileAccess.WRITE)
	if f == null:
		push_error("could not write %s" % out)
		quit(2)
		return
	f.store_string(JSON.stringify({"format": "w40k-ai-advance-reroll-goldens", "version": 1, "cases": cases}, "", true))
	f.close()
	print("export_ai_advance_reroll_goldens: %d cases -> %s" % [cases.size(), out])
	quit(0)
