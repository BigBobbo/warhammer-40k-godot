// Checklist 1.4: state.phase_state types (src/phases/state.ts) against the
// Godot phase files: every member var is typed with the same name or excluded
// with a reason, the generated file is up to date, and each phase has a
// JSON-serialisable default with Godot's initial values.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { Phase } from '../src/state/schema.ts';
import {
  defaultPhaseState,
  PHASE_LOCAL_DEFAULTS,
  PHASE_LOCAL_EXCLUDED,
  PHASE_LOCAL_FIELD_COUNT,
  PHASE_LOCAL_SOURCES,
  PHASE_SECTION,
  phaseSection,
} from '../src/phases/state.ts';

const ROOT = new URL('../../../../40k/', import.meta.url).pathname;
const ENGINE = new URL('../', import.meta.url).pathname;

test('state.generated.ts is up to date with 40k/phases', () => {
  const out = execFileSync(process.execPath, ['scripts/gen-phase-state.ts', '--check'], { cwd: ENGINE, encoding: 'utf8' });
  assert.match(out, /up to date/);
});

test('phase_state: every Godot phase var is typed (same name, cited line) or excluded with a reason', () => {
  let godotVars = 0;
  for (const [section, rel] of Object.entries(PHASE_LOCAL_SOURCES)) {
    const lines = readFileSync(ROOT + rel, 'utf8').split('\n');
    const declared = lines.flatMap((l, i) => {
      const m = /^(?:static\s+)?var\s+(\w+)/.exec(l);
      return m ? [{ name: m[1], line: i + 1 }] : [];
    });
    godotVars += declared.length;
    const fields = Object.keys((PHASE_LOCAL_DEFAULTS as Record<string, object>)[section]);
    for (const d of declared) {
      const excluded = PHASE_LOCAL_EXCLUDED[`${rel}:${d.line} ${d.name}`];
      assert.ok(fields.includes(d.name) || excluded, `${rel}:${d.line} ${d.name} is neither typed nor excluded`);
      assert.ok(!(fields.includes(d.name) && excluded), `${d.name} both typed and excluded`);
    }
    for (const f of fields) assert.ok(declared.some((d) => d.name === f), `${section}.${f} is not a Godot var of ${rel}`);
  }
  assert.equal(godotVars, PHASE_LOCAL_FIELD_COUNT + Object.keys(PHASE_LOCAL_EXCLUDED).length);
  // The inventory's field counts (port-inventory §5.2 / phases.md §3).
  assert.equal(Object.keys(PHASE_LOCAL_DEFAULTS.movement).length, 54);
  assert.equal(Object.keys(PHASE_LOCAL_DEFAULTS.charge).length, 31);
  assert.equal(Object.keys(PHASE_LOCAL_DEFAULTS.fight).length, 43);
  assert.equal(Object.keys(PHASE_LOCAL_DEFAULTS.scoring).length, 13);
});

test('phase_state defaults: one per phase, JSON round-trips, fresh copies, Godot initial values', () => {
  for (const phase of Object.values(Phase)) {
    const ps = defaultPhaseState(phase);
    assert.equal(ps.phase, phase);
    assert.deepEqual(JSON.parse(JSON.stringify(ps)), ps, `phase ${phase} is plain JSON`);
    const section = phaseSection(phase);
    if (section !== null) assert.ok(section in ps, `phase ${phase} has its ${section} section`);
    assert.ok('base' in ps && 'attack' in ps && 'codex' in ps && 'stratagem' in ps && 'ui' in ps);
  }
  assert.equal(phaseSection(Phase.MORALE), 'command');
  assert.equal(PHASE_SECTION[Phase.FIGHT], 'fight');
  const a = defaultPhaseState(Phase.FIGHT);
  const b = defaultPhaseState(Phase.FIGHT);
  a.fight!.units_that_fought.push('U_A');
  assert.deepEqual(b.fight!.units_that_fought, [], 'defaults are not shared');
  // Initial values read from the Godot declarations.
  assert.equal(b.fight!.current_selecting_player, 2); // FightPhase.gd:104
  assert.equal(b.fight!.pile_in_step_11e, 0); // PileInStep11e.NOT_STARTED
  assert.equal(b.fight!.sequencer_11e, null);
  assert.equal(defaultPhaseState(Phase.SHOOTING).shooting!.swift_as_eagle_pending_strat, 'SWIFT AS THE EAGLE');
  assert.deepEqual(defaultPhaseState(Phase.SCOUT).scout!.scout_reserve_units_pending, { '1': [], '2': [] });
  assert.equal(defaultPhaseState(Phase.MOVEMENT).movement!._krump_and_run_strat_name, 'Krump and Run');
});
