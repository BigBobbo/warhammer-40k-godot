// AISuggestionTestCases.gd (40k/scripts) for the LLM critic's Node collect / verify: the case
// format, the decision signature, main records, top options, the game version.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from './bench.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped Godot decision / case JSON
export type Dict = { [key: string]: any };

export const FORMAT = 'wh40k_ai_test_case';
const ID_FIELDS = ['unit_id', 'actor_unit_id', 'target_unit_id', 'character_id', 'bodyguard_id', 'weapon_id', 'stratagem_id'];
/** AISuggestionTestCases.SIDE_RECORD_TYPES: side decisions weighed on the way to the real one. */
const SIDE_RECORD_TYPES = ['proactive_stratagem', 'window_rule', 'rule_based', 'disembark_check'];

/** snappedf(v, step) */
export function snapped(v: number, step: number): number {
  const d = step === 0.1 ? 1 : 2;
  return Number((Math.floor(v / step + 0.5) * step).toFixed(d));
}

/** GDScript roundi: half away from zero. */
const roundi = (v: number): number => (v < 0 ? -Math.round(-v) : Math.round(v));

export function mainRecords(decision: Dict): Dict[] {
  return ((decision._ai_decision_records ?? []) as Dict[]).filter((r) => !SIDE_RECORD_TYPES.includes(String(r.decision_type ?? '')));
}

function choiceId(cand: Dict): string {
  if (String(cand.key ?? '') !== '') return `key:${String(cand.key)}`;
  const pos = cand.pos;
  if (Array.isArray(pos) && pos.length === 2) return `pos:${roundi(Number(pos[0]))},${roundi(Number(pos[1]))}`;
  return `desc:${String(cand.description ?? '')}`;
}

export function signature(decision: Dict): Dict {
  const sig: Dict = { type: String(decision.type ?? '') };
  for (const f of ID_FIELDS) if (f in decision && String(decision[f]) !== '') sig[f] = String(decision[f]);
  const t = decision.payload?.target_unit_ids;
  if (Array.isArray(t) && t.length > 0) sig.targets = [...t].map(String).sort().join(',');
  const recs = mainRecords(decision);
  if (recs.length > 0) {
    const rec = recs[0];
    const cands = (rec.candidates ?? []) as Dict[];
    const ci = Math.trunc(Number(rec.chosen_index ?? -1));
    if (ci >= 0 && ci < cands.length) {
      sig.decision = String(rec.decision_type ?? '');
      sig.choice = choiceId(cands[ci]);
    }
  }
  return sig;
}

export function sameChoice(a: Dict, b: Dict): boolean {
  for (const k of Object.keys(a)) if (String(a[k]) !== String(b[k] ?? '')) return false;
  for (const k of Object.keys(b)) if (!(k in a)) return false;
  return true;
}

/** The main record's candidates, best score first, and the picked one. */
export function rankedOptions(decision: Dict): { sorted: Dict[]; picked: Dict | null; total: number } {
  const recs = mainRecords(decision);
  if (recs.length === 0) return { sorted: [], picked: null, total: 0 };
  const cands = (recs[0].candidates ?? []) as Dict[];
  const ci = Math.trunc(Number(recs[0].chosen_index ?? -1));
  const picked = ci >= 0 && ci < cands.length ? cands[ci] : null;
  const sorted = [...cands].sort((x, y) => Number(y.score ?? 0) - Number(x.score ?? 0));
  return { sorted, picked, total: cands.length };
}

/** AISuggestionTestCases._top_options */
export function topOptions(decision: Dict, n: number): Dict[] {
  const { sorted, picked } = rankedOptions(decision);
  return sorted.slice(0, n).map((c) => ({ option: String(c.description ?? ''), score: snapped(Number(c.score ?? 0), 0.01), picked: c === picked }));
}

export function describe(decision: Dict): string {
  return String(decision._ai_description ?? decision.type ?? '');
}

/** AISuggestionTestCases._game_version: the newest release in 40k/data/version_history.json. */
export function gameVersion(): string {
  const p = join(REPO, '40k/data/version_history.json');
  if (!existsSync(p)) return '';
  try {
    const d = JSON.parse(readFileSync(p, 'utf8')) as Dict;
    return String(d.releases?.[0]?.version ?? '');
  } catch {
    return '';
  }
}

/** Time.get_datetime_string_from_system(false, true): local "YYYY-MM-DD HH:MM:SS". */
export function localDateTime(d = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
