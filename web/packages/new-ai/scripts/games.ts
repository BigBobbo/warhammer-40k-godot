// Watch the new AI play in the terminal: node scripts/games.ts [board A|B|C] [first custodes|orks] [seed] [--steps]
import { playGame } from '../test/support/play.ts';
import type { ArmyId, BoardId } from '../test/support/game.ts';

const [board = 'A', first = 'custodes', seed = '1'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const steps = process.argv.includes('--steps');
let last = '';
const r = playGame({ board: board as BoardId, first: first as ArmyId, seed: Number(seed) }, {
  limit: Number(process.argv.find((a) => a.startsWith('--limit='))?.slice(8) ?? 6000),
  onStep: steps ? (seat, s, room) => {
    const m = room.state.meta as Record<string, unknown>;
    const head = `round ${String(m.battle_round)} phase ${String(m.phase)} turn of ${String(m.active_player)}`;
    if (head !== last) console.log(`\n== ${head}  VP ${[1, 2].map((p) => String((room.state.players as Record<string, { vp?: number }>)[String(p)]?.vp ?? 0)).join('–')}`);
    last = head;
    console.log(`  P${seat} [${s.by}] ${s.label} (${(s.chance * 100).toFixed(1)}%)${s.fallback ? ' FALLBACK' : ''}`);
  } : undefined,
  onSend: steps ? (seat, a, _b, _r, ok, why) => { if (!ok) console.log(`  !! P${seat} ${String(a.type)} refused: ${why}`); } : undefined,
});
const count = (l: string[]): [string, number][] => Object.entries(l.reduce<Record<string, number>>((m, x) => { const k = x.replace(/\d+(\.\d+)?/g, '#'); m[k] = (m[k] ?? 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]).slice(0, 15);
console.log(`${board} ${first} seed ${seed}: ${r.ended ? 'complete' : 'NOT COMPLETE'} round ${r.round}, VP ${r.vp[1]}–${r.vp[2]}, ${r.actions} actions, ${r.seconds.toFixed(1)}s, fallbacks ${r.stats[1].fallbacks}/${r.stats[2].fallbacks}, refused by the game ${r.stats[1].refused.length}/${r.stats[2].refused.length}`);
if (!r.ended) console.log('waiting on', r.room.waitingOn(), JSON.stringify(r.room.openDecisions()).slice(0, 500), 'phase', (r.room.state.meta as Record<string, unknown>).phase);
for (const s of [...r.stats[1].refused, ...r.stats[2].refused].slice(0, 20)) console.log('  refused:', s);
for (const [k, n] of count(r.turnedDown)) console.log(`  turned down ×${n}: ${k}`);
