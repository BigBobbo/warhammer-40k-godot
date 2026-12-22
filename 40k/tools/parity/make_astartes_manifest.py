#!/usr/bin/env python3
"""Parity batch (session R1): pick which Space Marines / Space Wolves bundles
(batch-matrix rows g25-g45) are committed under
web/packages/engine/test/fixtures/replay-astartes/ and write its MANIFEST.json.

Usage:
  python3 40k/tools/parity/make_astartes_manifest.py --dir=<run_batch out dir> \
      [--budget-mb=12] [--dest=web/packages/engine/test/fixtures/replay-astartes] [--copy]

Selection: under the budget, first one bundle per pairing (most new features per
byte), then bundles on a mission matchup (map) not committed yet, then best
coverage per byte (as test/fixtures/replay/MANIFEST.json). A coverage feature is an action type,
a stratagem id used (per army), a phase with an action, a pairing, a mission
matchup and a deployment. Greedy: first one bundle per pairing (the smallest
that adds most), then the bundle with the most new features per byte, then
the smallest remaining ones while they fit. Every other bundle is listed
manifest-only with its sha256 and the command that regenerates it.
"""
import gzip
import hashlib
import json
import os
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, "..", "..", ".."))
ARMY = {"Adeptus Custodes": "Custodes", "Orks": "Orks", "Space Marines": "SM", "Space Wolves": "SW"}


def args():
    a = {"dir": None, "budget-mb": "12", "copy": False,
         "dest": os.path.join(ROOT, "web", "packages", "engine", "test", "fixtures", "replay-astartes"),
         "matrix": os.path.join(HERE, "batch-matrix.json")}
    for s in sys.argv[1:]:
        k, _, v = s.lstrip("-").partition("=")
        a[k] = v if v else True
    if not a["dir"]:
        sys.exit(__doc__)
    return a


def features(B):
    f = set()
    arm = B["armies"]
    p = {k: ARMY.get(arm[k]["faction"]["name"], arm[k]["faction"]["name"]) for k in ("1", "2")}
    f.add("pairing:%s_vs_%s" % (p["1"], p["2"]))
    f.add("layout_matchup:" + str(B["mission"].get("terrain_layout", "")).rsplit("_", 1)[0])
    f.add("deployment:" + str(B["mission"].get("deployment_type")))
    for e in B["actions"]:
        f.add("action:" + e["action"]["type"])
        f.add("phase:%s" % e["phase"])
    for pl, lst in B["final_snapshot"].get("stratagem_manager", {}).get("usage_history", {}).items():
        for u in lst:
            f.add("stratagem:%s:%s" % (p.get(str(pl), pl), u.get("stratagem_id")))
    return f


def main():
    a = args()
    m = json.load(open(a["matrix"], encoding="utf-8"))
    rows = [g for g in m["games"] if not g["id"].startswith("cf_") and 25 <= int(g["id"][1:3]) <= 45]
    info = {}
    for g in rows:
        path = os.path.join(a["dir"], g["id"] + ".json.gz")
        if not os.path.exists(path):
            print("missing (not recorded yet): " + g["id"])
            continue
        with gzip.open(path, "rt", encoding="utf-8") as fh:
            B = json.load(fh)
        raw = open(path, "rb").read()
        info[g["id"]] = {"row": g, "path": path, "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest(),
                         "git_commit": B["git_commit"], "actions": len(B["actions"]), "bench_args": B["bench_args"],
                         "status": B["status"], "feat": features(B)}
        del B
    budget = float(a["budget-mb"]) * 1e6
    chosen, have, used = [], set(), 0
    left = set(info)
    # 1. one per pairing
    by_pair = {}
    for k in sorted(info):
        by_pair.setdefault(info[k]["row"]["pairing"], []).append(k)
    for pair, ks in sorted(by_pair.items()):
        k = max(ks, key=lambda x: (len(info[x]["feat"] - have) / info[x]["bytes"], x))
        if used + info[k]["bytes"] <= budget:
            chosen.append(k); have |= info[k]["feat"]; used += info[k]["bytes"]; left.discard(k)
    # 2. a matchup (map) not committed yet first, then most new features per byte, then
    #    3. anything that still fits (smallest first)
    matchups = {info[k]["row"]["matchup"] for k in chosen}
    while True:
        cands = [k for k in left if used + info[k]["bytes"] <= budget]
        if not cands:
            break
        k = max(cands, key=lambda x: (1 if info[x]["row"]["matchup"] not in matchups else 0,
                                      len(info[x]["feat"] - have) / info[x]["bytes"], -info[x]["bytes"], x))
        chosen.append(k); have |= info[k]["feat"]; used += info[k]["bytes"]; left.discard(k)
        matchups.add(info[k]["row"]["matchup"])
    allf = set().union(*(v["feat"] for v in info.values())) if info else set()
    out = {
        "format": "w40k-replay-batch-manifest", "version": 1,
        "description": ("Space Marines / Space Wolves games of the replay batch (40k/tools/parity/batch-matrix.json rows "
                        "g25-g45, session R1). committed=true files are in this directory; the others are generated "
                        "artefacts: regenerate with the command below from the listed Godot commit, then check sha256. "
                        "Selected by 40k/tools/parity/make_astartes_manifest.py (coverage per byte, %.0f MB budget)." % float(a["budget-mb"])),
        "regenerate": ('export PATH="$HOME/bin:$PATH"; git checkout <git_commit>; godot --headless --path 40k --import; '
                       'bash 40k/tools/parity/run_batch.sh --jobs=2 --only=<id> --out=<dir>  (bundle: <dir>/<id>.json.gz, written with gzip -9 -n)'),
        "coverage_features_committed": len(have), "coverage_features_all": len(allf),
        "features_only_in_uncommitted": sorted(allf - have),
        "bundles": [],
    }
    for k in sorted(info):
        v = info[k]
        out["bundles"].append({"file": k + ".json.gz", "id": k, "committed": k in chosen, "bytes": v["bytes"],
                               "sha256": v["sha256"], "git_commit": v["git_commit"], "actions": v["actions"],
                               "status": v["status"], "pairing": v["row"]["pairing"], "layout": v["row"]["layout"],
                               "deployment": v["row"]["deployment"], "bench_args": v["bench_args"]})
    os.makedirs(a["dest"], exist_ok=True)
    if a["copy"]:
        for f in os.listdir(a["dest"]):
            if f.endswith(".json.gz") and f[:-8] not in chosen:
                os.remove(os.path.join(a["dest"], f))
        for k in chosen:
            shutil.copyfile(info[k]["path"], os.path.join(a["dest"], k + ".json.gz"))
    with open(os.path.join(a["dest"], "MANIFEST.json"), "w", encoding="utf-8") as fh:
        json.dump(out, fh, indent=1)
        fh.write("\n")
    print("recorded %d, committed %d (%.2f MB of %.0f MB), features %d/%d; manifest-only: %s" % (
        len(info), len(chosen), used / 1e6, float(a["budget-mb"]), len(have), len(allf),
        ", ".join(sorted(set(info) - set(chosen))) or "none"))


if __name__ == "__main__":
    main()
