#!/usr/bin/env python3
"""Compare a 2.1.0 re-recording (records_phase_completions) with a 2.0.0 bundle
of the SAME game.

Usage: python3 40k/tools/parity/compare_phase_completions.py OLD.json[.gz] NEW.json[.gz] [--json]

NEW must carry `records_phase_completions: true`; OLD must not. The actions of
NEW marked `phase_completing` are taken out, and everything else must match
OLD with indices remapped:
  * every remaining action: the action dict (wall-clock timestamp excluded),
    battle_round / phase / active_player, both RNG counters, state_hash_after,
    extended_state_hash_after, ai_window_decisions_before;
  * every phase event (after_action_index remapped to OLD's numbering), with
    its hashes, counter and state_diffs;
  * every AI window decision (next_action_index remapped);
  * initial and final hashes.
The differences allowed: `unrecorded_diffs` of the step that follows an
inserted action in OLD (the next action, or the final diffs) contained the
inserted action's diffs (those steps are listed, not compared), and that step's
`rng_test_counter_before` in OLD is the counter before the inserted action(s)
(their dice draws fell between the two recorded actions).
Exit 0 = only the inserted actions differ, 1 = something else differs.
"""
import json
import sys

sys.path.insert(0, __import__("os").path.dirname(__import__("os").path.abspath(__file__)))
from compare_bundles import load, strip_action, _drop_ts  # noqa: E402


def main():
    paths = [a for a in sys.argv[1:] if not a.startswith("--")]
    old, new = load(paths[0]), load(paths[1])
    problems = []
    if old.get("records_phase_completions"):
        problems.append("OLD already records phase completions")
    if not new.get("records_phase_completions"):
        problems.append("NEW does not record phase completions")
    ins = [e for e in new["actions"] if e.get("phase_completing")]
    keep = [e for e in new["actions"] if not e.get("phase_completing")]
    # new index -> old index for kept actions; inserted -> index of the previous kept action
    new_to_old = {}
    k = -1
    for e in new["actions"]:
        if not e.get("phase_completing"):
            k += 1
        new_to_old[e["index"]] = k
    if len(keep) != len(old["actions"]):
        problems.append("action counts: old %d, new %d - %d inserted" % (len(old["actions"]), len(new["actions"]), len(ins)))
    # steps of OLD whose residual absorbed an inserted action's diffs, and the RNG counter
    # before the first inserted action of the run (OLD's counter_before spans its draws)
    absorbed = set()
    run_before = {}
    for e in ins:
        nxt = new_to_old[e["index"]] + 1  # the next kept action (len(old) = final diffs)
        absorbed.add(nxt)
        run_before.setdefault(nxt, e["rng_test_counter_before"])
    for i, (a, b) in enumerate(zip(old["actions"], keep)):
        bb = dict(b)
        if i in run_before:
            bb["rng_test_counter_before"] = run_before[i]
        for key in ("battle_round", "phase", "active_player", "rng_test_counter_before", "rng_test_counter_after",
                    "state_hash_after", "extended_state_hash_after", "ai_window_decisions_before"):
            b = bb
            if a.get(key) != b.get(key):
                problems.append("action %d (%s) %s: old %r new %r" % (i, a["action"].get("type"), key, a.get(key), b.get(key)))
        if _drop_ts(strip_action(a["action"])) != _drop_ts(strip_action(b["action"])):
            problems.append("action %d (%s): action dict differs" % (i, a["action"].get("type")))
        if i not in absorbed and _drop_ts(a.get("unrecorded_diffs")) != _drop_ts(b.get("unrecorded_diffs")):
            problems.append("action %d (%s): unrecorded_diffs differ (not after an inserted action)" % (i, a["action"].get("type")))
        if len(problems) > 30:
            break
    if len(old["phase_events"]) != len(new["phase_events"]):
        problems.append("phase events: old %d new %d" % (len(old["phase_events"]), len(new["phase_events"])))
    for j, (a, b) in enumerate(zip(old["phase_events"], new["phase_events"])):
        bb = dict(b)
        bb["after_action_index"] = new_to_old.get(b["after_action_index"], -1)
        for key in ("after_action_index", "phase", "battle_round", "active_player", "state_hash", "extended_state_hash",
                    "rng_test_counter", "ai_window_decisions_before"):
            if a.get(key) != bb.get(key):
                problems.append("phase event %d %s: old %r new %r" % (j, key, a.get(key), bb.get(key)))
        if _drop_ts(a.get("state_diffs")) != _drop_ts(b.get("state_diffs")):
            problems.append("phase event %d: state_diffs differ" % j)
    W0, W1 = old.get("ai_window_decisions", []), new.get("ai_window_decisions", [])
    if len(W0) != len(W1):
        problems.append("AI window decisions: old %d new %d" % (len(W0), len(W1)))
    for a, b in zip(W0, W1):
        bb = dict(b)
        n = b["next_action_index"]
        # next_action_index counts all recorded actions before it: remap via the kept ones
        bb["next_action_index"] = sum(1 for e in new["actions"][:n] if not e.get("phase_completing"))
        if _drop_ts(a) != _drop_ts(bb):
            problems.append("AI window decision %d differs" % a.get("seq", -1))
            break
    for key in ("initial_state_hash", "initial_extended_state_hash", "final_state_hash", "final_extended_state_hash"):
        if old.get(key) != new.get(key):
            problems.append("%s: old %r new %r" % (key, old.get(key), new.get(key)))
    if len(old["actions"]) not in absorbed and _drop_ts(old.get("final_state_diffs")) != _drop_ts(new.get("final_state_diffs")):
        problems.append("final_state_diffs differ")
    report = {
        "only_inserted_actions_differ": not problems,
        "inserted": [{"new_index": e["index"], "type": e["action"].get("type"), "processed_in_phase": e.get("processed_in_phase")} for e in ins],
        "inserted_by_type": {},
        "old_steps_whose_residual_absorbed_them": sorted(absorbed),
        "problems": problems[:30],
    }
    for e in ins:
        t = e["action"].get("type")
        report["inserted_by_type"][t] = report["inserted_by_type"].get(t, 0) + 1
    if "--json" in sys.argv:
        print(json.dumps(report, indent=1))
    else:
        print(("ONLY INSERTED ACTIONS DIFFER" if not problems else "OTHER DIFFERENCES") +
              ": %d inserted %s; %d old steps absorbed their diffs" % (len(ins), json.dumps(report["inserted_by_type"]), len(absorbed)))
        for p in problems[:30]:
            print("  " + p)
    sys.exit(0 if not problems else 1)


if __name__ == "__main__":
    main()
