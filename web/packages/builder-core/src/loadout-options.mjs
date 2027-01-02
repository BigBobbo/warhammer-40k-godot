// What a datasheet's wargear options allow together. The dataset checks a single-model unit weapon by weapon (each within
// its own minimum and maximum), so two alternatives of one "replace X with one of the following" could both be taken: a
// Telemon with a desolator AND a storm cannon. Here the options are followed as written, from the default loadout.
//
// Only "more than the options allow" is decided here; a weapon missing is unreplacedRemovals' business (store.js). Where the
// data leaves room, the reading is generous: a legal list must never be refused.

// ids of one item are not always spelled alike in an option and in a loadout ("kustom-choppa" / "kustom-choppa-boyz")
const sameItem = (a, b) => a === b || a.startsWith(`${b}-`) || b.startsWith(`${a}-`);
const branchesOf = (o) => ((o.replacement ?? []).length ? [o.replacement] : (o.replacement_choice ?? []).filter((b) => b.length));
/** Beyond this many loadouts nothing is decided (and nothing refused). */
const LIMIT = 100000;

/** How many times the option may be taken in a unit of `modelCount`. */
export function optionUses(option, data, modelCount) {
  const c = option.model_constraint ?? {};
  const named = c.model_name && data.comp?.models?.find((m) => m.name === c.model_name);
  const models = named ? Math.min(modelCount, named.max ?? modelCount) : modelCount;
  const top = c.max ?? c.max_count ?? option.max_count;
  if (c.per_n_models) return Math.floor(modelCount / c.per_n_models) * (top ?? 1);
  if (top !== undefined) return top;
  if (c.any_number) return models;
  // "All models can each have ..." comes with no constraint; so does a record with neither text nor constraint
  return !option.rules_text || /\beach\b|all models|any number/i.test(option.rules_text) ? models : 1;
}

/** Options that give what another takes come first. */
function inOrder(options) {
  const left = [...options];
  const out = [];
  while (left.length) {
    const i = left.findIndex((o) => !left.some((p) => p !== o && p.branches.some((b) => b.some((id) => o.replaces.some((r) => sameItem(r, id))))));
    out.push(...left.splice(Math.max(0, i), 1));
  }
  return out;
}

const keyOf = (m) => [...m].filter(([, n]) => n > 0).map(([id, n]) => `${id}:${n}`).sort().join();

/** Every loadout the options lead to from `base`; null: too many to follow. `keep`: how much of an item is worth telling apart. */
function loadouts(data, modelCount, base, keep = null) {
  const options = inOrder((data.options ?? []).map((o) => ({ replaces: o.replaces ?? [], branches: branchesOf(o), uses: optionUses(o, data, modelCount) })));
  const taken = options.flatMap((o) => o.replaces);
  const trim = (m) => {
    // what no option takes away again is only worth counting as far as it is asked about
    if (keep) for (const [id, n] of m) if (!taken.some((r) => sameItem(r, id)) && n > (keep.get(id) ?? 0)) m.set(id, keep.get(id) ?? 0);
    return m;
  };
  const all = new Map([[keyOf(base), new Map(base)]]);
  for (const o of options) {
    let front = [...all.values()];
    for (let use = 0; use < o.uses && front.length; use++) {
      const next = [];
      for (const m of front) {
        const after = new Map(m);
        const had = o.replaces.every((r) => {
          const id = [...after.keys()].find((k) => sameItem(k, r) && after.get(k) > 0);
          if (id === undefined) return false;
          after.set(id, after.get(id) - 1);
          return true;
        });
        if (!had) continue;
        for (const branch of o.branches.length ? o.branches : [[]]) {
          const got = new Map(after);
          for (const id of branch) got.set(id, (got.get(id) ?? 0) + 1);
          const k = keyOf(trim(got));
          if (!all.has(k)) { all.set(k, got); next.push(got); }
        }
      }
      if (all.size > LIMIT) return null;
      front = next;
    }
  }
  return [...all.values()];
}

const decides = (data) => !data.comp?.models?.some((m) => m.loadout_variants?.length);

const known = new Map();
/** Is `counts` more than the options allow, from `base` (the default loadout of a unit of this size)? */
export function exceedsOptions(data, modelCount, base, counts) {
  if (!decides(data)) return false;
  // an item only a shared allowance gives is counted against that allowance, not here
  const optional = new Set((data.options ?? []).flatMap((o) => branchesOf(o).flat()));
  const budget = new Set((data.raw.wargear_budgets ?? []).flatMap((b) => b.items ?? []).filter((id) => !optional.has(id) && !base.has(id)));
  const want = new Map([...counts].filter(([id, n]) => n > 0 && !budget.has(id)));
  if ([...want].every(([id, n]) => n <= (base.get(id) ?? 0))) return false;
  const key = `${data.factionId}|${data.raw.id}|${modelCount}|${keyOf(want)}`;
  let r = known.get(key);
  if (r === undefined) {
    const all = loadouts(data, modelCount, base, want);
    const has = (m, id) => m.get(id) ?? [...m].reduce((a, [k, n]) => a + (sameItem(k, id) ? n : 0), 0);
    r = all !== null && !all.some((m) => [...want].every(([id, n]) => has(m, id) >= n));
    if (known.size > 5000) known.clear();
    known.set(key, r);
  }
  return r;
}

/**
 * The loadout the options allow that has `weaponId` as close to `asked` as can be (not above it) and is otherwise closest to
 * `before`: what a step of the stepper should give when simply adding it would be more than the datasheet allows.
 */
export function nearestAllowed(data, modelCount, base, before, weaponId, asked) {
  const all = decides(data) ? loadouts(data, modelCount, base) : null;
  let best = null;
  let score = [-1, Infinity];
  for (const m of all ?? []) {
    const n = m.get(weaponId) ?? 0;
    if (n > asked || n < score[0]) continue;
    let apart = 0;
    for (const id of new Set([...m.keys(), ...before.keys()])) if (id !== weaponId) apart += Math.abs((m.get(id) ?? 0) - (before.get(id) ?? 0));
    if (n > score[0] || apart < score[1]) { best = m; score = [n, apart]; }
  }
  return best;
}
