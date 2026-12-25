// LLM critic verify on Node (critic.py verify --runner node; .llm/critic-web-port.md): the
// equivalent of 40k/tests/run_ai_test_cases.sh + AISuggestionTestCases.check_case. Each case's
// save is loaded as a fresh game (the Node benchmark runner's save start: a new engine and AI
// context, the saved phase entered), the AI is asked again (requestDriverSuggestion, the case's
// focus unit) before anything is played, and the signature is compared with the case's.
//
//   node tools/ai-lab/critic-verify.ts <case.json> [...]
//
// Writes <user-data>/ai_case_results_current.json {ai_case_<id>: {pass, verdict, same, detail,
// saved_signature, current_signature, now_description, now_options}} as the Godot runner does, so
// critic.py's verify reads it unchanged, and prints a PASS / FAIL line per case.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { requestDriverSuggestion } from '@w40k/ai/suggest';
import { parseBenchArgs, playBenchGame, userDataDir } from './bench.ts';
import { describe, FORMAT, sameChoice, signature, topOptions } from './critic-case.ts';
import type { Dict } from './critic-case.ts';

/** check_case over a fresh game loaded from the case's save. */
function checkCase(casePath: string): Dict {
  let kase: Dict;
  try {
    kase = JSON.parse(readFileSync(casePath, 'utf8')) as Dict;
  } catch {
    return { pass: false, detail: `cannot read ${casePath}` };
  }
  if (String(kase.format ?? '') !== FORMAT) return { pass: false, detail: `not a ${FORMAT} file: ${casePath}` };
  const save = join(dirname(casePath), String(kase.save_file ?? ''));
  if (!existsSync(save)) return { pass: false, detail: `save file missing: ${save}` };
  // The seed the position was played with (critic-collect.ts writes it); the bench needs one.
  const seed = Math.trunc(Number(kase.seed ?? 1));
  let decision: Dict = {};
  const game = playBenchGame(parseBenchArgs([`--bench-fixture=${save}`, `--bench-seed=${seed}`]), {
    beforeStep: (_state, drv) => {
      decision = requestDriverSuggestion(drv, String(kase.focus_unit_id ?? '')).decision;
      return 'stop';
    },
  });
  if (String(game.result.status ?? '') !== 'completed') {
    return { pass: false, detail: `the save did not load as a game: ${String(game.result.status ?? '?')} ${String(game.result.note ?? game.result.error ?? '')}` };
  }
  const now = signature(decision);
  const was = (kase.signature ?? {}) as Dict;
  const same = sameChoice(was, now);
  const verdict = String(kase.verdict ?? 'good');
  const ok = verdict === 'good' ? same : !same;
  let detail = `${verdict.toUpperCase()} case ${String(kase.id ?? '')}: AI ${same ? 'still chooses the same' : 'now chooses differently'} — saved: ${String(kase.suggestion ?? '')} | now: ${String(decision._ai_description ?? decision.type ?? '(nothing)')}`;
  if (String(kase.note ?? '') !== '') detail += ` | note: ${String(kase.note)}`;
  return { pass: ok, verdict, same, detail, saved_signature: was, current_signature: now, now_description: describe(decision), now_options: topOptions(decision, 4) };
}

const cases = process.argv.slice(2);
if (cases.length === 0) {
  console.error('usage: critic-verify.ts <case.json> [...]');
  process.exit(2);
}
const results: Dict = {};
for (const p of cases) {
  let id = p;
  try {
    id = String((JSON.parse(readFileSync(p, 'utf8')) as Dict).id ?? p);
  } catch {
    // reported by checkCase
  }
  const r = checkCase(p);
  results[`ai_case_${id}`] = r;
  console.log(`AISuggestionTestCases: ${r.pass === true ? 'PASS' : 'FAIL'} ${String(r.detail ?? '')}`);
}
const out = join(userDataDir(), 'ai_case_results_current.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(results, null, 2));
const fails = Object.values(results).filter((r) => (r as Dict).pass !== true).length;
console.log(`AI test cases (${cases.length}): ${cases.length - fails} passed, ${fails} failed -> ${out}`);
process.exitCode = fails > 0 ? 1 : 0;
