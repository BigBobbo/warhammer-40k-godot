// Test wiring for targeting (checklist 2.2): WeaponDeps / UnitDeps from the real
// src/weapons and src/rules modules (what session N's defaultRulesDeps() will
// provide), EngagementDeps from src/rules/targeting-deps.ts.
import { readFileSync } from 'node:fs';
import { GENERATED_DIR } from '../../src/data/build.ts';
import { LoadoutResolver } from '../../src/data/loadout/index.ts';
import type { LoadoutContext, LegacyWeaponTables, LoadoutIndex } from '../../src/data/loadout/index.ts';
import * as W from '../../src/weapons/index.ts';
import { attachedUnitKeywords } from '../../src/rules/attached.ts';
import { resolveBearerModel } from '../../src/rules/model-stats.ts';
import { unitHas } from '../../src/rules/unit-abilities.ts';
import { createTargetingDeps } from '../../src/rules/targeting-deps.ts';
import type { TargetingDeps } from '../../src/rules/targeting.ts';
import type { HookEnv } from '../../src/codex/hooks.ts';
import type { RulesLog } from '../../src/rules/engagement.ts';

type Obj = { [k: string]: any };

const genJson = (name: string): any => JSON.parse(readFileSync(GENERATED_DIR + name, 'utf8'));
export const legacy = genJson('loadout-legacy-weapons.json') as LegacyWeaponTables;
const index = genJson('loadout-index.json') as LoadoutIndex;

export function loadoutCtx(): LoadoutContext {
  return { resolver: new LoadoutResolver(index, { edition: 11 }), legacy };
}

export function targetingDeps(opts: { env?: HookEnv; log?: RulesLog; ctx?: LoadoutContext } = {}): TargetingDeps {
  const ctx = opts.ctx ?? loadoutCtx();
  const tables: W.WeaponTables = { legacy };
  return createTargetingDeps({
    weapons: {
      getWeaponProfile: (wid: string, board: Obj) => W.getWeaponProfile(wid, board, tables) as Obj,
      fromWeapon: (p: Obj) => W.fromWeapon(p),
      hasLethalHits: (wid: string, board: Obj) => W.hasLethalHits(wid, board, {}, tables),
      hasSustainedHits: (wid: string, board: Obj) => W.hasSustainedHits(wid, board, {}, tables),
      getAntiKeywordData: (wid: string, board: Obj) => W.getAntiKeywordData(wid, board, tables) as unknown as Obj[],
      getUnitWeapons: (uid: string, board: Obj) => W.getUnitWeapons(uid, board, ctx),
    },
    units: {
      unitHas: (u: Obj, a: string) => unitHas(u, a),
      unitHasKeyword: (u: Obj, k: string) => W.unitHasKeyword(u, k),
      attachedUnitKeywords: () => null,
      resolveBearerModel: (a: Obj, b: string, board: Obj) => resolveBearerModel(a, b, board),
    },
    tables,
    env: opts.env,
    log: opts.log,
  });
}

export { attachedUnitKeywords };
