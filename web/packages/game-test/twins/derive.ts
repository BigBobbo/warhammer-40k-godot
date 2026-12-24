// Playwright twins (Z5, AI1's Phase 7 audit): the set-up half. A Godot scenario's set-up execute_script (which the
// browser runner cannot play: it reaches SecondaryMissionManager / Measurement / Geometry2D internals) is re-done here
// in Node over the engine's own functions, on the fixture as the engine harness loads it, and written out as the twin's
// TEST SETUP raw set writes (web/apps/game src/ui/test-host.ts testSetupChanges: one room system result at boot).
// Each deriver ports one Godot set-up step line by line; the twin JSON records which step it ports.
//
//   node twins/derive.ts            writes scenarios/twins/<id>.json for every deriver below
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ScenarioRun } from '@w40k/engine/testing/scenarios';
import type { Scenario } from '@w40k/engine/testing/scenarios';
import { Tx } from '@w40k/engine/core';
import { createActiveMission, missionById, setupTacticalDeck, withSmm, playerSecondaryState } from '@w40k/engine/missions/secondary';
import { countUnitsWhollyInNml, deploymentZonePolygonPx } from '@w40k/engine/missions';
import { isPointInPolygonPx } from '@w40k/engine/geometry';

type Dict = { [k: string]: any };
type Write = { path: string; value: unknown };
const here = dirname(fileURLToPath(import.meta.url));
const GODOT = join(here, '../../../../40k/tests/scenarios/sp');
const OUT = join(here, '../scenarios/twins');
const PX = 40; // Measurement.inches_to_px

interface Twin {
  id: string;
  godot: string;
  setupStep: number;
  fixture: string;
  /** transition_to_phase, or null to stay in the fixture's saved phase. */
  phase: number | null;
  description: string;
  derive(run: ScenarioRun): { writes: Write[]; check: string };
}

/** secondary_score_or_hold_11e step 1: tactical decks, P(active) holds Display of Might + Assassination, its units in No Man's Land, the enemy in its own zone. */
const scoreOrHold: Twin = {
  id: 'twin_secondary_score_or_hold_11e',
  godot: 'secondary_score_or_hold_11e',
  setupStep: 1,
  fixture: 'audit_374_kunnin',
  // Godot transitions to 6 (Command: its draws) BEFORE this set-up, which then clears the hand (active = []). The app
  // applies TEST SETUP before transition_to_phase, so the Command draws would land on top of it: the twin stays in the
  // fixture's phase and goes to Scoring itself (Godot step 2). Same hand, same NML placement.
  phase: null,
  description: 'Twin of 40k/tests/scenarios/sp/secondary_score_or_hold_11e.json in the web game app: at the end of its turn the active player meets Display of Might; the Scoring prompt OFFERS Score 2 VP / Hold (nothing scored yet), the player clicks Hold, ends the turn (no VP, card kept), and at the end of the opponent\'s turn the held card pays 5 VP.',
  derive(run) {
    const st = run.state as Dict;
    const ctx = run.ctx;
    const p = Number(st.meta.active_player);
    const opp = p === 1 ? 2 : 1;
    const writes: Write[] = [];
    writes.push({ path: `meta.game_config.player${p}_type`, value: 'HUMAN' }, { path: `meta.game_config.player${opp}_type`, value: 'HUMAN' });
    const tx = new Tx(st as never);
    withSmm(ctx, st as never, tx, (w) => {
      for (const k of [p, opp]) {
        if (!w.ps(k).initialized) setupTacticalDeck(w, k);
        w.ps(k).mode = 'tactical';
        w.ps(k).active = [];
      }
      for (const mid of ['display_of_might', 'assassination']) w.ps(p).active.push(createActiveMission(missionById(ctx, mid)));
    });
    for (const k of [p, opp]) writes.push({ path: `secondary_missions.player_state.${k}`, value: structuredClone(playerSecondaryState(st, k)) });
    const z1 = deploymentZonePolygonPx(st, 1);
    const z2 = deploymentZonePolygonPx(st, 2);
    const oppZone = opp === 2 ? z2 : z1;
    const c = oppZone.reduce((a, v) => ({ x: a.x + v.x, y: a.y + v.y }), { x: 0, y: 0 });
    const oppC = { x: c.x / Math.max(1, oppZone.length), y: c.y / Math.max(1, oppZone.length) };
    const bw = Number(st.board?.size?.width ?? 44) * PX;
    const bh = Number(st.board?.size?.height ?? 60) * PX;
    const spots: Array<{ x: number; y: number }> = [];
    const y = bh * 0.5;
    for (let x = bw * 0.2; x < bw * 0.85 && spots.length < 3; x += 6 * PX) {
      let ok = true;
      for (const dx of [0, 3 * PX]) for (const dy of [0, 3 * PX]) if (isPointInPolygonPx({ x: x + dx, y: y + dy }, z1) || isPointInPolygonPx({ x: x + dx, y: y + dy }, z2)) ok = false;
      if (ok) spots.push({ x, y });
    }
    let placed = 0;
    let enemyI = 0;
    for (const [uid, u] of Object.entries(st.units as Dict)) {
      const models = (u.models ?? []) as Dict[];
      if (models.length === 0) continue;
      if (Number(u.owner ?? 0) === p) {
        if (placed >= spots.length) continue;
        const s = spots[placed];
        models.forEach((m, mi) => {
          m.position = { x: s.x + (mi % 3) * 1.3 * PX, y: s.y + Math.trunc(mi / 3) * 1.3 * PX };
          m.alive = true;
          writes.push({ path: `units.${uid}.models.${mi}.position`, value: m.position }, { path: `units.${uid}.models.${mi}.alive`, value: true });
        });
        placed++;
      } else {
        models.forEach((m, mi) => {
          m.position = { x: oppC.x + (enemyI % 5) * 0.5 * PX, y: oppC.y };
          writes.push({ path: `units.${uid}.models.${mi}.position`, value: m.position });
        });
        enemyI++;
      }
    }
    const own = countUnitsWhollyInNml(st, p, []);
    const oppN = countUnitsWhollyInNml(st, opp, []);
    return { writes, check: `own_more_in_nml=${String(own > oppN)} opp_nml=${oppN}` };
  },
};

const TWINS: Twin[] = [scoreOrHold];

mkdirSync(OUT, { recursive: true });
for (const t of TWINS) {
  const g = JSON.parse(readFileSync(join(GODOT, `${t.godot}.json`), 'utf8')) as Dict;
  const run = new ScenarioRun({ id: t.id, fixture: t.fixture, ...(t.phase !== null ? { transition_to_phase: t.phase } : {}), rng_seed: g.rng_seed ?? 42, disable_ai: true, edition: 11, steps: [] } as unknown as Scenario, null);
  const { writes, check } = t.derive(run);
  const expect = String(g.steps[t.setupStep]?.equals ?? '');
  if (expect !== '' && check !== expect) throw new Error(`${t.id}: the ported set-up does not reproduce Godot's step ${t.setupStep}: ${check} vs ${expect}`);
  const out = { id: t.id, twin_of: `40k/tests/scenarios/sp/${t.godot}.json`, description: t.description, fixture: t.fixture, rng_seed: g.rng_seed ?? 42, ...(t.phase !== null ? { transition_to_phase: t.phase } : {}), disable_ai: true, edition: 11, port_note: `TEST SETUP = Godot step ${t.setupStep} re-done by twins/derive.ts (its own check reproduced: "${check}"); the player path is twins/run.ts`, test_setup: { writes }, steps: [] };
  writeFileSync(join(OUT, `${t.id}.json`), JSON.stringify(out, null, 2) + '\n');
  process.stdout.write(`${t.id}: ${writes.length} write(s); set-up check ${check}\n`);
}
