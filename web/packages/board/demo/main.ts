// Demo. Two modes:
//   (N / K: an action number or an ANCHORS name — first-turn, movement, fall-back, shooting,
//    shooting-kill, charge, fight, fight-2, movement-end, r3-fight, r4-fight)
//   ?action=N          replay viewer: cf_g01 rebuilt from its recorded diffs at action N (slider)
//   ?live=K|movement   live engine (createEngineContext, browser-safe): continue cf_g01 just
//                      before action K (or its first MOVEMENT action), human seats (stratagem
//                      windows prompt); click a unit for its available actions, drag to move /
//                      charge / pile in / consolidate (validated live), Undo.
//     &upto=N          ... then play the recorded actions K..N-1 through the engine (undoable)
//     &attach=C:B      scenario: attach character C to bodyguard B first (cf_g01 has none)
//     &seats=recorded  AI seats answer windows with the recorded decisions instead
//     &warm=1          enter mid-phase with the running phase's members rebuilt (the windows Godot answered stay
//                      answered): e.g. &bundle=g28_wvc_disruption_vs_purge_the_foe_1_4028&live=440 (a FIGHT PILE_IN)
//     &kit             (a bundle or ?save=) inside @w40k/ui-kit's HUD (phase bar, army strip, unit card, stratagems,
//                      missions, log, dice, prompts); the board's controls in its "Controls" tab
//     &bundle=NAME    another replay fixture (engine/test/fixtures/replay{,-astartes}/NAME.json.gz; g03_... = Custodes)
//     &legacy=1       ... its exporter 2.0.0 copy (replay-legacy-2.0)
//   ?save=NAME         live engine on a Godot test save (40k/tests/saves/NAME.w40ksave: codex
//                      fixtures cus11e_* / ork11e_* / sw11e_* / sm11e_*, *_pretrigger), human seats
//     &phase=N         ... entered at phase N (the windowed scenarios' transition_to_phase)
//     &seed=S          ... RNG test seed S (the scenarios' rng_seed; default 1)
//     &seat=N          ... the board as seat N of a REAL @w40k/net Room (in-page: both seats on
//                      InProcessLinks, the room's seat validation and decisions as the server's);
//                      window.__room.submit(p, action) is seat p acting
//   ?setup             new game: armies (40k/armies), Force Dispositions, terrain layout, deployment,
//                      seed -> FORMATIONS ... first COMMAND on the live engine; save / load (JSON file,
//                      browser storage)
import { engineDataFromJson } from '@w40k/engine/engine-context';
import { parseGodotJson } from '@w40k/engine/state';
import { actionCount, actionLabel, availableActionsFor, boardView, flows, liveSessionFromBundle, NetBoardSession, renderBoardSvg, resolveAnchor, stateAtAction, unitMoveActions } from '../src/index.ts';
import type { BundleLike } from '../src/index.ts';
import { BoardUI } from '../src/interact.ts';
import { mountKit } from './kit.ts';
import { fakePlanner } from './fake-planner.ts';
import { PlannerSession } from '../src/planner-session.ts';
import '@w40k/ui-kit/ui-kit.css';
import { attachForScenario } from '../src/scenario.ts';
import { liveSessionFromRecipe, loadGame, newGameSession, saveGame, setupOptions } from '../src/setup.ts';
import { loadSave } from '@w40k/engine/state';
import type { SaveFile, SetupTables } from '../src/setup.ts';
import { downloadSave, idbList, idbLoad, idbSave, readSaveFile } from '../src/storage.ts';
import { InProcessLink, MemoryRoomStore, Room } from '@w40k/net';
import { AttackAssignmentModel } from '../src/attack-dialog.ts';
import { fightEligibleMeleeTargets } from '@w40k/engine/phases/fight';
import { aiDataFrom } from '../src/suggest.ts';
import type { AiData } from '../src/suggest.ts';
import type { LiveSession } from '../src/session.ts';

// &bundle=<name>: another recorded game from the engine's replay fixtures (e.g. g03_cvo_disruption_vs_purge_the_foe_2_4003,
// a Custodes game: its FIGHT start offers the ka'tah stances); cf_g01 (codex-free) by default.
// &legacy=1: the exporter 2.0.0 copy (engine/test/fixtures/replay-legacy-2.0) — action numbers of a scenario written against it.
const REPLAY_URLS = new URLSearchParams(location.search).has('legacy')
  ? (import.meta.glob('../../engine/test/fixtures/replay-legacy-2.0/*.json.gz', { query: '?url', import: 'default', eager: true }) as { [path: string]: string })
  : ({
      ...(import.meta.glob('../../engine/test/fixtures/replay/*.json.gz', { query: '?url', import: 'default', eager: true }) as { [path: string]: string }),
      // the Astartes recordings (e.g. g28_wvc_disruption_vs_purge_the_foe_1_4028: &live=440&warm=1, a mid-Fight entry)
      ...(import.meta.glob('../../engine/test/fixtures/replay-astartes/*.json.gz', { query: '?url', import: 'default', eager: true }) as { [path: string]: string }),
      // R1's extra recordings (e.g. g70_ovc_take_and_hold_vs_purge_the_foe_1_4070: &live=403, a Deep Strike arrival from Strategic Reserves)
      ...(import.meta.glob('../../engine/test/fixtures/replay-extra/*.json.gz', { query: '?url', import: 'default', eager: true }) as { [path: string]: string }),
    });
const BUNDLE_NAME = new URLSearchParams(location.search).get('bundle') ?? 'cf_g01_cvo_disruption_vs_disruption_1_4001';
const BUNDLE_URL = (() => {
  const hit = Object.entries(REPLAY_URLS).find(([path]) => path.endsWith(`/${BUNDLE_NAME}.json.gz`));
  if (!hit) throw new Error(`?bundle=${BUNDLE_NAME}: no such replay fixture (${Object.keys(REPLAY_URLS).length} known)`);
  return new URL(hit[1], location.href);
})();
// ctx.data tables (ENGINE_DATA_FILES), as Vite assets.
const DATA_URLS: { [file: string]: URL } = {
  'leaders-pairings.json': new URL('../../engine/src/data/generated/leaders-pairings.json', import.meta.url),
  'terrain-layouts.json': new URL('../../engine/src/data/generated/terrain-layouts.json', import.meta.url),
  'zones-deployment.json': new URL('../../engine/src/data/generated/zones-deployment.json', import.meta.url),
  'stratagems-faction.json': new URL('../../engine/src/data/generated/stratagems-faction.json', import.meta.url),
  'stratagems-core.json': new URL('../../engine/src/data/generated/stratagems-core.json', import.meta.url),
  'abilities-tables.json': new URL('../../engine/src/data/generated/abilities-tables.json', import.meta.url),
  'missions-cards.json': new URL('../../engine/src/data/generated/missions-cards.json', import.meta.url),
  'loadout-index.json': new URL('../../engine/src/data/generated/loadout-index.json', import.meta.url),
  'loadout-legacy-weapons.json': new URL('../../engine/src/data/generated/loadout-legacy-weapons.json', import.meta.url),
};

const ARMY_URLS = import.meta.glob('../../../../40k/armies/*.json', { query: '?url', import: 'default', eager: true }) as { [path: string]: string };
// Godot test saves (codex fixtures) for ?save=NAME
const AI_DATA_URL = new URL('../../ai/src/data/generated/ai-data.json', import.meta.url);
let aiDataP: Promise<AiData> | null = null;
/** The AI data for the K suggestion (fetched on the first suggestion). */
const loadAiData = (): Promise<AiData> => (aiDataP ??= fetch(AI_DATA_URL).then(async (r) => aiDataFrom(await r.json())));

const SAVE_URLS = {
  // the board's own state fixtures (e.g. z2_dead_reserves_seq439: cf_g01 seq 439, three Ork units destroyed in reserves, P2 active)
  ...(import.meta.glob('../test/fixtures/*.w40ksave', { query: '?url', import: 'default', eager: true }) as { [path: string]: string }),
  ...(import.meta.glob('../../../../40k/tests/saves/{cus11e,ork11e,sw11e,sm11e}_*.w40ksave', { query: '?url', import: 'default', eager: true }) as { [path: string]: string }),
  ...(import.meta.glob('../../../../40k/tests/saves/*_pretrigger.w40ksave', { query: '?url', import: 'default', eager: true }) as { [path: string]: string }),
  ...(import.meta.glob('../../../../40k/tests/saves/shw_walker_11e.w40ksave', { query: '?url', import: 'default', eager: true }) as { [path: string]: string }),
  // DEPLOYMENT with multi-profile Ork units (Stormboyz: Boss Nob + Stormboy) — the MA-15 model-type picker (parity #11)
  ...(import.meta.glob('../../../../40k/tests/saves/mirror_orks_2000_predeploy.w40ksave', { query: '?url', import: 'default', eager: true }) as { [path: string]: string }),
  // 03.03 coherency removal (the Ork blobs break the 9" envelope at END_SCORING; Y3's coherency-removal test)
  ...(import.meta.glob('../../../../40k/tests/saves/asym_orks_vs_custodes_postdeploy.w40ksave', { query: '?url', import: 'default', eager: true }) as { [path: string]: string }),
  // a Battlewagon carrying Kommandos (Godot scenario transport_deploy_shows_embarked_units: &undeploy=U_BATTLEWAGON_G)
  ...(import.meta.glob('../../../../40k/tests/saves/audit_374_kunnin.w40ksave', { query: '?url', import: 'default', eager: true }) as { [path: string]: string }),
  // Kommandos / Lootas embarked in Battlewagons (P1): the disembark placement fit + ghost drag (parity gap 7, AI2 T3)
  ...(import.meta.glob('../../../../40k/tests/saves/grenade_dupes.w40ksave', { query: '?url', import: 'default', eager: true }) as { [path: string]: string }),
  // a battle-shocked Contemptor-Achillus Dreadnought (Godot scenario battleshock_marker_hover_explains)
  ...(import.meta.glob('../../../../40k/tests/saves/audit_383_battleshock_shoot.w40ksave', { query: '?url', import: 'default', eager: true }) as { [path: string]: string }),
};
const ARMY_TABLES_URL = new URL('../../engine/src/data/generated/army-40kdc.json', import.meta.url);

declare const DecompressionStream: { new (format: string): unknown };

async function loadBundle(): Promise<BundleLike> {
  const res = await fetch(BUNDLE_URL);
  if (!res.ok) throw new Error(`fetch ${BUNDLE_URL}: ${res.status}`);
  // A dev server may already have decoded the gzip (Content-Encoding); sniff the magic bytes.
  const buf = new Uint8Array(await res.arrayBuffer());
  let text: string;
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip') as never);
    text = await new Response(stream).text();
  } else text = new TextDecoder().decode(buf);
  return parseGodotJson(text) as BundleLike;
}

async function loadTables(): Promise<ReturnType<typeof engineDataFromJson>> {
  const entries = await Promise.all(Object.entries(DATA_URLS).map(async ([f, u]) => [f, await (await fetch(u)).json()] as const));
  return engineDataFromJson(Object.fromEntries(entries) as never);
}

// &rot=90 (or the e2e's window.__W40K_ROT): every board of the demo in a turned view (the view rotation, rotate.ts)
const DEMO_ROT = Number((globalThis as { __W40K_ROT?: number }).__W40K_ROT ?? new URLSearchParams(location.search).get('rot') ?? 0);
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
async function setupTables(): Promise<SetupTables> {
  const [t, army] = await Promise.all([loadTables(), fetch(ARMY_TABLES_URL).then((r) => r.json())]);
  return { ...t, armyTables: army };
}

if (params.has('setup')) {
  await runSetup();
} else if (params.has('save')) {
  await runSave(params.get('save') ?? '');
} else await runBundle();
document.body.setAttribute('data-ready', '1');

/** A Godot .w40ksave's text (a save over 50 KB is base64 gzip): StateSerializer's JSON. */
async function saveText(url: string): Promise<string> {
  const text = (await (await fetch(url)).text()).trim();
  if (text.startsWith('{')) return text;
  const bin = atob(text);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip') as never);
  return new Response(stream).text();
}

async function runSave(name: string): Promise<void> {
  document.body.classList.add('live');
  $('replay-controls').hidden = true;
  const url = Object.entries(SAVE_URLS).find(([p]) => p.endsWith(`/${name}.w40ksave`))?.[1];
  if (!url) throw new Error(`no test save ${name}`);
  const r = loadSave(await saveText(url)) as { ok: boolean; error?: string; state?: flows.Dict };
  if (!r.ok || !r.state) throw new Error(`load ${name}: ${r.error}`);
  const entry = r.state;
  const phase = params.has('phase') ? Number(params.get('phase')) : null;
  if (phase !== null) entry.meta.phase = phase;
  const tables = await loadTables();
  const recipe = (e: typeof entry) => ({ entry: e, testModeSeed: Number(params.get('seed') ?? 1), rngCounter: Number(params.get('rng') ?? 0), windowCursor: 0, seats: 'human' as const, prologue: params.get('prologue') === 'none' ? ('none' as const) : phase !== null ? ('start' as const) : ('reenter' as const) });
  // &rng=N — the seed counter to start from (a save cut from a recorded game: its dice as recorded, e.g. g72_tank_shock_seq242 &seed=4072&rng=63)
  // &prologue=none — a save written mid-phase from a room's state (e.g. cf_g01_hi_mek_seq535: a pending Heroic
  // Intervention move) keeps its phase locals: no phase enter / re-enter runs (a restored room does the same)
  // &detachments=P:Name|Name — TEST SETUP (an army-list edit): P's list gains these detachments and their stratagems
  // (flows.addDetachments), for a save whose recorded army lacks the card under test (e.g. 1:Dread Host)
  // &place=UNIT:dx,dy — TEST SETUP (a constructed position): UNIT's models translated by (dx, dy) px before the game
  // starts, for a card whose trigger the recorded boards never reach (e.g. GOADED INTO ACTION: a BEAST SNAGGA unit shot)
  const place = params.get('place');
  if (place) {
    const [uid, d] = place.split(':');
    const [dx, dy] = d.split(',').map(Number);
    for (const m of entry.units?.[uid]?.models ?? []) if (m.position) { m.position.x += dx; m.position.y += dy; }
  }
  // &scouts=UNIT:N — TEST SETUP (a datasheet edit, as Godot's scout_confirm_persists_to_state scenario): UNIT gains
  // "Scouts N\"" before the phase is entered, so the Scout phase (phase=4) lists it
  const scouts = params.get('scouts');
  if (scouts) {
    const [uid, n] = scouts.split(':');
    const meta = entry.units?.[uid]?.meta;
    if (meta) meta.abilities = [...(Array.isArray(meta.abilities) ? meta.abilities : []), { name: `Scouts ${n}"`, type: 'Core', parameter: `${n}"` }];
  }
  // &undeploy=UNIT — TEST SETUP (as Godot's transport_deploy_shows_embarked_units): UNIT back to UNDEPLOYED and its
  // owner the active player, for the deployment list (with phase=1)
  const undeploy = params.get('undeploy');
  if (undeploy && entry.units?.[undeploy]) {
    entry.units[undeploy].status = 0;
    entry.meta.active_player = Number(entry.units[undeploy].owner ?? 1);
  }
  // &enh=UNIT:Name|Name — TEST SETUP (an army-list edit): UNIT carries these enhancements (meta.enhancements)
  const enh = params.get('enh');
  if (enh) {
    const [uid, names] = enh.split(':');
    const u = entry.units?.[uid];
    if (u) u.meta = { ...(u.meta ?? {}), enhancements: names.split('|') };
  }
  // &fixed=ID,ID — the game's rules profile (meta.rules_profile.fixed): these copied Godot defects play fixed
  // (the context takes ctx.settings.godotDefects from it); absent = Godot-faithful
  const fixed = params.get('fixed');
  if (fixed) entry.meta.rules_profile = { fixed: fixed.split(',').filter((x) => x !== '').sort() };
  const det = params.get('detachments');
  if (det) {
    const [p, names] = det.split(':');
    const probe = liveSessionFromRecipe(tables, recipe(structuredClone(entry)));
    flows.addDetachments(probe.ctx, entry, Number(p), names.split('|'));
  }
  const session = liveSessionFromRecipe(tables, recipe(entry));
  const label = `Godot save ${name}${phase !== null ? ` at phase ${phase}` : ''}${det ? ` · test setup: P${det.split(':')[0]} + ${det.split(':')[1]}` : ''}${place ? ` · test setup: ${place.split(':')[0]} moved` : ''}${scouts ? ` · test setup: ${scouts.split(':')[0]} has Scouts ${scouts.split(':')[1]}"` : ''}${enh ? ` · test setup: ${enh.split(':')[0]} + ${enh.split(':')[1]}` : ''}${fixed ? ` · fixed: ${fixed}` : ''}`;
  $('label').textContent = label;
  if (params.has('kit')) {
    // &kit: the save inside @w40k/ui-kit's HUD (phase bar, army strip, unit card, stratagems), as the replay path's &kit
    const host = document.createElement('div');
    host.id = 'kit';
    document.body.appendChild(host);
    (document.querySelector('.wrap') as HTMLElement).hidden = true;
    const kit = mountKit(host, session, () => label);
    (window as unknown as { __board: unknown }).__board = { ui: kit.ui, hud: kit.hud, session, unitMoveActions, F: flows };
    return;
  }
  if (params.has('seat')) {
    // &seat=N: seat N of a real @w40k/net Room over an InProcessLink (the game app's LocalGame wiring), so
    // the room's checks (validateSeatAction, decisions, waiting on a seat) apply to what the board sends
    const seat = Number(params.get('seat')) || 1;
    const room = Room.create({ room: `save-${name}`, ctx: session.ctx, state: structuredClone(session.state) as never, tokens: { '1': 'demo-1', '2': 'demo-2' }, store: new MemoryRoomStore(), rngSeeds: 'none' });
    let net: NetBoardSession | null = null;
    let ui: BoardUI | null = null;
    const links: { [p: number]: InProcessLink } = {};
    for (const p of [1, 2]) {
      links[p] = new InProcessLink(room, { player: p, token: `demo-${p}`, onMessage: (m) => {
        if (p !== seat || net === null) return;
        net.received(m as never);
        ui?.render();
      } });
    }
    net = new NetBoardSession(links[seat].client as never, tables as never, seat);
    for (const p of [1, 2]) if (!links[p].connect()) throw new Error(`seat ${p} refused by the room`);
    $('label').textContent = `${label} · networked seat P${seat} (in-page @w40k/net Room)`;
    ui = new BoardUI({ rotation: DEMO_ROT, board: $('board'), panel: $('panel'), session: net, caption: () => `seat P${seat} (networked) · ${label}`, autoActions: false });
    (window as unknown as { __board: unknown }).__board = { ui, session: net, F: flows };
    (window as unknown as { __room: unknown }).__room = {
      room,
      seat,
      seq: () => room.currentSeq,
      submit: (p: number, a: flows.Dict) => room.submit(p, { ...a, player: p }),
      offered: () => availableActionsFor(room.ctx, room.state).actions,
      decisions: () => room.openDecisions().map((d) => ({ id: d.id, kind: d.kind, player: d.player, responses: d.responses })),
      // the other seat's fight: the dialog model's All to Target plan for the active fighter (what its board would send)
      meleeBatch: (p: number) => {
        const fu = String((room.state.phase_state as flows.Dict | undefined)?.fight?.active_fighter_id ?? '');
        if (fu === '') return null;
        const m = new AttackAssignmentModel(room.ctx, room.state as never, fu, fightEligibleMeleeTargets(room.ctx, room.state as never, fu));
        m.allToTarget();
        return m.confirmAction(p);
      },
    };
    return;
  }
  // &planner: the board over a PlannerSession (one-board S5) fed by a stand-in for the calc planner's hooks over this
  // save's units: free drags of either side, the planner told every move, its undo / redo
  if (params.has('planner')) {
    const hooks = fakePlanner(session.state);
    const planner = new PlannerSession(hooks, session.ctx, session.state);
    // &panMargin=F: the calc's looser camera clamp (BoardUIOptions.panMargin; the calc passes 0.25)
    const pui = new BoardUI({ rotation: DEMO_ROT, board: $('board'), panel: $('panel'), session: planner, caption: () => `${label} · planner (free placement)`, autoActions: false, panMargin: Number(params.get('panMargin') ?? 0) || 0 });
    (window as unknown as { __board: unknown }).__board = { ui: pui, session: planner, hooks, F: flows };
    return;
  }
  // &kit: the save inside @w40k/ui-kit's HUD (the game app's composition: ui-kit's prompts, e.g. the PileInDialog board move)
  if (params.has('kit')) {
    const host = document.createElement('div');
    host.id = 'kit';
    document.body.appendChild(host);
    (document.querySelector('.wrap') as HTMLElement).hidden = true;
    const kit = mountKit(host, session, () => label);
    (window as unknown as { __board: unknown }).__board = { ui: kit.ui, hud: kit.hud, session, F: flows };
    return;
  }
  const ui = new BoardUI({ rotation: DEMO_ROT, board: $('board'), panel: $('panel'), session, caption: () => label, autoActions: params.get('auto') !== '0', aiData: loadAiData });
  // &ai=2: seat 2's actions are the AI's (the game app's vs AI sets this): the board parity #10 highlight
  if (params.has('ai')) ui.aiSeats = String(params.get('ai')).split(',').map(Number);
  (window as unknown as { __board: unknown }).__board = { ui, session, F: flows };
  quickSaveKeys(tables, () => ui);
}

/**
 * Main._perform_quick_save / _perform_quick_load (KeybindingManager quick_save '[', quick_load ']'): the live game
 * saved in the browser under "quicksave" (setup.saveGame: the recipe + the actions, hash-checked) and loaded back by
 * replaying it, so a load re-runs nothing the game already did (Godot scenario command_phase_reload_no_extra_cp_11e:
 * no second Command-phase CP or card draw). A toast (#toast) says what happened.
 */
function quickSaveKeys(tables: Parameters<typeof loadGame>[0], ui: () => BoardUI | null): void {
  const toast = (t: string): void => {
    let el = document.getElementById('toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast';
      el.setAttribute('role', 'status');
      el.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);background:#1a140d;color:#ffe9b0;padding:6px 14px;border-radius:4px;font:16px sans-serif;z-index:50';
      document.body.appendChild(el);
    }
    el.textContent = t;
  };
  document.addEventListener('keydown', async (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || (e.key !== '[' && e.key !== ']')) return;
    if (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    const u = ui();
    if (!u) return;
    const b = (window as unknown as { __board: { session: LiveSession } }).__board;
    if (e.key === '[') {
      const s = saveGame(b.session, `Quick save @ ${b.session.history.length}`);
      await idbSave('quicksave', s);
      toast(`Quick saved (${s.history.length} actions)`);
      document.body.dataset.quicksave = String(s.hash);
      return;
    }
    const save = await idbLoad('quicksave');
    if (!save) {
      toast('No quick save to load');
      return;
    }
    try {
      const s = loadGame(tables, save);
      u.setSession(s);
      b.session = s;
      toast(`Quick loaded (${save.history.length} actions)`);
      document.body.dataset.quickload = String(Number(document.body.dataset.quickload ?? 0) + 1);
    } catch (err) {
      toast(`Quick load failed: ${String(err)}`);
    }
  });
}

async function runSetup(): Promise<void> {
  document.body.classList.add('live');
  $('replay-controls').hidden = true;
  const tables = await setupTables();
  const opts = setupOptions(tables);
  const armies = Object.keys(ARMY_URLS).map((p) => ({ name: p.split('/').pop()!.replace(/\.json$/, ''), url: ARMY_URLS[p] })).sort((a, b) => a.name.localeCompare(b.name));
  const sel = (id: string, items: Array<{ id: string; name: string }>, v: string) => `<select id="${id}">${items.map((x) => `<option value="${x.id}"${x.id === v ? ' selected' : ''}>${x.name}</option>`).join('')}</select>`;
  const armyItems = armies.map((a) => ({ id: a.name, name: a.name }));
  $('label').textContent = 'New game (live engine, both seats human)';
  $('setup').innerHTML = `<div id="setup-form">
    <label>P1 army ${sel('p1-army', armyItems, 'adeptus_custodes')}</label>
    <label>P2 army ${sel('p2-army', armyItems, 'orks')}</label>
    <label>P1 disposition ${sel('p1-disp', opts.dispositions, 'take_and_hold')}</label>
    <label>P2 disposition ${sel('p2-disp', opts.dispositions, 'disruption')}</label>
    <label>Terrain layout <select id="layout"></select></label>
    <label>Deployment ${sel('deployment', opts.deployments, 'hammer_anvil')}</label>
    <label>Seed <input id="seed" type="number" value="4242"></label>
    <button id="start">Start game</button> <span id="setup-problems" class="na"></span></div>`;
  const fillLayouts = (): void => {
    const ls = opts.layoutsFor(($('p1-disp') as HTMLSelectElement).value, ($('p2-disp') as HTMLSelectElement).value);
    $('layout').innerHTML = ls.map((l) => `<option value="${l.id}" data-deployments="${l.deployments.join(',')}">${l.name}</option>`).join('');
    syncDeployment();
  };
  const syncDeployment = (): void => {
    const o = ($('layout') as HTMLSelectElement).selectedOptions[0];
    const rec = (o?.dataset.deployments ?? '').split(',').filter(Boolean);
    if (rec.length) ($('deployment') as HTMLSelectElement).value = rec[0];
  };
  $('p1-disp').addEventListener('change', fillLayouts);
  $('p2-disp').addEventListener('change', fillLayouts);
  $('layout').addEventListener('change', syncDeployment);
  fillLayouts();

  let ui: BoardUI | null = null;
  const v = (id: string) => ($(id) as HTMLSelectElement | HTMLInputElement).value;
  const show = (session: LiveSession, label: string): void => {
    $('setup').hidden = true;
    $('label').textContent = label;
    if (ui) ui.setSession(session);
    else ui = new BoardUI({ rotation: DEMO_ROT, board: $('board'), panel: $('panel'), session, caption: () => label, aiData: loadAiData });
    (window as unknown as { __board: unknown }).__board = { ui, session, F: flows };
    renderSaves(session);
  };
  quickSaveKeys(tables, () => ui);
  $('start').addEventListener('click', async () => {
    const text = async (name: string) => fetch(armies.find((a) => a.name === name)!.url).then((r) => r.text());
    const [t1, t2] = await Promise.all([text(v('p1-army')), text(v('p2-army'))]);
    const { session, problems } = newGameSession(tables, {
      armies: { 1: { name: v('p1-army'), text: t1 }, 2: { name: v('p2-army'), text: t2 } },
      dispositions: { 1: v('p1-disp'), 2: v('p2-disp') },
      terrain: v('layout'),
      deployment: v('deployment'),
      seed: Number(v('seed')),
    });
    $('setup-problems').textContent = problems.join('; ');
    show(session, `New game: ${v('p1-army')} vs ${v('p2-army')} · ${v('layout')} · ${v('deployment')} · seed ${v('seed')}`);
    document.body.setAttribute('data-game', '1');
  });

  // save / load
  const renderSaves = async (session: LiveSession | null): Promise<void> => {
    const list = await idbList().catch(() => []);
    $('saves').innerHTML = `<b>Save / load</b> ${session ? '<button id="save-file">Download save</button> <button id="save-idb">Save in browser</button>' : ''}
      <label>Load file <input id="load-file" type="file" accept=".json,application/json"></label>
      <select id="idb-list">${list.map((x) => `<option value="${x.key}">${x.label} — ${x.actions} actions, ${x.savedAt.slice(0, 19)}</option>`).join('')}</select> <button id="load-idb"${list.length ? '' : ' disabled'}>Load from browser</button> <span id="save-status"></span>`;
    const status = (t: string) => ($('save-status').textContent = t);
    const current = (): LiveSession => (window as unknown as { __board: { session: LiveSession } }).__board.session;
    $('save-file')?.addEventListener('click', () => {
      const s = saveGame(current(), $('label').textContent ?? '');
      downloadSave(s, `w40k-${s.recipe.entry.meta?.game_id ?? 'game'}-${s.history.length}.json`);
      status(`downloaded (${s.history.length} actions, hash ${s.hash})`);
    });
    $('save-idb')?.addEventListener('click', async () => {
      const s = saveGame(current(), `${$('label').textContent ?? ''} @ ${current().history.length}`);
      await idbSave(`save-${Date.now()}`, s);
      await renderSaves(current());
      status(`saved in the browser (${s.history.length} actions, hash ${s.hash})`);
    });
    const load = (save: SaveFile, from: string): void => {
      try {
        const s = loadGame(tables, save);
        show(s, `Loaded ${from}: ${save.label}`);
        document.body.setAttribute('data-game', '1');
        status(`loaded ${save.history.length} actions — hash ${s.hash} (matches the save)`);
      } catch (e) {
        status(`load failed: ${String(e)}`);
      }
    };
    $('load-file').addEventListener('change', async (e) => {
      const f = (e.target as HTMLInputElement).files?.[0];
      if (f) load(await readSaveFile(f), 'file');
    });
    $('load-idb').addEventListener('click', async () => {
      const s = await idbLoad(($('idb-list') as HTMLSelectElement).value);
      if (s) load(s, 'browser');
    });
  };
  await renderSaves(null);
}

async function runBundle(): Promise<void> {
const bundle = await loadBundle();
const N = actionCount(bundle);

if (params.has('live')) {
  const p = params.get('live') ?? '';
  const k = Math.max(1, Math.min(N, resolveAnchor(bundle, p === '' ? 'movement' : p)));
  document.body.classList.add('live');
  $('replay-controls').hidden = true;
  $('label').textContent = `Live engine from before ${actionLabel(bundle, k)}${params.has('upto') ? ` (recorded play to #${params.get('upto')})` : ''}${params.has('attach') ? ` · scenario: ${params.get('attach')} attached` : ''}`;
  // the recording's action #n (1-based) without the exporter's annotations: the e2e plays the other seat's recorded actions with it
  const recorded = (n: number): { [k: string]: unknown } => {
    const e = (bundle as { actions: Array<{ [k: string]: unknown }> }).actions[n - 1];
    const a = { ...((e.action as { [k: string]: unknown }) ?? e) };
    for (const key of Object.keys(a)) if (key.startsWith('_')) delete a[key];
    return a;
  };
  const anchor = (name: string): number => resolveAnchor(bundle, name);
  // Godot's state hash after the recording's action #n (the e2e compares the live session against it)
  const recordedHash = (n: number): number | null => {
    const v = (bundle as { actions: Array<{ [k: string]: unknown }> }).actions[n - 1]?.state_hash_after;
    return v === undefined ? null : Number(v);
  };
  const attach = (params.get('attach') ?? '').split(':');
  const session = liveSessionFromBundle(bundle as never, await loadTables(), k, {
    seats: params.get('seats') === 'recorded' ? 'recorded' : 'human',
    replayTo: params.has('upto') ? resolveAnchor(bundle, params.get('upto')!) : undefined,
    editEntry: attach.length === 2 ? (st) => attachForScenario(st, attach[0], attach[1]) : undefined,
    // &warm=1: enter mid-phase with the running phase's members rebuilt (Y3's warm entry): g28 &live=440 (FIGHT PILE_IN)
    warm: params.has('warm'),
  });
  if (params.has('kit')) {
    const host = document.createElement('div');
    host.id = 'kit';
    document.body.appendChild(host);
    (document.querySelector('.wrap') as HTMLElement).hidden = true;
    const kit = mountKit(host, session, () => `live from #${k}`);
    (window as unknown as { __board: unknown }).__board = { ui: kit.ui, hud: kit.hud, session, unitMoveActions, k, F: flows };
  } else if (params.has('seat')) {
    // &seat=N: the board as one seat of a networked game. The live session above plays the room
    // (in-page, answering asynchronously like a server); the board drives a NetBoardSession for
    // seat N over a client that gets the room's state and result messages (no result payloads).
    // window.__room.play(action) is the other seat acting.
    const seat = Number(params.get('seat')) || 1;
    const room = session;
    const client = { state: structuredClone(room.state) as { [k: string]: unknown } | null, decisions: new Map<string, unknown>(), submit: (a: { [k: string]: unknown }) => void a, decide: (_id: string, a: { [k: string]: unknown }) => void a, gameOver: null as { winner: number; reason: string } | null };
    const net = new NetBoardSession(client as never, await loadTables(), seat);
    let seq = 0;
    let ui: BoardUI | null = null;
    const apply = (action: { [k: string]: unknown }): boolean => {
      const r = room.dispatch(action);
      if (!r.success) {
        net.received({ t: 'rejected', actionType: String(action.type), reason: String(r.error ?? 'refused') } as never);
        ui?.render();
        return false;
      }
      client.state = structuredClone(room.state);
      // the room's open decisions, as @w40k/net opens them: decision_required + the reactive stratagem signal, for the seat that answers
      for (const d of flows.decisionsFrom(r.events as never)) client.decisions.set(`d${seq + 1}:${d.kind}`, { id: `d${seq + 1}:${d.kind}`, kind: d.kind, player: d.player, actingPlayer: d.player, data: d.data, responses: [] });
      net.received({ t: 'result', seq: ++seq, action, by: Number((room.state.units as { [k: string]: { owner?: number } })?.[String(action.unit_id ?? action.actor_unit_id ?? '')]?.owner ?? seat), events: r.events ?? [] } as never);
      ui?.render();
      return true;
    };
    client.submit = (a) => void setTimeout(() => apply(a), 0);
    client.decide = (id: string, a: { [k: string]: unknown }) => void setTimeout(() => { if (apply(a)) client.decisions.delete(id); }, 0);
    ui = new BoardUI({ rotation: DEMO_ROT, board: $('board'), panel: $('panel'), session: net, caption: () => `seat P${seat} (networked) from #${k}` });
    $('label').textContent += ` · networked seat P${seat}`;
    (window as unknown as { __board: unknown }).__board = { ui, session: net, unitMoveActions, k, F: flows, recorded, anchor };
    // __room.endGame(winner, reason): the room ends the game outside the engine (@w40k/net Room.endGame: a `game_over` message)
    const endGame = (winner: number, reason: string): void => {
      client.gameOver = { winner, reason };
      net.received({ t: 'game_over', winner, reason } as never);
      ui?.render();
    };
    (window as unknown as { __room: unknown }).__room = { room, play: apply, seq: () => seq, offered: () => availableActionsFor(room.ctx, room.state).actions, endGame };
  } else {
    // &auto=0: no ShootingController auto-actions (replaying an AI-seated recording's dice: its controller made none)
    const ui = new BoardUI({ rotation: DEMO_ROT, board: $('board'), panel: $('panel'), session, caption: () => `live from #${k}`, autoActions: params.get('auto') !== '0' });
    (window as unknown as { __board: unknown }).__board = { ui, session, unitMoveActions, k, F: flows, recorded, anchor, recordedHash, actions: () => (bundle as { actions: Array<{ [k: string]: unknown }> }).actions.map((e) => ({ phase: Number(e.phase), completing: e.phase_completing === true })) };
  }
} else {
  const slider = $<HTMLInputElement>('action');
  slider.max = String(N);
  const q = params.has('action') ? resolveAnchor(bundle, params.get('action')!) : 0;
  let current = Number.isFinite(q) && q >= 0 ? Math.min(q, N) : 0;
  const show = (n: number): void => {
    current = Math.max(0, Math.min(N, n));
    slider.value = String(current);
    const state = stateAtAction(bundle, current);
    const label = actionLabel(bundle, current);
    $('board').innerHTML = renderBoardSvg(state, { caption: label.split(' — ')[0] });
    $('board').setAttribute('data-action', String(current));
    $('n').textContent = `${current} / ${N}`;
    $('label').innerHTML = `${label.replace(/[<&]/g, '')} <a id="go-live" href="?live=${Math.min(N, current + 1)}">play on from here (live engine)</a>`;
    const off = boardView(state).offBoard;
    $('panel').innerHTML = `<b>Off the board</b><ul id="offboard">${off.length ? off.map((o) => `<li class="p${o.owner}">${o.name.replace(/[<&]/g, '')} — ${o.why}</li>`).join('') : '<li>none</li>'}</ul>`;
    const url = new URL(location.href);
    url.searchParams.set('action', String(current));
    history.replaceState(null, '', url);
  };
  slider.addEventListener('input', () => show(Number(slider.value)));
  $('prev').addEventListener('click', () => show(current - 1));
  $('next').addEventListener('click', () => show(current + 1));
  show(current);
}
}
