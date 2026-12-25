#!/usr/bin/env python3
"""Parity: build CODEX-FREE copies of the Custodes / Orks bench fixtures.

Why (.llm/web-migration-plan.md §10 decision 5, .llm/port-inventory/README.md
D4): Phase 2 ports the core rules only, but every bench fixture is a codex army
(Custodes "Lions of the Emperor", Orks "Kult of Speed"), so a Phase 2 replay
stops at the first codex hook. These fixtures keep the SAME datasheets (units,
models, stats, weapons, wargear, keywords, points, leader attachments,
formations, board, roll-off) but switch every codex hook off, so a whole
AI-vs-AI game exercises core rules only.

How the codex modules decide whether they apply (survey of 40k/scripts/codex,
FactionAbilityManager, StratagemManager, UnitAbilityManager; 2026-12-21):
  * faction + detachment stratagems: factions[p].name → FactionStratagemLoader
    .get_faction_code (exact, case-insensitive name match) and the detachment
    filter. An UNKNOWN name gives faction code "" → no faction stratagems.
    (A known name with detachment "" would load every detachment's rows.)
  * detachment rules (OrkDetachments11e, CustodesDetachments, legacy
    FactionAbilityManager detachment code): factions[p].detachment(s) and the
    saved faction_ability_manager.player_detachment cache.
  * army rules and datasheet abilities (Waaagh!, Martial Ka'tah, Da Boss,
    Aquila Commander, every Ork / Custodes datasheet ability, the
    UnitAbilityManager ability table): ability NAMES in units[*].meta.abilities
    (Waaagh! also needs type "Faction").
  * enhancements (OrkEnhancements11e, CustodesEnhancements — the latter by
    name only, no detachment check): units[*].meta.enhancements.
  * Space Marines / Space Wolves modules: faction name, else ADEPTUS ASTARTES /
    SPACE WOLVES keywords — already off for these armies.
  * everything else reads flags those hooks set.

Transform (per seat, nothing else changes):
  factions[p].name       -> "<name> (codex-free)"  (unknown to the stratagem
                            loader; keeps "Orks"/"Custodes" in the text, which
                            AIDecisionMaker's faction-aggression lookup reads
                            by substring)
  factions[p].detachment -> ""   and factions[p].detachments removed
  units[*].meta.abilities -> only entries with type == "Core" (Deep Strike,
                            Leader, TRANSPORT, Deadly Demise ...)
  units[*].meta.enhancements -> []
  units[*].flags          -> codex-prefixed flags dropped (none in these
                            predeploy fixtures; checked anyway)
  stratagem_manager.player_faction_stratagems -> {"1": [], "2": []}
  faction_ability_manager -> per-seat values reset (player_detachment "",
                            player_abilities [], waaagh_* false, ...)
Unit KEYWORDS stay (ORKS, ADEPTUS CUSTODES): every keyword check found sits
behind one of the gates above.

Checks before writing: every unit equals its source except meta.abilities /
meta.enhancements; no non-Core ability, enhancement, codex flag or faction
stratagem remains; the new faction names match no faction name in
data/Factions.csv.

Output: 40k/tools/parity/fixtures/codexfree_<source>.{w40ksave,meta}
(run_batch.sh copies fixtures/ into user://saves/). Same container format as
StateSerializer: base64(gzip(JSON)), gzip mtime 0 → byte-reproducible.

Usage: python3 40k/tools/parity/make_codex_free_fixture.py [--check]
  --check  rebuild in memory and fail if the committed files differ
"""
import base64
import copy
import csv
import gzip
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.normpath(os.path.join(HERE, "..", ".."))
SAVES = os.path.join(PROJ, "tests", "saves")
OUT_DIR = os.path.join(HERE, "fixtures")
SUFFIX = " (codex-free)"

# (source name, source directory)
SOURCES = [
    ("asym_2000_predeploy", SAVES),                       # Custodes P1 vs Orks P2
    ("asym_orks_custodes_2000_predeploy", OUT_DIR),       # Orks P1 vs Custodes P2 (make_swapped_fixture.py)
    ("mirror_custodes_2000_predeploy", SAVES),
    ("mirror_orks_2000_predeploy", SAVES),
]
CODEX_FLAG_PREFIXES = ("ork11e", "cus11e", "sm11e", "sw11e", "katah", "waaagh", "effect_")


def load_save(name, d):
    with open(os.path.join(d, name + ".w40ksave")) as fh:
        return json.loads(gzip.decompress(base64.b64decode(fh.read())))


def encode_save(state):
    text = json.dumps(state, separators=(",", ":"))
    return base64.b64encode(gzip.compress(text.encode("utf-8"), 9, mtime=0)).decode("ascii")


def known_faction_names():
    names = set()
    path = os.path.join(PROJ, "data", "Factions.csv")
    if os.path.exists(path):
        with open(path, newline="", encoding="utf-8-sig") as fh:
            sample = fh.read(4096)
            fh.seek(0)
            delim = "|" if sample.count("|") > sample.count(",") else ","
            for row in csv.DictReader(fh, delimiter=delim):
                for k, v in row.items():
                    if k and k.strip().lower() == "name" and v:
                        names.add(v.strip().lower())
    return names


def reset_value(v):
    if isinstance(v, bool):
        return False
    if isinstance(v, (int, float)):
        return type(v)(0)
    if isinstance(v, str):
        return ""
    if isinstance(v, list):
        return []
    if isinstance(v, dict):
        return {}
    return v


def reset_faction_ability_manager(fam):
    """Per-seat dicts keep their seats with reset values; everything else resets."""
    out = {}
    for k, v in fam.items():
        if isinstance(v, dict) and set(v.keys()) == {"1", "2"}:
            out[k] = {s: reset_value(x) for s, x in v.items()}
        else:
            out[k] = reset_value(v)
    return out


def transform(src):
    out = copy.deepcopy(src)
    removed = {"abilities": {}, "enhancements": [], "flags": []}
    for seat, f in out["factions"].items():
        f["name"] = str(f.get("name", "")) + SUFFIX
        f["detachment"] = ""
        f.pop("detachments", None)
    for uid, u in out["units"].items():
        meta = u["meta"]
        kept = []
        for a in meta.get("abilities", []):
            if isinstance(a, dict) and a.get("type") == "Core":
                kept.append(a)
            else:
                n = a.get("name") if isinstance(a, dict) else str(a)
                removed["abilities"][n] = removed["abilities"].get(n, 0) + 1
        meta["abilities"] = kept
        if meta.get("enhancements"):
            removed["enhancements"].append("%s: %s" % (uid, meta["enhancements"]))
        meta["enhancements"] = []
        flags = u.get("flags", {})
        for k in list(flags.keys()):
            if k.startswith(CODEX_FLAG_PREFIXES):
                removed["flags"].append("%s.%s" % (uid, k))
                del flags[k]
    sm = out.get("stratagem_manager", {})
    sm["player_faction_stratagems"] = {"1": [], "2": []}
    if "faction_ability_manager" in out:
        out["faction_ability_manager"] = reset_faction_ability_manager(out["faction_ability_manager"])
    for seat, p in out.get("players", {}).items():
        for k in list(p.keys()):
            if k.startswith(("ork11e", "cus11e", "sm11e", "sw11e")):
                del p[k]
    return out, removed


def check(src, out, known):
    problems = []
    if set(src["units"]) != set(out["units"]) or list(src["units"]) != list(out["units"]):
        problems.append("unit ids/order changed")
    for uid, u in out["units"].items():
        a = copy.deepcopy(src["units"][uid])
        b = copy.deepcopy(u)
        for x in (a, b):
            x["meta"].pop("abilities", None)
            x["meta"].pop("enhancements", None)
            x.get("flags", {}).clear()
        if a != b:
            problems.append("unit %s differs beyond abilities/enhancements/flags" % uid)
        for ab in u["meta"].get("abilities", []):
            if not (isinstance(ab, dict) and ab.get("type") == "Core"):
                problems.append("unit %s keeps non-Core ability %r" % (uid, ab))
        if u["meta"].get("enhancements"):
            problems.append("unit %s keeps enhancements" % uid)
        for k in u.get("flags", {}):
            if k.startswith(CODEX_FLAG_PREFIXES):
                problems.append("unit %s keeps flag %s" % (uid, k))
    for seat, f in out["factions"].items():
        if f["name"].strip().lower() in known:
            problems.append("faction %s name %r is a known faction" % (seat, f["name"]))
        if f.get("detachment") or f.get("detachments"):
            problems.append("faction %s keeps a detachment" % seat)
        a = dict(src["factions"][seat]); b = dict(f)
        for x in (a, b):
            for k in ("name", "detachment", "detachments"):
                x.pop(k, None)
        if a != b:
            problems.append("faction %s differs beyond name/detachment" % seat)
    if any(out["stratagem_manager"]["player_faction_stratagems"].values()):
        problems.append("faction stratagems remain")
    for k in src:
        if k in ("units", "factions", "stratagem_manager", "faction_ability_manager", "players"):
            continue
        if src[k] != out[k]:
            problems.append("section %s changed" % k)
    return problems


def build_meta(src_name, src_dir, out):
    with open(os.path.join(src_dir, src_name + ".meta")) as fh:
        meta = json.load(fh)
    for seat, pv in meta.get("preview", {}).get("players", {}).items():
        f = out["factions"].get(seat, {})
        pv["faction"] = f.get("name", pv.get("faction", ""))
        pv["detachment"] = ""
    meta.setdefault("save_info", {})["description"] = (
        "Parity: %s with every codex hook switched off (faction renamed, no detachment, "
        "Core abilities only, no enhancements); built by "
        "40k/tools/parity/make_codex_free_fixture.py" % src_name)
    return json.dumps(meta, indent="\t") + "\n"


def main():
    check_only = "--check" in sys.argv[1:]
    known = known_faction_names()
    if not known:
        sys.exit("no faction names read from data/Factions.csv")
    os.makedirs(OUT_DIR, exist_ok=True)
    failed = False
    for name, d in SOURCES:
        src = load_save(name, d)
        for uid, u in src["units"].items():
            for m in u.get("models", []):
                if m.get("position") is not None:
                    sys.exit("%s is not a predeploy fixture (%s has a placed model)" % (name, uid))
        out, removed = transform(src)
        problems = check(src, out, known)
        if problems:
            sys.exit("%s: check FAILED:\n  %s" % (name, "\n  ".join(problems)))
        out_name = "codexfree_" + name
        blob = encode_save(out)
        meta_text = build_meta(name, d, out)
        paths = (os.path.join(OUT_DIR, out_name + ".w40ksave"), os.path.join(OUT_DIR, out_name + ".meta"))
        print("%s -> %s: factions %s; removed %d ability entries (%s), enhancements %s, flags %s" % (
            name, out_name, [f["name"] for f in out["factions"].values()],
            sum(removed["abilities"].values()), ", ".join(sorted(removed["abilities"])),
            removed["enhancements"] or "none", removed["flags"] or "none"))
        if check_only:
            for p, want in zip(paths, (blob, meta_text)):
                have = open(p).read() if os.path.exists(p) else None
                if have != want:
                    print("  DIFFERS: %s" % p)
                    failed = True
            continue
        with open(paths[0], "w") as fh:
            fh.write(blob)
        with open(paths[1], "w") as fh:
            fh.write(meta_text)
    if failed:
        sys.exit(1)
    print("checked" if check_only else "wrote %d fixtures to %s" % (len(SOURCES), OUT_DIR))


if __name__ == "__main__":
    main()
