// Demo. Two modes:
//   ?action=N          replay viewer: cf_g01 rebuilt from its recorded diffs at action N (slider)
//   ?live=K|movement   live engine (createEngineContext, browser-safe): continue cf_g01 just
//                      before action K (or its first MOVEMENT action), human seats (stratagem
//                      windows prompt); click a unit for its available actions, drag to move /
//                      charge / pile in / consolidate (validated live), Undo.
//     &upto=N          ... then play the recorded actions K..N-1 through the engine (undoable)
//     &attach=C:B      scenario: attach character C to bodyguard B first (cf_g01 has none)
//     &seats=recorded  AI seats answer windows with the recorded decisions instead
import { engineDataFromJson } from '@w40k/engine/engine-context';
import { parseGodotJson } from '@w40k/engine/state';
import { actionCount, actionLabel, boardView, firstActionInPhase, flows, liveSessionFromBundle, renderBoardSvg, stateAtAction, unitMoveActions } from '../src/index.ts';
import type { BundleLike } from '../src/index.ts';
import { BoardUI } from '../src/interact.ts';
import { attachForScenario } from '../src/scenario.ts';

const BUNDLE_URL = new URL('../../engine/test/fixtures/replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', import.meta.url);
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

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const bundle = await loadBundle();
const N = actionCount(bundle);

if (params.has('live')) {
  const p = params.get('live') ?? '';
  const k = p === 'movement' || p === '' ? firstActionInPhase(bundle, 7) : Math.max(1, Math.min(N, Number(p)));
  document.body.classList.add('live');
  $('replay-controls').hidden = true;
  $('label').textContent = `Live engine from before ${actionLabel(bundle, k)}${params.has('upto') ? ` (recorded play to #${params.get('upto')})` : ''}${params.has('attach') ? ` · scenario: ${params.get('attach')} attached` : ''}`;
  const attach = (params.get('attach') ?? '').split(':');
  const session = liveSessionFromBundle(bundle as never, await loadTables(), k, {
    seats: params.get('seats') === 'recorded' ? 'recorded' : 'human',
    replayTo: params.has('upto') ? Number(params.get('upto')) : undefined,
    editEntry: attach.length === 2 ? (st) => attachForScenario(st, attach[0], attach[1]) : undefined,
  });
  const ui = new BoardUI({ board: $('board'), panel: $('panel'), session, caption: () => `live from #${k}` });
  (window as unknown as { __board: unknown }).__board = { ui, session, unitMoveActions, k, F: flows };
} else {
  const slider = $<HTMLInputElement>('action');
  slider.max = String(N);
  const q = Number(params.get('action'));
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
document.body.setAttribute('data-ready', '1');
