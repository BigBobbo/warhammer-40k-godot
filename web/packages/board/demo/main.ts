// Demo: load cf_g01, rebuild the state at the chosen action, render it.
import { parseGodotJson } from '@w40k/engine/state';
import { actionCount, actionLabel, boardView, renderBoardSvg, stateAtAction } from '../src/index.ts';
import type { BundleLike } from '../src/index.ts';

const BUNDLE_URL = new URL('../../engine/test/fixtures/replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', import.meta.url);

declare const DecompressionStream: { new (format: string): unknown };

async function loadBundle(): Promise<BundleLike> {
  const res = await fetch(BUNDLE_URL);
  if (!res.ok || !res.body) throw new Error(`fetch ${BUNDLE_URL}: ${res.status}`);
  // A dev server may already have decoded the gzip (Content-Encoding); sniff the magic bytes.
  const buf = new Uint8Array(await res.arrayBuffer());
  let text: string;
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip') as never);
    text = await new Response(stream).text();
  } else text = new TextDecoder().decode(buf);
  return parseGodotJson(text) as BundleLike;
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const bundle = await loadBundle();
const N = actionCount(bundle);
const slider = $<HTMLInputElement>('action');
slider.max = String(N);
const q = Number(new URLSearchParams(location.search).get('action'));
let current = Number.isFinite(q) && q >= 0 ? Math.min(q, N) : 0;

function show(n: number): void {
  current = Math.max(0, Math.min(N, n));
  slider.value = String(current);
  const state = stateAtAction(bundle, current);
  const label = actionLabel(bundle, current);
  $('board').innerHTML = renderBoardSvg(state, { caption: label.split(' — ')[0] });
  $('board').setAttribute('data-action', String(current));
  $('n').textContent = `${current} / ${N}`;
  $('label').textContent = label;
  const off = boardView(state).offBoard;
  $('offboard').innerHTML = off.length ? off.map((o) => `<li class="p${o.owner}">${o.name.replace(/[<&]/g, '')} — ${o.why}</li>`).join('') : '<li>none</li>';
  const url = new URL(location.href);
  url.searchParams.set('action', String(current));
  history.replaceState(null, '', url);
}

slider.addEventListener('input', () => show(Number(slider.value)));
$('prev').addEventListener('click', () => show(current - 1));
$('next').addEventListener('click', () => show(current + 1));
show(current);
document.body.setAttribute('data-ready', '1');
