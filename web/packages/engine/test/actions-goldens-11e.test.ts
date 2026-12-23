// The 11e ACTIONS system (missions/primary/actions.ts: ActionsManager.get_startable_actions /
// can_start_action / start_action / get_action, MissionManager's per-unit mission actions) against
// Godot on its test boards: test/fixtures/godot-actions-11e.json.gz, exported by
// 40k/tools/parity/export_actions_goldens.gd (header: how to regenerate). Every unit case of every
// save x primary-card variant: the startable list, the eligibility answer, start_action of every
// registered action (success, errors, changes) and the startable list right after (the once-per-turn
// count), and the registry's ids / names in Godot's order. The cases the exporter relocated into a
// terrain area in enemy territory (Vanguard Operation) get the same positions here, and every board
// takes the terrain Godot had loaded (the golden's `terrain`, see the exporter's header).
//
// Not compared (TS-only by design, missions/primary/actions.ts header): start_action's
// `mission_manager.action_use_counts.<key>` write (Godot bumps a static dictionary instead). It is
// applied before the "startable after" query, which is how the port keeps the once-per-turn limit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { MISSIONS_ACTIONS_MANAGER as AM, definitionsFor } from '../src/missions/primary/actions.ts';
import { DATA, makeCtx, readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { REPO_40K } from './support/save-roundtrip.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

const GOLDEN = new URL('./fixtures/godot-actions-11e.json.gz', import.meta.url);
const golden: Obj | null = existsSync(GOLDEN) ? readFixture(GOLDEN) : null;

function norm(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(norm);
  if (v !== null && typeof v === 'object') {
    const o = v as Obj;
    if (o._type === 'Vector2') return norm({ x: Math.fround(Number(o.x)), y: Math.fround(Number(o.y)) });
    const out: Obj = {};
    for (const k of Object.keys(o).sort()) out[k] = norm(o[k]);
    return out;
  }
  if (typeof v === 'number' && Number.isFinite(v) && !Number.isInteger(v)) return Number(v.toPrecision(12));
  return v;
}
const same = (a: unknown, b: unknown, msg: string): void => assert.deepEqual(norm(a), norm(b), msg);
const USE_COUNTS = 'mission_manager.action_use_counts.';

test('ActionsManager (11e actions, mission actions) matches Godot on its test boards', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = golden as Obj;
  const codex = registerCodexModules();
  const ctx = makeCtx({ codex, data: { ...DATA, loadout: loadoutCtx() } });
  const tally: Obj = { boards: 0, units: 0, startable: 0, started: 0, refused: 0, relocated: 0, onceGone: 0 };
  const saves = new Map<string, Obj>();
  for (const b of g.boards as Obj[]) {
    tally.boards += 1;
    if (!saves.has(b.save)) {
      const r = loadSave(readFileSync(new URL(`tests/saves/${b.save}`, REPO_40K)), { codec: nodeGzipCodec }) as Obj;
      assert.ok(r.ok, b.save);
      saves.set(b.save, r.state);
    }
    const base: Obj = cloneValue(saves.get(b.save)!);
    // TerrainManager.terrain_features as Godot loaded them (a save naming a terrain_layout gets the
    // layout's features in Godot; the TS loader keeps the saved ones: its terrainLayoutReload note)
    base.board.terrain_features = cloneValue(b.terrain);
    base.mission_manager ??= {};
    if (b.card !== '') base.mission_manager.player_primary_missions = { '1': { id: b.card }, '2': { id: b.card } };
    const label0 = `${b.save} card=${b.card || '(none)'}`;
    same(definitionsFor(base).map(([id, def]) => ({ id, name: def.name ?? '' })), b.defs, `${label0}: registry ids / names in Godot's order`);
    for (const c of b.units as Obj[]) {
      tally.units += 1;
      const label = `${label0} ${c.unit_id} (P${c.player})`;
      const s: Obj = cloneValue(base);
      if (c.relocated) {
        tally.relocated += 1;
        (s.units[c.unit_id].models as Obj[]).forEach((m, i) => {
          if (c.relocated[i] !== null) m.position = { x: c.relocated[i].x, y: c.relocated[i].y };
        });
      }
      const startable = AM.get_startable_actions(ctx, c.unit_id, s, c.player, b.round);
      same(startable, c.startable, `${label}: get_startable_actions`);
      tally.startable += startable.length;
      same(AM.can_start_action(ctx, c.unit_id, s), c.can, `${label}: can_start_action`);
      for (const st of c.starts as Obj[]) {
        const res = AM.start_action(ctx, c.unit_id, st.id, s, c.player, b.round);
        const counts = res.changes.filter((ch: Change) => ch.path.startsWith(USE_COUNTS));
        same({ ...res, changes: res.changes.filter((ch: Change) => !ch.path.startsWith(USE_COUNTS)) }, st.result, `${label}: start_action(${st.id})`);
        if (res.success) tally.started += 1;
        else tally.refused += 1;
        const after: Obj = cloneValue(s);
        applyChanges(after, counts);
        const startableAfter = AM.get_startable_actions(ctx, c.unit_id, after, c.player, b.round);
        same(startableAfter, st.startable_after, `${label}: get_startable_actions after start_action(${st.id})`);
        if (startableAfter.length < startable.length) tally.onceGone += 1;
      }
    }
  }
  console.log(`actions goldens: ${JSON.stringify(tally)}`);
  assert.ok(tally.startable > 50 && tally.started > 50 && tally.refused > 100 && tally.relocated > 0 && tally.onceGone > 0, `coverage ${JSON.stringify(tally)}`);
});
