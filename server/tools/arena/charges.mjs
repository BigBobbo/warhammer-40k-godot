// Arena diagnostic: how a policy charges - one unit at a time, or several on one target in the same turn (the
// "go turn" of staging, coach.mjs P.alpha) - and how many of its melee units are destroyed before they ever charge.
//   node tools/arena/charges.mjs --p v2 --q berserk --pairs 20 [--matchups sw-cus] [--seed 1]
import * as L from './lib.mjs';
import { policy } from './policies.mjs';
import { scenario, matchup } from './run.mjs';
import * as AR from '../../public/calc/arena.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const cfg = { p: arg('p', 'v2'), q: arg('q', 'berserk'), pairs: +arg('pairs', 20), matchups: arg('matchups', 'sw-cus').split(','), layouts: 0, seed: +arg('seed', 1) };
const P = await policy(cfg.p), Q = await policy(cfg.q);
const tot = { ow: 0, owDmg: 0, hi: 0, hiOk: 0, turns: 0, chargeTurns: 0, declared: 0, made: 0, groupTurns: 0, groupUnits: 0, soloMade: 0, melee: 0, lostUncharged: 0, lostCharged: 0, kills: 0, killsByGroup: 0, games: 0, wins: 0, overrun: 0, overrunKill: 0, cons: 0, consInto: 0, alt: 0, theirOverrun: 0 };
for (let i = 0; i < cfg.pairs; i++) {
  const sc = scenario(i, cfg), m = matchup(sc.mu), table = L.tableGeo(sc.layout, sc.zoneA);
  for (const seat of ['A', 'B']) {
    const pol = seat === 'A' ? { A: P, B: Q } : { A: Q, B: P };
    const rnd = (await import('../../public/calc/forecast.mjs')).mulberry32(sc.depSeed);
    const dep = { A: (pol.A.deploy ?? AR.autoDeploy)(m.units.A, 'A', table, rnd, { pair: m.pair }), B: (pol.B.deploy ?? AR.autoDeploy)(m.units.B, 'B', table, rnd, { pair: m.pair }) };
    const g = AR.playGame({ ...dep, pair: m.pair, objs: table.objs, geo: table.geo, first: sc.first, mission: sc.mission }, pol, { seed: sc.dice, log: true, strats: arg('strats', '1') !== '0', fight11: arg('fight11', '1') !== '0', rollFirst: arg('rollfirst', '1') !== '0' });
    tot.games++; if (g.winner === seat) tot.wins++;
    const melee = new Set(m.units[seat].filter(u => u.melee).map(u => u.key)), charged = new Set();
    tot.melee += melee.size;
    for (const t of g.turns) {
      if (t.side === seat) {
        tot.turns++;
        const ch = t.charges ?? [], ok = ch.filter(c => c.ok);
        tot.declared += ch.length; tot.made += ok.length;
        if (ch.length) tot.chargeTurns++;
        for (const c of ok) charged.add(c.unit);
        const byT = new Map();
        for (const c of ok) byT.set(c.target, (byT.get(c.target) ?? 0) + 1);
        const groups = [...byT.values()].filter(n => n >= 2);
        if (groups.length) { tot.groupTurns++; tot.groupUnits += groups.reduce((a, n) => a + n, 0); }
        tot.soloMade += [...byT.values()].filter(n => n === 1).length;
        for (const x of t.strats ?? []) if (x.side !== seat) { if (x.kind === 'overwatch') { tot.ow++; tot.owDmg += x.dmg; } else { tot.hi++; if (x.ok) tot.hiOk++; } }
        for (const k of t.kills ?? []) { tot.kills++; if ((byT.get(k.key) ?? 0) >= 2) tot.killsByGroup++; }
        tot.alt += ok.filter(c => c.planned).length;
        for (const f of t.fights ?? []) if (f.overrun) { if (f.side === seat) { tot.overrun++; if (f.dead) tot.overrunKill++; } else tot.theirOverrun++; }
        for (const c of t.consolidations ?? []) if (c.side === seat) { tot.cons++; if (c.into) tot.consInto++; }
      } else {
        // what they destroy in their turn (and what fights back in mine is in my turn's lost)
        for (const k of t.kills ?? []) if (melee.has(k.key)) { if (charged.has(k.key)) tot.lostCharged++; else tot.lostUncharged++; }
      }
      if (t.side === seat) for (const k of t.lost ?? []) if (melee.has(k.key)) { if (charged.has(k.key)) tot.lostCharged++; else tot.lostUncharged++; }
    }
  }
}
const pc = (a, b) => `${(100 * a / Math.max(1, b)).toFixed(1)}%`;
console.log(`${cfg.p} vs ${cfg.q}: ${tot.games} games, wins ${pc(tot.wins, tot.games)}`);
console.log(`  charges declared ${tot.declared}, made ${tot.made} (${pc(tot.made, tot.declared)}); turns with a charge ${pc(tot.chargeTurns, tot.turns)}`);
console.log(`  charges that went in alone: ${tot.soloMade}; turns with 2+ units in on one target: ${tot.groupTurns} (${tot.groupUnits} units, ${pc(tot.groupUnits, tot.made)} of charges made)`);
console.log(`  kills in my turns ${tot.kills}, by a target 2+ units charged ${tot.killsByGroup}`);
console.log(`  against me: Overwatch ${tot.ow} (${(tot.owDmg / Math.max(1, tot.ow)).toFixed(1)} wounds each), Heroic Intervention ${tot.hi} (${tot.hiOk} made)`);
console.log(`  11e: charges made into another target than planned (roll first) ${tot.alt}; my overrun fights ${tot.overrun} (${tot.overrunKill} destroyed it), theirs in my turns ${tot.theirOverrun}; consolidations ${tot.cons} (${tot.consInto} into a unit)`);
console.log(`  melee units ${tot.melee}: destroyed before they ever charged ${tot.lostUncharged} (${pc(tot.lostUncharged, tot.melee)}), after ${tot.lostCharged} (${pc(tot.lostCharged, tot.melee)})`);
