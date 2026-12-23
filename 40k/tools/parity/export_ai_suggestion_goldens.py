#!/usr/bin/env python3
"""AI suggestion goldens (AI4, the @w40k/ai/suggest oracle).

For each case below (one per tests/scenarios/sp/ai_suggestion_* board state),
writes a derived scenario: the original's fixture / rng_seed /
transition_to_phase / disable_ai / codex flags, then its setup before the K
press as `ops`, then the K press itself, AIPlayer.request_suggestion(), which
is what Main._on_ai_suggestion_pressed calls. Each derived scenario runs in
the real game through ScenarioRunner (`godot --scenario-file=...`, windowed
via the xvfb shim). Every request_suggestion the setup or K makes is recorded
(tools/parity/ai_suggestion_golden_helper.gd): the decision dict, its meta,
and the state hash before and after the call.

The TS side (web/packages/ai/test/suggestion-goldens.test.ts) replays the
same `ops` on the engine and compares every row.

Usage (repo root; godot shim on PATH; .godot import cache built):
  python3 40k/tools/parity/export_ai_suggestion_goldens.py \
      [--out web/packages/ai/test/fixtures/godot-suggestion-goldens.json.gz] [--only id,id]
"""
import argparse
import gzip
import json
import os
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
GAME = os.path.join(ROOT, "40k")
SP = os.path.join(GAME, "tests", "scenarios", "sp")
HELPER = 'var H = load("res://tools/parity/ai_suggestion_golden_helper.gd")\n'
ACTIVE_MOVE = 'var pi = PhaseManager.get_current_phase_instance()\n'

# id: (source scenario, ops). Ops mirror the scenario's own setup steps before its K press.
FIGHT_STEP = ["fight_step"]
CASES = {
    "deployment": ("ai_suggestion_deployment", []),
    "unit_order_deployment": ("ai_suggestion_unit_order_deployment", []),
    "charge_breakdown": ("ai_suggestion_charge_breakdown", []),
    "unit_order_charge": ("ai_suggestion_unit_order_charge", [["transition", 9]]),
    "move_order": ("ai_suggestion_move_order", [["active", 1], ["transition", 7]]),
    "breakdown_panel": ("ai_suggestion_breakdown_panel", [["active", 1], ["transition", 7]]),
    "accept": ("ai_suggestion_accept", [["configure", {"1": "HUMAN", "2": "AI"}], ["active", 1], ["transition", 7]]),
    "in_progress_move": ("ai_suggestion_in_progress_move", [["active", 1], ["transition", 7], ["begin_other", "BEGIN_NORMAL_MOVE"]]),
    "in_progress_advance": ("ai_suggestion_in_progress_advance", [["active", 1], ["transition", 7], ["begin_other", "BEGIN_ADVANCE"]]),
    "rule_based": ("ai_suggestion_rule_based", []),
    "unit_order_shooting": ("ai_suggestion_unit_order_shooting", [["transition", 8]]),
    "reserves_arrival": ("ai_suggestion_reserves_arrival", [["battle_round", 2], ["transition", 7], ["decline_windows"]]),
    "disembark": ("ai_suggestion_disembark", [["active", 2], ["transition", 7], ["decline_windows"]]),
    "scout_objective": ("ai_suggestion_scout_objective", [
        ["add_ability", "U_WITCHSEEKERS_C", {"name": 'Scouts 6"', "type": "Core", "parameter": '6"'}],
        ["transition", 4], ["active_owner", "U_WITCHSEEKERS_C"], ["decline_windows"]]),
    "unit_order_fight": ("ai_suggestion_unit_order_fight", [["ai_seed", 7], ["transition", 10]] + [FIGHT_STEP] * 7),
    "fight_order": ("ai_suggestion_fight_order", [["ai_seed", 7]] + [FIGHT_STEP] * 7),
    "stratagem_window": ("ai_suggestion_stratagem_window", [["exec_suggestion"]]),
    # Z2: accept the CONFIRM_DISEMBARK suggestion, then the disembarked unit's "move in progress"
    # suggestion (GODOT DEFECT AI4-SUGGEST-DISEMBARK: no active move, Accept is refused)
    "disembark_then_move": ({"fixture": "ork11e_ab_move", "edition": 11, "rng_seed": 1, "disable_ai": True, "transition_to_phase": 7},
                            [["accept"], ["accept"]]),
}
# Diagnostic cases (not in the committed goldens: run with --extra --only <id> --out <scratch>).
EXTRA_CASES = {}
COPY_KEYS = ("fixture", "edition", "rng_seed", "transition_to_phase", "disable_ai",
             "martial_katah", "custodes_abilities", "sw_abilities", "sm_abilities_a", "sm_abilities_b", "sm_abilities_c")


def op_script(op):
    k = op[0]
    if k == "ai_seed":
        return "AIDecisionMaker.set_ai_seed(%d)\nreturn AIDecisionMaker.is_ai_seeded()" % op[1]
    if k == "configure":
        return "AIPlayer.configure({1: %s, 2: %s})\nreturn true" % (json.dumps(op[1]["1"]), json.dumps(op[1]["2"]))
    if k == "active":
        return "GameState.set_active_player(%d)\nreturn true" % op[1]
    if k == "transition":
        return "PhaseManager.transition_to_phase(%d)\nreturn true" % op[1]
    if k == "battle_round":
        return 'GameState.state["meta"]["battle_round"] = %d\nreturn true' % op[1]
    if k == "decline_windows":
        return HELPER + "H.decline_windows()\nreturn true"
    if k == "add_ability":
        return "GameState.state.units[%s].meta.abilities.append(JSON.parse_string(%s))\nreturn true" % (json.dumps(op[1]), json.dumps(json.dumps(op[2])))
    if k == "active_owner":
        return "GameState.set_active_player(int(GameState.state.units[%s].owner))\nreturn true" % json.dumps(op[1])
    if k == "fight_step":
        return (HELPER + ACTIVE_MOVE + "H.decline_windows()\n"
                'var d = H.suggest("setup")\nvar types = []\n'
                'for rr in d.get("_ai_decision_records", []):\n\ttypes.append(str(rr.get("decision_type", "")))\n'
                'if "fight_order" in types:\n\treturn true\n'
                "pi.execute_action(d)\nreturn true")
    if k == "accept":
        return HELPER + 'H.accept("setup")\nreturn true'
    if k == "exec_suggestion":
        return HELPER + ACTIVE_MOVE + 'pi.execute_action(H.suggest("setup"))\nreturn true'
    if k == "begin_other":
        t = op[1]
        return (HELPER + 'var sug: Dictionary = H.suggest("setup")\nvar picked := str(sug.get("actor_unit_id", ""))\nvar uid := ""\n'
                'for a in PhaseManager.get_available_actions():\n'
                '\tif str(a.get("type", "")) == "%s":\n\t\tvar u := str(a.get("actor_unit_id", ""))\n'
                '\t\tif uid == "" or u != picked:\n\t\t\tuid = u\n\t\t\tif u != picked:\n\t\t\t\tbreak\n'
                'var r = PhaseManager.current_phase_instance.execute_action({"type": "%s", "actor_unit_id": uid})\n'
                'if PhaseManager.current_phase_instance._awaiting_reroll_decision:\n'
                '\tr = PhaseManager.current_phase_instance.execute_action({"type": "DECLINE_COMMAND_REROLL", "actor_unit_id": uid})\n'
                'return r.get("success", false)') % (t, t)
    raise ValueError("unknown op %r" % (op,))


def derived(case_id, src, ops, out_path):
    # src: a tests/scenarios/sp scenario id, or an inline {fixture, rng_seed, ...} (EXTRA_CASES)
    if isinstance(src, dict):
        sc = src
    else:
        with open(os.path.join(SP, src + ".json")) as f:
            sc = json.load(f)
    d = {"id": "suggestion_golden_" + case_id}
    for k in COPY_KEYS:
        if k in sc:
            d[k] = sc[k]
    steps = [{"act": "wait_seconds", "seconds": 0.8}]
    for op in ops:
        steps.append({"act": "execute_script", "multiline": True, "script": op_script(op), "equals": True})
        steps.append({"act": "wait_frames", "frames": 2})
    steps.append({"act": "execute_script", "multiline": True, "equals": True,
                  "script": HELPER + 'H.suggest("K")\nreturn H.dump(%s, %s)' % (json.dumps(out_path), json.dumps(case_id))})
    d["steps"] = steps
    return d


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(ROOT, "web/packages/ai/test/fixtures/godot-suggestion-goldens.json.gz"))
    ap.add_argument("--only", default="")
    ap.add_argument("--timeout", type=int, default=240)
    ap.add_argument("--extra", action="store_true", help="also the EXTRA_CASES diagnostics")
    a = ap.parse_args()
    only = [x for x in a.only.split(",") if x]
    work = tempfile.mkdtemp(prefix="suggestion-goldens-")
    results, failed = {}, []
    cases = dict(CASES, **(EXTRA_CASES if a.extra else {}))
    for cid, (src, ops) in cases.items():
        if only and cid not in only:
            continue
        row_path = os.path.join(work, cid + ".rows.json")
        sc_path = os.path.join(work, cid + ".scenario.json")
        with open(sc_path, "w") as f:
            json.dump(derived(cid, src, ops, row_path), f, indent=1)
        log_path = os.path.join(work, cid + ".log")
        with open(log_path, "w") as log:
            try:
                rc = subprocess.run(["godot", "--path", GAME, "--rendering-method", "gl_compatibility", "--scenario-file=" + sc_path],
                                    stdout=log, stderr=subprocess.STDOUT, timeout=a.timeout).returncode
            except subprocess.TimeoutExpired:
                rc = "timeout"
        if not os.path.exists(row_path):
            failed.append((cid, rc, log_path))
            print("FAIL %s (rc=%s) log=%s" % (cid, rc, log_path))
            continue
        with open(row_path) as f:
            rows = json.load(f)
        results[cid] = {"source": src, "ops": ops, "rows": rows["rows"], "final_phase": rows["final_phase"]}
        print("ok   %s: %d rows, K -> %s" % (cid, len(rows["rows"]), rows["rows"][-1]["decision"].get("type", "-")))
    if only and os.path.exists(a.out):
        with gzip.open(a.out, "rt") as f:
            prev = json.load(f)
        prev["cases"].update(results)
        results = prev["cases"]
    body = json.dumps({"format": "w40k-ai-suggestion-goldens", "version": 1, "cases": results}, sort_keys=True).encode()
    with open(a.out, "wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", mtime=0) as f:
        f.write(body)
    print("wrote %s (%d cases)%s" % (a.out, len(results), "; FAILED: " + ", ".join(c for c, _, _ in failed) if failed else ""))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
