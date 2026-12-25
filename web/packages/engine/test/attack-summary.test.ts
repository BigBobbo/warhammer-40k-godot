// attackSummary (src/attack/summary.ts) against Godot: for every 11e attack golden
// (godot-attack-goldens-11e: Godot's real RulesEngine.resolve_shoot /
// resolve_melee_attacks), the summary computed on the golden's input board must
// equal the dice-independent fields of the dice blocks Godot recorded for that
// attack — the modifiers the pipeline actually applied: hit threshold and bits,
// critical thresholds, Lethal / Sustained / Rapid Fire / Heavy / Indirect / Blast
// / Conversion, the wound threshold, net modifier and bits, Twin-linked /
// Devastating / Anti, the modifier ledgers, and the save stage's AP, Sv, needed
// roll and invulnerable choice. And the summary never writes the board it is given.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { applyStateChanges, applyStrictOps, cloneValue } from '../src/core/diff.ts';
import { dispatch } from '../src/core/pipeline.ts';
import { attackSummary, attackSummaryFor } from '../src/attack/summary.ts';
import type { AttackSummary } from '../src/attack/summary.ts';
import { fromBundle } from '../src/replay/source.ts';
import type { ReplayStep } from '../src/replay/source.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { nodeTokenStamper } from '../src/replay/godot-ui-effects.ts';
import { caseEnv } from './support/attack-goldens.ts';

type O = { [k: string]: any };
const G = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-attack-goldens-11e.json.gz', import.meta.url))).toString('utf8')) as O;
const CASES: O[] = [...G.matrix, ...G.abilities, ...G.iss041b.cases.filter((c: O) => c.rng)];

const HIT_KEYS = ['threshold', 'critical_hit_threshold', 'modifiers_applied', 'lethal_hits_weapon', 'sustained_hits_weapon', 'sustained_hits_value', 'sustained_hits_is_dice', 'rapid_fire_value', 'models_in_half_range', 'heavy_bonus_applied', 'indirect_fire_applied', 'bgnt_penalty_applied', 'conversion_active', 'blast_weapon', 'modifier_ledger', 'precision_weapon', 'weapon'];
const WOUND_KEYS = ['threshold', 'critical_wound_threshold', 'wound_modifier_net', 'wound_modifiers_applied', 'twin_linked_weapon', 'devastating_wounds_weapon', 'anti_keyword_active', 'lethal_hits_weapon', 'modifier_ledger', 'strength', 'toughness'];
// The summary reads the STAGED (human player) copy; the goldens record Godot's AUTO copy. The two Godot copies write
// one ledger detail differently (re-roll "all" hits: staged "re-roll all hit rolls", RulesEngine.gd:2591; auto
// "granted by an ability or Stratagem"), so ledger entries are compared on source / kind / effect, and the detail
// text too except for that one documented staged-only text.
const STAGED_ONLY_DETAIL = new Set(['re-roll all hit rolls']);
const ledger = (l: unknown): unknown => Array.isArray(l) ? l.map((e: O) => ({ source: e.source, kind: e.kind, effect: e.effect, detail: STAGED_ONLY_DETAIL.has(e.detail) ? '(staged copy)' : e.detail })) : l;
const pick = (b: O | undefined, keys: string[]): O => Object.fromEntries(keys.filter((k) => b !== undefined && k in b).map((k) => [k, k === 'modifier_ledger' ? ledger(b![k]) : b![k]]));
const block = (dice: O[], re: RegExp): O | undefined => dice.find((d) => re.test(String(d.context ?? '')));

// A dice-dependent ledger line: Magna Imperator / Power of the Machine Spirit re-roll ONE hit / wound roll and note
// "one hit roll re-rolled (x -> y)" / "one wound roll re-rolled (x -> y)" (RulesEngine.gd cus11e_magna_reroll_hit and
// its wound twin) only once the dice are rolled. Godot's own dice-independent summary (RulesEngine.preview_attack)
// shows no such line, so the summary has none and the pipeline block's copy is masked (g118, Custodes).
const ROLLED_REROLL = /^one (hit|wound) roll re-rolled \(\d+ -> \d+\)$/;
function maskRolledRerolls(b: O): void {
  if (Array.isArray(b.modifier_ledger)) b.modifier_ledger = (b.modifier_ledger as O[]).filter((e) => !(e.effect === 'reroll_failed' && ROLLED_REROLL.test(String(e.detail))));
}

type Counts = { cases: number; hit: number; wound: number; save: number; none?: number; torrent?: number };

/** The summary `s` against the dice blocks `gd` the pipeline wrote for the same attack (throws on the first difference). */
function checkBlocks(s: AttackSummary, gd: O[], key: string, melee: boolean, n: Counts): void {
  const gh = block(gd, /^(to_hit|hit_roll_melee)$/);
  if (gh === undefined) return;
  assert.ok(s.ok, `${key}: summary ok (${s.reason ?? ''})`);
  const sh = block(s.dice, /^(to_hit|hit_roll_melee)$/);
  const hk = HIT_KEYS.filter((k) => k !== 'weapon' || melee);
  const ghp = pick(gh, hk);
  // the auto copy's text for the same rule, mapped as above
  if (Array.isArray(ghp.modifier_ledger) && (sh?.modifier_ledger ?? []).some((e: O) => STAGED_ONLY_DETAIL.has(e.detail))) for (const e of ghp.modifier_ledger as O[]) if (e.effect === 'reroll_failed' && e.detail === 'granted by an ability or Stratagem') e.detail = '(staged copy)';
  maskRolledRerolls(ghp);
  const shp = pick(sh, hk);
  // The shown hit threshold is the MAJORITY per-attack BS (RulesEngine.gd:2134 _hit_threshold_display). With a random
  // attack count (dice notation) and per-attack BS that differ ("mixed", e.g. some target models in cover) the
  // majority depends on the rolled count, so there only the notes are dice-independent.
  if (/mixed/.test(String(ghp.threshold)) && /D/i.test(s.attacks.notation)) {
    const notes = (t: unknown): string => String(t).replace(/^[0-9]+\+\s*/, '');
    shp.threshold = notes(shp.threshold);
    ghp.threshold = notes(ghp.threshold);
  }
  assert.deepEqual(shp, ghp, `${key}: hit block`);
  n.hit++;
  // the structured fields are the block's
  assert.equal(s.hit.critical_threshold, gh.critical_hit_threshold ?? s.hit.critical_threshold, `${key}: hit.critical_threshold`);
  if ('modifiers_applied' in gh) assert.equal(s.hit.bits, gh.modifiers_applied, `${key}: hit.bits`);
  checkWoundSave(s, gd, key, n);
}

/** The wound and save stages of `s` against the pipeline's blocks `gd` (after its hit stage, or with none for TORRENT). */
function checkWoundSave(s: AttackSummary, gd: O[], key: string, n: Counts): void {
  const gw = block(gd, /^(to_wound|wound_roll_melee)$/);
  if (gw === undefined) return;
  const sw = block(s.dice, /^(to_wound|wound_roll_melee)$/);
  const gwp = pick(gw, WOUND_KEYS);
  maskRolledRerolls(gwp);
  assert.deepEqual(pick(sw, WOUND_KEYS), gwp, `${key}: wound block`);
  assert.equal(s.wound.critical_threshold, gw.critical_wound_threshold, `${key}: wound.critical_threshold`);
  assert.equal(s.wound.modifier, gw.wound_modifier_net, `${key}: wound.modifier`);
  n.wound++;
  const gs = block(gd, /^(save|save_roll)$/);
  if (gs === undefined) return;
  assert.ok(s.save.reached, `${key}: save stage reached`);
  assert.equal(s.save.ap, gs.ap, `${key}: AP`);
  const first = s.save.profiles[0];
  assert.equal(`${s.save.base_save}+`, gs.sv, `${key}: Sv`);
  assert.equal(`${first.needed}+`, gs.threshold, `${key}: save needed`);
  assert.equal(first.using_invuln, gs.using_invuln, `${key}: invulnerable`);
  n.save++;
}

test('attackSummary equals the modifiers Godot applied in every 11e attack golden (hit / wound / save blocks)', () => {
  const failures: string[] = [];
  const n: Counts = { cases: 0, hit: 0, wound: 0, save: 0 };
  for (const c of CASES) {
    const a = c.input.action as O;
    if (a.type !== 'SHOOT' && a.type !== 'FIGHT') continue;
    const melee = a.type === 'FIGHT';
    const asg = (a.payload?.assignments ?? []) as O[];
    if (asg.length !== 1) continue;
    n.cases++;
    try {
      const board = cloneValue(c.input.board) as O;
      const env = caseEnv(c, board);
      const before = JSON.stringify(board);
      const g = asg[0];
      const s = attackSummary(env, String(a.actor_unit_id), String(melee ? g.target : g.target_unit_id), String(melee ? g.weapon : g.weapon_id), board, { melee, modelIds: (melee ? g.models : g.model_ids) as string[], assignment: g.shooting_type === undefined ? undefined : { shooting_type: g.shooting_type } });
      assert.equal(JSON.stringify(board), before, `${c.key}: the board is not written`);
      checkBlocks(s, c.output.dice as O[], String(c.key), melee, n);
    } catch (e) {
      failures.push(String((e as Error).message).split('\n').slice(0, 14).join('\n'));
    }
  }
  assert.deepEqual(failures.slice(0, 4), [], `${failures.length} of ${n.cases} cases differ`);
  assert.ok(n.cases >= 430 && n.hit >= 400 && n.wound >= 300 && n.save >= 200, JSON.stringify(n));
  console.log(`attack summary oracle: ${JSON.stringify(n)}`);
});

// Recorded games (codex armies with their hooks live: Custodes ka'tah, Space Wolves / Space Marines doctrines and
// rules, Ork Waaagh! ...). For every recorded SHOOT, the engine dispatches the recorded action on the recording's own
// state before it (the AI window decisions and RulesEngine seed counter positioned at that step), and must reproduce
// the recorded units (so its dice blocks are those of the recorded attack); attackSummaryFor on the state the attack
// resolved on (the action's own windows answered, e.g. an AI ka'tah pick) must then equal the first weapon's hit / wound / save blocks (later weapons resolve against casualties of earlier ones).
// Recorded melee (SELECT_FIGHTER .. ROLL_DICE) needs the phase-local fight sequencer, which Godot's state does not
// hold; melee is covered by the FIGHT goldens above.
// replay-coverage: R1's rule-coverage games (d938d2f58), scanned once that directory is present.
const REPLAY_DIRS = ['replay', 'replay-astartes', 'replay-extra', 'replay-coverage'];
// the replay-coverage stamping error Y4 d9d755d8c fixes (token-stamping StampingData)
const STAMP_BLOCKED = /ctx\.data\.stratagems .* is not loaded/;
const BUNDLES = REPLAY_DIRS.flatMap((d) => {
  const dir = new URL(`./fixtures/${d}/`, import.meta.url);
  if (d === 'replay-coverage' && !existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.json.gz')).map((f) => new URL(f, dir));
});
// Key order is not state (Godot's recorded dicts and the engine's literals order keys differently; the engine's
// state hash ignores it), so the units are compared with their keys sorted.
const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.keys(v as O).sort().map((k) => [k, canon((v as O)[k])])) : v);
const unitsJson = (st: O): string => JSON.stringify(canon(st.units));
// Godot's hash point is action_taken (the replayer compares there): what the dispatch writes after it — the phase's
// execute_action override, ShootingPhase's kill scan (Deadly Demise, a held roll released) and the post-shot window
// resume — Godot applies before its next action, so it is recorded in the NEXT step. The SHOOT is compared at the
// dispatch's actionTaken, and those later unit writes (with their RNG draws) are carried into the next action when
// that is the next recorded SHOOT (otherwise Godot's next step already holds them).
function leafDiffs(a: unknown, b: unknown, p: string[], out: Array<[string[], unknown]>): void {
  if (JSON.stringify(canon(a)) === JSON.stringify(canon(b))) return;
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a as O), ...Object.keys(b as O)])) leafDiffs((a as O)[k], (b as O)[k], [...p, k], out);
    return;
  }
  out.push([p, b]);
}
function setPath(o: O, p: string[], v: unknown): void {
  let c = o;
  for (const k of p.slice(0, -1)) {
    if (c[k] === undefined || c[k] === null || typeof c[k] !== 'object') c[k] = {};
    c = c[k];
  }
  if (v === undefined) delete c[p[p.length - 1]];
  else c[p[p.length - 1]] = cloneValue(v as never);
}

test('attackSummaryFor equals the modifiers the engine applied for every recorded SHOOT (codex armies, recorded states)', () => {
  const failures: string[] = [];
  const n: Counts = { cases: 0, hit: 0, wound: 0, save: 0 };
  const by: O = {};
  let notReproduced = 0;
  const stampBlocked: string[] = [];
  for (const url of BUNDLES) {
    const name = url.pathname.split('/').pop()!;
    const src = fromBundle(JSON.parse(gunzipSync(readFileSync(url)).toString()), name);
    const state = cloneValue(src.initialState) as O;
    let prev: ReplayStep | undefined;
    // Godot's board-token stamping as the full replays run it (godot-ui-effects.ts nodeTokenStamper): it tracks the
    // units that left a transport, which have no token (and no stamp) until Godot's recording shows one (g219's
    // Beast Snagga Boyz off their Trukk, g70-g73's Burna Boyz / Lootas). Tracked on every recorded state (atHashPoint
    // with no batches only tracks); the stamp before a SHOOT runs on that SHOOT's own copy.
    const stamper = nodeTokenStamper();
    stamper.atHashPoint(state as never, {});
    // the last reproduced SHOOT's writes after action_taken, for the next action step (index), and their RNG draws
    let deferred: { at: number; units: Array<[string[], unknown]>; draws: number } | null = null;
    for (const [si, s] of src.steps.entries()) {
      const a = s.action as O | undefined;
      if (s.kind === 'action' && a?.type === 'SHOOT' && s.batches !== undefined) {
        const carry = deferred !== null && deferred.at === si ? deferred : null;
        deferred = null;
        const source = src.rng && prev?.rngCounterAfter !== undefined ? { ...src, rng: { testModeSeed: src.rng.testModeSeed, counter: prev.rngCounterAfter + (carry?.draws ?? 0) } } : src;
        const ctx = engineContextFor(source, {}, { windowDecisionCursor: prev?.aiWindowDecisionsAt ?? 0 });
        const key = `${name}#${s.actionIndex}`;
        const pre = cloneValue(state) as O;
        for (const [p, v] of carry?.units ?? []) setPath(pre.units, p, v);
        // Godot's UI-side loadout stamping before the action, as the replays apply it (godot-ui-effects.ts).
        try {
          stamper.beforeAction(pre as never);
        } catch (e) {
          // Until Y4 d9d755d8c lands (wave 9: the Select-Shooter stamping gets the stratagem tables), stamping an
          // Advanced GRAV-ASSAULT Custodes unit (ADVANCED STABILISERS) throws in R1's replay-coverage games (cp13 added
          // them): those SHOOTs are counted as blocked, not compared. Any other error still fails the test.
          if (!(url.pathname.includes('/replay-coverage/') && STAMP_BLOCKED.test(String((e as Error).message)))) throw e;
          stampBlocked.push(key);
        }
        if (stampBlocked.at(-1) !== key) {
        let r: ReturnType<typeof dispatch>;
        let taken: { units: O; counter: number } | null = null;
        // the dispatch writes the state it is given in place: its changes AND the in-place loadout resolution a rule
        // makes while it reads weapons (Godot's _ensure_loadout_resolved, an unrecorded write; g207 #274 stamps the
        // reserve Beast Snagga Boyz), which r.changes does not list. The post-state is that object.
        const live = cloneValue(pre) as O;
        try {
          r = dispatch(ctx, live as never, cloneValue(a) as never, { observer: { actionTaken: (st) => { if (taken === null) taken = { units: cloneValue((st as O).units) as O, counter: ctx.seeds.counter }; } } });
        } catch {
          r = { success: false } as never;
        }
        const recorded = cloneValue(state) as O;
        for (const b of s.batches) applyStateChanges(recorded as never, b.changes);
        const after = r.success ? live : (cloneValue(pre) as O);
        const atTaken = taken as { units: O; counter: number } | null;
        const compared = atTaken === null ? after : { ...after, units: atTaken.units };
        const dice = ((r.result as O | undefined)?.dice ?? []) as O[];
        if (!r.success || unitsJson(compared) !== unitsJson(recorded) || dice.length === 0) {
          notReproduced++;
        } else {
          if (atTaken !== null) {
            const later: Array<[string[], unknown]> = [];
            leafDiffs(atTaken.units, after.units, [], later);
            const next = src.steps.findIndex((x, j) => j > si && x.kind === 'action');
            if (next >= 0 && (later.length > 0 || ctx.seeds.counter !== atTaken.counter)) deferred = { at: next, units: later, draws: ctx.seeds.counter - atTaken.counter };
          }
          const g = (a.payload?.assignments ?? [])[0] as O;
          // the state the attack resolved on: the dispatch's batches before the one that resolves it (marks the
          // shooter has_shot); before it, the windows of the action — e.g. the AI's ka'tah pick in
          // unit_selected_to_shoot — have been answered
          const hasShot = `units.${String(a.actor_unit_id)}.flags.has_shot`;
          const at = cloneValue(pre) as O;
          for (const b of r.batches) {
            if (b.changes.some((c) => c.path === hasShot)) break;
            applyStateChanges(at as never, b.changes);
          }
          n.cases++;
          by[name] = (by[name] ?? 0) + 1;
          try {
            const before = JSON.stringify(at);
            const sum = attackSummaryFor(ctx, at, String(a.actor_unit_id), String(g.target_unit_id), String(g.weapon_id), { modelIds: g.model_ids as string[], assignment: g.shooting_type === undefined ? undefined : { shooting_type: g.shooting_type } });
            assert.equal(JSON.stringify(at), before, `${key}: the state is not written`);
            // the first weapon's blocks: its to_hit (weapon_id), the to_wound after it, its save roll (weapon_name;
            // the AI path rolls saves after every weapon's hits and wounds)
            const hi = dice.findIndex((d) => d.context === 'to_hit' && d.weapon_id === g.weapon_id);
            if (hi < 0 && sum.ok && sum.hit.torrent) {
              // TORRENT (auto-hit, e.g. g68's flamers): the pipeline rolls no hit dice; the summary says torrent,
              // shows no hit roll, and the engine did roll the wounds
              assert.equal(block(sum.dice, /^(to_hit|hit_roll_melee)$/), undefined, `${key}: torrent, no hit roll in the summary`);
              assert.ok(dice.some((d) => d.context === 'to_wound'), `${key}: torrent, the engine rolled wounds`);
              n.torrent = (n.torrent ?? 0) + 1;
              // and its wound / save stages are the ones the engine applied: the to_wound before any to_hit, its save roll
              const firstHit = dice.findIndex((d) => d.context === 'to_hit');
              const own = dice.slice(0, firstHit < 0 ? dice.length : firstHit).filter((d) => d.context !== 'save_roll');
              const save = dice.find((d) => d.context === 'save_roll' && d.weapon_name === sum.weapon_name);
              checkWoundSave(sum, save === undefined ? own : [...own, save], key, n);
            } else if (hi < 0) {
              // the pipeline resolved nothing for it (no eligible model); neither may the summary
              assert.ok(!sum.ok, `${key}: no hit block, no summary`);
              n.none = (n.none ?? 0) + 1;
            } else {
              // the next weapon's first block: its to_hit, or a TORRENT weapon's auto_hit (g118: a big shoota that
              // missed everything, then the skorcha's auto_hit and to_wound)
              const next = dice.findIndex((d, i) => i > hi && (d.context === 'to_hit' || d.context === 'auto_hit'));
              const own = dice.slice(hi, next < 0 ? dice.length : next).filter((d) => d.context !== 'save_roll');
              const save = dice.find((d) => d.context === 'save_roll' && d.weapon_name === sum.weapon_name);
              checkBlocks(sum, save === undefined ? own : [...own, save], key, false, n);
            }
          } catch (e) {
            failures.push(String((e as Error).message).split('\n').slice(0, 14).join('\n'));
          }
        }
        }
      }
      for (const b of s.batches ?? []) applyStateChanges(state as never, b.changes);
      if (s.residual && s.residual.length > 0) applyStrictOps(state as never, s.residual);
      stamper.atHashPoint(state as never, {});
      prev = s;
    }
  }
  assert.ok(notReproduced <= 30, `${notReproduced} recorded SHOOTs not reproduced by the dispatch`);
  console.log(`attack summary on recorded SHOOTs: ${JSON.stringify(n)} (${notReproduced} not reproduced; ${stampBlocked.length} blocked by the replay-coverage stamping until Y4 d9d755d8c${stampBlocked.length ? `: ${stampBlocked.slice(0, 6).join(', ')}` : ''}) ${JSON.stringify(by)}`);
  assert.deepEqual(failures.slice(0, 12), [], `${failures.length} of ${n.cases} recorded attacks differ`);
  assert.ok(n.cases >= 900 && n.hit >= 900 && n.wound >= 750 && n.save >= 500, JSON.stringify(n));
});
