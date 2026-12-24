// End-to-end: every Board gesture on the map turned a quarter (🔄 once): e2e-calc-board-gestures.mjs with CALC_ROT=90,
// against fixtures/board-gestures-90.golden.json (the view rotation, a web addition; USER DECISION 2026-12-24).
//   cd web && npm run test:e2e:calc:gestures-90          (the Board on BoardUI; CALC_BOARD=legacy: the calc's own board)
process.env.CALC_ROT = '90';
await import('./e2e-calc-board-gestures.mjs');
