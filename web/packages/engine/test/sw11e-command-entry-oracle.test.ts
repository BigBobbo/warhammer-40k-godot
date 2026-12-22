// Oracle: the Space Wolves / Astartes part of every recorded Command phase
// entry and phase transition (checklist 3.7, session Z3b), on the recorded
// Space Marines / Space Wolves games of session R1 (test/fixtures/replay-astartes).
//
// Command entry: from Godot's own state before the step, run what
// CommandPhase._on_phase_enter runs for the codex army rules — at the start of
// a battle round (the first-turn player's Command phase, not yet resolved) the
// on_battle_round_start hooks (CommandPhase.gd:109; SWArmyRules11e), then
// FactionAbilityManager.on_command_phase_start (2.8 generic part) and the
// on_command_phase_start hooks (SWArmyRules11e doctrine expiry, SWDetachments11e
// Howling Onslaught expiry) — and compare every sw11e_* unit flag and every
// factions.<p>.sw11e_* key with Godot's state after the step. CP, secondaries
// and battle-shock (the Command phase handler, 2.11) are another session's.
//
// Phase transitions: every recorded phase change; the exit / transition /
// entry hooks Godot runs (BasePhase.exit_phase: on_phase_exit + on_phase_end;
// PhaseManager: on_phase_transition x every module — SWAbilities11e expiry and
// Guile of the Wolf; Command entry as above), sw11e_* unit flags and faction
// keys compared. Steps whose phase entry also resolved an AI ability / doctrine
// decision (an sw11e_ab_* use, a doctrine pick) are counted, not compared: the
// window / Command flow is the phase ports'.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { applyStateChanges, applyStrictOps, cloneValue } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { fromBundle } from '../src/replay/source.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import type { EngineContext } from '../src/engine/context.ts';
import { onCommandPhaseStart as famOnCommandPhaseStart } from '../src/abilities/faction.ts';
import { sanitizeForJson } from '../src/state/serializer.ts';
import { isSwArmy } from '../src/codex/astartes/common.ts';
import { COMMAND_START_RESOLVED_KEY, commandStartKey } from '../src/phases/command/queries.ts';

type Dict = { [key: string]: any };

const DIR = new URL('./fixtures/replay-astartes/', import.meta.url);
const files = readdirSync(DIR).filter((f) => f.endsWith('.json.gz')).sort().map((f) => new URL(f, DIR));

const json = (v: unknown): string => JSON.stringify(sanitizeForJson(v));
const unitSw = (u: Dict): Dict => Object.fromEntries(Object.entries<unknown>(u?.flags ?? {}).filter(([k]) => k.startsWith('sw11e_')).sort(([a], [b]) => (a < b ? -1 : 1)));
const facSw = (f: Dict): Dict => Object.fromEntries(Object.entries<unknown>(f ?? {}).filter(([k]) => k.startsWith('sw11e_')).sort(([a], [b]) => (a < b ? -1 : 1)));

/** CommandPhase._on_phase_enter's codex steps (src/phases/command/entry.ts order). */
function commandEntry(ctx: EngineContext, mine: Dict, tx: Tx, player: number): void {
  const env = { ctx, state: mine };
  const round = Number(mine.meta.battle_round ?? 1);
  const resolved = String(mine.meta?.[COMMAND_START_RESOLVED_KEY] ?? '') === commandStartKey(round, player);
  if (player === Number(mine.meta.first_turn_player ?? 1) && !resolved) ctx.codex.concatApplied('on_battle_round_start', env, (d) => tx.apply('phase_enter', d), round);
  famOnCommandPhaseStart(ctx, mine, tx, player);
  ctx.codex.concatApplied('on_command_phase_start', env, (d) => tx.apply('phase_enter', d), player);
}

/**
 * sw11e_* unit flags / faction keys of the Space Wolves armies, minus the keys an AI decision inside the step
 * wrote (an ability use / doctrine pick: the window / Command flow is the phase ports'). The Space Marines
 * armies' per-unit doctrine writes at Command end come from the SM modules (session Z5), not compared here.
 */
function compare(name: string, where: string, mine: Dict, godot: Dict, excluded: Set<string>): void {
  const swPlayers = [1, 2].filter((p) => isSwArmy(godot, p));
  for (const uid of Object.keys(godot.units ?? {})) {
    if (!swPlayers.includes(Number(godot.units[uid].owner ?? 0))) continue;
    const drop = (d: Dict): Dict => Object.fromEntries(Object.entries(d).filter(([k]) => !excluded.has(`units.${uid}.flags.${k}`)));
    assert.equal(json(drop(unitSw(mine.units[uid]))), json(drop(unitSw(godot.units[uid]))), `${name} ${where}: ${uid} sw11e_* flags`);
  }
  for (const p of swPlayers) {
    const drop = (d: Dict): Dict => Object.fromEntries(Object.entries(d).filter(([k]) => !excluded.has(`factions.${p}.${k}`)));
    assert.equal(json(drop(facSw(mine.factions?.[p]))), json(drop(facSw(godot.factions[String(p)]))), `${name} ${where}: factions.${p} sw11e_* keys`);
  }
}

/** The paths an AI decision inside the step wrote (ability use / doctrine pick). */
function decisionPaths(step: Dict): Set<string> {
  const out = new Set<string>();
  for (const b of step.batches ?? []) {
    for (const c of b.changes as Dict[]) {
      if (typeof c.path !== 'string') continue;
      if (/\.flags\.sw11e_ab_(phase_uses|round_uses|oath|oath_chosen|quarry|quarry_round1|suppressed|no_snap|storm_caller|gifted|gift_phase|high_king)$/.test(c.path)
        || /^factions\.\d\.sw11e_(doctrine|doctrines_used|doctrine_decided_round|doctrine_history|howling_onslaught_used|howling_onslaught_round)$/.test(c.path)) out.add(c.path);
    }
  }
  return out;
}

for (const url of files) {
  const name = url.pathname.split('/').pop()!;
  test(`SW / Astartes Command-entry writes match Godot: ${name}`, (t) => {
    const src = fromBundle(JSON.parse(gunzipSync(readFileSync(url)).toString()), name);
    const state = cloneValue(src.initialState) as Dict;
    let checked = 0;
    let skipped = 0;
    for (const step of src.steps) {
      if (step.kind === 'phase' && step.phase === 6) {
        const godot = cloneValue(state);
        for (const b of step.batches ?? []) applyStateChanges(godot, b.changes);
        if (step.residual && step.residual.length > 0) applyStrictOps(godot, step.residual);
        const excluded = decisionPaths(step);
        if (excluded.size > 0) skipped++;
        {
          const player = Number(godot.meta.active_player);
          const mine = cloneValue(state);
          mine.meta.phase = 6;
          mine.meta.active_player = godot.meta.active_player;
          mine.meta.battle_round = godot.meta.battle_round;
          const ctx = engineContextFor(src);
          commandEntry(ctx, mine, new Tx(mine), player);
          compare(name, `step ${step.step} (P${player} Command entry)`, mine, godot, excluded);
          checked++;
        }
      }
      for (const b of step.batches ?? []) applyStateChanges(state, b.changes);
      if (step.residual && step.residual.length > 0) applyStrictOps(state, step.residual);
    }
    t.diagnostic(`${checked} Command entries compared, ${skipped} with AI-decision keys excluded`);
    assert.ok(checked > 0, 'at least one Command phase entry');
  });
}

for (const url of files) {
  const name = url.pathname.split('/').pop()!;
  test(`SW / Astartes phase-transition writes match Godot: ${name}`, (t) => {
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
        const excluded = decisionPaths(step);
        if (excluded.size > 0) skipped++;
        {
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
          if (step.phase === 6) commandEntry(ctx, mine, tx, Number(godot.meta.active_player));
          compare(name, `step ${step.step} (${prevPhase} -> ${step.phase})`, mine, godot, excluded);
          checked++;
        }
      }
      for (const b of step.batches ?? []) applyStateChanges(state, b.changes);
      if (step.residual && step.residual.length > 0) applyStrictOps(state, step.residual);
      if (step.kind === 'phase') prevPhase = step.phase;
    }
    t.diagnostic(`${checked} transitions compared, ${skipped} with AI-decision keys excluded`);
    assert.ok(checked > 0, 'transitions checked');
  });
}
