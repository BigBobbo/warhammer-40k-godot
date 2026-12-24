# human-game --active gap dumps (for Z2)

From `node packages/net/e2e/human-game.ts --active` (cf_g01, human P2, desktop) on Y1's runner d67f0bb1e with Z3's
per-model reserves 44ab9b89d merged locally. The room had been restored from SQLite (seq 516), so each dump holds
the room's own state AT the gap (`before.state`, `before.seq`), its open decisions and waitingOn, not a rebuild
from seq 0.

- `gap-cf_g01-consolidate-seq846.json.gz` — R5 Fight, CONSOLIDATE U_DEFFKOPTAS_B: the AI's end points
  m4 (323.6, 2145.2), m5 (335.9, 2046.9), m6 (471.1, 2108.1) (AI movements keys 3 / 4 / 5); the board's fight
  draft took 3/3 drags and judged them invalid ("Model 3 would overlap with U_DEFFKOPTAS_B/4, … with walls").
- `gap-cf_g01-button-seq826.json.gz` — R5 Charge, SKIP_CHARGE U_DEFFKOPTAS_B (no board button on that tree; Z2's
  #skip-charge 3743eb96c was not in it).
- `gap-cf_g01-ai-illegal-move-seq814.json.gz` — another run (runner ec02d1c6a + Z3 44ab9b89d, desktop): R5 Fight, the
  AI's PILE_IN for U_DEFFKOPTAS_B refused by the engine on that state ("Model 3 would overlap with walls"); the
  room's own state at #814 (restored room), its open decisions and waitingOn. For AI2's oval pile-in fix.
