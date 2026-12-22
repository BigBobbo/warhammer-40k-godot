// forFaction (codex/common.ts): a codex module's phase-transition hook is
// skipped when its faction has no unit in the game. Exactness: on every Godot
// test board (40k/tests/saves), with each faction's units present and with
// the board's armies stripped one faction at a time, every gated
// on_phase_transition hook run UNGATED over every phase transition gives no diffs
// whenever the gate skips it, and the gated hook gives exactly the ungated
// diffs whenever it runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { CodexHooks } from '../src/codex/hooks.ts';
import { CODEX_MODULES, registerCodexModules } from '../src/codex/register.ts';
import { registerSpaceMarines } from '../src/codex/space_marines/index.ts';
import { ADEPTUS_ASTARTES, ADEPTUS_CUSTODES, ORKS, SPACE_WOLVES, UNGATED, factionInGame } from '../src/codex/common.ts';
import type { FactionId } from '../src/codex/common.ts';
import { cloneValue } from '../src/core/diff.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { DATA, makeCtx } from './support/stratagem-goldens.ts';
import { loadoutCtx } from './support/targeting-deps.ts';
import { REPO_40K } from './support/save-roundtrip.ts';

type O = Record<string, any>;
const SAVES = new URL('tests/saves/', REPO_40K);
// The game's phase sequence (GameStateData.Phase order, then the next turn's COMMAND).
const TRANSITIONS = [[1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [8, 9], [9, 10], [10, 11], [11, 6]];

test('forFaction gates are exact: a skipped on_phase_transition hook would have written nothing', () => {
  const codex = new CodexHooks();
  const gated: { source: string; impl: (...a: any[]) => any }[] = [];
  const register = codex.register.bind(codex);
  (codex as any).register = (name: string, impl: (...a: any[]) => any, source: string) => {
    if (name === 'on_phase_transition' && UNGATED.has(impl)) gated.push({ source, impl });
    return register(name as never, impl as never, source);
  };
  // Space Marines is registered by the merged CODEX_MODULES on the integration heads; here explicitly.
  registerCodexModules(codex, CODEX_MODULES.includes(registerSpaceMarines) ? CODEX_MODULES : [...CODEX_MODULES, registerSpaceMarines]);
  assert.ok(gated.length >= 7 && gated.some((g) => g.source === 'SWAbilities11e.on_phase_transition'), `gated transition hooks: ${gated.map((g) => g.source).join(', ')}`);
  const ctx = makeCtx({ codex, data: { ...DATA, loadout: loadoutCtx() } });
  const factionOfHook = (src: string): FactionId => (src.startsWith('Ork') ? ORKS : src.startsWith('Custodes') ? ADEPTUS_CUSTODES : src.startsWith('SWAbilities11e') ? SPACE_WOLVES : ADEPTUS_ASTARTES);
  const tally = { boards: 0, skipped: 0, ran: 0, ranNonEmpty: 0 };
  for (const f of readdirSync(SAVES).filter((x) => x.endsWith('.w40ksave'))) {
    let base: O;
    try {
      const r = loadSave(readFileSync(new URL(f, SAVES)), { codec: nodeGzipCodec }) as O;
      if (!r.ok || r.state?.units === undefined) continue;
      base = r.state;
    } catch {
      continue;
    }
    // The board as saved, then with each player's army removed in turn (the other faction alone).
    const boards: O[] = [base];
    for (const p of [1, 2]) {
      const b = cloneValue(base) as O;
      for (const uid of Object.keys(b.units)) if (Number(b.units[uid].owner) === p) delete b.units[uid];
      if (b.factions?.[String(p)]) b.factions[String(p)].name = 'Removed';
      boards.push(b);
    }
    for (const board of boards) {
      tally.boards += 1;
      for (const g of gated) {
        const present = factionInGame(board, factionOfHook(g.source));
        const ungated = UNGATED.get(g.impl)!;
        for (const [o, n] of TRANSITIONS) {
          {
            const s = cloneValue(board) as O;
            s.meta = { ...(s.meta ?? {}), phase: o };
            const raw = ungated({ ctx, state: cloneValue(s) } as never, o as never, n as never) as unknown[];
            if (!present) {
              assert.deepEqual(raw, [], `${f} ${g.source} ${o}->${n}: skipped, but the hook writes`);
              tally.skipped += 1;
            } else {
              assert.deepEqual(g.impl({ ctx, state: cloneValue(s) }, o, n), raw, `${f} ${g.source} ${o}->${n}`);
              tally.ran += 1;
              if (raw.length > 0) tally.ranNonEmpty += 1;
            }
          }
        }
      }
    }
  }
  console.log(`faction gates: ${JSON.stringify(tally)} over ${gated.map((g) => g.source).join(', ')}`);
  assert.ok(tally.skipped > 0 && tally.ranNonEmpty > 0, 'both sides exercised');
});
