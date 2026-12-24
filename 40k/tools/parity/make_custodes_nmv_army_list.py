#!/usr/bin/env python3
"""Parity batch: the Adeptus Custodes list (40k/armies/adeptus_custodes.json: two Witchseeker
Squads with [TORRENT] flamers) as a Null Maiden Vigil army (session R1, for AI1's PURGATION SWEEP
oracle: the stratagem is Null Maiden Vigil's and targets a WITCHSEEKER SQUAD). Only the detachment
changes; the list carries no enhancements. Writes fixtures/armies/custodes_nmv_2000.json.

Usage: python3 40k/tools/parity/make_custodes_nmv_army_list.py
"""
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(os.path.dirname(HERE))

d = json.load(open(os.path.join(PROJ, "armies", "adeptus_custodes.json")))
assert d["faction"]["detachment"] == "Guardians of the Throne"
assert not any((u["meta"].get("enhancements") or u["meta"].get("enhancement")) for u in d["units"].values()), "enhancements are detachment-bound"
assert sum("WITCHSEEKER SQUAD" in u["meta"].get("keywords", []) for u in d["units"].values()) >= 1
d["faction"]["detachment"] = "Null Maiden Vigil"
d["faction"]["team_name"] = "Null Maiden Vigil (R1 parity, from adeptus_custodes.json)"
out = os.path.join(HERE, "fixtures", "armies", "custodes_nmv_2000.json")
json.dump(d, open(out, "w"), indent="\t")
open(out, "a").write("\n")
print("wrote", out)
