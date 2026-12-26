// USE_STRATAGEM in the Fight phase: the action's context reaches StratagemManager.use_stratagem for a human seat
// (Godot: the Stratagem panel's Main._on_stratagem_panel_use_requested and its prompts call use_stratagem(player, id,
// target, context) themselves, e.g. _prompt_fight_proppa / _prompt_push_it_stratagem) and is dropped for an AI seat
// (Godot: FightPhase._process_use_stratagem, FightPhase.gd:6329, never passes it; GODOT DEFECT Y6-12).
// The use is HONOURED INTERRED (Might of the Moritoi), the Stratagem-panel case of G-FIGHT-CUS; a spy on the codex
// calls sees whether a marker context object reaches the stratagem's use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { applyStateChanges, dispatch, enterPipeline, exitPipeline, runDeferredCompletions, startPhase, trackState, transitionToPhase, Tx } from '../src/core/index.ts';
import type { Action, State } from '../src/core/index.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { godotDefectsWithout } from '../src/engine/defects.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { Phase } from '../src/state/schema.ts';
import { loadAllFactionStratagemsDiffs } from '../src/stratagems/index.ts';
import { findFactionStratagemByName } from '../src/stratagems/registry.ts';
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '../src/engine/windows/state.ts';

type Obj = { [k: string]: any };
const SAVE = new URL('../../../../40k/tests/saves/cus11e_c5_active.w40ksave', import.meta.url);

function useHonouredInterred(aiSeat1: boolean, context?: Obj, fixedY612 = false): { ok: boolean; error: unknown; contextSeen: boolean } {
  let aiNow = false; // the seat is AI for the USE only (the entry windows are declined first, as a human would)
  const r = loadSave(readFileSync(fileURLToPath(SAVE)), { codec: nodeGzipCodec });
  assert.ok(r.ok);
  const state = r.state as State;
  const ctx = engineContextFor({ initialState: state }, {
    seats: { isAi: (p: number) => aiNow && p === 1, networked: false },
    seeds: new SeedSource({ testModeSeed: 4242, counter: 0 }),
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  });
  if (fixedY612) (ctx.settings as Obj).godotDefects = godotDefectsWithout('Y6-12');
  const s = state as Obj;
  s.players['1'].cp = 6;
  s.players['2'].cp = 6;
  s.meta.phase = Phase.COMMAND;
  startPhase(ctx, state);
  s.factions['1'].detachment = 'Might of the Moritoi';
  applyStateChanges(state, loadAllFactionStratagemsDiffs(ctx, state));
  enterPipeline(state);
  try {
    trackState(state);
    const tx = new Tx(state);
    transitionToPhase(ctx, state, tx, Phase.FIGHT);
    runDeferredCompletions(ctx, state, tx);
  } finally {
    exitPipeline(state);
  }
  for (let i = 0; i < 8 && hasPendingStratagemWindow(state); i++) {
    const w = getPendingStratagemWindow(state) as Obj;
    const d = dispatch(ctx, state, { type: 'DECLINE_WINDOW_STRATAGEM', player: Number(w.player), window_id: String(w.window_id) } as Action);
    assert.ok(d.success, JSON.stringify(d.error));
  }
  const sid = findFactionStratagemByName(ctx, state, 1, 'HONOURED INTERRED');
  assert.ok(sid !== '', 'HONOURED INTERRED loaded for Might of the Moritoi');
  // Spy: every codex call; did the marker context object reach one of them?
  let contextSeen = false;
  const codex = ctx.codex as unknown as Obj;
  for (const m of ['first', 'each', 'any', 'sum', 'fold']) {
    const orig = codex[m]?.bind(codex);
    if (typeof orig !== 'function') continue;
    codex[m] = (...args: unknown[]) => {
      if (context !== undefined && args.some((a) => a === context || (a !== null && typeof a === 'object' && (a as Obj).y6_probe === context.y6_probe))) contextSeen = true;
      return orig(...args);
    };
  }
  const a: Obj = { type: 'USE_STRATAGEM', player: 1, stratagem_id: sid, target_unit_id: 'U_CONTEMPTOR_A' };
  if (context !== undefined) a.context = context;
  aiNow = aiSeat1;
  const res = dispatch(ctx, state, a as Action);
  return { ok: res.success, error: res.error ?? res.errors, contextSeen };
}

test('Stratagem panel (human seat): USE_STRATAGEM forwards its context to use_stratagem', () => {
  const r = useHonouredInterred(false, { y6_probe: 'human' });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(r.contextSeen, true);
});

test('GODOT DEFECT Y6-12: an AI seat USE_STRATAGEM context is dropped (FightPhase._process_use_stratagem)', () => {
  const r = useHonouredInterred(true, { y6_probe: 'ai' });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(r.contextSeen, false);
});

test('no context: the use is unchanged', () => {
  const r = useHonouredInterred(false);
  assert.equal(r.ok, true, JSON.stringify(r.error));
});

test('Y6-12 fixed: an AI seat USE_STRATAGEM context reaches use_stratagem too', () => {
  const r = useHonouredInterred(true, { y6_probe: 'ai-fixed' }, true);
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(r.contextSeen, true);
});
