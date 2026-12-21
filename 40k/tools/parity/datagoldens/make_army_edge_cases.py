# Builds army_edge_cases.json (input of datagoldens/army.gd) from real bundled
# units with patches that exercise load_army_list branches the bundled armies
# miss. Usage (repo root):
#   python3 -I 40k/tools/parity/datagoldens/make_army_edge_cases.py \
#       40k/tools/parity/datagoldens/army_edge_cases.json
import json, copy, sys, os
A = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'armies') + os.sep
cache = {}
def U(f, k, nid=None, **meta_patch):
    if f not in cache: cache[f] = json.load(open(A + f + '.json'))
    u = copy.deepcopy(cache[f]['units'][k])
    if nid: u['id'] = nid; u['squad_id'] = nid
    for mk, mv in meta_patch.items(): u['meta'][mk] = mv
    return u
def ab(u, name, typ='Datasheet', desc=''):
    u['meta'].setdefault('abilities', []).append({'name': name, 'type': typ, 'description': desc})
    return u
def units(*us): return {u['id']: u for u in us}
cases = []

# 1. Space Marines: shields, default kits, list-build enhancements, transports.
cap = U('sm11e_codex_test', 'U_CAPTAIN_A', 'E_CAPTAIN', wargear=['1x Relic Shield', '1x Master-crafted Power Weapon'], enhancements=['Artificer Armour'])
ab(cap, 'Relic Shield', desc='The bearer has +1 W.')
cap2 = U('sm11e_codex_test', 'U_CAPTAIN_A', 'E_CAPTAIN_KIT', enhancements=['Standard of the Emperor Ascendant (One per army)'])
lt = U('sm11e_codex_test', 'U_LIEUTENANT_A', 'E_LT', wargear=['1x Storm Shield, 1x Power Weapon'])
imp = U('sm11e_codex_test', 'U_IMPULSOR_A', 'E_IMPULSOR', wargear=['1x Shield Dome', '1x Orbital Comms Array'], enhancements=['Redoubtable Machine Spirit'])
for a in imp['meta']['abilities']:
    if a['name'] == 'TRANSPORT':
        a['description'] = 'This model has a transport capacity of 6 SPACE MARINES INFANTRY models. Each JUMP PACK model takes up the space of 2 models. It cannot transport models that are TERMINATOR models or GRAVIS models.'
vv = U('sm11e_codex_test', 'U_VANGUARD_VETERAN_SQUAD_WITH_JUMP_PACKS_A', 'E_VANGUARD', wargear=['3x Combat Shield', '2x Chainsword'])
ab(vv, 'Combat Shield', 'Wargear', 'The bearer has a 5+ invulnerable save.')
vv['models'] = vv['models'][:2]  # model-count expansion back to the composition minimum
tas = U('sm11e_codex_test', 'U_TERMINATOR_ASSAULT_SQUAD_A', 'E_TAS', wargear=['2x Storm Shield'])
ab(tas, 'Storm Shield', 'Wargear', 'The bearer has +1 W.')
nostats = U('sm11e_codex_test', 'U_LIEUTENANT_A', 'E_NOSTATS')
del nostats['meta']['stats']
sm = {'faction': {'name': 'Space Marines', 'points': 2000, 'detachment': 'Gladius Task Force', 'detachments': ['Gladius Task Force', 'Ironstorm Spearhead']},
      'units': units(cap, cap2, lt, imp, vv, tas, nostats)}
cases.append({'id': 'sm_listbuild', 'army': sm})

# 2. Custodes: codex enhancements, Vexilla, Deep Strike backfill, Null Maiden BATTLELINE, bad enhancement picks.
sc = U('adeptus_custodes', 'U_SHIELD_CAPTAIN_A', 'E_SC1', enhancements=["Eagle’s Eye"])
sc2 = U('adeptus_custodes', 'U_SHIELD_CAPTAIN_A', 'E_SC2', enhancements=[{'name': "Emperor's Light"}, 'Auriferous Orb'])
sc3 = U('adeptus_custodes', 'U_SHIELD_CAPTAIN_A', 'E_SC3', enhancements=['Shroud of the Hidden Blade'])
cg = U('tutorial_custodes', 'U_CUSTODIAN_GUARD_T', 'E_CG', enhancements=["Eagle's Eye"])
cg['meta']['abilities'] = [a for a in cg['meta'].get('abilities', []) if a.get('name') != 'Deep Strike']
ab(cg, 'Vexilla', 'Wargear', '+1 OC')
pros = U('cus11e_codex_test', 'U_PROSECUTORS_A', 'E_PROS')
cus = {'faction': {'name': 'Adeptus Custodes', 'points': 1000, 'detachment': 'Guardians of the Throne'},
       'detachments': [{'name': 'Guardians of the Throne', 'dp_cost': 1}, {'name': 'Null Maiden Vigil', 'dp_cost': 1}, {'name': 'Emissaries Imperatus'}, {'name': 'Auric Champions'}],
       'units': units(sc, sc2, sc3, cg, pros)}
cases.append({'id': 'custodes_listbuild', 'army': cus})

# 3. Orks: codex enhancement list build, weapon bonuses, 'Ard Case, canonical names, profiles, Greek names, BATTLELINE.
wb = U('orks', 'U_WEIRDBOY_J', 'E_WEIRDBOY', enhancements=['Warphead'])
ab(wb, 'Da Jump (Psychic)', 'Datasheet', 'Jump.')
ab(wb, 'Deadly Demise D3', 'Core', '')
wbs = U('ork11e_codex_test', 'U_WARBOSS_A', 'E_WARBOSS', enhancements=["'Ardboyz", 'Da Krunch'])
wbs2 = U('ork11e_codex_test', 'U_WARBOSS_A', 'E_WARBOSS2', enhancements=['Flyboss', 'It Came from da Drops', "Da Gobshot Thunderbuss"])
bm = U('battlewagons', 'U_BIG_MEK_A', 'E_BIGMEK', enhancements=['Master Meknologist'])
trike = U('Orks_2000', 'U_DEFFKILLA_WARTRIKE_A', 'E_TRIKE', enhancements=['Supa-burny Fuel'])
bw = U('Orks_2000', 'U_BATTLEWAGON_A', 'E_BW')
ab(bw, "'Ard Case", 'Wargear', '+2 T')
ab(bw, 'Firing Deck 11', 'Core', 'The unit gains the Firing Deck ability (11).')
bk = U('Orks_2000', 'U_WARBIKERS_A', 'E_BIKES1')
bk2 = U('Orks_2000', 'U_WARBIKERS_A', 'E_BIKES2')
boyz = U('ork11e_codex_test', 'U_BOYZ_B', 'E_BOYZ', wargear=['1x Boss Nob', '14x Boy'])
boyz['models'] = boyz['models'][:3]
prof_unit = None
for f in ['orks', 'Orks_2000', 'battlewagons', 'ork11e_codex_test', 'recon_stomps', 'orks_taktikal']:
    d = json.load(open(A + f + '.json'))
    for k, u in d['units'].items():
        if u['meta'].get('model_profiles') and prof_unit is None:
            prof_unit = copy.deepcopy(u); prof_unit['id'] = 'E_PROFILES'
if prof_unit:
    pk = list(prof_unit['meta']['model_profiles'].keys())[0]
    prof_unit['meta']['model_profiles'][pk].setdefault('stats_override', {})['wounds'] = 7
ork = {'faction': {'name': 'Orks', 'points': 2000, 'detachment': 'Wurrband', 'detachments': ['Wurrband', 'Green Tide', 'Kult of Speed', 'Brute Bosses']},
       'units': units(*[u for u in [wb, wbs, wbs2, bm, trike, bw, bk, bk2, boyz, prof_unit] if u])}
for u in ork['units'].values():
    u['status'] = 'DEPLOYED' if u['id'] == 'E_BW' else ('BOGUS' if u['id'] == 'E_BIKES2' else u.get('status'))
cases.append({'id': 'ork_listbuild', 'army': ork})

# 4. Space Wolves: storm/blizzard shields, Giant, Wolf-Touched, Sons of Russ and Great Wolf errors.
wgt = U('sw11e_codex_test', 'U_WOLF_GUARD_TERMINATORS_A', 'E_WGT', enhancements=[])
wgbl = U('sw11e_codex_test', 'U_WOLF_GUARD_BATTLE_LEADER_A', 'E_WGBL', enhancements=['A Giant Amongst Giants'])
ht = U('sw11e_codex_test', 'U_WOLF_GUARD_HEADTAKERS_A', 'E_HT')
wp = U('sw11e_codex_test', 'U_WOLF_PRIEST_A', 'E_WP', enhancements=['Wolf-Touched'])
ab(wp, 'Blizzard Shield', 'Wargear', '4+ invulnerable save')
apo = U('sm11e_codex_test', 'U_APOTHECARY_A', 'E_APO')
apo['meta']['keywords'] = apo['meta']['keywords'] + ['SPACE WOLVES']
um = U('sm11e_codex_test', 'U_MARNEUS_CALGAR_A', 'E_CALGAR')
sw = {'faction': {'name': 'Space Wolves', 'points': 2000, 'detachment': 'Saga of the Great Wolf', 'detachments': ['Saga of the Great Wolf', 'Champions of Fenris', 'Saga of the Beastslayer']},
      'units': units(wgt, wgbl, ht, wp, apo, um)}
cases.append({'id': 'sw_listbuild', 'army': sw})

# 5. Generic enhancement checks (EnhancementRules11e): wrong detachment, non-CHARACTER, duplicates, cap; points problems.
g1 = U('sm11e_codex_test', 'U_CAPTAIN_A', 'E_G1', enhancements=['Adept of the Codex', 'Laurels of Triumph'], points=0)
g2 = U('sm11e_codex_test', 'U_INTERCESSOR_SQUAD_A', 'E_G2', enhancements=['Adept of the Codex'])
g3 = U('sm11e_codex_test', 'U_CAPTAIN_A', 'E_G3', enhancements=['Martial Paragon', 'Not A Real Enhancement'])
del g3['meta']['points']
g4 = U('sm11e_codex_test', 'U_CAPTAIN_A', 'E_G4', enhancements=['Laurels of Triumph'])
gen = {'faction': {'name': 'Space Marines', 'points': 1000, 'detachment': 'Gladius Task Force', 'force_disposition': 'purge-the-foe'},
       'detachments': [{'name': 'Gladius Task Force', 'dp_cost': 3}, {'name': 'Stormlance Task Force'}],
       'units': units(g1, g2, g3, g4)}
cases.append({'id': 'enhancement_checks', 'army': gen})

# 6. Ork codex validation (OrkEnhancements11e.validate_army).
o1 = U('ork11e_codex_test', 'U_WARBOSS_A', 'E_O1', enhancements=["Headwoppa's Killchoppa", 'Follow Me Ladz'])
o2 = U('ork11e_codex_test', 'U_BOYZ_B', 'E_O2', enhancements=["Headwoppa's Killchoppa"])
o3 = U('orks', 'U_GHAZGHKULL_THRAKA_A', 'E_O3', enhancements=['Kunnin\' But Brutal', 'Glory Hog'])
okv = {'faction': {'name': 'Orks', 'points': 500, 'detachment': 'War Horde'}, 'units': units(o1, o2, o3)}
cases.append({'id': 'ork_validation', 'army': okv})

# 7. Faction / points problems and load failures.
p1 = U('tutorial_orks', list(json.load(open(A + 'tutorial_orks.json'))['units'].keys())[0], 'E_P1')
cases.append({'id': 'no_points', 'army': {'faction': {'name': 'Orks', 'detachment': ''}, 'units': units(p1)}})
cases.append({'id': 'no_faction', 'army': {'units': units(copy.deepcopy(p1))}})
bad = copy.deepcopy(p1)
bad['meta']['weapons'][0]['abilities'] = [{'id': 'bogus'}, {'id': 'rapid_fire', 'x': 'two'}, {'id': 'melta', 'x': 2.5, 'extra': 1}, 'str', {'id': 'anti', 'scope': 'INFANTRY', 'keyword': 'X', 'threshold': 4}]
cases.append({'id': 'bad_abilities', 'army': {'faction': {'name': 'Orks', 'points': 500}, 'units': units(bad)}})
cases.append({'id': 'no_units', 'army': {'faction': {'name': 'Orks', 'points': 500}}})
cases.append({'id': 'not_a_dict', 'text': '[1, 2, 3]'})
cases.append({'id': 'bad_json', 'text': '{"units": {'})

for c in cases:
    if 'text' not in c:
        c['text'] = json.dumps(c.pop('army'), ensure_ascii=False)
json.dump({'_comment': 'Edge-case armies for the army data golden (datagoldens/army.gd); generated, see web/packages/engine/src/data/README.md', 'cases': cases},
          open(sys.argv[1], 'w'), indent=0, ensure_ascii=False)
print(len(cases), 'cases')
