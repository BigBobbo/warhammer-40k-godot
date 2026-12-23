// Checklist 3.2: the Ork codex rows through the whole stratagem framework
// (src/stratagems: can_use_stratagem, get_all_window_offers) with the Ork
// stratagem hooks registered, against the SAME oracle the framework's own test
// uses (test/fixtures/godot-stratagem-offer-goldens.json.gz,
// 40k/tools/parity/export_stratagem_offer_goldens.gd; that test skips codex
// rows). Here every Ork codex row's validation (every own unit + "", every
// window the sample records) and every Ork codex offer is compared exactly;
// other codices' rows / offers stay excluded (Phase 3 sessions Z3-Z5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { canUseStratagem, getAllWindowOffers, registry } from '../src/stratagems/index.ts';
import { registerOrkStratagems, ORK_CODEX_DISPATCHER, ORK_STRATAGEM_GROUPS } from '../src/codex/orks/stratagems/index.ts';
import { DATA, factCtx, factHooks, findFixture, readFixture, statesAt } from './support/stratagem-goldens.ts';
import type { Facts, Obj } from './support/stratagem-goldens.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

const GOLDEN_URL = new URL('./fixtures/godot-stratagem-offer-goldens.json.gz', import.meta.url);
const G = existsSync(GOLDEN_URL) ? readFixture(GOLDEN_URL) : null;
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v));
const loadout = loadoutCtx();
const TOTALS = { validated: 0, offers: 0 };

function ctxFor(facts: Facts): ReturnType<typeof factCtx> {
  const codex = registerOrkStratagems(factHooks(facts));
  return factCtx(facts, { codex, data: { ...DATA, loadout } });
}

for (const rec of (G?.bundles ?? []) as Obj[]) {
  test(`ork codex rows through the stratagem framework: ${rec.file}`, () => {
    const url = findFixture(rec.file);
    assert.ok(url !== null, `bundle ${rec.file} not found under test/fixtures`);
    const b = readFixture(url!);
    const samples: Obj[] = rec.samples;
    const states = statesAt(b, samples.map((s) => s.at));
    const reasons: string[] = G!.reasons;
    let validated = 0;
    let offersCompared = 0;
    for (const s of samples) {
      const label = `${rec.file} ${s.at.kind}@${s.at.actions}:${s.at.events}`;
      const state = structuredClone(states.get(`${s.at.actions}:${s.at.events}`)!);
      const ctx = ctxFor(s.facts as Facts);
      const reg = registry(ctx, state).stratagems;
      const isOrk = (sid: string): boolean => Object.hasOwn(reg, sid) && ORK_CODEX_DISPATCHER.handles(reg[sid]);
      if (s.validate) {
        for (const p of ['1', '2']) {
          const { targets, rows } = s.validate[p];
          for (const key of Object.keys(rows)) {
            const [sid, window] = key.split('@');
            if (!isOrk(sid)) continue;
            const context = window ? { window_id: window } : {};
            rows[key].forEach((ri: number, i: number) => {
              const got = canUseStratagem(ctx, state, Number(p), sid, targets[i], context).reason;
              assert.equal(got, reasons[ri], `${label} P${p} can_use(${sid}, "${targets[i]}", ${JSON.stringify(context)})`);
              validated++;
            });
          }
        }
      }
      for (const o of s.offers as Obj[]) {
        const keep = (x: Obj): boolean => x.src === undefined || x.src === 'core' || isOrk(String(x.stratagem_id));
        const exp = (o.offers as Obj[]).filter(keep).map((x) => {
          const c = { ...x };
          delete c.src;
          return c;
        });
        const got = getAllWindowOffers(ctx, state, Number(o.player), String(o.window_id), structuredClone(o.ctx));
        assert.deepEqual(plain(got), plain(exp), `${label} offers P${o.player} ${o.window_id}`);
        offersCompared += (o.offers as Obj[]).filter((x) => x.src !== 'core' && isOrk(String(x.stratagem_id))).length;
      }
    }
    TOTALS.validated += validated;
    TOTALS.offers += offersCompared;
    if (/_(ovo|cvo|ovc)_|asym/.test(String(rec.file)) && !String(rec.file).startsWith("cf_")) assert.ok(validated > 0, `${rec.file}: no Ork codex row validated`);
  });
}

test('ork codex rows through the stratagem framework: Ork rows were compared', () => {
  // The bundles with Ork armies (ovo / cvo / ovc / asym) carry Ork codex rows in their validation matrix.
  const orkBundles = (G?.bundles ?? []).filter((r: Obj) => /_(ovo|cvo|ovc)_|asym/.test(String(r.file)));
  assert.ok(orkBundles.length >= 5, `${orkBundles.length} Ork bundles`);
  assert.ok(TOTALS.validated > 1000, `${TOTALS.validated} Ork codex validations`);
  assert.ok(TOTALS.offers > 0, `${TOTALS.offers} Ork codex offers`);
  console.log(`ork codex rows compared: ${TOTALS.validated} can_use_stratagem, ${TOTALS.offers} offers`);
});

test('every Ork stratagem group declares ported = the rows Godot implements (dispatcher unported-offer guard)', () => {
  assert.equal(ORK_STRATAGEM_GROUPS.length, 5);
  for (const g of ORK_STRATAGEM_GROUPS) {
    assert.ok(g.ported !== undefined, `${g.name} declares ported`);
    const implemented = g.ids.filter((i) => g.implemented[i] === true);
    assert.deepEqual([...g.ported!].sort(), [...implemented].sort(), `${g.name}: ported = Godot's IMPLEMENTED rows`);
  }
  // 40 rows, all of OrkCodex11e's registry
  assert.equal(ORK_STRATAGEM_GROUPS.reduce((n, g) => n + g.ported!.length, 0), 40);
});
