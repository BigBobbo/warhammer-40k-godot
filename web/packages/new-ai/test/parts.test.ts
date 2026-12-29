// The parts can be swapped one by one, and stay apart (design sections 2, 3 and 9).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';
import { createJudge, createPlacement, FIRST_TEAM } from '../src/index.ts';
import type { Expert, ExpertTeam, PlacementTool } from '../src/index.ts';
import { playGame } from './support/play.ts';

const src = fileURLToPath(new URL('../src/', import.meta.url));
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(join(dir, f.name)) : [join(dir, f.name)]));
const imports = (file: string): string[] => [...readFileSync(file, 'utf8').matchAll(/from '([^']+)'/g)].map((m) => m[1]);

test('no expert imports another, and nothing imports the current AI', () => {
  const experts = Object.keys(FIRST_TEAM);
  for (const f of files(src)) {
    const name = relative(src, f);
    for (const i of imports(f)) {
      assert.doesNotMatch(i, /@w40k\/(ai|sim|whatif|board)\b/, `${name} imports ${i}`);
      if (/^experts\//.test(name) && name !== 'experts/index.ts') for (const e of experts) assert.notEqual(i, `./${e}.ts`, `${name} imports the ${e} expert`);
      if (/^(facts|placement|judge)\//.test(name)) assert.doesNotMatch(i, /experts\/|brain|seat/, `${name} imports ${i}`);
      if (/^facts\//.test(name)) assert.doesNotMatch(i, /placement|judge/, `${name} imports ${i}`);
    }
  }
});

test('every expert, the judge and the placement tool can be replaced on their own', () => {
  const asked = new Map<string, number>();
  const count = (k: string): void => { asked.set(k, (asked.get(k) ?? 0) + 1); };
  const spied = Object.fromEntries((Object.entries(FIRST_TEAM) as [keyof ExpertTeam, Expert][]).map(([k, e]): [string, Expert] => [k, {
    name: `my ${k}`,
    suggest: (look) => { count(k); return e.suggest(look); },
    answer: e.answer && ((look, d) => { count(k); return e.answer!(look, d); }),
  }])) as unknown as ExpertTeam;
  const judge = createJudge();
  const r = playGame({ board: 'A', first: 'orks', seed: 2 }, {
    limit: 330,
    brain: (seat) => (seat === 2 ? {} : {
      experts: spied,
      judge: { name: 'my judge', winChance: (w, s, vp) => { count('judge'); return judge.winChance(w, s, vp); } },
      placement: (rules, world): PlacementTool => {
        const t = createPlacement(rules, world);
        return new Proxy(t, { get: (o, k) => { count('placement'); const v = Reflect.get(o, k) as unknown; return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(o) : v; } });
      },
    }),
  });
  assert.ok(r.round >= 2, `round ${r.round}`);
  for (const k of [...Object.keys(FIRST_TEAM), 'judge', 'placement']) assert.ok((asked.get(k) ?? 0) > 0, `${k} was never used`);
});

test('an expert with nothing to say does not stop the game', () => {
  const silent: Expert = { name: 'silent', suggest: () => [] };
  const r = playGame({ board: 'C', first: 'custodes', seed: 1 }, { limit: 400, brain: (seat) => (seat === 1 ? { experts: { movement: silent, shooting: silent, charge: silent } } : {}) });
  assert.ok(r.round >= 2, `stuck in round ${r.round}`);
  assert.deepEqual(r.stats[1].refused, []);
});

test('the same seed plays the same game', () => {
  const log = (): string[] => {
    const out: string[] = [];
    playGame({ board: 'B', first: 'custodes', seed: 5 }, { limit: 90, onSend: (_s, a) => { out.push(JSON.stringify(a)); } });
    return out;
  };
  assert.deepEqual(log(), log());
});
