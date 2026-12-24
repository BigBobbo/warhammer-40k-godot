#!/usr/bin/env python3
"""Emit one shard's BENCH_SHARD / BENCH_RESULT lines (the input of bench_merge.py)
from a paired season: arm M1 (P1 baseline, P2 candidate) and arm M2 (P1
candidate, P2 baseline) played at the same seeds, as run_paired.py / run_lanes.py
leave them (gzipped wh40k_ai_game_record files).

The sibling sessions that produced the BENCH_RESULT lines in
tools/ai_lab/results/* computed this by hand from Godot seasons; this is the same
computation from the records, so a shard is the same whichever runner played it
(AI_LAB_RUNNER=node or godot):

  per_seed  {seed, M1, M2}: margins VP(P2) - VP(P1), completed games only
  split     primary_M1 / secondary_M1 / primary_M2 / secondary_M2: summed margins
  per_card  {mission: {cand, base}}: secondary VP scored with each card by the
            candidate's seat and by the baseline's seat (secondary_events, kind scored)
  games     records read

Usage:
    python3 tools/ai_lab/bench_shard.py SEASON [--label NAME] [--m1 M1] [--m2 M2]
    python3 tools/ai_lab/bench_shard.py s_godot --label X > x.txt && python3 tools/ai_lab/bench_merge.py x.txt
"""
from __future__ import annotations

import argparse
import collections
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from build_index import find_records, load_record, SCHEMA, _int  # noqa: E402


def arm_of(rec: dict) -> str:
    return str((rec.get("provenance") or {}).get("arm", ""))


def shard(season: str, m1: str = "M1", m2: str = "M2") -> dict:
    by = {m1: {}, m2: {}}
    games = 0
    for p in find_records(season):
        try:
            rec = load_record(p)
        except (OSError, ValueError):
            continue
        if rec.get("schema") != SCHEMA or arm_of(rec) not in by:
            continue
        games += 1
        o = rec.get("outcome") or {}
        if o.get("status") != "completed":
            continue
        by[arm_of(rec)][_int((rec.get("provenance") or {}).get("seed"), -1)] = o
    split = collections.Counter()
    cards = collections.defaultdict(lambda: {"cand": 0, "base": 0})
    per_seed = []
    for seed in sorted(set(by[m1]) & set(by[m2])):
        row = {"seed": seed}
        for arm, cand_seat in ((m1, 2), (m2, 1)):
            o = by[arm][seed]
            vp = o.get("vp") or {}
            p1, p2 = vp.get("player1") or {}, vp.get("player2") or {}
            row["M1" if arm == m1 else "M2"] = o.get("vp_diff_p2_minus_p1")
            tag = "M1" if arm == m1 else "M2"
            split["primary_" + tag] += float(p2.get("primary", 0)) - float(p1.get("primary", 0))
            split["secondary_" + tag] += float(p2.get("secondary", 0)) - float(p1.get("secondary", 0))
            for e in o.get("secondary_events") or []:
                if e.get("kind") != "scored" or not e.get("mission"):
                    continue
                side = "cand" if int(e.get("player", 0)) == cand_seat else "base"
                cards[str(e["mission"])][side] += int(e.get("vp", 0) or 0)
        per_seed.append(row)
    return {"per_seed": per_seed, "split": dict(split), "per_card": dict(cards), "games": games}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("season")
    ap.add_argument("--label", default="", help="BENCH_SHARD label (default: the season's directory name)")
    ap.add_argument("--m1", default="M1", help="arm name of P1 baseline / P2 candidate")
    ap.add_argument("--m2", default="M2", help="arm name of P1 candidate / P2 baseline")
    args = ap.parse_args(argv)
    label = args.label or os.path.basename(os.path.abspath(args.season))
    r = shard(args.season, args.m1, args.m2)
    print("BENCH_SHARD %s %s" % (label, os.path.abspath(args.season)))
    print("BENCH_RESULT " + json.dumps(r, separators=(",", ":"), sort_keys=False))
    return 0 if r["per_seed"] else 1


if __name__ == "__main__":
    sys.exit(main())
