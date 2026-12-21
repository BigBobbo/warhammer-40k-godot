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
see README "Determinism").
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
        for fld in ("rng_test_counter_before", "rng_test_counter_after", "state_hash_after"):
            if ea[fld] != eb[fld]:
                out["first_divergence"] = {"where": "action %d %s" % (i, fld), "a": ea[fld], "b": eb[fld],
                                           "type": ea["action"].get("type"), "round": ea["battle_round"], "phase": ea["phase"]}
                return out
    if len(A["actions"]) != len(B["actions"]):
        out["first_divergence"] = {"where": "action count", "a": len(A["actions"]), "b": len(B["actions"])}
        return out
    for i in range(min(len(A["phase_events"]), len(B["phase_events"]))):
        if A["phase_events"][i] != B["phase_events"][i]:
            out["first_divergence"] = {"where": "phase_event %d" % i, "a": A["phase_events"][i], "b": B["phase_events"][i]}
            return out
    if len(A["phase_events"]) != len(B["phase_events"]):
        out["first_divergence"] = {"where": "phase_event count", "a": len(A["phase_events"]), "b": len(B["phase_events"])}
        return out
    if A["final_state_hash"] != B["final_state_hash"]:
        out["first_divergence"] = {"where": "final_state_hash", "a": A["final_state_hash"], "b": B["final_state_hash"]}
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
