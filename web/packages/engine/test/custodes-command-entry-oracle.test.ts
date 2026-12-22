// Oracle: the Custodes part of every recorded Command phase entry.
//
// For each recorded game with Adeptus Custodes, each Command phase entry step
// (Godot's writes from the previous hash point to phase_changed): from Godot's
// own state before the step, run what Godot runs at CommandPhase._on_phase_enter
// for the Custodes army rules — FactionAbilityManager.on_command_phase_start
// (2.8 generic part) and the codex on_command_phase_start hooks
// (CustodesKatah readied step + Conservai expiry, CustodesDetachments) —
// and compare every ka'tah / Custodes flag and the faction_ability_manager
// section with Godot's state after the step. The Command phase handler itself
// (2.11) is another session's: CP, secondaries and battle-shock are not checked.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { applyStateChanges, applyStrictOps, cloneValue } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { fromBundle } from '../src/replay/source.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { onCommandPhaseStart as famOnCommandPhaseStart } from '../src/abilities/faction.ts';
import { sanitizeForJson } from '../src/state/serializer.ts';

type Dict = { [key: string]: any };

const DIR = new URL('./fixtures/replay/', import.meta.url);
const files = [...readdirSync(DIR).filter((f) => /^g\d+_(cvc|cvo|ovc)_.*\.json\.gz$/.test(f)).map((f) => new URL(f, DIR)), new URL('./fixtures/replay-bundle-asym-1001.json.gz', import.meta.url)];

// The Ork War Cry expiry (faction_ability_manager.waaagh_active, OrkArmyRules11e) is session Z1's.
const FAM_KEYS = ['player_abilities', 'player_detachment'];
const watched = (p: string): boolean => /^units\.[^.]+\.flags\.cus11e_/.test(p) || FAM_KEYS.some((k) => p.startsWith(`faction_ability_manager.${k}`));

function valueAt(state: Dict, path: string): unknown {
  let cur: unknown = state;
  for (const seg of path.split('.')) {
    if (cur !== null && typeof cur === 'object' && !Array.isArray(cur)) cur = Object.prototype.hasOwnProperty.call(cur, seg) ? (cur as Dict)[seg] : undefined;
    else if (Array.isArray(cur)) cur = cur[Number(seg)];
    else return undefined;
  }
  return cur;
}

const json = (v: unknown): string => JSON.stringify(sanitizeForJson(v));

for (const url of files) {
  const name = url.pathname.split('/').pop()!;
  test(`Custodes Command-entry writes match Godot: ${name}`, () => {
    const src = fromBundle(JSON.parse(gunzipSync(readFileSync(url)).toString()), name);
    const state = cloneValue(src.initialState) as Dict;
    let checked = 0;
    for (const step of src.steps) {
      if (step.kind === 'phase' && step.phase === 6) {
        const godot = cloneValue(state);
        for (const b of step.batches ?? []) applyStateChanges(godot, b.changes);
        const player = Number(godot.meta.active_player);
        const mine = cloneValue(state);
        mine.meta.phase = 6;
        const ctx = engineContextFor(src);
        const tx = new Tx(mine);
        famOnCommandPhaseStart(ctx, mine, tx, player);
        tx.apply('phase_enter', ctx.codex.concat('on_command_phase_start', { ctx, state: mine }, player) as Change[]);
        const paths = new Set<string>();
        for (const b of step.batches ?? []) for (const c of b.changes) if (typeof c.path === 'string' && watched(c.path)) paths.add(c.path);
        for (const b of tx.batches) for (const c of b.changes) if (typeof c.path === 'string' && watched(c.path)) paths.add(c.path);
        for (const p of paths) assert.equal(json(valueAt(mine, p)), json(valueAt(godot, p)), `${name} step ${step.step} (P${player} Command entry): ${p}`);
        // and nothing Custodes-flagged that Godot holds is missing (whole flag dicts of every unit)
        for (const uid of Object.keys(godot.units ?? {})) {
          const g = Object.entries<unknown>(godot.units[uid].flags ?? {}).filter(([k]) => k.startsWith('cus11e_'));
          const m = Object.entries<unknown>(mine.units[uid]?.flags ?? {}).filter(([k]) => k.startsWith('cus11e_'));
          assert.equal(json(Object.fromEntries(m)), json(Object.fromEntries(g)), `${name} step ${step.step}: ${uid} cus11e_* flags`);
        }
        for (const k of FAM_KEYS) assert.equal(json(mine.faction_ability_manager?.[k]), json(godot.faction_ability_manager?.[k]), `${name} step ${step.step}: faction_ability_manager.${k}`);
        checked++;
      }
      for (const b of step.batches ?? []) applyStateChanges(state, b.changes);
      // strict residual writes (Godot's hidden in-place writes) are part of Godot's state
      if (step.residual && step.residual.length > 0) applyStrictOps(state, step.residual);
    }
    assert.ok(checked > 0, 'at least one Command phase entry');
  });
}

// ------------------------------------------------------------------ every phase transition

/**
 * Every recorded phase change: from Godot's state before it, run the Custodes
 * exit / transition / entry hooks Godot runs (BasePhase.exit_phase:
 * CustodesKatah.on_phase_exit + CustodesDetachments.on_phase_end; PhaseManager:
 * on_phase_transition x every module; Command entry: FactionAbilityManager +
 * on_command_phase_start) and compare every unit's cus11e_* flags with Godot's
 * after the step. Steps where Godot's phase entry also resolved an AI ka'tah /
 * ability window (cus11e_katah_* / cus11e_ab_* written by a use) are counted,
 * not compared: the window flow is the phase ports' (2.12-2.15).
 */
for (const url of files) {
  const name = url.pathname.split('/').pop()!;
  test(`Custodes phase-transition writes match Godot: ${name}`, () => {
    const src = fromBundle(JSON.parse(gunzipSync(readFileSync(url)).toString()), name);
    const state = cloneValue(src.initialState) as Dict;
    let checked = 0;
    let skipped = 0;
    let prevPhase = Number(state.meta.phase);
    for (const step of src.steps) {
      if (step.kind === 'phase' && prevPhase >= 6 && prevPhase <= 10) {
        const godot = cloneValue(state);
        for (const b of step.batches ?? []) applyStateChanges(godot, b.changes);
        if (step.residual && step.residual.length > 0) applyStrictOps(godot, step.residual);
        const used = (step.batches ?? []).some((b) => b.changes.some((c: Dict) => typeof c.path === 'string' && c.op === 'set'
          && (/\.flags\.(cus11e_katah_[a-z]+|cus11e_ab_phase_uses|cus11e_ab_mark|cus11e_ab_moment_shackle)$/.test(c.path) || (/\.flags\.cus11e_readied$/.test(c.path) && c.value === false))));
        if (used) {
          skipped++;
        } else {
          const mine = cloneValue(state);
          const ctx = engineContextFor(src);
          const tx = new Tx(mine);
          const env = { ctx, state: mine };
          tx.apply('phase_exit', ctx.codex.each('on_phase_exit', env, prevPhase));
          tx.apply('phase_exit', ctx.codex.each('on_phase_end', env, prevPhase));
          ctx.codex.eachApplied('on_phase_transition', env, (d) => tx.apply('phase_transition', d), prevPhase, step.phase);
          mine.meta.phase = step.phase;
          mine.meta.active_player = godot.meta.active_player;
          mine.meta.battle_round = godot.meta.battle_round;
          if (step.phase === 6) {
            const player = Number(godot.meta.active_player);
            famOnCommandPhaseStart(ctx, mine, tx, player);
            tx.apply('phase_enter', ctx.codex.concat('on_command_phase_start', env, player) as Change[]);
          }
          for (const uid of Object.keys(godot.units ?? {})) {
            const g = Object.entries<unknown>(godot.units[uid].flags ?? {}).filter(([k]) => k.startsWith('cus11e_'));
            const m = Object.entries<unknown>(mine.units[uid]?.flags ?? {}).filter(([k]) => k.startsWith('cus11e_'));
            assert.equal(json(Object.fromEntries(m)), json(Object.fromEntries(g)), `${name} step ${step.step} (${prevPhase} -> ${step.phase}): ${uid} cus11e_* flags`);
          }
          checked++;
        }
      }
      for (const b of step.batches ?? []) applyStateChanges(state, b.changes);
      if (step.residual && step.residual.length > 0) applyStrictOps(state, step.residual);
      if (step.kind === 'phase') prevPhase = step.phase;
    }
    assert.ok(checked > 0, `transitions checked (${checked}; ${skipped} with an AI ka'tah / ability use left to the phase ports)`);
  });
}
