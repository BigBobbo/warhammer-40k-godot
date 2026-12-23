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

Round 4 (--round4): the detachments whose AI-usable stratagems no recording fired yet, paired so
each game can offer them (rule_coverage.py: fires 0). Extra lists: cov_ork_kult_of_speed /
cov_ork_blitz_brigade (same Orks base) and cov_orkb_<slug> from 40k/armies/orks.json (20-model Boyz,
Warbosses to lead them, a Battlewagon: MOB MENTALITY needs 13+ models, BREAKIN' HEADS an attached unit,
IMPENDING KRUNCH a WAGON). Every round-4 pair is printed in both seat orders.

Usage: python3 40k/tools/parity/make_detachment_lists.py [--swapped | --round4]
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


# Round 4: (Orks list, Custodes list) per pair; the stratagems each side can offer that never fired.
ROUND4_ORKS_EXTRA = ["Kult of Speed", "Blitz Brigade"]  # on the ork11e_codex_test.json base
ROUND4_ORKSB = ["Green Tide", "War Horde", "Blitz Brigade"]  # on 40k/armies/orks.json
ROUND4 = [
    ("cov_orkb_green_tide", "cov_cus_might_of_the_moritoi"),     # MOB MENTALITY, UNBRIDLED CARNAGE / UNCEASING ONSLAUGHT
    ("cov_orkb_war_horde", "cov_cus_grav_assault_force"),        # BREAKIN' HEADS / ADVANCED STABILISERS, VICTORY BEFORE DEATH
    ("cov_orkb_blitz_brigade", "cov_cus_null_maiden_vigil"),     # IMPENDING KRUNCH / ANATHEMA BLADEMASTERY
    ("cov_ork_kult_of_speed", "cov_cus_lions_of_the_emperor"),   # SPEEDIEST FREEKS, DELICIOUS EATING SQUIGS / VIGIL UNENDING
    ("cov_ork_bully_boyz", "cov_cus_emissaries_imperatus"),      # HULKING BRUTES / BEARERS OF HIS LIGHT
    ("cov_ork_runt_swarm", "cov_cus_dread_host"),                # GROT SHIELDS / GOLDEN LIGHT OF THE MOIRAIDES
    ("cov_ork_da_big_hunt", "cov_cus_grav_assault_force"),       # GOADED INTO ACTION, WHERE D'YA FINK YOU'RE GOING?
    ("cov_ork_madcap_meks", "cov_cus_lions_of_the_emperor"),     # VINDICTIVE ARTILLERISTS
    ("cov_ork_wreckas", "cov_cus_null_maiden_vigil"),            # DRIVE-BY BUSTIN'
]


def round4_lists():
    ork = json.load(open(os.path.join(PROJ, "armies", "ork11e_codex_test.json")))
    orkb = json.load(open(os.path.join(PROJ, "armies", "orks.json")))
    assert not any(u["meta"].get("enhancements") for u in orkb["units"].values())
    for base, dets, pre, src in ((ork, ROUND4_ORKS_EXTRA, "cov_ork_", "ork11e_codex_test.json"),
                                 (orkb, ROUND4_ORKSB, "cov_orkb_", "orks.json")):
        for det in dets:
            d = copy.deepcopy(base)
            d["faction"]["detachment"] = det
            d["faction"]["detachments"] = [det]
            d["faction"]["team_name"] = "%s (R1 rule coverage round 4, from %s)" % (det, src)
            json.dump(d, open(os.path.join(HERE, "fixtures", "armies", pre + slug(det) + ".json"), "w"), indent="\t")


def round4_pairs():
    res = []
    for o, c in ROUND4:
        res.append(("cov4_%s__%s_predeploy" % (o[4:], c[4:]), o, c))
        res.append(("cov4_%s__%s_predeploy" % (c[4:], o[4:]), c, o))
    return res


if __name__ == "__main__":
    names = lists()
    if "--round4" in sys.argv[1:]:
        round4_lists()
        for fx, p1, p2 in round4_pairs():
            print(fx, p1, p2)
        sys.exit(0)
    for fx, p1, p2 in pairs(names, "--swapped" in sys.argv[1:]):
        print(fx, p1, p2)
