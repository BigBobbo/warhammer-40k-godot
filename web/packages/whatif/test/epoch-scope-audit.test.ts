// Run-time proof for the engine's read-only cache regions (core/epoch.ts withEpochCaches, used by
// rules/targeting.ts getEligibleTargets inside the pipeline): a whole AI game per calc-live root
// (the bench-game set-up, scripts/bench-game.ts) with the epoch audit installed. Every epoch whose
// caches were read is snapshotted at its first read and compared at its boundary, so a region that
// wrote anything a cache reads (anything but the lazy loadout stamps, AUDIT_UNREAD_KEYS) fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import { installEpochAudit } from '@w40k/engine/core';
import { runPlayout } from '@w40k/sim';
import { engineGeneratedDir } from '@w40k/sim/game-node';
import { calcTableToState } from '../src/calc-table.ts';
import { createScenario } from '../scripts/exit/scenario.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const gen = (f: string) => JSON.parse(readFileSync(engineGeneratedDir() + f, 'utf8'));
const deps = { zones: new DeploymentZones(gen('zones-deployment.json')), layouts: new TerrainLayouts(gen('terrain-layouts.json')) };

for (const root of ['ironhands-vs-wolves', 'orks-vs-custodes']) {
  test(`epoch audit over a whole AI game (${root}, seed 11): no cache read meets an unseen write, read-only regions included`, async (t) => {
    const table = JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(join(here, 'fixtures', `calc-live-${root}.json.gz`)))));
    const { state } = calcTableToState(table, deps);
    const scenario = await createScenario({ policy: 'ai' });
    const audit = installEpochAudit();
    let r: ReturnType<typeof runPlayout>;
    try {
      r = runPlayout(scenario, state, null, 11, 0, undefined, { startPhase: true, hash: true });
      audit.flush();
    } finally {
      audit.uninstall();
    }
    assert.deepEqual(audit.failures.slice(0, 5), [], `${audit.failures.length} unseen write(s)`);
    assert.ok(audit.stats.reads > 0 && audit.stats.epochsChecked > 0, `nothing audited: ${JSON.stringify(audit.stats)}`);
    t.diagnostic(`${audit.stats.reads} cache reads, ${audit.stats.epochsChecked} epochs checked; game ${r.stop} after ${r.actions} actions`);
  });
}
