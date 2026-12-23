#!/usr/bin/env python3
"""Orks / Custodes 11e rule coverage of the Godot recordings (session R1).

Counts, over every committed bundle in web/packages/engine/test/fixtures/{replay,replay-extra}/
(plus any extra directories given), how often each Codex: Orks / Codex: Adeptus Custodes rule
FIRES in Godot:
  * stratagems: StratagemManager.usage_history in the final snapshot (every use, both players)
    plus the dedicated AI actions (USE_UNLEASH_THE_LIONS); per detachment, from the 40kdc data
    (40k/data/40kdc), marked IMPLEMENTED where Godot's codex scripts list them (CustodesCodex*.gd,
    stratagems/ork_codex/OrkCodex*.gd) and with their AI_KIND (whether the AI scores them);
  * detachments: games a player had the detachment (snapshot factions.N.detachment) - the
    detachment RULE is evidenced by its flags where it writes one (see flags);
  * army rules: Waaagh! (CALL_WAAAGH actions), Martial Ka'tah (cus11e_katah_<stance> flag writes);
  * enhancements: units carrying one in the initial snapshot (meta.enhancements);
  * every cus11e_* / ork11e_* unit flag written (set to a truthy value) in any diff: the evidence
    of the datasheet abilities / detachment rules that keep state on a unit.
Writes the markdown table to stdout (.llm/orks-custodes-rule-coverage.md).

Usage: python3 40k/tools/parity/rule_coverage.py [EXTRA_BUNDLE_DIR ...] > .llm/orks-custodes-rule-coverage.md
"""
import collections
import glob
import gzip
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(os.path.dirname(HERE))
ROOT = os.path.dirname(PROJ)
FX = os.path.join(ROOT, "web", "packages", "engine", "test", "fixtures")
FACTIONS = {"orks": ("ork", "Orks"), "adeptus-custodes": ("ac", "Adeptus Custodes")}


def load(name):
    d = json.load(open(os.path.join(PROJ, "data", "40kdc", name)))
    return d if isinstance(d, list) else list(d.values())[0]


def snake(s):
    return re.sub(r"[^a-z0-9]+", "_", s.lower().replace("'", "").replace("\u2019", "")).strip("_")


# Enhancements are covered by Godot goldens of their effect rather than by recordings (AI2,
# claude/w40k-ai2-charge-fight: Orks b9c70a18e, engine/test/ork-enhancement-goldens.test.ts;
# Custodes 1adecb301, engine/test/custodes-enhancement-goldens.test.ts; all MATCH the TS port).
AI2_GOLDEN = {
    "ardboyz-upgrade-green-tide", "blitzboss-brute-bosses", "boss-boomer-upgrade-blitz-brigade", "brutal-but-kunnin-brute-bosses",
    "competitive-streak-kult-of-speed", "cybork-boosta-dread-mob", "da-boss-is-watchin-war-horde", "da-gobshot-thunderbuss-brute-bosses",
    "da-krunch-wurrband", "dreadherder-dread-mob", "eadbanger-wurrband", "enhanced-runt-maw-upgrade-madcap-meks", "extra-sneaky-upgrade-runt-swarm",
    "ferocious-show-off-green-tide", "flyboss-upgrade-flyboyz", "follow-me-ladz-war-horde", "glory-hog-da-big-hunt", "headwoppas-killchoppa-war-horde",
    "impulsive-recon-upgrade-flyboyz", "it-came-from-da-drops-da-big-hunt", "kaptins-hat-wreckas", "kill-kommanda-taktikal-brigade",
    "kunnin-but-brutal-war-horde", "mekwaaagh-mastermind-madcap-meks", "minefield-detail-upgrade-runt-swarm", "morgogs-finkin-cap-brute-bosses",
    "proper-killy-brute-bosses", "smoky-gubbinz-upgrade-kult-of-speed", "supa-glowy-fing-shoota-boyz", "supa-snazz-dakka-upgrade-wreckas",
    "surly-as-a-squiggoth-brute-bosses", "targetin-gizmos-upgrade-blitz-brigade", "targetin-squigs-shoota-boyz", "tellyporta-boss-bully-boyz",
    "temperamental-shokka-upgrade-madcap-meks", "throat-slittas-upgrade-taktikal-brigade", "warphead-wurrband", "wimp-kickaz-upgrade-bully-boyz",
    "anti-gravitic-mobility-grav-assault-force", "arae-shrike-honoured-companions", "augury-uplink-one-per-army-might-of-the-moritoi",
    "auric-eagle-solar-watch", "auric-exemplar-dread-host", "auriferous-orb-emissaries-imperatus", "bane-of-abominations-guardians-of-the-throne",
    "castellans-mark-guardians-of-the-throne", "celeritous-sentries-honoured-companions", "combat-deployment-grav-assault-force",
    "eagles-eye-guardians-of-the-throne", "edge-of-the-blade-emissaries-imperatus", "emperors-light-guardians-of-the-throne",
    "flawless-bladework-dread-host", "from-the-hall-of-armouries-emperors-chosen", "genalchemic-warding-shadowkeepers",
    "huntress-eye-null-maiden-vigil", "inspirational-exemplar-auric-champions", "leonine-ferocity-lions-of-the-emperor",
    "lightning-descent-lions-of-the-emperor", "memento-moritoi-one-per-army-might-of-the-moritoi", "not-a-shell-wasted-aquilan-shield",
    "oblivion-knight-null-maiden-vigil", "pareldors-caducatrix-aquilan-shield", "radiant-mantle-emperors-chosen", "sally-forth-solar-watch",
    "shroud-of-the-hidden-blade-auric-champions", "superior-creation-auric-champions", "unstoppable-destroyer-shadowkeepers",
}
AI2_NOTE = {
    "castellans-mark-guardians-of-the-throne": "hooks only; the redeploy effect is pending",
    "combat-deployment-grav-assault-force": "stand-in bearer", "huntress-eye-null-maiden-vigil": "stand-in bearer",
    "leonine-ferocity-lions-of-the-emperor": "stand-in bearer", "lightning-descent-lions-of-the-emperor": "stand-in bearer",
    "oblivion-knight-null-maiden-vigil": "stand-in bearer",
}


def norm(k):
    """Godot keeps the detachment's apostrophe in the key (faction_ac_emperor’s_chosen_...): compare letters and digits."""
    return re.sub(r"[^a-z0-9]", "", k.lower().replace("’s_", "s_").replace("'s_", "s_"))


def implemented():
    ids, kinds = set(), {}
    files = glob.glob(os.path.join(PROJ, "scripts", "codex", "custodes", "CustodesCodex*.gd")) + glob.glob(os.path.join(PROJ, "scripts", "stratagems", "ork_codex", "OrkCodex*.gd"))
    for f in files:
        s = open(f).read()
        for name, target in (("IMPLEMENTED", None), ("AI_KIND", kinds)):
            for m in re.finditer(r"const %s[^{]*\{(.*?)\n\}" % name, s, re.S):
                for k, v in re.findall(r'"([a-z0-9-]+)":\s*("?[a-z_]+"?)', m.group(1)):
                    if target is None:
                        if v == "true":
                            ids.add(k)
                    else:
                        target[k] = v.strip('"')
    return ids, kinds


def main():
    dirs = [os.path.join(FX, "replay"), os.path.join(FX, "replay-extra"), os.path.join(FX, "replay-coverage")] + sys.argv[1:]
    files = sorted(f for d in dirs for f in glob.glob(os.path.join(d, "*.json.gz")))
    dets = [d for d in load("detachments.json") if isinstance(d, dict) and d.get("faction_id") in FACTIONS]
    strats = {s["id"]: s for s in load("stratagems.json") if isinstance(s, dict)}
    enh = {e["id"]: e for e in load("enhancements.json") if isinstance(e, dict)}
    impl, kinds = implemented()

    uses = collections.Counter(); use_games = collections.defaultdict(set)
    det_games = collections.defaultdict(set); waaagh = collections.Counter(); waaagh_games = set()
    katah = collections.Counter(); flags = collections.Counter(); flag_games = collections.defaultdict(set)
    enh_units = collections.Counter(); games = 0
    raw_ids = {}
    offered = collections.Counter(); ab_name = {}; ab_used = collections.Counter(); ab_games = collections.defaultdict(set)
    for f in files:
        b = json.load(gzip.open(f))
        fa = (b.get("initial_snapshot") or {}).get("factions") or {}
        if not any(str(v.get("name", "")) in ("Orks", "Adeptus Custodes") for v in fa.values()):
            continue
        games += 1
        gid = os.path.basename(f).split("_")[0] if not os.path.basename(f).startswith("cf_") else "_".join(os.path.basename(f).split("_")[:2])
        for v in fa.values():
            det_games[str(v.get("detachment"))].add(gid)
        for lst in (b["final_snapshot"]["stratagem_manager"].get("usage_history") or {}).values():
            for u in lst:
                uses[norm(u["stratagem_id"])] += 1; use_games[norm(u["stratagem_id"])].add(gid); raw_ids[norm(u["stratagem_id"])] = u["stratagem_id"]
        for dec in b.get("ai_window_decisions") or []:
            for o in dec.get("offers") or []:
                oid = str(o.get("stratagem_id", ""))
                offered[norm(oid)] += 1
                if o.get("is_ability"):
                    ab_name[oid] = str(o.get("name", oid))
            d = dec.get("decision") or {}
            if d.get("use") and str(d.get("stratagem_id", "")) in ab_name:
                ab_used[str(d["stratagem_id"])] += 1; ab_games[str(d["stratagem_id"])].add(gid)
        for a in b["actions"]:
            t = a["action"]["type"]
            if t == "CALL_WAAAGH":
                waaagh[gid] += 1; waaagh_games.add(gid)
            for d in (a.get("unrecorded_diffs") or []) + (a["action"].get("_replay_diffs") or []):
                m = re.match(r"units\.[^.]+\.flags\.((?:cus11e|ork11e)_[^.]+)$", d["path"])
                if m and d.get("op") == "set" and d.get("value") not in (None, False, 0, "", [], {}):
                    flags[m.group(1)] += 1; flag_games[m.group(1)].add(gid)
                    k = re.match(r"cus11e_katah_(\w+)$", m.group(1))
                    if k:
                        katah[k.group(1)] += 1
        for u in (b["initial_snapshot"].get("units") or {}).values():
            for e in (u.get("meta", {}).get("enhancements") or []):
                enh_units[str(e)] += 1

    out = []
    matched = set()
    w = out.append
    w("# Orks / Custodes 11e rule coverage of the Godot recordings")
    w("")
    w("Generated by `40k/tools/parity/rule_coverage.py` over %d committed Orks/Custodes bundles (`replay/`, `replay-extra/`, `replay-coverage/`%s). "
      "A stratagem FIRES when Godot's StratagemManager recorded a use (`usage_history`, both players, "
      "or the dedicated `USE_UNLEASH_THE_LIONS` action, which lands there too). 'offered to the AI' counts the "
      "AI window decisions whose offers list it (0 with fires > 0: used outside the windows; 0 and 0: its "
      "conditions never came up). IMPL = listed in Godot's codex "
      "IMPLEMENTED table; AI = the AI_KIND the AI scores it with (none: the AI never uses it, a human-only "
      "stratagem in AI-vs-AI recordings)." % (games, ", " + ", ".join(sys.argv[1:]) if sys.argv[1:] else ""))
    w("")
    w("Per-stratagem AI behaviour beyond these recordings: AI1's `.llm/orks-custodes-stratagem-ai-coverage.md` "
      "(claude/w40k-ai1-shooting 2e11dfcac), from detachment-swapped, keyword-granted and synthesized windows: 67 of "
      "the 81 are used by Godot's AI on some legal state, 11 offered but always declined, 3 never used (GILDED "
      "CHAMPION and HONOURED INTERRED score below the threshold on every state; UNLEASH THE LIONS is its own action); "
      "no web-vs-Godot gap. Of the 67, HULKING BRUTES, SPEEDIEST FREEKS and GROT SHIELDS cannot fire in an AI-vs-AI "
      "recording: Godot offers the shooting reactive window to a human defender only (Godot defect R1-6, "
      "`.llm/godot-defects-copied.md`). A stratagem with fires 0 here that AI1 shows used is a game situation these "
      "recordings did not reach (often a keyword or board state the lists lack), not a gap.")
    w("")
    w("## Army rules")
    w("")
    w("| rule | fires | games |")
    w("|---|---|---|")
    w("| Orks: Waaagh! (CALL_WAAAGH) | %d | %d |" % (sum(waaagh.values()), len(waaagh_games)))
    for st in sorted(katah):
        w("| Custodes: Martial Ka'tah, %s (flag writes) | %d | %d |" % (st.upper(), katah[st], len(flag_games["cus11e_katah_" + st])))
    for st in ("dacatarai", "rendax", "kaptaris", "salvus", "calistus", "conservai"):
        if st not in katah:
            w("| Custodes: Martial Ka'tah, %s | 0 | 0 |" % st.upper())
    for fac_id, (pfx, fname) in FACTIONS.items():
        w("")
        w("## %s" % fname)
        for d in sorted((d for d in dets if d["faction_id"] == fac_id), key=lambda d: d["name"]):
            gs = det_games.get(d["name"], set())
            w("")
            w("### %s: played in %d game(s)%s" % (d["name"], len(gs), (" (" + ", ".join(sorted(gs)) + ")") if gs else ""))
            w("")
            w("| stratagem | IMPL | AI | fires | games | offered to the AI |")
            w("|---|---|---|---|---|---|")
            # Godot's codex import (IMPLEMENTED / AI_KIND, ids "<name>-<detachment id>") is the rules
            # source; the 40kdc data's list for the detachment is added where it differs.
            godot = sorted(k for k in set(impl) | set(kinds) if k.endswith("-" + d["id"]))
            for sid in godot + [x for x in (d.get("stratagem_ids") or []) if x not in godot]:
                s = strats.get(sid) or {"name": sid[: -len(d["id"]) - 1].replace("-", " ").upper()}
                key = norm("faction_%s_%s_%s" % (pfx, snake(d["id"]), snake(s["name"])))
                matched.add(key)
                n = uses.get(key, 0)
                w("| %s | %s | %s | %d | %s | %d |" % (s["name"] + ("" if sid in godot else " (40kdc only)"), "yes" if sid in impl else "no", kinds.get(sid, "none"), n, ", ".join(sorted(use_games.get(key, set()))) or "-", offered.get(key, 0)))
            es = d.get("enhancement_ids") or []
            if es:
                w("")
                w("| enhancement | 40kdc id | units carrying it in the recordings | Godot golden of its effect (AI2) |")
                w("|---|---|---|---|")
                for e in es:
                    nm = enh.get(e, {}).get("name", e)
                    gold = ("MATCH" + (" (" + AI2_NOTE[e] + ")" if e in AI2_NOTE else "")) if e in AI2_GOLDEN else "-"
                    w("| %s | `%s` | %d | %s |" % (nm, e, enh_units.get(nm, 0), gold))
    w("")
    w("## Core stratagems")
    w("")
    w("| stratagem id | fires | games |")
    w("|---|---|---|")
    for k in sorted(k for k in uses if not k.startswith("faction")):
        w("| %s | %d | %d |" % (raw_ids[k], uses[k], len(use_games[k])))
    w("")
    w("## Abilities the AI is offered through the stratagem windows (datasheet / detachment abilities)")
    w("")
    w("| ability | id | offered | used | games used |")
    w("|---|---|---|---|---|")
    for k in sorted(ab_name, key=lambda k: (k.split("_")[0], ab_name[k])):
        w("| %s | %s | %d | %d | %d |" % (ab_name[k], k, offered[norm(k)], ab_used[k], len(ab_games[k])))
    w("")
    w("## Codex unit flags written (datasheet abilities / detachment rules that keep state on a unit)")
    w("")
    w("| flag | writes | games |")
    w("|---|---|---|")
    for k in sorted(flags):
        w("| %s | %d | %d |" % (k, flags[k], len(flag_games[k])))
    unmatched = sorted(raw_ids[k] for k in uses if k.startswith("faction") and k not in matched)
    if unmatched:
        w("")
        w("Recorded stratagem ids not matched to the 40kdc data: " + ", ".join(unmatched))
    print("\n".join(out))


if __name__ == "__main__":
    main()
