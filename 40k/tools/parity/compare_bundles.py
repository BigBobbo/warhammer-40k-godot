#!/usr/bin/env python3
"""Compare two replay bundles of the SAME game (self-determinism check).

Usage: python3 40k/tools/parity/compare_bundles.py A.json[.gz] B.json[.gz] [--json]

Compares, in order: the initial hash and RNG counter, then every action (the
action dict without wall-clock fields, battle_round / phase / active_player,
rng_test_counter_before/after, state_hash_after), every phase event, the
snapshot hashes, and the final hash. Prints the FIRST divergence with both
sides' context, or "IDENTICAL". Exit 0 = identical, 1 = diverged.

Wall-clock fields are ignored and nothing else: `action.timestamp` and
`stratagem_manager.usage_history[].timestamp` (both outside the hashed view;
see README "Determinism"), also where the latter appears inside v2 diffs.

Version 2 bundles also compare: extended state hashes, unrecorded_diffs per
action, state_diffs per phase event, final_state_diffs and every AI window
decision.
"""
import gzip
import json
import sys

WALL_CLOCK_ACTION_KEYS = ("timestamp",)


def load(path):
    opener = gzip.open if path.endswith(".gz") else open
    with opener(path, "rt", encoding="utf-8") as fh:
        return json.load(fh)


def strip_action(a):
    return {k: v for k, v in a.items() if k not in WALL_CLOCK_ACTION_KEYS}


def _drop_ts(v):
    if isinstance(v, dict):
        return {k: _drop_ts(x) for k, x in v.items() if k != "timestamp"}
    if isinstance(v, list):
        return [_drop_ts(x) for x in v]
    return v


def strip_diffs(diffs):
    """v2 diffs without the stratagem usage wall clock."""
    out = []
    for d in diffs or []:
        p = d.get("path", "")
        if p.startswith("stratagem_manager") and "usage_history" in p or p == "stratagem_manager":
            if p.endswith(".timestamp"):
                continue
            d = dict(d)
            if "value" in d:
                d["value"] = _drop_ts(d["value"])
        out.append(d)
    return out


def first_dict_diff(a, b, path=""):
    """Path of the first differing leaf (sorted-key walk), or None."""
    if type(a) != type(b):
        return path or "/", a, b
    if isinstance(a, dict):
        for k in sorted(set(a) | set(b)):
            if k not in a or k not in b:
                return "%s.%s" % (path, k), a.get(k, "<absent>"), b.get(k, "<absent>")
            d = first_dict_diff(a[k], b[k], "%s.%s" % (path, k))
            if d:
                return d
        return None
    if isinstance(a, list):
        for i in range(min(len(a), len(b))):
            d = first_dict_diff(a[i], b[i], "%s[%d]" % (path, i))
            if d:
                return d
        if len(a) != len(b):
            return "%s.length" % path, len(a), len(b)
        return None
    return None if a == b else (path or "/", a, b)


def compare(A, B):
    out = {"identical": False, "first_divergence": None, "actions": [len(A["actions"]), len(B["actions"])]}
    if A["initial_state_hash"] != B["initial_state_hash"]:
        out["first_divergence"] = {"where": "initial_state_hash", "a": A["initial_state_hash"], "b": B["initial_state_hash"]}
        return out
    if A.get("initial_extended_state_hash") != B.get("initial_extended_state_hash"):
        out["first_divergence"] = {"where": "initial_extended_state_hash"}
        return out
    if A["seed"].get("initial_rng_test_counter") != B["seed"].get("initial_rng_test_counter"):
        out["first_divergence"] = {"where": "initial_rng_test_counter"}
        return out
    for i in range(min(len(A["actions"]), len(B["actions"]))):
        ea, eb = A["actions"][i], B["actions"][i]
        for fld in ("battle_round", "phase", "active_player"):
            if ea[fld] != eb[fld]:
                out["first_divergence"] = {"where": "action %d %s" % (i, fld), "a": ea[fld], "b": eb[fld],
                                           "type_a": ea["action"].get("type"), "type_b": eb["action"].get("type")}
                return out
        d = first_dict_diff(strip_action(ea["action"]), strip_action(eb["action"]), "action")
        if d:
            out["first_divergence"] = {"where": "action %d content" % i, "path": d[0], "a": d[1], "b": d[2],
                                       "type_a": ea["action"].get("type"), "type_b": eb["action"].get("type"),
                                       "round": ea["battle_round"], "phase": ea["phase"]}
            return out
        for fld in ("rng_test_counter_before", "rng_test_counter_after", "state_hash_after",
                    "extended_state_hash_after", "ai_window_decisions_before"):
            if ea.get(fld) != eb.get(fld):
                out["first_divergence"] = {"where": "action %d %s" % (i, fld), "a": ea.get(fld), "b": eb.get(fld),
                                           "type": ea["action"].get("type"), "round": ea["battle_round"], "phase": ea["phase"]}
                return out
        d = first_dict_diff(strip_diffs(ea.get("unrecorded_diffs")), strip_diffs(eb.get("unrecorded_diffs")), "unrecorded_diffs")
        if d:
            out["first_divergence"] = {"where": "action %d unrecorded_diffs" % i, "path": d[0], "a": d[1], "b": d[2],
                                       "type": ea["action"].get("type")}
            return out
    if len(A["actions"]) != len(B["actions"]):
        out["first_divergence"] = {"where": "action count", "a": len(A["actions"]), "b": len(B["actions"])}
        return out
    def pe(e):
        e = dict(e)
        e["state_diffs"] = strip_diffs(e.get("state_diffs"))
        return e
    for i in range(min(len(A["phase_events"]), len(B["phase_events"]))):
        if pe(A["phase_events"][i]) != pe(B["phase_events"][i]):
            out["first_divergence"] = {"where": "phase_event %d" % i, "a": A["phase_events"][i], "b": B["phase_events"][i]}
            return out
    if len(A["phase_events"]) != len(B["phase_events"]):
        out["first_divergence"] = {"where": "phase_event count", "a": len(A["phase_events"]), "b": len(B["phase_events"])}
        return out
    if A["final_state_hash"] != B["final_state_hash"]:
        out["first_divergence"] = {"where": "final_state_hash", "a": A["final_state_hash"], "b": B["final_state_hash"]}
        return out
    if A.get("final_extended_state_hash") != B.get("final_extended_state_hash"):
        out["first_divergence"] = {"where": "final_extended_state_hash", "a": A.get("final_extended_state_hash"), "b": B.get("final_extended_state_hash")}
        return out
    if strip_diffs(A.get("final_state_diffs")) != strip_diffs(B.get("final_state_diffs")):
        out["first_divergence"] = {"where": "final_state_diffs"}
        return out
    wa, wb = A.get("ai_window_decisions", []), B.get("ai_window_decisions", [])
    for i in range(min(len(wa), len(wb))):
        d = first_dict_diff(wa[i], wb[i], "ai_window_decisions[%d]" % i)
        if d:
            out["first_divergence"] = {"where": "ai window decision %d" % i, "path": d[0], "a": d[1], "b": d[2]}
            return out
    if len(wa) != len(wb):
        out["first_divergence"] = {"where": "ai window decision count", "a": len(wa), "b": len(wb)}
        return out
    # Snapshots (they include manager dumps outside the hash): wall-clock only may differ.
    for k in sorted(set(A["snapshots"]) | set(B["snapshots"]), key=int):
        sa, sb = A["snapshots"].get(k), B["snapshots"].get(k)
        for s in (sa, sb):
            for p in (s or {}).get("stratagem_manager", {}).get("usage_history", {}).values():
                for e in p:
                    e.pop("timestamp", None)
        d = first_dict_diff(sa, sb, "snapshots[%s]" % k)
        if d:
            out["first_divergence"] = {"where": "snapshot %s (outside the hashed view)" % k, "path": d[0], "a": d[1], "b": d[2]}
            return out
    out["identical"] = True
    out["final_state_hash"] = A["final_state_hash"]
    out["rng_counter_end"] = A["actions"][-1]["rng_test_counter_after"] if A["actions"] else None
    return out


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if len(args) != 2:
        sys.exit(__doc__)
    r = compare(load(args[0]), load(args[1]))
    if "--json" in sys.argv:
        print(json.dumps(r, indent=1, default=str))
    elif r["identical"]:
        print("IDENTICAL: %d actions, every action/hash/counter/phase event/snapshot equal, final hash %s" % (r["actions"][0], r["final_state_hash"]))
    else:
        print("DIVERGED (actions %d vs %d): %s" % (r["actions"][0], r["actions"][1], json.dumps(r["first_divergence"], default=str)[:2000]))
    sys.exit(0 if r["identical"] else 1)


if __name__ == "__main__":
    main()
