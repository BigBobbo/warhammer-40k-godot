# Per-model reserves arrival in the fixed rules profile (integrator report, f7deb91fc)

**Symptom.** `human-game.ts --active --profile fixed` (cf_g01, --human 2) ended with 2 assisted steps. At seq 178 (Rapid Ingress, U_DEFFKOPTAS_B) and seq 214 (PLACE_REINFORCEMENT, U_WARBIKERS_C), every per-model click was refused: "Every model must be set up: no position for model(s) 1..5". Dumps: `gap-cf_g01-*-seq178/214.json.gz`.

**Root cause, which predates wave 11 (both halves are on main aca791f98):**
- **Board:** deploy-draft.judgeStep (ARRIVAL_PER_MODEL = true since 7c6a676d5) checks each click with `validate(arrivalAction(...))`, a PLACE action that sets up only the model being placed.
- **Engine:** AI4-RI-NULLPOS, fixed (de1caca32), refuses an arrival that leaves an alive model without a position. This is in validatePlaceReinforcement and in the Rapid Ingress validator.

In the fixed profile, which new games in the app are stamped with, every per-model click was refused. On main, with the same cf_g01 reserves fixture (`liveSessionFromBundle(..., 'reserves')`, Deffkoptas B, Deep Strike, a 100 px grid):
- faithful: 112 legal first-model clicks;
- fixed: **0 legal out of 432**, every one refused "Every model must be set up".

Main's own fixed-profile e2e passes only because that game never reaches a per-model arrival.

**Fix.**
- The board's per-model check carries `per_model_check: true`.
- The engine (isPerModelCheck) judges such an action by every per-model rule, but not by "every model must be set up".
- processPlaceReinforcement and processPlaceRapidIngressReinforcement refuse it, so a check is never a set-up.
- The confirmed set-up still has to place every model: a partial PLACE without the flag is still refused.

**Tests.** `web/packages/board/test/arrival-per-model-fixed-profile.test.ts`: 3/3 with the fix, 0/3 without. It covers the partial refusal still in force, the check accepted but not dispatchable, and every whole-legal centre (Deep Strike and Strategic Reserves) finishing 6/6 by clicks and confirming in the fixed profile.

**e2e** (f7deb91fc + this fix, `--active --profile fixed`):
- desktop: 277 clicks, 0 assisted, game over;
- phone: 297 clicks, 0 assisted, game over;
- before the fix: 312 clicks, 2 assisted, FAIL.
