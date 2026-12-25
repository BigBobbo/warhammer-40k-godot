# human-game --active gap dumps (Y4, desktop run)

Run (from web/): `node packages/net/e2e/human-game.ts --active --out <dir>` on epic-bell c0a9e8251 + Y4 b9b60b7c8
(merge 85c741132): bundle replay/cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz, root cf_g01, --human 2 (P2 Orks on
screen, P1 AI), desktop, **rules profile faithful** (the runner's default).

Played to the game over, 0 assisted, no RESOLVE_SHOOTING gap. The board gaps it recorded (gaps-desktop.txt), one dump each
(state before the step + the AI action, as Y1's y1-gate-c0a9e8251 dumps):

- gap-cf_g01-move-drag-seq88.json.gz — move-drag: U_STOMPA_A 0.1" translation, no legal single drag
- gap-cf_g01-placement-seq239.json.gz — placement: U_DEFFKOPTAS_B set-up not offered (nearest legal 6.0" away)
- gap-cf_g01-ai-illegal-move-seq508.json.gz — ai-illegal-move: the AI's CONSOLIDATE for U_STORMBOYZ_A refused
  (Model 2 would overlap U_WAZDAKKA_GUTSMEK_A/0); played passively
- gap-cf_g01-select-unit-seq611.json.gz — select-unit: U_GRETCHIN_A (AI DECLARE_CHARGE)
