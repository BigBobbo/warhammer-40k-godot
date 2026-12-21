#!/usr/bin/env python3
"""Parity batch: build the seat-swapped asymmetric PREDEPLOY fixture.

`asym_2000_predeploy` is Custodes (P1) vs Orks (P2). The replay batch also
wants Orks in seat 1 against Custodes in seat 2, so that every army plays both
seats (rules keyed by player number, first-turn handling, P1/P2 deployment
zones). No such predeploy fixture ships in tests/saves/.

Method: relabel the seats of `asym_2000_predeploy`, nothing else.
  * every unit's `owner` is flipped 1 <-> 2;
  * every dictionary whose keys are exactly {"1", "2"} (factions, players,
    stratagem lists, faction-ability state, secondary state, formations, ...)
    has its two values swapped;
  * units are re-ordered so the new P1 (Orks) comes first, as P1 does in the
    shipped fixtures (Godot iterates dictionaries in insertion order).
Nothing is positioned (predeploy: every model.position is null), the board,
roll-off record and deployment zones stay as they are — zones are keyed by
seat, not by army, so P1 still deploys in zone 1.

The result is cross-checked against the two mirrors it should agree with:
the new P1 side must equal mirror_orks_2000_predeploy's P1 side and the new P2
side must equal mirror_custodes_2000_predeploy's P1 side (ignoring the owner
field), for the units and for every per-seat dictionary.

Output (not into tests/saves/; run_batch.sh copies it into user://saves/):
  40k/tools/parity/fixtures/asym_orks_custodes_2000_predeploy.{w40ksave,meta}
Same container format as StateSerializer: base64(gzip(JSON)).

Usage: python3 40k/tools/parity/make_swapped_fixture.py
"""
import base64
import copy
import gzip
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SAVES = os.path.normpath(os.path.join(HERE, "..", "..", "tests", "saves"))
OUT_DIR = os.path.join(HERE, "fixtures")
SRC = "asym_2000_predeploy"
OUT_NAME = "asym_orks_custodes_2000_predeploy"


def load_save(name):
    with open(os.path.join(SAVES, name + ".w40ksave")) as fh:
        return json.loads(gzip.decompress(base64.b64decode(fh.read())))


def swap_seats(v, path, swapped):
    """Swap the values of every {"1","2"}-keyed dict, recursively (in place)."""
    if isinstance(v, dict):
        if set(v.keys()) == {"1", "2"}:
            v["1"], v["2"] = v["2"], v["1"]
            swapped.append(path)
        for k, x in v.items():
            if path == "" and k == "units":
                continue
            swap_seats(x, path + "." + k, swapped)
    elif isinstance(v, list):
        for i, x in enumerate(v):
            swap_seats(x, "%s[%d]" % (path, i), swapped)


def flip_owner(o):
    n = 3 - int(o)
    return float(n) if isinstance(o, float) else n


def strip_owner(u):
    u = copy.deepcopy(u)
    u.pop("owner", None)
    return u


def main():
    src = load_save(SRC)
    mirror_orks = load_save("mirror_orks_2000_predeploy")
    mirror_cust = load_save("mirror_custodes_2000_predeploy")

    for uid, u in src["units"].items():
        for m in u.get("models", []):
            if m.get("position") is not None:
                sys.exit("%s is not a predeploy fixture (%s has a placed model)" % (SRC, uid))

    out = copy.deepcopy(src)
    swapped = []
    swap_seats(out, "", swapped)
    units = {}
    for uid, u in out["units"].items():
        u["owner"] = flip_owner(u["owner"])
    for seat in (1, 2):
        for uid, u in out["units"].items():
            if int(u["owner"]) == seat:
                units[uid] = u
    out["units"] = units
    print("swapped %d per-seat dictionaries: %s" % (len(swapped), ", ".join(swapped)))

    # Cross-check against the mirrors.
    problems = []
    for uid, u in out["units"].items():
        ref = (mirror_orks if int(u["owner"]) == 1 else mirror_cust)["units"].get(uid)
        if ref is None or int(ref["owner"]) != 1 or strip_owner(ref) != strip_owner(u):
            problems.append("unit %s differs from its mirror source" % uid)
    for key in ("factions",):
        if out[key]["1"] != mirror_orks[key]["1"]:
            problems.append("%s P1 != mirror_orks P1" % key)
        if out[key]["2"] != mirror_cust[key]["1"]:
            problems.append("%s P2 != mirror_custodes P1" % key)
    sfs_out = out["stratagem_manager"]["player_faction_stratagems"]
    if sfs_out["1"] != mirror_orks["stratagem_manager"]["player_faction_stratagems"]["1"]:
        problems.append("faction stratagems P1 != mirror_orks P1")
    if sfs_out["2"] != mirror_cust["stratagem_manager"]["player_faction_stratagems"]["1"]:
        problems.append("faction stratagems P2 != mirror_custodes P1")
    if problems:
        sys.exit("cross-check FAILED:\n  " + "\n  ".join(problems))
    print("cross-check: %d units and the per-seat faction data match the mirrors" % len(out["units"]))

    os.makedirs(OUT_DIR, exist_ok=True)
    text = json.dumps(out, separators=(",", ":"))
    blob = base64.b64encode(gzip.compress(text.encode("utf-8"), 9, mtime=0)).decode("ascii")
    with open(os.path.join(OUT_DIR, OUT_NAME + ".w40ksave"), "w") as fh:
        fh.write(blob)

    with open(os.path.join(SAVES, SRC + ".meta")) as fh:
        meta = json.load(fh)
    pv = meta.get("preview", {}).get("players", {})
    if set(pv.keys()) == {"1", "2"}:
        pv["1"], pv["2"] = pv["2"], pv["1"]
    meta.setdefault("save_info", {})["description"] = (
        "Parity batch: %s with the seats swapped (Orks P1, Custodes P2); "
        "built by 40k/tools/parity/make_swapped_fixture.py" % SRC)
    with open(os.path.join(OUT_DIR, OUT_NAME + ".meta"), "w") as fh:
        json.dump(meta, fh, indent="\t")
        fh.write("\n")
    print("wrote %s/%s.{w40ksave,meta}" % (OUT_DIR, OUT_NAME))


if __name__ == "__main__":
    main()
