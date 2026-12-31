import { readFileSync, writeFileSync } from 'node:fs'; import { serialize } from 'node:v8';
import { runPlayout } from '@w40k/sim'; import { createAiGameScenario } from '@w40k/sim/ai-game'; import { nodeGameData, engineGeneratedDir } from '@w40k/sim/game-node';
const W = new URL('../../../../web/packages/', import.meta.url).pathname; const { buildNewGame } = await import(W + 'board/src/setup.ts'); const { stampProfile } = await import(W + 'whatif/scripts/exit/roots.ts');
const tables: any = { ...nodeGameData(), armyTables: JSON.parse(readFileSync(engineGeneratedDir() + 'army-40kdc.json', 'utf8')) }; const sc = await createAiGameScenario();
const T = (f: string) => ({ name: f, text: readFileSync(f + '.json', 'utf8') });
const { DEP } = { DEP: process.argv[2] ?? '' };
const lay = 'take_and_hold_vs_purge_the_foe_2'; const rec = (tables.terrainLayouts.getLayoutMetadata(lay) as any).recommended_deployments; console.log('deployment', rec);
for (let seed = 9; seed <= 24; seed++) { const g = buildNewGame(tables, { armies: { 1: T('cust'), 2: T('orks') }, dispositions: { 1: 'take_and_hold', 2: 'purge_the_foe' }, deployment: DEP || rec[0], terrain: lay, seed, playerTypes: { 1: 'AI', 2: 'AI' } }); if (g.problems.length) console.log(g.problems);
  const st = stampProfile(g.state, 'fixed'); let cap: any = null; const seen = new Set<number>(); const r = runPlayout(sc, st, null, seed, 0, undefined, { startPhase: true, onAction: (s: any) => { seen.add(Number(s.meta.phase)); if (!cap && Number(s.meta.phase) === 6) { cap = structuredClone(s); throw new Error('cut'); } } });
  if (!cap) { console.log(seed, r.stop, r.error); continue; } const U = Object.values<any>(cap.units);
  console.log(seed, 'phases', [...seen].join(), 'first P' + cap.meta.active_player, 'r' + cap.meta.battle_round, 'attached:', U.filter((u) => u.attached_to).map((u) => u.meta.name + '>' + u.attached_to).join('; '), '| embarked:', U.filter((u) => u.embarked_in).map((u) => u.meta.name + '>' + u.embarked_in).join('; '), '| reserve:', U.filter((u) => u.reserve_type || u.status === 7).map((u) => u.meta.name).join('; '));
  writeFileSync(`../head/root_new_${9000 + seed}.bin`, serialize(cap)); }
