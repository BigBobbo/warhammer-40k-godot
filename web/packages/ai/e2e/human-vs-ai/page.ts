// Human (P1) vs AI (P2) in the browser (AI4 e2e): a LocalGame on the main
// thread, the AI seat in a module Web Worker (AiSeatHost <-> AiSeatWorker), a
// minimal board view, the human's offered actions as buttons once the AI has
// nothing more to say (game.floor.awaitingHuman), the AI's think-time indicator
// with Pause / Resume. "Auto (helper)" plays the human's current decision with
// a helper AI driver (deployment positions, move paths: what a board UI would
// collect) — the e2e records which human decisions were clicks and which helped.
//   window.__start({ state, rng, inActionSeed, aiSeed, helperSeed, paceMs })
import type { State } from '@w40k/engine/core';
import { PHASE_NAMES } from '@w40k/engine/state';
import { AiDriver } from '../../src/driver/loop.ts';
import { availableActions } from '../../src/driver/available.ts';
import { AiSeatHost, LocalGame, humanPrompts, seededAiMemory } from '../../src/seat/index.ts';
import type { RngShare, SeatInfo } from '../../src/seat/index.ts';
import { browserSeatEnv } from './env.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const HUMAN = 1;
const AI = 2;
const PX = 40; // px per inch (Godot board units)

const env = await browserSeatEnv();
const logLines: string[] = [];
const log = (s: string, cls = ''): void => {
  logLines.push(cls === '' ? s : `<span class="${cls}">${s}</span>`);
  if (logLines.length > 80) logLines.shift();
  $('log').innerHTML = logLines.slice().reverse().join('\n');
};

let game: LocalGame | null = null;
let host: AiSeatHost | null = null;
let helper: AiDriver | null = null;
let aiInfo: SeatInfo | null = null;
let boardSeq = -1;
let buttonsKey = '';
const stats = { clicks: 0, helped: 0, refused: 0, clickedTypes: [] as string[], errors: [] as string[] };

function phaseName(s: State): string {
  return PHASE_NAMES[Number(s.meta?.phase)] ?? String(s.meta?.phase);
}

function boardSvg(s: State): string {
  const parts: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${44 * PX} ${60 * PX}">`];
  for (const z of (s.board?.deployment_zones ?? []) as Dict[]) {
    const pts = ((z.poly ?? []) as Dict[]).map((p) => `${Number(p.x) * PX},${Number(p.y) * PX}`).join(' ');
    parts.push(`<polygon points="${pts}" fill="${Number(z.player) === HUMAN ? '#2f4c7a' : '#7a3a35'}" fill-opacity=".35"/>`);
  }
  for (const o of (s.board?.objectives ?? []) as Dict[]) {
    const p = o.position as Dict | undefined;
    if (p) parts.push(`<circle cx="${p.x}" cy="${p.y}" r="${(Number(o.radius_mm ?? 40) / 25.4) * PX}" fill="none" stroke="#e0b341" stroke-width="6"/>`);
  }
  for (const u of Object.values((s.units ?? {}) as Dict)) {
    const fill = Number(u.owner) === HUMAN ? '#8db6ff' : '#ff9a92';
    for (const m of (u.models ?? []) as Dict[]) {
      if (m.alive === false || m.position === null || m.position === undefined) continue;
      parts.push(`<circle cx="${m.position.x}" cy="${m.position.y}" r="${(Number(m.base_mm ?? 32) / 25.4) * PX * 0.5}" fill="${fill}" stroke="#111" stroke-width="3"/>`);
    }
  }
  parts.push('</svg>');
  return parts.join('');
}

function humanDecision(): boolean {
  // the AI has nothing to do AND the decision the game waits on is the human's
  return game !== null && game.floor.awaitingHuman && game.waitingOn() === HUMAN;
}

function submitHuman(a: Dict): boolean {
  const r = game!.submit(a, 'human');
  if (!r.success) {
    stats.refused += 1;
    log(`refused ${String(a.type)}: ${String(r.error ?? '')}`);
  }
  return r.success;
}

function clickAction(a: Dict): void {
  if (!humanDecision()) return;
  if (submitHuman(a)) {
    stats.clicks += 1;
    stats.clickedTypes.push(String(a.type));
  }
}

/** The helper plays the human's current decision (what a board UI would collect). */
function auto(): void {
  if (!humanDecision() || helper === null) return;
  const g = game!;
  const before = g.seq;
  try {
    // a prompt only the human gets (their saves, a when-drawn card they answer): the dialog's first choice
    const card = humanPrompts(g.ctx, g.state, HUMAN);
    if (card.length > 0) {
      if (g.submit(card[0].action, 'human').success) stats.helped += 1;
      return;
    }
    helper.step();
    if (g.seq === before && helper.deferred.length === 0) {
      // human-only prompts an AI seat never gets: the save dialog's Done (default allocation), else the first accepted offer
      const offered = availableActions(g.ctx, g.state);
      const saves = offered.some((x) => x.type === 'APPLY_SAVES' || x.type === 'APPLY_MELEE_SAVES');
      for (const x of saves ? [{ type: 'ALLOCATE_SAVES', payload: {} }, ...offered] : offered) if (g.submit(x, 'human').success) break;
    }
  } catch (e) {
    stats.errors.push(e instanceof Error ? e.message : String(e));
    log(`helper: ${String(e)}`);
  }
  if (g.seq > before) stats.helped += 1;
}

function renderButtons(): void {
  const g = game!;
  const mine = humanDecision();
  $('actions').dataset.turn = mine ? 'human' : 'ai';
  $('turn').textContent = g.state.meta?.game_ended === true ? 'Game over' : mine ? 'Your decision' : 'AI is playing…';
  ($('auto') as HTMLButtonElement).disabled = !mine;
  const key = `${g.seq}:${mine}`;
  if (key === buttonsKey) return;
  buttonsKey = key;
  const box = $('buttons');
  box.innerHTML = '';
  if (!mine) return;
  let offered: Dict[] = [];
  try {
    const card = humanPrompts(g.ctx, g.state, HUMAN);
    offered = card.length > 0 ? card.map((c) => ({ ...c.action, description: c.label })) : availableActions(g.ctx, g.state);
  } catch (e) {
    log(`no actions: ${String(e)}`);
  }
  for (const a of offered.slice(0, 24)) {
    const b = document.createElement('button');
    b.textContent = String(a.description ?? a.type);
    b.dataset.type = String(a.type);
    if (String(a.type).startsWith('END_')) b.className = 'end';
    b.onclick = () => clickAction(a);
    box.appendChild(b);
  }
}

function render(): void {
  if (game !== null) {
    const g = game;
    const s = g.state;
    const vp = (n: number): string => String(s.players?.[String(n)]?.vp ?? 0);
    $('phase').textContent =
      s.meta?.game_ended === true
        ? `Game over — ${Number(s.meta?.winner ?? 0) === 0 ? 'draw' : Number(s.meta?.winner) === HUMAN ? 'you win' : 'the AI wins'} · P1 ${vp(1)} VP · P2 ${vp(2)} VP (round ${String(s.meta?.battle_round ?? 0)})`
        : `Round ${String(s.meta?.battle_round ?? 0)} · ${phaseName(s)} · active P${String(s.meta?.active_player ?? '?')} · VP ${vp(1)}–${vp(2)}`;
    if (g.seq !== boardSeq) {
      boardSeq = g.seq;
      $('board').innerHTML = boardSvg(s);
    }
    const i = aiInfo;
    const ai = $('ai');
    ai.dataset.status = i?.status ?? 'starting';
    let text = 'AI starting…';
    if (i !== null) {
      if (i.status === 'thinking') text = `AI (P2) thinking… ${((performance.now() - (i.thinkingSince ?? performance.now())) / 1000).toFixed(1)}s`;
      else if (i.status === 'paused') text = 'AI paused';
      else if (i.status === 'error') text = `AI stopped: ${String(i.error).slice(0, 160)}`;
      else if (i.status === 'game_over') text = 'Game over';
      else text = `AI waiting — last thought ${(i.lastThinkMs / 1000).toFixed(1)}s, ${i.lastActions} action(s)`;
    }
    $('ai-text').textContent = text;
    ($('pause') as HTMLButtonElement).disabled = i === null || i.status === 'paused' || i.status === 'game_over';
    ($('resume') as HTMLButtonElement).disabled = i === null || (i.status !== 'paused' && i.status !== 'error');
    renderButtons();
    const b = document.body.dataset;
    b.seq = String(g.seq);
    b.phase = phaseName(s);
    b.round = String(s.meta?.battle_round ?? 0);
    b.active = String(s.meta?.active_player ?? 0);
    b.human = String(humanDecision());
    b.ai = i?.status ?? 'starting';
    b.ended = String(s.meta?.game_ended === true);
  }
  requestAnimationFrame(render);
}

$('pause').onclick = () => host?.cancel();
$('resume').onclick = () => host?.resume();
$('auto').onclick = () => auto();

interface StartOptions {
  state: Dict;
  rng: RngShare;
  inActionSeed: number;
  aiSeed: number;
  helperSeed: number;
  paceMs?: number;
}

const w = window as unknown as Dict;
w.__start = (o: StartOptions): void => {
  const g = new LocalGame(env, { state: o.state as State, rng: o.rng, aiSeats: (p) => p === AI, inActionSeed: o.inActionSeed });
  game = g;
  const worker = new Worker(new URL('./seat-worker.ts', import.meta.url), { type: 'module' });
  worker.onerror = (e) => stats.errors.push(`worker: ${e.message}`);
  host = new AiSeatHost({ game: g, port: worker, seat: AI, aiSeed: o.aiSeed, options: { paceMs: o.paceMs ?? 0 }, now: () => performance.now(), onStatus: (s) => (aiInfo = s), log: (l) => log(l) });
  worker.onmessage = (ev) => host!.receive(ev.data);
  helper = new AiDriver({
    engine: g.ctx,
    state: g.state,
    mem: seededAiMemory(env.aiData, o.helperSeed),
    data: env.aiData,
    abilityEffects: env.abilityEffects,
    loadout: env.loadout,
    isAi: (p) => p === HUMAN,
    aiSeats: () => true,
    installDecider: false,
    snapshotMode: 'clone',
    dispatch: (a) => g.submit(a, 'human'),
  });
  g.on((ev) => {
    if (ev.t === 'applied') {
      if (ev.origin !== 'human') helper!.observe(ev.result);
      log(`#${ev.seq} ${ev.origin === 'human' ? 'P1' : ev.origin === 'start' ? '—' : 'P2'} ${String(ev.action.type)}`, ev.origin === 'human' ? 'p1' : 'p2');
    } else log(`#${ev.seq} resync: ${ev.reason}`);
  });
  g.start();
};
w.__info = (): Dict => ({
  seq: game?.seq ?? 0,
  phase: game === null ? '' : phaseName(game.state),
  round: Number(game?.state.meta?.battle_round ?? 0),
  active: Number(game?.state.meta?.active_player ?? 0),
  ended: game?.state.meta?.game_ended === true,
  winner: Number(game?.state.meta?.winner ?? 0),
  vp: [Number(game?.state.players?.['1']?.vp ?? 0), Number(game?.state.players?.['2']?.vp ?? 0)],
  human: humanDecision(),
  waitingOn: game?.waitingOn() ?? 0,
  ai: aiInfo,
  resyncs: host?.resyncReasons ?? [],
  stats,
});
w.__auto = auto;

document.body.dataset.ready = '1';
requestAnimationFrame(render);
