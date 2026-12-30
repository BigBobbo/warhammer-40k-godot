import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newGameChanges, rulesProfileChange } from '../src/engine/index.ts';

const unit = (name: string, keywords: string[], abilities: unknown[]): unknown => ({ meta: { name, keywords, abilities } });
const KATAH = { name: "Martial Ka'tah", type: 'Faction' };

test("a new game: units whose datasheet does not print Martial Ka'tah lose it, the others keep it", () => {
  const purity = { name: 'Purity of Execution' };
  const state = { units: {
    P: unit('Prosecutor Squad', ['INFANTRY', 'ANATHEMA PSYKANA', 'ADEPTUS CUSTODES'], [KATAH, purity]),
    L: unit('Venerable Land Raider', ['VEHICLE', 'ADEPTUS CUSTODES'], [KATAH]),
    G: unit('Custodian Guard', ['INFANTRY', 'ADEPTUS CUSTODES'], [KATAH]),
    O: unit('Boyz', ['INFANTRY', 'ORKS'], [{ name: 'Waaagh!' }]),
  } };
  assert.deepEqual(newGameChanges(state), [
    ...rulesProfileChange(),
    { op: 'set', path: 'units.P.meta.abilities', value: [purity] },
    { op: 'set', path: 'units.L.meta.abilities', value: [] },
  ]);
});
