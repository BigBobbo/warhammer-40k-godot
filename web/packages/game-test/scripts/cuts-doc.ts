// Writes .llm/orks-custodes-scenario-cuts.md from a run-all JSON: node scripts/cuts-doc.ts <run-all.json> <sha>
// (every ork11e_ / cus11e_ scenario: complete / whole / its cut step, kind, the Godot node or script it needs, an owner guess).
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { convertScenario, readFixtureInfo } from '@w40k/engine/testing/scenarios';
const ROOT = join(import.meta.dirname, '../../../../40k/tests/scenarios');
const run = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const sha = process.argv[3];
type RunRow = { id: string; outcome: string; cut: string; dropped: number; detail?: string; reason?: string; focus?: string };
const byId = new Map<string, RunRow>((run.rows as RunRow[]).map((r) => [r.id, r]));
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : f.endsWith('.json') ? [join(d, f)] : []);
type Row = { id: string; fac: string; outcome: string; status: string; step: string; kind: string; need: string; owner: string };
const rows: Row[] = [];
const norm = (s: string): string => s.replace(/\s+/g, ' ').replace(/\|/g, '\\|');
/** Rows claimed by name (coordinator routing, 2026-12-23): they win over the need-based guess. */
const CLAIMED: { [id: string]: string } = {
  ...Object.fromEntries(['cus11e_katah_kaptaris_fight_start', 'cus11e_katah_calistus_move', 'cus11e_det_lions_of_the_emperor', 'cus11e_prime_target', 'ork11e_hulking_brutes', 'ork11e_auto_shoot_grab_it', 'ork11e_enh_surly_as_a_squiggoth', 'ork11e_ab_thatll_learn_ya', 'ork11e_unstable_energies_budget', 'ork11e_det_war_horde', 'ork11e_enh_kaptins_hat', 'ork11e_grab_it_last_shooter', 'ork11e_drive_by_bustin', 'ork11e_long_uncontrolled_bursts', 'ork11e_instinctive_hunters'].map((id) => [id, 'Z5'])),
  cus11e_golden_light: 'AI3',
  ork11e_enh_flyboss: 'AI3',
  ork11e_enh_impulsive_recon: 'AI3',
  ...Object.fromEntries(['ork11e_ai_takeover_pending_followup', 'ork11e_ai_takeover_pending_window', 'cus11e_enh_unstoppable_destroyer', 'ork11e_flyin_headbutt_ai_attacker_defender_saves', 'ork11e_det_brute_bosses', 'cus11e_ab_mobile_hunter', 'ork11e_grab_it', 'ork11e_deferred_window_panel_refresh'].map((id) => [id, 'Z5'])),
  cus11e_katah_readied_marker: 'Z2',
};

function owner(kind: string, need: string, fac: string): string {
  if (/^Game Log/.test(need)) return 'Z1';
  if (/StratagemPanelButton/.test(need)) return 'Y5';
  const n = need;
  if (/ResolutionDock|Fast Roll|shooting_dock|ShootingResolutionDock|AllocationGroupOverlay|ShootingPanel|ConfirmTargetsButton|Confirm \(\d+ weapons?\)/.test(n)) return 'Y4';
  if (/KatahStance/.test(n)) return 'Z4';
  if (/MissionDiscardDialog|SecondaryMission|TemptingTargetDialog/.test(n)) return fac === 'orks' && /TemptingTarget/.test(n) ? 'Z1' : 'Y1';
  if (/CounterOffensive/.test(n)) return 'Y6';
  if (kind === 'drag' || /ctrl\+A|Ctrl\+A|KEY_CTRL|InputEventKey/.test(n) || /ChargePanel|charge_controller|ChargeController|ChargeScroll/.test(n)) return 'Z2';
  if (/TankShock|ensure_control_visible|DontOfferAgain|DisembarkDialog|Ork11eReactiveMove|event_log_count_containing/.test(n)) return 'Z1';
  if (/movement_controller|MovementController|MovementScroll|Reserves|DeepStrike|Deployment|_ai_suggestion|AISuggestion|AIPlayer|AIDecisionMaker/.test(n)) return 'AI3';
  if (kind === 'setup script' || /detachment"\]|apply_keyword_grants|TransportManager|TerrainManager/.test(n)) return fac === 'orks' ? 'Z1' : 'Z4';
  return 'Y2';
}
for (const f of walk(join(ROOT, 'sp'))) {
  const sc = JSON.parse(readFileSync(f, 'utf8'));
  const id = String(sc.id ?? '');
  const fac = id.startsWith('ork11e_') ? 'orks' : id.startsWith('cus11e_') ? 'custodes' : '';
  if (!fac) continue;
  const r = byId.get(id);
  if (!r) continue;
  const complete = r.outcome === 'pass' && !r.cut;
  const status = complete ? (r.dropped ? 'complete' : 'whole') : r.outcome === 'pass' ? 'cut' : r.outcome;
  if (complete) { rows.push({ id, fac, outcome: r.outcome, status, step: '-', kind: '-', need: r.dropped ? `${r.dropped} UI read(s) dropped` : '', owner: '-' }); continue; }
  let step = '', kind = 'other', need = '';
  if (r.outcome !== 'pass') { step = String(r.detail ?? '').match(/step (\d+)/)?.[1] ?? '?'; kind = r.outcome; need = norm(String(r.reason ?? '') + ': ' + String(r.detail ?? '')).slice(0, 200); }
  else if (/run time/.test(r.cut)) {
    step = r.cut.split(' ')[0];
    kind = 'run-time (' + r.cut.split(' ')[1] + ')';
    need = norm(r.cut.replace(/^\d+ \S+ \(run time: /, '').replace(/\)\s*$/, ''));
  } else {
    const fx = sc.fixture ? readFixtureInfo(String(sc.fixture)) : null;
    const c = convertScenario(sc, f.split('/').pop()!, fx as never);
    const idx = c.cut?.index ?? Number(r.cut.split(' ')[0]);
    step = String(idx);
    const s = sc.steps[idx] ?? {};
    const act = String(s.act ?? '');
    if (act === 'execute_script' || act === 'wait_for_script') {
      const first = String(s.script ?? '').split('\n').find((l: string) => l.trim() !== '') ?? '';
      kind = /GameState\.state\[|\.merge\(\{"detachment"/.test(String(s.script)) && !/tree|main\./.test(String(s.script)) ? 'setup script' : 'execute_script';
      need = norm(`${c.cut?.why ?? ''} — \`${first.slice(0, 110)}\``);
    } else if (act === 'click_node' || act === 'click_if_visible') { kind = 'click (dialog/button)'; need = norm(String(s.node ?? `button_text "${s.button_text}"`)); }
    else if (act === 'simulate_key') { kind = 'simulate_key'; need = `key ${s.ctrl ? 'Ctrl+' : ''}${s.shift ? 'Shift+' : ''}${s.keycode}`; }
    else if (act === 'drag_board' || act === 'drag') { kind = 'drag'; need = act; }
    else { kind = act; need = norm(c.cut?.why ?? act); }
  }
  rows.push({ id, fac, outcome: r.outcome, status, step, kind, need, owner: CLAIMED[id] ?? owner(kind, need, fac) });
}
const L: string[] = [];
const count = (fac: string, st: string[]): number => rows.filter((r) => r.fac === fac && st.includes(r.status)).length;
L.push('# Orks / Custodes scenario cuts (generated)', '');
L.push(`Generated by Y2 (\`web/packages/game-test\`: \`node scripts/run-all.ts --json /tmp/r.json && node scripts/cuts-doc.ts /tmp/r.json <sha>\`) on claude/w40k-y2-command ${sha}. Regenerate after each harness push; do not hand-edit the tables.`, '');
L.push('## The metric (everyone reports this)', '');
L.push('| term | meaning |', '|---|---|');
L.push('| **pass** | every step the harness played passed (it may stop early at a cut) |');
L.push('| **complete** | pass AND no cut: the scenario played to its last step. UI-only reads (a dialog label, a screenshot-only check) may have been dropped — they have no engine meaning |');
L.push('| **whole** | complete AND nothing dropped: every step, UI reads included, was played or emulated |');
L.push('| **cut** | pass, but stopped at a step the harness cannot play (the step + reason below). Fixing that step is the work |', '');
L.push('Report BOTH (coordinator, 2026-12-24): `<faction> total / pass / complete / whole` over the ids starting `ork11e_` / `cus11e_` (prefix), and over run-all\'s `focus` column (every scenario whose focus is the faction, prefixed or not). Headline = **complete**.', '');
L.push('| faction | total | pass | complete | whole | cut | fail |', '|---|---|---|---|---|---|---|');
for (const f of ['orks', 'custodes']) {
  const all = rows.filter((r) => r.fac === f);
  L.push(`| ${f} (prefix) | ${all.length} | ${count(f, ['complete', 'whole', 'cut'])} | ${count(f, ['complete', 'whole'])} | ${count(f, ['whole'])} | ${count(f, ['cut'])} | ${all.filter((r) => r.status === 'fail').length} |`);
}
for (const [f, re] of [['orks', /\bork/i], ['custodes', /custodes/i]] as const) {
  const all = (run.rows as RunRow[]).filter((r) => re.test(String(r.focus ?? '')));
  const pass = all.filter((r) => r.outcome === 'pass');
  const complete = pass.filter((r) => !r.cut);
  L.push(`| ${f} (focus) | ${all.length} | ${pass.length} | ${complete.length} | ${complete.filter((r) => !r.dropped).length} | ${pass.length - complete.length} | ${all.filter((r) => r.outcome === 'fail').length} |`);
}
L.push('', '## How to run one scenario', '');
L.push('```bash', 'cd web/packages/game-test', 'node scripts/run-all.ts --only <id-substring> --json /tmp/x.json   # row: outcome, played, cut "<step> <act>", dropped', '# the engine-only pin (no injected UI/AI models):', 'cd ../engine && node scripts/scenarios-convert.ts --run --phases=0,1,2,3,8,10,11,13 --suffix=y6   # or --phases=6,7,9 (expected.json)', '```', '');
L.push('After a change: regenerate pins (`--write-expected` on both phase sets, and `cd ../sim && node scripts/scenarios-ai.ts --write-expected`), hand-triage any `UNTRIAGED` cause, and check that `node --test test/scenarios-engine*.test.ts` passes (floors: y6 `pass >= 261`).', '');
L.push('## Where to hook (harness files; Y2 is the only editor — send PATCHES)', '');
L.push('| what | file : function |', '|---|---|');
L.push('| step → kind (engine / ui_read / mapped / cut) | `engine/test/support/scenarios/classify.ts` `classifyStep` |');
L.push('| a dialog/button node → a mapped act | `classify.ts` `MAPPED_CLICKS` (exact path) or `windowDialogClick(node)` (patterns) |');
L.push('| an exact GDScript snippet → a mapped act | `classify.ts` `knownScript` table / the `*Read(src)` helpers (e.g. `suggestionRead`) |');
L.push('| a global/autoload method the engine has | `classify.ts` `PARTLY_BOUND` + the host object in `harness.ts` (globals returned near the end of the globals builder: grep `__host: \'MissionManager\'`) |');
L.push('| a ported `res://` script function | `helpers.ts` `CODEX_LOADS` |');
L.push('| playing a mapped act | `harness.ts` `ScenarioRun.step` → `switch (s.act)` `case \'<act>\'` → a private method |');
L.push('| shooting dock (Roll ▶ / Fast Roll / Next Weapon) | `harness.ts` `dockTrack` / `dockPress` / `dockStep` (state from phase signals) |');
L.push('| fight dock | `harness.ts` `fightDockTrack` / `fightDockPress` / `fightDockStep` |');
L.push('| AllocationGroupOverlay | `harness.ts` `savesDone` (auto mode Done → ALLOCATE_SAVES); manual Confirm / re-roll / pick not modelled |');
L.push('| StratagemDialog / window offers | `harness.ts` `declineDialog`, `windowDispatch`; `classify.ts` `windowDialogClick` |');
L.push('| MovementController panel | `harness.ts` `movePanel` / `moveTrack`; board clicks `clickUnit` |');
L.push('| a board/AI model the engine package cannot import | `ScenarioUiHooks` (3rd ctor arg; `harness.ts`), injected by `game-test/scripts/run-all.ts` (`attackDialog`, `chargeMove`, `suggest`) |');
L.push('| an act that emulates UI (counts as emulation in reports) | `run.ts` `UI_EMULATION_ACTS` |', '');
L.push('Patch model (Z1\'s): build on the latest `claude/w40k-y2-command` tip, regenerate pins, commit, and put `git format-patch` output in `.llm/patches/<session>-<topic>-on-y2-<sha>.patch` on your branch; send Y2 the path + your branch SHA. Y2 applies with `git am -3`, re-pins and pushes. One harness editor avoids merge fights in `harness.ts` / `classify.ts`.', '');
L.push('## Owners', '');
L.push('Y4: shooting dock, Fast Roll, AllocationGroupOverlay. Y6: CounterOffensive Decline. Z2: drag, Ctrl+A, charge panel. Z1: Ork setup/rule bindings, TankShock, ensure_control_visible, DontOfferAgain, DisembarkDialog, Ork11eReactiveMovePanel, event_log_count_containing. Z4: Custodes setup/rule bindings. AI3: movement / reserves / deployment / AI suggestion UI. Y5: StratagemPanelButton (the S panel). Z5: 15 rows claimed by name. Y2: everything generic left (BattleShock roll call, item lists, AI takeover, …). The owner column is a first guess from the needed node — re-route by message if wrong.', '');
const kinds = new Map<string, Row[]>();
for (const r of rows.filter((r) => r.status === 'cut' || r.status === 'fail')) { const k = r.kind; if (!kinds.has(k)) kinds.set(k, []); kinds.get(k)!.push(r); }
L.push('## Cuts by kind (biggest group first)', '');
for (const [k, rs] of [...kinds.entries()].sort((a, b) => b[1].length - a[1].length)) {
  L.push(`### ${k} — ${rs.length}`, '', '| id | step | needs | owner |', '|---|---|---|---|');
  for (const r of rs.sort((a, b) => a.need.localeCompare(b.need) || a.id.localeCompare(b.id))) L.push(`| ${r.id} | ${r.step} | ${r.need} | ${r.owner} |`);
  L.push('');
}
L.push('## Complete', '');
for (const f of ['orks', 'custodes']) L.push(`**${f}** (${rows.filter((r) => r.fac === f && (r.status === 'complete' || r.status === 'whole')).length}): ` + rows.filter((r) => r.fac === f && (r.status === 'complete' || r.status === 'whole')).map((r) => r.status === 'whole' ? `${r.id} (whole)` : r.id).sort().join(', '), '');
writeFileSync(join(import.meta.dirname, '../../../../.llm/orks-custodes-scenario-cuts.md'), L.join('\n') + '\n');
console.log(rows.length, 'rows');
