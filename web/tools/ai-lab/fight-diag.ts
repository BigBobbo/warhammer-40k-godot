// Where the points go: every wound lost, by round, phase, whose turn and victim, and what each charge gave and cost.
// node fight-diag.ts <orkSeat 1|2> <seed> <disposition,disposition> <layout> [rules profile]   (prints one JSON object)
import { parseBenchArgs, playBenchGame } from './bench.ts';

type D = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- game state JSON
const [seat, seed, disp, layout, rules] = process.argv.slice(2) as string[];
const ork = Number(seat);
const args = parseBenchArgs(['--ai-benchmark', `--bench-fixture=${ork === 1 ? 'asym_orks_custodes_2000_predeploy' : 'asym_2000_predeploy'}`,
  `--bench-seed=${seed}`, '--bench-11e', `--bench-dispositions=${disp}`, `--bench-layout=${layout}`, `--bench-rules-profile=${rules ?? 'fixed'}`]);

const pointsLeft = (u: D): number => {
  let total = 0, left = 0;
  for (const m of u.models ?? []) {
    const w = Number(m.wounds ?? 1);
    total += w;
    if (m.alive ?? true) left += Math.max(0, Math.min(Number(m.current_wounds ?? w), w));
  }
  return total > 0 ? (Number(u.meta?.points ?? 0) * left) / total : 0;
};
const all = (s: D): Map<string, number> => new Map(Object.values<D>(s.units).map((u) => [u.id, pointsLeft(u)]));

/** The unit named by the last action of the step that made the loss (the fighter, the shooter). */
let lastAction: D = {};
const byWhom = (s: D): string => {
  const a = lastAction, p = a.payload ?? {};
  const u = s.units[String(p.shooter_unit_id ?? a.actor_unit_id ?? a.unit_id ?? p.unit_id ?? '')];
  return u ? `${u.meta.name}/${u.owner}` : `?${a.type}`;
};
const losses: D[] = [], charges: D[] = [];
let prev: Map<string, number> | null = null, prevAt: D = {};
let fight: { key: string; start: Map<string, number>; chargers: D[] } | null = null;
const closeFight = (now: Map<string, number>): void => {
  if (fight === null) return;
  for (const ch of fight.chargers) {
    const lost = (id: string): number => (fight!.start.get(id) ?? 0) - (now.get(id) ?? 0);
    charges.push({ ...ch, dealt: ch.targets.reduce((t: number, id: string) => t + lost(id), 0), cost: lost(ch.id) });
  }
  fight = null;
};
const g = playBenchGame(args, {
  log: () => {},
  onAction: (a: D) => {
    if (a.actor_unit_id ?? a.unit_id ?? a.payload?.shooter_unit_id ?? a.payload?.unit_id) lastAction = a;
  },
  beforeStep: (s: D) => {
    const now = all(s), at = { r: s.meta.battle_round, ph: s.meta.phase, p: s.meta.active_player };
    if (prev !== null) for (const [id, pts] of now) {
      const lost = (prev.get(id) ?? pts) - pts;
      if (lost > 1e-6) losses.push({ ...prevAt, by: byWhom(s), id, n: s.units[id].meta.name, ow: s.units[id].owner, lost });
    }
    const key = `${at.r}/${at.p}`;
    if (fight !== null && (fight.key !== key || at.ph !== 10)) closeFight(now);
    if (at.ph === 10 && fight === null) {
      const chargers = Object.values<D>(s.units).filter((u) => u.flags?.charged_this_turn && u.owner === at.p).map((u) => ({
        ...at, id: u.id, n: u.meta.name, ow: u.owner, before: now.get(u.id), wasFull: u.meta.points,
        targets: Object.values<D>(s.units).filter((t) => t.owner !== u.owner && t.models.some((m: D) => m.alive !== false && m.position
          && u.models.some((q: D) => q.alive !== false && q.position && Math.hypot(m.position.x - q.position.x, m.position.y - q.position.y) / 40
            <= 2 + (Number(m.base_mm) + Number(q.base_mm)) / 50.8))).map((t) => t.id),
      }));
      for (const c of chargers) c.tn = c.targets.map((id: string) => s.units[id].meta.name);
      fight = { key, start: now, chargers };
    }
    prev = now;
    prevAt = at;
  },
} as never) as D;
const r = g.result;
console.log(JSON.stringify({ seat: ork, seed, status: r.status, vp: r.vp, losses, charges }));
