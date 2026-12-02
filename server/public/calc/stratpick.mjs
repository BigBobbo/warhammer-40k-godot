// Which stratagems to suggest for an attack (the Board's 💡 line): pure helpers, so they can be tested headless.
// The odds themselves come from the engine (app.js boardStratHints runs the batches).

/** Is the attack with the stratagem worth a mention against the attack without? b, r: { pWipe, meanWounds }.
 * Worth it: 5 points more likely to destroy the target, or a wound more and 15% more damage. */
export function worthIt(b, r) {
  const dP = r.pWipe - b.pWipe, dW = r.meanWounds - b.meanWounds;
  return { ok: dP >= 0.05 - 1e-9 || (dW >= 1 - 1e-9 && dW >= 0.15 * Math.max(1, b.meanWounds) - 1e-9), score: dP * 100 + dW };
}

/**
 * One stratagem per attacking unit, each stratagem once (15.01): the unit whose best helps most picks first, and a
 * unit whose best is already taken takes its next best. perUnit: [[{ skey, score, ... }, ...] per unit] (score > 0).
 * -> the picks, one per unit that has one left (fewer than two: no combination).
 */
export function pickCombo(perUnit) {
  const lists = perUnit.filter(l => l?.length).map(l => [...l].sort((p, q) => q.score - p.score)).sort((p, q) => q[0].score - p[0].score);
  const pick = [], used = new Set();
  for (const list of lists) {
    const x = list.find(y => !used.has(y.skey));
    if (x) { used.add(x.skey); pick.push(x); }
  }
  return pick;
}

/** Show the combination only when it is worth it and beats the best single stratagem by a margin. */
export function comboBeats(base, withAll, bestSingleScore = null) {
  const w = worthIt(base, withAll);
  return w.ok && (bestSingleScore == null || w.score > bestSingleScore + 0.5) ? w : null;
}
