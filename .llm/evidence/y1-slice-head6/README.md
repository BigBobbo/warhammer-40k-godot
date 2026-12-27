# Y1 head-6 rerun (05015f4c3): cf_g01 phone fixed, #822 Warbikers D move-drag (for Y3)

`node packages/net/e2e/human-game.ts --active --profile fixed --viewport phone --out DIR` from web/ on 05015f4c3: cf_g01, the default root, human P2. Not fully deterministic; the dump is the repro.

The gap: in R4 Movement, 1 of the 6 models of U_WARBIKERS_D (m5) found no legal spot on the way to the AI's destination.
The runner drags model by model, turned 0° in place; 5 models were placed. m5's ghost was refused: "Cannot end move on top of another model".
The AI's BEGIN_NORMAL_MOVE steered around solid terrain (generator-21); its _ai_move_adjustments are in the dump's aiAction.

- `gap-cf_g01-move-drag-seq822.json.gz`: the room's state, openDecisions, waitingOn and aiAction (with the AI's planned staging).
- `cf-phone-fixed.log`: the full run log. grep "board gap [move-drag]".
