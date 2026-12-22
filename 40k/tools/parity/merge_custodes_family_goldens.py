#!/usr/bin/env python3
"""Merge per-source runs of export_custodes_family_goldens.gd into one golden.

Usage: merge_custodes_family_goldens.py OUT.json IN1.json [IN2.json ...]
The header / tables come from the first input; samples are concatenated in
input order. Pure tooling.
"""
import json
import sys


def main(argv):
    if len(argv) < 3:
        print(__doc__)
        return 2
    out_path, inputs = argv[1], argv[2:]
    merged = None
    for path in inputs:
        with open(path) as f:
            d = json.load(f)
        if merged is None:
            merged = d
            continue
        for k in ("test_seed", "unit_q", "pair_q", "player_q"):
            if d.get(k) != merged.get(k):
                print(f"{path}: {k} differs from {inputs[0]}", file=sys.stderr)
                return 1
        merged["samples"].extend(d["samples"])
    with open(out_path, "w") as f:
        json.dump(merged, f, separators=(",", ":"), sort_keys=True)
    print(f"{out_path}: {len(merged['samples'])} samples")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
