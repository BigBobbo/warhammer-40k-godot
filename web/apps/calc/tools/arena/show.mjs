// Arena: print one game turn by turn (who moved where, shot, charged, fought, scored) - to read what a policy does.
//   node tools/arena/show.mjs --p v2 --q v1 --i 3 [--seat A] [--matchups sw-cus] [--seed 1]
import { scenario, playPair, matchup } from './run.mjs';
import { policy } from './policies.mjs';
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const cfg = { p: arg('p', 'v2'), q: arg('q', 'v1'), matchups: arg('matchups', 'sw-cus').split(','), layouts: +arg('layouts', 0), seed: +arg('seed', 1) };
const sc = scenario(+arg('i', 0), cfg), seat = arg('seat', 'A');
const P = await policy(cfg.p), Q = await policy(cfg.q);
const res = playPair(sc, P, Q, { log: true }).find(g => g.seat === seat);
const g = res.game, s = (x, n = 16) => String(x ?? '').slice(0, n);
console.log(`scenario ${sc.i}: ${sc.mu} on ${sc.layout}, missions ${sc.mission.A} / ${sc.mission.B}, first ${sc.first}; ${cfg.p} plays ${seat}`);
console.log(`final ${g.vp.A}-${g.vp.B} (prim ${g.prim.A}-${g.prim.B}, sec ${g.sec.A}-${g.sec.B}), units left ${g.units.A}-${g.units.B}`);
for (const t of g.turns) {
  console.log(`--- R${t.round} ${t.side} (${t.side === seat ? cfg.p : cfg.q})  VP ${t.vp.A}-${t.vp.B}  prim +${t.primGain}  cards ${t.cards.map(c => `${c.id} ${c.vp}`).join(', ') || '-'}  | opp cards ${t.oppCards.map(c => `${c.id} ${c.vp}`).join(', ') || '-'}  own ${Object.values(t.own).map(v => v ?? '.').join('')}`);
  if (t.moves.length) console.log('  moves:   ' + t.moves.map(m => `${s(m.name)} ${m.kind} ${Math.hypot(m.x - m.fx, m.y - m.fy).toFixed(1)}" ${s(m.label, 20)}`).join('; '));
  if (t.shots.length) console.log('  shots:   ' + t.shots.map(m => `${s(m.name)}>${s(m.tname)} ${m.dmg}${m.dead ? '†' : ''}`).join('; '));
  if (t.charges.length) console.log('  charges: ' + t.charges.map(m => `${s(m.name)}>${s(m.tname)} ${m.need}+ rolled ${m.roll} ${m.ok ? 'ok' : 'FAIL'}`).join('; '));
  if (t.fights.length) console.log('  fights:  ' + t.fights.map(m => `${m.side}:${s(m.name)}>${s(m.tname)} ${m.dmg}${m.dead ? '†' : ''}`).join('; '));
}
