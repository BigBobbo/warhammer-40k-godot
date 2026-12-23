// CHARGE_PHASE_HANDLER.availableActions (ChargePhase.get_available_actions, the
// AI driver's duck-type) against the Space Marines / Space Wolves games of
// test/fixtures/replay-astartes: at every CHARGE hash point the engine reaches
// in a segment replay (Godot's recorded states, exact), every action offered
// validates through the same handler. Godot offers three as templates its AI completes
// (AIDecisionMaker): APPLY_CHARGE_MOVE / APPLY_HEROIC_INTERVENTION_MOVE without the
// per_model_paths (the AI plans the move: the template must fail on nothing else), and
// USE_HEROIC_INTERVENTION without the unit (the AI picks one: some eligible unit must validate),
// and USE_TANK_SHOCK without the target (some enemy unit must validate; first reached in g39).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Phase } from '../src/state/schema.ts';
import { formatSegment, fromBundle, replaySegments } from '../src/replay/index.ts';
import { segmentContext } from '../src/replay/segments.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { CHARGE_PHASE_HANDLER } from '../src/phases/charge/index.ts';
import { heroicInterventionEligibleUnits11e } from '../src/stratagems/core/charge-fight.ts';
import type { EngineContext } from '../src/core/registry.ts';

type Obj = { [key: string]: any };

const DIR = new URL('./fixtures/replay-astartes/', import.meta.url);
const FILES = readdirSync(fileURLToPath(DIR)).filter((f) => f.endsWith('.json.gz')).sort();

const totals = { points: 0, offered: 0, exact: 0, segments: 0 };
const templates = { move: 0, hi: 0, tankShock: 0 };

for (const file of FILES) {
  test(`every CHARGE availableActions offer validates at every CHARGE hash point: ${file}`, () => {
    const source = fromBundle(readReplayFile(fileURLToPath(new URL(file, DIR))) as Obj, file);
    let ctx: EngineContext | null = null;
    const bad: string[] = [];
    let points = 0;
    let offered = 0;
    const reps = replaySegments(source, Phase.CHARGE, {
      assistUnportedEntry: true,
      ctxFor: (src, entry) => (ctx = segmentContext(src, entry)),
      beforeAction: (s) => void applyTokenLoadoutStamping(s),
      atHashPoint: (s, st) => {
        if (ctx === null || Number(s.meta?.phase) !== Phase.CHARGE) return;
        points++;
        for (const a of CHARGE_PHASE_HANDLER.availableActions(ctx, s)) {
          offered++;
          const errs = (v: { valid: boolean; errors?: string[]; reason?: string }): string[] => (v.valid ? [] : (v.errors ?? [v.reason ?? '?']));
          const v = CHARGE_PHASE_HANDLER.validate(ctx, s, a as never);
          if ((a.type === 'APPLY_CHARGE_MOVE' || a.type === 'APPLY_HEROIC_INTERVENTION_MOVE') && a.per_model_paths === undefined) {
            templates.move++;
            if (errs(v).join() === 'Missing per_model_paths') continue;
          } else if (a.type === 'USE_HEROIC_INTERVENTION' && (a.unit_id ?? '') === '') {
            templates.hi++;
            const units = heroicInterventionEligibleUnits11e(ctx, s, Number(a.player)).map((e: Obj) => String(e.unit_id ?? e.id ?? ''));
            if (units.some((u) => CHARGE_PHASE_HANDLER.validate(ctx!, s, { ...a, unit_id: u } as never).valid)) continue;
            bad.push(`step ${st.step}: no eligible unit validates USE_HEROIC_INTERVENTION (${units.join(', ')})`);
            continue;
          } else if (a.type === 'USE_TANK_SHOCK' && ((a.payload as Obj | undefined)?.target_unit_id ?? '') === '') {
            // Godot offers Tank Shock as a template too (ChargePhase.gd get_available_actions);
            // its AI picks the target (AIDecisionMaker _decide_tank_shock): some enemy unit must validate.
            templates.tankShock++;
            const owner = Number(s.units?.[String(a.actor_unit_id)]?.owner ?? 0);
            const enemies = Object.keys(s.units ?? {}).filter((u) => Number(s.units[u]?.owner ?? 0) !== owner);
            if (enemies.some((u) => CHARGE_PHASE_HANDLER.validate(ctx!, s, { ...a, payload: { ...((a.payload as Obj | undefined) ?? {}), target_unit_id: u } } as never).valid)) continue;
            bad.push(`step ${st.step}: no enemy target validates USE_TANK_SHOCK (${String(a.actor_unit_id)})`);
            continue;
          }
          if (!v.valid) bad.push(`step ${st.step}: ${JSON.stringify(a).slice(0, 160)} -> ${(v.errors ?? [v.reason]).join('; ')}`);
        }
      },
    });
    assert.deepEqual(bad, []);
    totals.points += points;
    totals.offered += offered;
    totals.segments += reps.length;
    totals.exact += reps.filter((r) => r.status === 'exact' || r.status === 'exact_to_exit').length;
    // Segments that could not start (Godot's state not rebuildable: R1) reach no CHARGE state.
    const setup = reps.filter((r) => r.status === 'setup_failed').length;
    assert.ok(points > 0 || setup === reps.length, `${file}: ${points} CHARGE hash points; ${reps.map(formatSegment).join('\n')}`);
    console.log(`${file}: ${reps.length} CHARGE segments (${setup} setup_failed), ${points} hash points, ${offered} offers`);
  });
}

test('replay-astartes CHARGE availableActions: offers were checked', () => {
  assert.ok(totals.points > 100 && totals.offered > totals.points, JSON.stringify(totals));
  assert.ok(templates.move > 0 && templates.hi > 0, JSON.stringify(templates));
  console.log(`totals ${JSON.stringify(totals)} templates ${JSON.stringify(templates)}`);
});
