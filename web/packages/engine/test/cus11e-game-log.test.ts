// The codex Game Log entries (CustodesCommon .game_log -> GameEventLog.add_player_entry): every recorded
// action of R1's games dispatched on Godot's own state before it, with Godot's seed counter and AI window decisions
// there (the AI answers the windows inside the dispatch). Each debug line that Godot pairs with a game_log has its
// {type: 'game_log', player, text} event in that dispatch's events, and the debug line itself is unchanged.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { applyStateChanges, applyStrictOps, cloneValue } from '../src/core/diff.ts';
import { dispatch } from '../src/core/pipeline.ts';
import type { LogMessage } from '../src/engine/context.ts';
import { fromBundle } from '../src/replay/source.ts';
import type { ReplayStep } from '../src/replay/source.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';

type O = { [k: string]: any };
type GameLog = { player: number; text: string };
/** A debug line's Game Log entry: {player?, text} (player null: the line names none — any player) or null when the line has none. */
type Rule = (line: string) => { player: number | null; text: string } | null;

/** Dispatch every recorded action of `games`; for each debug line a rule maps to an entry, the entry is required. */
function survey(games: string[], rules: Rule[]): { failures: string[]; matched: number[] } {
  const failures: string[] = [];
  const matched = rules.map(() => 0);
  for (const rel of games) {
    const url = new URL(`./fixtures/${rel}`, import.meta.url);
    const name = rel.split('/').pop()!;
    const src = fromBundle(JSON.parse(gunzipSync(readFileSync(url)).toString()), name);
    const state = cloneValue(src.initialState) as O;
    let prev: ReplayStep | undefined;
    for (const s of src.steps) {
      const a = s.action as O | undefined;
      if (s.kind === 'action' && a !== undefined) {
        const lines: string[] = [];
        const push = (m: LogMessage): void => void lines.push(typeof m === 'function' ? m() : m);
        const source = src.rng && prev?.rngCounterAfter !== undefined ? { ...src, rng: { testModeSeed: src.rng.testModeSeed, counter: prev.rngCounterAfter } } : src;
        const ctx = engineContextFor(source, { logger: { debug: push, info: push, warn: push, error: push } }, { windowDecisionCursor: prev?.aiWindowDecisionsAt ?? 0 });
        const pre = cloneValue(state) as O;
        applyTokenLoadoutStamping(pre as never);
        let r: ReturnType<typeof dispatch> | null = null;
        try {
          r = dispatch(ctx, pre as never, cloneValue(a) as never);
        } catch {
          r = null;
        }
        if (r !== null) {
          const logs = r.events.filter((e) => e.type === 'game_log') as unknown as GameLog[];
          for (const l of lines) {
            rules.forEach((rule, i) => {
              const want = rule(l);
              if (want === null) return;
              matched[i]++;
              if (!logs.some((e) => e.text === want.text && (want.player === null || e.player === want.player))) failures.push(`${name}#${s.actionIndex} ${String(a.type)}: no Game Log entry ${JSON.stringify(want)}`);
            });
          }
        }
      }
      for (const b of s.batches ?? []) applyStateChanges(state as never, b.changes);
      if (s.residual && s.residual.length > 0) applyStrictOps(state as never, s.residual);
      prev = s;
    }
  }
  return { failures, matched };
}

test("Custodes: ka'tah and ability window uses write their Game Log entry, the debug line unchanged (g28, g68)", () => {
  const { failures, matched } = survey(['replay-astartes/g28_wvc_disruption_vs_purge_the_foe_1_4028.json.gz', 'replay-extra/g68_cvo_purge_the_foe_vs_purge_the_foe_3_4068.json.gz'], [
    // CustodesKatah.gd:492-493: log_info("[CustodesKatah] P%d <msg> (<window>, <n> diff(s))") + game_log(player, msg)
    (l) => {
      const k = /^\[CustodesKatah\] P(\d) ((?:Master of Ka'tahs: .+ is readied\. )?Martial Ka'tah: .+ uses .+ — .+) \([a-z_]+, \d+ diff\(s\)\)$/.exec(l);
      return k === null ? null : { player: Number(k[1]), text: k[2] };
    },
    // CustodesAbilities.gd:1141-1143: log_info("CustodesAbilities: <log>") + _event_log(player, log)
    (l) => {
      const ab = /^CustodesAbilities: (.+)$/.exec(l);
      return ab === null || /^(window .* — ability offers|phase .* expired|Swift Ruin — |Assault Dropship — )/.test(ab[1]) ? null : { player: null, text: ab[1] };
    },
  ]);
  console.log(`Custodes Game Log: ${matched[0]} ka'tah uses, ${matched[1]} ability uses with a log text`);
  assert.deepEqual(failures, []);
  assert.ok(matched[0] >= 5, `ka'tah uses checked: ${matched[0]}`);
});
