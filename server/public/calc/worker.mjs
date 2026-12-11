// Runs the Monte Carlo off the UI thread.
//  - single scenario: a quick pass first so the phone shows a number at once,
//    then the full run;
//  - batch (matchup grid): one result per cell, posted as each finishes;
//  - coach: the plan of a turn for the table sent (coach.mjs).
import { simulate, simulateChain } from './engine.mjs';
import { resolveScenario } from './choose.mjs';
import { forecast } from './forecast.mjs';
import { coachPlan, plainPlan } from './coach.mjs';
import { pickAssumed } from './assume.mjs';

const QUICK = 3000;


self.onmessage = (ev) => {
  const { id, scenario, trials, batch, chain } = ev.data;
  if (ev.data.coach) {
    // the coach's plan of a turn (the Board's live table): a few hundred ms for big armies, so not on the page's thread
    try { const t0 = performance.now(); const plan = plainPlan(coachPlan(ev.data.coach, ev.data.params ?? {})); self.postMessage({ id, coach: { ...plan, ms: performance.now() - t0 } }); }
    catch (err) { self.postMessage({ id, coach: { error: String(err?.stack ?? err) } }); }
    return;
  }
  if (ev.data.forecast) {
    // game VP forecast: the base plan, then each what-if
    try {
      const { base, variants } = ev.data.forecast;
      const out = { id, base: forecast(base), variants: (variants ?? []).map(v => ({ key: v.key, label: v.label, compare: !!v.compare, result: v.P ? forecast(v.P) : null })) };
      self.postMessage(out);
    } catch (err) { self.postMessage({ id, error: String(err?.stack ?? err) }); }
    return;
  }
  if (chain) {
    // the enemy's part (overwatch, fighting back) is a default matchup: its weapon choice is made here
    try {
      const pick = (sc) => (sc ? pickAssumed(sc, 2000) : { sc: null, strat: null });
      const ow = pick(chain.overwatch), back = pick(chain.back), shoot = pick(chain.shoot), fight = pick(chain.fight);
      const result = simulateChain({ ...chain, shoot: shoot.sc, fight: fight.sc, overwatch: ow.sc ? resolveScenario(ow.sc) : null, back: back.sc ? resolveScenario(back.sc) : null, trials: trials ?? 20000 });
      self.postMessage({ id, chain: true, result: { ...result, strats: { shoot: shoot.strat, fight: fight.strat, back: back.strat } } });
    }
    catch (err) { self.postMessage({ id, chain: true, error: String(err?.stack ?? err) }); }
    return;
  }
  if (batch) {
    for (const item of batch) {
      try {
        // a default matchup leaves its weapon choice to this thread (choose.mjs)
        const { sc, strat } = pickAssumed(item.scenario, trials ?? 2000);
        const r = simulate({ ...resolveScenario(sc), trials: trials ?? 2000 });
        // spread of the wounds dealt (the forecast combines several attackers on one target)
        let varW = 0;
        for (let i = 0; i < r.wounds.length; i++) varW += r.wounds[i] * (i - r.meanWounds) ** 2;
        self.postMessage({ id, key: item.key, result: {
          meanKills: r.meanKills, pWipe: r.pWipe, meanWounds: r.meanWounds, sdWounds: Math.sqrt(varW),
          totalModels: r.totalModels, totalWounds: r.totalWounds,
          meanPoints: r.meanPoints, totalPoints: r.totalPoints, groupKills: r.groupKills, strat,
        } });
      } catch (err) {
        self.postMessage({ id, key: item.key, error: String(err?.message ?? err) });
      }
    }
    self.postMessage({ id, done: true });
    return;
  }
  try {
    const full = trials ?? 20000;
    const { sc, strat } = pickAssumed(scenario, 2000);
    if (full > QUICK * 2) {
      const quick = simulate({ ...sc, trials: QUICK });
      self.postMessage({ id, final: false, result: { ...quick, strat } });
    }
    const result = simulate({ ...sc, trials: full });
    self.postMessage({ id, final: true, result: { ...result, strat } });
  } catch (err) {
    self.postMessage({ id, final: true, error: String(err?.stack ?? err) });
  }
};
