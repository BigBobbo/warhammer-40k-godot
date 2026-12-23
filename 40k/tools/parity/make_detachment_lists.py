#!/usr/bin/env python3
"""Parity batch, rule coverage (session R1): one Orks and one Custodes army list per 11e detachment
the corpus never played, and the paired predeploy fixtures (tools/parity/rule_coverage.py).

Bases (only the detachment changes; the lists carry no enhancements):
  Orks      40k/armies/ork11e_codex_test.json (22 units: Boyz, Nobz, Meganobz, Beast Snagga,
            Gretchin, Kommandos, Deff Dread, Killa Kans, Dakkajet, Deffkoptas, Mek Gunz, ...)
  Custodes  40k/armies/cus11e_codex_test.json (13 units: Allarus, Wardens, Vigilators, Trajann,
            Witchseekers, dreadnoughts, ...) + the Shield-Captain on Dawneagle Jetbike of
            adeptus_custodes.json (Sweeping Advance outside Guardians of the Throne).
Writes fixtures/armies/cov_ork_<slug>.json, cov_cus_<slug>.json and prints the PAIRS (fixture name,
P1 list, P2 list) for build_sm_sw_fixtures.sh.

Usage: python3 40k/tools/parity/make_detachment_lists.py [--swapped]
"""
import copy
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(os.path.dirname(HERE))
ORKS = ["Brute Bosses", "Bully Boyz", "Da Big Hunt", "Dread Mob", "Flyboyz", "Green Tide", "Madcap Meks",
        "Runt Swarm", "Shoota Boyz", "Taktikal Brigade", "War Horde", "Wreckas", "Wurrband"]
CUSTODES = ["Aquilan Shield", "Auric Champions", "Dread Host", "Emissaries Imperatus", "Emperor's Chosen",
            "Grav-Assault Force", "Honoured Companions", "Might of the Moritoi", "Shadowkeepers", "Solar Watch",
            "Guardians of the Throne", "Lions of the Emperor", "Null Maiden Vigil"]


def slug(s):
    return "".join(c if c.isalnum() else "_" for c in s.lower().replace("'", "")).strip("_")


def lists():
    ork = json.load(open(os.path.join(PROJ, "armies", "ork11e_codex_test.json")))
    cus = json.load(open(os.path.join(PROJ, "armies", "cus11e_codex_test.json")))
    gott = json.load(open(os.path.join(PROJ, "armies", "adeptus_custodes.json")))
    jet = gott["units"]["U_SHIELD_CAPTAIN_JETBIKE_A"]
    assert "U_SHIELD_CAPTAIN_JETBIKE_A" not in cus["units"]
    for base in (ork, cus):
        assert not any(u["meta"].get("enhancements") for u in base["units"].values())
    cus["units"]["U_SHIELD_CAPTAIN_JETBIKE_A"] = copy.deepcopy(jet)
    out = {}
    for fac, base, dets, pre in (("orks", ork, ORKS, "cov_ork_"), ("custodes", cus, CUSTODES, "cov_cus_")):
        for det in dets:
            d = copy.deepcopy(base)
            d["faction"]["detachment"] = det
            d["faction"]["detachments"] = [det]
            d["faction"]["team_name"] = "%s (R1 rule coverage, from %s)" % (det, "ork11e_codex_test.json" if fac == "orks" else "cus11e_codex_test.json + Dawneagle Jetbike")
            name = pre + slug(det)
            json.dump(d, open(os.path.join(HERE, "fixtures", "armies", name + ".json"), "w"), indent="\t")
            out[det] = name
    return out


def pairs(names, swapped=False):
    """The 13 pairs; seats alternate by pair. swapped=True: each pair with its seats the other way
    round (round 3: the other player moves first / the other army is the attacker)."""
    res = []
    for i, o in enumerate(ORKS):
        c = CUSTODES[i % len(CUSTODES)]
        on, cn = names[o], names[c]
        if (i % 2 == 0) != swapped:
            res.append(("cov_%s__%s_predeploy" % (on[4:], cn[4:]), on, cn))
        else:
            res.append(("cov_%s__%s_predeploy" % (cn[4:], on[4:]), cn, on))
    return res


if __name__ == "__main__":
    names = lists()
    for fx, p1, p2 in pairs(names, "--swapped" in sys.argv[1:]):
        print(fx, p1, p2)
