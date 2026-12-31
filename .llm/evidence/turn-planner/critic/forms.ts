import { readFileSync, appendFileSync } from 'node:fs';
import { runPlayout } from '@w40k/sim'; import { createAiGameScenario } from '@w40k/sim/ai-game'; import { nodeGameData, engineGeneratedDir } from '@w40k/sim/game-node';
const W = new URL('../../../../web/packages/', import.meta.url).pathname; const { buildNewGame } = await import(W + 'board/src/setup.ts'); const { stampProfile } = await import(W + 'whatif/scripts/exit/roots.ts');
const tables: any = { ...nodeGameData(), armyTables: JSON.parse(readFileSync(engineGeneratedDir() + 'army-40kdc.json', 'utf8')) }; const sc = await createAiGameScenario(); const T = (f: string) => ({ name: f, text: readFileSync(f + '.json', 'utf8') });
const emb = (t: string, u: string[]) => ({ type: 'DECLARE_TRANSPORT_EMBARKATION', transport_id: t, unit_ids: u, player: 2 });
const A: any = { ai: null, mega2: [emb('U_GUNWAGON_A', ['U_MEGANOBZ_A']), emb('U_GUNWAGON_B', ['U_MEGANOBZ_B'])], mega1: [emb('U_GUNWAGON_B', ['U_MEGANOBZ_A'])] };
const T1 = Date.now() + 105000; const [s0, s1, out] = [Number(process.argv[2]), Number(process.argv[3]), process.argv[4]];
for (let seed = s0; seed <= s1; seed++) for (const [k, acts] of Object.entries<any>(A)) { if (Date.now() > T1) process.exit(0);
  const g = buildNewGame(tables, { armies: { 1: T('cust'), 2: T('orks') }, dispositions: { 1: 'take_and_hold', 2: 'purge_the_foe' }, deployment: 'search_and_destroy', terrain: 'take_and_hold_vs_purge_the_foe_2', seed, playerTypes: { 1: 'AI', 2: 'AI' } }); let emb2 = '';
  const r = runPlayout(sc, stampProfile(g.state, 'fixed'), acts ? { id: k, actions: acts } as any : null, seed, 0, undefined, { startPhase: true, onAction: (s: any) => { if (!emb2 && Number(s.meta.phase) === 6) emb2 = Object.entries<any>(s.units).filter(([, u]) => u.embarked_in).map(([i, u]) => i + '>' + u.embarked_in).join() || '-'; } });
  const row = { seed, k, stop: r.stop, err: r.error?.slice(0, 160), vp: r.vp, orkMargin: r.vp[1] - r.vp[0], pointsLost: r.pointsLost, emb2 }; appendFileSync(out, JSON.stringify(row) + '\n'); if (seed === s0) console.log(JSON.stringify(row)); }
