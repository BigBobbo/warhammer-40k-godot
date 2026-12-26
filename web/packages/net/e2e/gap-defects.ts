// Sort a human-game gap dump (human-game.ts --active: gap-*.json.gz) into a copied GODOT DEFECT or something else.
//
//   node packages/net/e2e/gap-defects.ts <gap-*.json.gz>...
//
// For each dump, on the room's state at the gap:
//   1. the gap's own policy action, dispatched as it is (Godot-faithful and all-fixed profiles): does the ENGINE refuse
//      it (an AI decision Godot's own engine would refuse too) or accept it (the board could not express it)?
//      A reserves set-up dump holds the state after the runner's own set-up of the unit: the unit is put back in
//      reserves first.
//   2. the shadow policy (active-human.ts ShadowPolicy, a fresh memory: the run's own memory is not in the dump) asked
//      again under the faithful profile, all of FIXED_DEFECT_IDS, and each fixed defect alone: the defects whose fix
//      alone turns a refused step into a legal one name the gap.
// A gap whose action the engine accepts, and which no defect switch changes, is not a copied Godot defect (a board gap:
// the player cannot express the AI's choice; see the dump's note).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import type { State } from '@w40k/engine/core';
import { dispatch } from '@w40k/engine/core';
import { aiDataFrom } from '@w40k/ai';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { FIXED_DEFECT_IDS } from '@w40k/engine/engine';
import { ShadowPolicy } from './active-human.ts';
import { lockstepContext } from './ai-game/seat.ts';

declare const process: { argv: string[] };
type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- the dump is untyped JSON

const web = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
const tables = nodeEngineData();
const aiData = aiDataFrom(JSON.parse(readFileSync(join(web, 'packages/ai/src/data/generated/ai-data.json'), 'utf8')));
/** The engine's status of a unit in reserves. */
const IN_RESERVES = 7;

/** The room's state at the gap, with `fixed` as its rules profile (none: Godot-faithful). */
function stateAt(d: Dict, fixed: readonly string[]): Dict {
  const s = structuredClone(d.before.state) as Dict;
  const a = d.aiAction ?? {};
  // a reserves set-up dump: the runner had set the unit up (by clicks) before the dump: back in reserves
  if (a.type === 'PLACE_REINFORCEMENT' && s.units?.[a.unit_id] && s.units[a.unit_id].status !== IN_RESERVES) {
    const u = s.units[a.unit_id];
    u.status = IN_RESERVES;
    for (const k of ['moved', 'arrived_from_reserves', 'no_moves_until_charge_phase']) delete u.flags?.[k];
    for (const m of u.models ?? []) m.position = null;
  }
  if (fixed.length > 0) s.meta = { ...(s.meta ?? {}), rules_profile: { fixed: [...fixed] } };
  else if (s.meta) delete s.meta.rules_profile;
  return s;
}

for (const f of process.argv.slice(2)) {
  const d = JSON.parse(gunzipSync(readFileSync(f)).toString()) as Dict;
  const H = Number(d.human);
  const rng = d.before.rng ?? d.rng0 ?? null;
  const a = d.aiAction ?? {};
  console.log(`\n== ${f}\n   seq ${d.before.seq}, the policy's ${a.type} ${a.unit_id ?? a.actor_unit_id ?? ''}`);
  for (const [name, fixed] of [['faithful', []], ['all fixed', FIXED_DEFECT_IDS]] as Array<[string, readonly string[]]>) {
    const s = stateAt(d, fixed);
    const r = dispatch(lockstepContext(tables, s as State, rng, { aiData, seed: Number(d.inActionSeed) }, [H]), s as State, structuredClone(a));
    console.log(`   its action, dispatched (${name}): ${r.success ? 'ACCEPTED by the engine' : `refused: ${String(r.error ?? '').slice(0, 200)}`}`);
  }
  const dec = ((d.openDecisions ?? []) as Dict[]).find((x) => x.player === H);
  const ask = (fixed: readonly string[]): { sig: string; legal: boolean } => {
    const s = stateAt(d, fixed);
    const pol = new ShadowPolicy({ tables, aiData, seed: Number(d.aiSeed) + 1, seat: H, humanSeats: [H], inAction: { aiData, seed: Number(d.inActionSeed) } });
    let r = dec ? pol.answer(s as State, rng, dec as never) : null;
    if (r === null || r.actions.length === 0) r = pol.decide(s as State, rng);
    const sig = r.actions.slice(0, 3).map((x, i) => `${String(x.type)}${x.unit_id ?? x.actor_unit_id ? `:${String(x.unit_id ?? x.actor_unit_id)}` : ''}${r.refused?.[i] ? '(REFUSED)' : ''}`).join(' > ') || `(none: ${r.outcome})`;
    return { sig, legal: !(r.refused ?? []).some(Boolean) };
  };
  const faithful = ask([]);
  const all = ask(FIXED_DEFECT_IDS);
  console.log(`   the policy again (faithful): ${faithful.legal ? 'legal' : 'REFUSED'}  ${faithful.sig}`);
  console.log(`   the policy again (all fixed): ${all.legal ? 'legal' : 'REFUSED'}  ${all.sig}`);
  if (all.sig !== faithful.sig || all.legal !== faithful.legal) {
    const names: string[] = [];
    for (const id of FIXED_DEFECT_IDS) {
      const one = ask([id]);
      if (one.sig !== faithful.sig || one.legal !== faithful.legal) {
        console.log(`     fixing ${id} alone: ${one.legal ? 'legal' : 'REFUSED'}  ${one.sig}`);
        if (one.legal && !faithful.legal) names.push(id);
      }
    }
    console.log(`   => ${names.length ? `GODOT DEFECT ${names.join(' / ')} (each fix alone makes the step legal)` : 'changed by the fixes, but no single fix makes a refused step legal'}`);
  } else console.log('   => no defect switch changes the policy here (a fresh memory may not reproduce the run\'s own choice)');
}
