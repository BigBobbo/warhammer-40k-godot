# Codex: Adeptus Custodes (11e) stratagems (checklist 3.3, session Z4)

Port of `40k/scripts/codex/custodes/CustodesCodex11e.gd` and its four group scripts.

| Module | Godot | What |
|---|---|---|
| `fight.ts` | `CustodesCodexFight.gd` | 11 stratagems (Blademastery, Duty unto Death, Grim Responsibility, Shield of Honour, Avenge the Fallen, Emperor's Domain, Bearers of His Light, Slayers of Nightmares, Indomitable Guardians, Lightning Wrath, Honoured Interred) + hit / wound effects, Fight On Death roll, pile-in / consolidation / next-fighter consumers |
| `shooting.ts` | `CustodesCodexShooting.gd` | 9 stratagems (Psy-chaff Volley, Purgation Sweep, Prime Target, Tip of the Talon, Advanced Stabilisers, Inevitable Annihilation, Vigil Unending, In Auramite Clad ×2) + AP, hit stack filter, bonus attacks, strength, PRIME TARGET single re-rolls, "has attacked" expiry |
| `movement.ts` | `CustodesCodexMovement.gd` | 13 stratagems + IMPENETRABLE BASTION, NO ESCAPE's auto-resolved charge (ReactiveMove11e surge), RAPID REACTIONS' forced assignments, Golden Light, Inexorable, turn-long grants |
| `other.ts` | `CustodesCodexOther.gd` | 8 stratagems incl. UNLEASH THE LIONS (`<id>_L<n>` split ids, byte for byte), GILDED CHAMPION (UnitAbilityManager restore), VICTORY BEFORE DEATH, charge-roll modifier |
| `common.ts` | `CustodesCommon.gd:175-441` | Attached-unit groups, heads, engagement, objectives, labels, dice (`roll_dice`: one `make_rng()` per call, the shared test-seed counter) |
| `deps.ts` | — | Engine queries Godot reached through autoloads (weapons, LoS, eligible targets, the live FightPhase): defaults from the ported modules; weapons need `ctx.data.loadout` (a `LoadoutContext`); override per context with `setCustodesStratagemDeps` |
| `index.ts` | `CustodesCodex11e.gd` | Dispatcher hooks (answer only for Custodes rows) + engine hooks, `registerCustodesStratagems` (in `codex/register.ts`) |

Rule functions are plugged into session U's generic `CodexDispatcher` (`../stratagem-groups.ts` → `CUSTODES_DISPATCHER`).

## Differences from Godot (on purpose)

- `clear` and `on_unit_has_attacked` return the net writes of Godot's in-place erases as diffs.
- IMPENETRABLE BASTION / VICTORY BEFORE DEATH (`MissionManager.secure_objective`) and GILDED CHAMPION (`UnitAbilityManager.restore_once_per_battle_use`) return the manager writes as diffs before the flag diff (Godot mutates the managers in place first).
- Apply follow-ups (SWIFT AS THE EAGLE, NO ESCAPE, RAPID REACTIONS, SELFLESS SERVICE) go through the `apply` concat hook as a marker element (`CODEX_APPLY_FOLLOWUP`).
- `charge_roll_modifier` is a `sum` hook but returns Godot's TOTAL (base bonus included): the Charge phase call site passes its base bonus and uses the result in place of it, as `ChargePhase.gd:847` does.

Godot defects copied: `.llm/godot-defects-copied.md` § Z4 (Z4-1 PRIME TARGET in-place spend).

## Oracle

`test/custodes-stratagem-goldens.test.ts` vs `40k/tools/parity/export_custodes_stratagem_goldens.gd` (replay bundles g11 / g13 / g03, every 7th phase event, + the ten `cus11e_*` save fixtures; each as recorded and with keyword / flag pokes: 68 samples, ~880k eligible-target calls, ~390k validations, ~9.9k applies with their RNG draws, ~2.8k hook matrices): eligible targets per generated window ctx, validate reasons, AI kind + score, apply (diffs, follow-up, RNG draws), manager writes, engine hooks, clear. Exact. Every Custodes row is applied at least once except INDOMITABLE GUARDIANS (below).

Not reachable by the exporter (no live FightPhase instance): INDOMITABLE GUARDIANS' "eligible to fight" (always false there), Shield of Honour's confirmed-attacks rule and Duty unto Death's "already selected to fight" (both read `phase_state.fight` in the port). They need the Fight phase port (Y6) to be checked by segment replay.
