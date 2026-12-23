// Segment-mode replay survey of the Custodes / non-Custodes / Orks-vs-Custodes corpora with the AI
// installed per segment (Z3). Every game is replayed phase segment by phase segment
// (@w40k/engine/replay replayPhaseSegments): each segment starts from Godot's recorded state, runs with
// segmentContext (the recording's seed counter and AI window decisions at the entry) and the AI
// installed (AI4's interaction-oracle pattern), and is exact when every hash point matches Godot's.
//
//   node scripts/segment-survey.ts                      # all games, 4 workers (--jobs N), prints the table
//   node scripts/segment-survey.ts --check              # ... and compares with segment-survey.expected.json
//   node scripts/segment-survey.ts --only g7 --jobs 2   # games whose file name contains "g7"
//   node scripts/segment-survey.ts --write              # rewrites the "measured" block of the expected file
//   node scripts/segment-survey.ts --game <bundle>      # one game (what each worker runs), JSON on stdout
//
// Modes:
//   default    R1's canonical AI mode (scoring-segments-sw-ai.test.ts): isAi () => true (every seat of these
//              bench games is an AI), loadout: ctx.data.loadout, no setAiSeed, recorded window decisions.
//   --ai-seed  Z3's earlier mode: setAiSeed(mem, bundle.seed.ai_seed), no isAi.
//   Loadout stamping: R1's nodeTokenStamper (Godot's lazy stamp of a unit off a transport) when the engine
//   exports it, seeded per segment (see seedTokenless); otherwise applyTokenLoadoutStamping.
//
// Fixtures: web/packages/engine/test/fixtures/{replay,replay-extra,replay-astartes,replay-ai-parity}
// (R1's recordings). A missing fixture is listed and skipped, not counted.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import * as replayApi from '@w40k/engine/replay';
import type { ReplayOptions, ReplaySource, ReplayStep, SegmentEntry, SegmentOptions, TokenStamper } from '@w40k/engine/replay';
import type { LoadoutContext } from '@w40k/engine/data';
import type { State } from '@w40k/engine/core';
import { installAi } from '../src/driver/install.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { setAiSeed } from '../src/rng.ts';
import { ABILITY_EFFECTS, loadAiData } from '../test/support/setup-oracle.ts';

// packages/ai's node-shim.d.ts declares only what src/ and the tests use; the worker pool needs a little more.
interface Child {
  stdout: { on(ev: 'data', cb: (d: Uint8Array) => void): void };
  on(ev: 'close', cb: (code: number | null) => void): void;
}
const nodeProcess = (globalThis as unknown as { process: { execPath: string; stdout: { write(s: string): void }; stderr: { write(s: string): void } } }).process;
const CHILD_PROCESS: string = 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, '../../engine/test/fixtures');
const EXPECTED = join(HERE, 'segment-survey.expected.json');

/** The corpora: Custodes games (25), the non-Custodes control (25), R1's Orks-vs-Custodes Battlewagon games. */
export const CORPUS: Record<string, string[]> = {
  custodes: [
    'replay-ai-parity/g53_wvc_disruption_vs_reconnaissance_3_5053.json.gz',
    'replay-ai-parity/g57_cvm_take_and_hold_vs_purge_the_foe_1_5057.json.gz',
    'replay-ai-parity/g61_wvc_purge_the_foe_vs_reconnaissance_2_5061.json.gz',
    'replay-ai-parity/g65_cvm_disruption_vs_purge_the_foe_3_5065.json.gz',
    'replay-astartes/g28_wvc_disruption_vs_purge_the_foe_1_4028.json.gz',
    'replay-astartes/g32_cvm_take_and_hold_mirror_3_4032.json.gz',
    'replay-astartes/g36_wvc_take_and_hold_vs_reconnaissance_2_4036.json.gz',
    'replay-astartes/g44_wvc_priority_assets_vs_reconnaissance_2_4044.json.gz',
    'replay-extra/g06_cvc_priority_assets_vs_reconnaissance_1_4006.json.gz',
    'replay-extra/g08_ovc_purge_the_foe_vs_purge_the_foe_1_4008.json.gz',
    'replay-extra/g68_cvo_purge_the_foe_vs_purge_the_foe_3_4068.json.gz',
    'replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz',
    'replay/cf_g06_cvc_priority_assets_vs_reconnaissance_1_4006.json.gz',
    'replay/cf_g08_ovc_purge_the_foe_vs_purge_the_foe_1_4008.json.gz',
    'replay/g03_cvo_disruption_vs_purge_the_foe_2_4003.json.gz',
    'replay/g09_ovc_purge_the_foe_vs_reconnaissance_1_4009.json.gz',
    'replay/g11_cvc_take_and_hold_mirror_2_4011.json.gz',
    'replay/g13_cvc_take_and_hold_vs_priority_assets_2_4013.json.gz',
    'replay/g14_cvc_take_and_hold_vs_purge_the_foe_2_4014.json.gz',
    'replay/g15_cvc_take_and_hold_vs_reconnaissance_1_4015.json.gz',
    'replay/g16_ovc_disruption_vs_disruption_3_4016.json.gz',
    'replay/g19_cvo_purge_the_foe_vs_priority_assets_1_4019.json.gz',
    'replay/g20_ovc_purge_the_foe_vs_reconnaissance_3_4020.json.gz',
    'replay/g21_cvc_reconnaissance_vs_reconnaissance_1_4021.json.gz',
    'replay/g24_ovc_take_and_hold_vs_priority_assets_3_4024.json.gz',
  ],
  other: [], // filled below from OTHER
  orks_vs_custodes: [
    'replay-extra/g70_ovc_take_and_hold_vs_purge_the_foe_1_4070.json.gz',
    'replay-extra/g71_cvo_disruption_vs_reconnaissance_2_4071.json.gz',
    'replay-extra/g72_ovc_priority_assets_vs_priority_assets_1_4072.json.gz',
    'replay-extra/g73_cvo_take_and_hold_vs_priority_assets_2_4073.json.gz',
    'replay-extra/g75_cvo_purge_the_foe_vs_reconnaissance_1_4075.json.gz',
    'replay-extra/g77_cvo_reconnaissance_vs_reconnaissance_1_4077.json.gz',
  ],
};
// The non-Custodes control: 25 games without a Custodes side (replay/, replay-astartes/, replay-ai-parity/).
CORPUS.other = OTHER();
function OTHER(): string[] {
  return [
    'replay/cf_g02_ovo_disruption_vs_priority_assets_3_4002.json.gz',
    'replay/g04_ovo_disruption_vs_reconnaissance_2_4004.json.gz',
    'replay/g12_ovo_take_and_hold_vs_disruption_1_4012.json.gz',
    'replay/g18_ovo_priority_assets_vs_priority_assets_2_4018.json.gz',
    'replay-extra/g02_ovo_disruption_vs_priority_assets_3_4002.json.gz',
    'replay-ai-parity/g50_mvw_take_and_hold_vs_disruption_3_5050.json.gz',
    'replay-ai-parity/g51_wvm_take_and_hold_vs_reconnaissance_1_5051.json.gz',
    'replay-ai-parity/g52_mvo_disruption_vs_priority_assets_2_5052.json.gz',
    'replay-ai-parity/g54_mvm_purge_the_foe_vs_priority_assets_1_5054.json.gz',
    'replay-ai-parity/g55_wvw_purge_the_foe_vs_reconnaissance_2_5055.json.gz',
    'replay-ai-parity/g56_ovw_take_and_hold_mirror_3_5056.json.gz',
    'replay-ai-parity/g58_mvw_disruption_vs_priority_assets_2_5058.json.gz',
    'replay-ai-parity/g59_wvm_disruption_vs_reconnaissance_3_5059.json.gz',
    'replay-ai-parity/g60_mvo_purge_the_foe_vs_priority_assets_1_5060.json.gz',
    'replay-ai-parity/g62_mvm_take_and_hold_mirror_3_5062.json.gz',
    'replay-ai-parity/g63_wvw_take_and_hold_vs_purge_the_foe_1_5063.json.gz',
    'replay-ai-parity/g64_ovw_disruption_vs_disruption_2_5064.json.gz',
    'replay-astartes/g25_mvw_take_and_hold_vs_purge_the_foe_3_4025.json.gz',
    'replay-astartes/g26_wvm_purge_the_foe_vs_reconnaissance_2_4026.json.gz',
    'replay-astartes/g27_mvo_reconnaissance_vs_reconnaissance_2_4027.json.gz',
    'replay-astartes/g29_mvm_disruption_vs_priority_assets_1_4029.json.gz',
    'replay-astartes/g33_mvw_priority_assets_vs_priority_assets_3_4033.json.gz',
    'replay-astartes/g38_wvw_disruption_vs_reconnaissance_1_4038.json.gz',
    'replay-astartes/g39_ovw_priority_assets_vs_reconnaissance_3_4039.json.gz',
    'replay-astartes/g45_mvm_purge_the_foe_vs_purge_the_foe_2_4045.json.gz',
  ];
}

type Counts = Record<string, [number, number]>;
interface GameResult { game: string; counts: Counts; stops: string[]; stamper: string; mode: string }

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i < 0 ? undefined : process.argv[i + 1];
}
const flag = (name: string): boolean => process.argv.includes(name);

/**
 * nodeTokenStamper in segment mode: a segment starts from Godot's mid-game state, so a unit that left its
 * transport in an earlier segment and is still unstamped is not in the stamper's `tokenless` (it never saw
 * the unit embarked) and its token refresh would stamp it ahead of Godot (g72 SHOOTING#1, U_BURNA_BOYZ_A).
 * At a Godot hash point every unit with a token is stamped, so an on-board multi-model unit without
 * _loadout_version has no token yet: it starts token-less. (R1 added this as TokenStamper.seed, 1fb244c0d.)
 */
interface SurveyUnit { embarked_in?: unknown; _loadout_version?: unknown; models?: Array<{ position?: unknown }> }

function seedTokenless(stamper: { tokenless: ReadonlySet<string> }, state: State): void {
  for (const [id, u] of Object.entries((state.units ?? {}) as Record<string, SurveyUnit>)) {
    if (u.embarked_in !== null && u.embarked_in !== undefined) continue;
    if ((u.models ?? []).length < 2 || u._loadout_version !== undefined) continue;
    if (!(u.models ?? []).some((m) => m.position)) continue;
    (stamper.tokenless as Set<string>).add(id);
  }
}

function runGame(rel: string): GameResult {
  const f = join(FIXTURES, rel);
  const bundle = JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(f))));
  const source = replayApi.fromBundle(bundle, basename(f));
  const data = loadAiData();
  const aiSeedMode = flag('--ai-seed');
  // Optional: an engine without R1's nodeTokenStamper falls back to applyTokenLoadoutStamping (below).
  type Stamper = Omit<TokenStamper, 'seed'> & { seed?: TokenStamper['seed'] };
  const makeStamper = (replayApi as { nodeTokenStamper?: () => Stamper }).nodeTokenStamper;
  let stamper: Stamper | null = makeStamper ? makeStamper() : null;
  let seeded = false;
  const ensureSeed = (s: State): void => {
    if (seeded || stamper === null) return;
    seeded = true;
    // R1's TokenStamper.seed (1fb244c0d) where the engine has it; the same rule here otherwise.
    if (typeof stamper.seed === 'function') stamper.seed(s);
    else seedTokenless(stamper, s);
  };
  const ctxFor = (src: ReplaySource, entry: SegmentEntry) => {
    const ctx = replayApi.segmentContext(src, entry);
    if (makeStamper) {
      stamper = makeStamper();
      seeded = false;
    }
    const mem = createAiMemory();
    loadConfigOverrides(mem, configLayers(data));
    if (aiSeedMode) setAiSeed(mem, Number(bundle.seed?.ai_seed ?? 0));
    const loadout = aiSeedMode ? replayApi.nodeLoadoutContext() : (ctx.data.loadout as LoadoutContext);
    installAi(ctx, { mem, data, abilityEffects: ABILITY_EFFECTS, loadout, windowDecider: false, ...(aiSeedMode ? {} : { isAi: () => true }) });
    return ctx;
  };
  // uiEffectsAtHashPoint is a ReplayOptions hook the segment drive forwards (the options object is passed through).
  const opts: SegmentOptions & Pick<ReplayOptions, 'uiEffectsAtHashPoint'> = makeStamper
    ? { ctxFor, beforeAction: (s: State) => { ensureSeed(s); stamper!.beforeAction(s); }, uiEffectsAtHashPoint: (s: State, st: ReplayStep) => { ensureSeed(s); stamper!.atHashPoint(s, st); } }
    : { ctxFor, beforeAction: (s: State) => void replayApi.applyTokenLoadoutStamping(s) };
  const by = replayApi.replayPhaseSegments(source, replayApi.SEGMENT_PHASE_ORDER, opts);
  const counts: Counts = {};
  const stops: string[] = [];
  for (const [, reps] of by) {
    for (const r of reps) {
      const c = (counts[r.phaseName] ??= [0, 0]);
      c[1]++;
      if (r.status === 'exact') c[0]++;
      else stops.push(replayApi.formatSegment(r).replace(/^\S+\s/, '') + (r.leavingLocalStop ? ` | LEAVING ${r.leavingLocal}: ${r.leavingLocalStop.reason}` : ''));
    }
  }
  return { game: rel, counts, stops, stamper: makeStamper ? 'nodeTokenStamper (seeded per segment)' : 'applyTokenLoadoutStamping', mode: aiSeedMode ? 'ai-seed' : 'canonical' };
}

async function runWorker(rel: string): Promise<GameResult> {
  const { spawn } = (await import(CHILD_PROCESS)) as { spawn(cmd: string, args: string[], opts: object): Child };
  return new Promise((resolve) => {
    const args = [fileURLToPath(import.meta.url), '--game', rel, ...(flag('--ai-seed') ? ['--ai-seed'] : [])];
    const child = spawn(nodeProcess.execPath, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    const dec = new TextDecoder();
    let out = '';
    child.stdout.on('data', (d) => (out += dec.decode(d, { stream: true })));
    child.on('close', (code) => {
      const line = out.split('\n').reverse().find((l) => l.startsWith('{"game"'));
      if (code === 0 && line) resolve(JSON.parse(line));
      else resolve({ game: rel, counts: {}, stops: [`worker exited ${code}`], stamper: '?', mode: '?' });
    });
  });
}

function sum(results: GameResult[]): Counts {
  const t: Counts = {};
  for (const r of results) for (const [k, [a, b]] of Object.entries(r.counts)) {
    const c = (t[k] ??= [0, 0]);
    c[0] += a;
    c[1] += b;
  }
  return t;
}

async function main(): Promise<number> {
  const one = arg('--game');
  if (one !== undefined) {
    nodeProcess.stdout.write('\n' + JSON.stringify(runGame(one)) + '\n');
    return 0;
  }
  const jobs = Math.max(1, Number(arg('--jobs') ?? 4));
  const only = arg('--only');
  const groups: Record<string, { results: GameResult[]; missing: string[] }> = {};
  const queue: Array<[string, string]> = [];
  for (const [g, games] of Object.entries(CORPUS)) {
    groups[g] = { results: [], missing: [] };
    for (const rel of games) {
      if (only !== undefined && !rel.includes(only)) continue;
      if (!existsSync(join(FIXTURES, rel))) groups[g].missing.push(rel);
      else queue.push([g, rel]);
    }
  }
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < queue.length) {
      const [g, rel] = queue[next++]!;
      const r = await runWorker(rel);
      groups[g]!.results.push(r);
      nodeProcess.stderr.write(`${basename(rel)}: ${Object.entries(r.counts).filter(([, [a, b]]) => a !== b).map(([k, [a, b]]) => `${k} ${a}/${b}`).join(', ') || 'exact'}\n`);
    }
  };
  await Promise.all(Array.from({ length: jobs }, worker));
  const first = Object.values(groups).flatMap((g) => g.results)[0];
  if (first !== undefined) console.log(`mode: ${first.mode}; loadout stamping: ${first.stamper}`);
  const measured: Record<string, { totals: Counts; games: Record<string, Counts>; stops: Record<string, string[]>; missing: string[] }> = {};
  for (const [g, { results, missing }] of Object.entries(groups)) {
    results.sort((a, b) => a.game.localeCompare(b.game));
    measured[g] = {
      totals: sum(results),
      games: Object.fromEntries(results.map((r) => [basename(r.game, '.json.gz'), r.counts])),
      stops: Object.fromEntries(results.filter((r) => r.stops.length > 0).map((r) => [basename(r.game, '.json.gz'), r.stops])),
      missing,
    };
    const tot = measured[g]!.totals;
    console.log(`${g}: ${results.length} games${missing.length ? `, ${missing.length} missing` : ''} — ${Object.entries(tot).map(([k, [a, b]]) => `${k} ${a}/${b}`).join(' · ')}`);
    for (const [game, st] of Object.entries(measured[g]!.stops)) for (const s of st) console.log(`  ${game}: ${s.slice(0, 240)}`);
    for (const m of missing) console.log(`  missing: ${m}`);
  }
  if (flag('--write')) {
    const prev = existsSync(EXPECTED) ? JSON.parse(readFileSync(EXPECTED, 'utf8')) : {};
    writeFileSync(EXPECTED, JSON.stringify({ ...prev, mode: flag('--ai-seed') ? 'ai-seed' : 'canonical', measured }, null, 1) + '\n');
    console.log(`wrote ${EXPECTED}`);
  }
  if (flag('--check')) {
    const exp = JSON.parse(readFileSync(EXPECTED, 'utf8')).measured as typeof measured;
    let worse = 0;
    for (const [g, m] of Object.entries(measured)) {
      for (const [game, counts] of Object.entries(m.games)) {
        const e = exp[g]?.games[game];
        if (e === undefined) continue;
        for (const [ph, [a]] of Object.entries(counts)) {
          const ea = e[ph]?.[0];
          if (ea !== undefined && a < ea) {
            console.log(`REGRESSION ${g} ${game} ${ph}: ${a} exact, expected ${ea}`);
            worse++;
          } else if (ea !== undefined && a > ea) console.log(`better ${g} ${game} ${ph}: ${a} exact, expected ${ea}`);
        }
      }
    }
    console.log(worse === 0 ? 'check: no segment worse than expected' : `check: ${worse} regressions`);
    return worse === 0 ? 0 : 1;
  }
  return 0;
}

main().then((code) => process.exit(code));
