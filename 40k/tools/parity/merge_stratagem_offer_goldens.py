#!/usr/bin/env python3
"""Merge several export_stratagem_offer_goldens.gd outputs (parallel runs over
bundle subsets) into one golden: bundles concatenated in the order given, the
generated cases taken from the run that has them, every interned reason index
remapped into one shared `reasons` table. All inputs must come from the same
Godot commit.

  python3 -I 40k/tools/parity/merge_stratagem_offer_goldens.py OUT.json IN1.json IN2.json ...
"""
import json
import sys


def main(argv):
    if len(argv) < 3:
        print(__doc__)
        return 2
    out_path, ins = argv[1], argv[2:]
    reasons, index = [""], {"": 0}
    merged = None
    commits = set()

    def remap(table, v):
        for p in ("1", "2"):
            rows = v[p]["rows"]
            for k in rows:
                rows[k] = [ix(table[i]) for i in rows[k]]

    def ix(r):
        if r not in index:
            index[r] = len(reasons)
            reasons.append(r)
        return index[r]

    for path in ins:
        with open(path, encoding="utf-8") as f:
            g = json.load(f)
        commits.add(g["header"]["git_commit"])
        table = g["reasons"]
        for b in g["bundles"]:
            for s in b["samples"]:
                if "validate" in s:
                    remap(table, s["validate"])
        for c in g["cases"]:
            remap(table, c["validate"])
        if merged is None:
            merged = g
            merged["bundles"] = list(g["bundles"])
            merged["cases"] = list(g["cases"])
        else:
            merged["bundles"].extend(g["bundles"])
            merged["cases"].extend(g["cases"])
    if len(commits) != 1:
        print("inputs come from different commits: %s" % sorted(commits), file=sys.stderr)
        return 3
    merged["reasons"] = reasons
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(merged, f, ensure_ascii=False, separators=(",", ":"))
    print("merged %d bundles, %d cases, %d reasons -> %s" % (len(merged["bundles"]), len(merged["cases"]), len(reasons), out_path))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
