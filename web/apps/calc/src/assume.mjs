// The "Assume" setting's best stratagem (1.215.0), run in the worker: app.js builds a default matchup with
// sc.alts when the attacker's side is set to 'max' (all abilities + best stratagem).
import { simulate } from './engine.mjs';
import { resolveScenario } from './choose.mjs';

/**
 * The "Assume" setting's best stratagem (app.js, level 'max'): sc.alts = [{ strat, attackers }], the attack once more
 * with each stratagem the unit can use. Each is run briefly (same seed: the same dice for all) and the one that
 * removes most wounds is kept - or none, when no stratagem adds anything. -> { sc (no alts), strat | null }
 */
export function pickAssumed(sc, trials = 2000) {
  if (!sc?.alts?.length) return { sc, strat: null };
  const { alts, ...base } = sc;
  const quick = Math.max(150, Math.min(500, Math.round(trials / 5)));
  const score = (s) => { const r = simulate({ ...resolveScenario(s), trials: quick }); return r.meanWounds + r.pWipe * 0.01; };
  let best = { sc: base, strat: null, v: score(base) };
  for (const a of alts) {
    const s = { ...base, attackers: a.attackers };
    const v = score(s);
    // (a stratagem must add something to be assumed: 1% of a wound over the attack without one)
    if (v > best.v + 0.01) best = { sc: s, strat: a.strat, v };
  }
  return { sc: best.sc, strat: best.strat };
}
