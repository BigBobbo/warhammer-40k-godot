# Tank Shock prompt: per-target buttons (TankShockDialog port)

Board e2e `cd web/packages/board && node scripts/e2e.ts --only tankshock` (desktop + phone, faithful + fixed).
g72 step 242 (`board/test/fixtures/g72_tank_shock_seq242.w40ksave` + `.actions.json`, seed 4072 counter 63), board = seat P1
of an in-page room: P1's recorded Battlewagon Gamma charge into the Allarus Custodians, then P1's IMPENDING KRUNCH
window is declined, which opens Tank Shock.

- `before-board-tank-shock-prompt-faithful.png`: before. The prompt shows only "No" (the target-less USE_TANK_SHOCK is refused).
- `board-tank-shock-prompt-*.png`: after. "Tank Shock (1 CP): Allarus Custodians (2 models)" and "Decline".
- `board-tank-shock-used-*.png`: after the real click. The room accepts USE_TANK_SHOCK {payload.target_unit_id}, 1 CP is spent (4 -> 3) and the prompt closes.

Before the fix: 2 FAIL per viewport (only "No"). After the fix: 12/12 PASS. Full board e2e: 1851/0.
