#!/usr/bin/env python3
"""Merge several export_custodes_stratagem_goldens.gd outputs (one per bundle,
run in parallel) into one golden: samples concatenated in argument order,
validate reasons re-interned into one table. Strat rows must be identical.

  python3 40k/tools/parity/merge_custodes_stratagem_goldens.py OUT.json IN1.json IN2.json ...
"""
import json
import sys


def main() -> int:
    out_path, inputs = sys.argv[1], sys.argv[2:]
    merged = None
    reasons: list = []
    index: dict = {}

    def intern(r: str) -> int:
        if r not in index:
            index[r] = len(reasons)
            reasons.append(r)
        return index[r]

    intern("")
    for path in inputs:
        with open(path, encoding="utf-8") as f:
            g = json.load(f)
        local = g["reasons"]
        for s in g["samples"]:
            for p in s["players"].values():
                for v in p["validate"]:
                    v["reasons"] = [intern(local[i]) for i in v["reasons"]]
        if merged is None:
            merged = g
            merged["samples"] = list(g["samples"])
        else:
            if g["strats"] != merged["strats"]:
                print(f"strat rows differ in {path}", file=sys.stderr)
                return 2
            merged["samples"].extend(g["samples"])
    merged["reasons"] = reasons
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(merged, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{out_path}: {len(merged['samples'])} samples, {len(reasons)} reasons")
    return 0


if __name__ == "__main__":
    sys.exit(main())
