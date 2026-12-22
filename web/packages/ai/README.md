# @w40k/ai

Port of the Godot AI (`40k/scripts/AIDecisionMaker.gd`, `AIAbilityAnalyzer.gd`, `autoloads/AIPlayer.gd` state).
Plan: `.llm/web-migration-plan.md` §4 Phase 4; inventory: `.llm/port-inventory/ai.md`. Pure TS, no DOM, no timers, no file IO in `src/`.

| Module | Godot source | Oracle (40k/tools/parity/…) |
|---|---|---|
| `params.defaults.ts` (GENERATED: `npm run gen:params`, `--check` in tests) | every numeric `const` + every `get_param` name/default of AIDecisionMaker.gd | `export_ai_params_goldens.gd` (const map by reflection) |
| `params.ts` | config layers, profiles, rule DSL, `get_param` / `get_param_int` (keeps the first-profile `_get_base_param_value` bug) | same, 12 resolver scenarios |
| `memory.ts`, `memory-map.ts` | every static of AIDecisionMaker + AIPlayer fields; reset sets; suggest snapshot contract | same (which fields each reset clears) |
| `rng.ts` | M2 AI noise stream (`set_ai_seed`, `ai_randf/randi/shuffle`, suggest preview seed) | same |
| `records.ts` | thinking steps, decision records, term ledger | — (via resolver scenarios) |
| `data.ts` (+ `scripts/build-data.ts`, `npm run gen:data`) | `40k/data/ai_config.json`, `ai_profiles/`, `ai_plans/` | generator `--check` |
| `eval/abilities.ts` | AIAbilityAnalyzer.gd | `export_ai_abilities_goldens.gd` (17 armies, 1,620 queries) |
| `eval/damage.ts` | `_estimate_weapon_damage`, `_estimate_melee_damage` + helpers | `export_ai_damage_goldens.gd` (50,200 estimates) |
| `f32math.ts` | glibc 2.39 `atan2f` (Vector2.angle) | `scripts/gen-libm-atan2f.py` (libm via ctypes) |

```bash
npm test -w @w40k/ai
npx tsc -p packages/ai/tsconfig.json
export PATH="$HOME/bin:$PATH"   # regenerate an oracle (clean 40k/ tree), e.g.
godot --headless --path 40k -s tools/parity/export_ai_damage_goldens.gd -- --out=/abs/godot-ai-damage.json
gzip -9 -n -c /abs/godot-ai-damage.json > web/packages/ai/test/fixtures/godot-ai-damage.json.gz
```

Known divergence: double `cos`/`sin` (oval/rectangular base radii) come from glibc in Godot, which picks an FMA variant on FMA CPUs; V8 differs in the last bit on ~3% of inputs. The damage goldens accept that (<= 4e-15") for closest-model distances only, list every case and cap them at 5 (1 today).
