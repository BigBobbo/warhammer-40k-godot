# Saved Deployments

Practise deploying your list with no opponent, save the layout, and load it in a
real game — or save the deployment you just made in a real game.

## Where things are

| Where | What |
|---|---|
| Main menu → **Practice Deployment** | Solo session for the **Sandbox Army**, on exactly the board **Start Game** would build (Force Disposition + terrain variant + mission from Mission Settings). Banner: **Save / Load Deployment**, **Restart**, **Exit to Menu**. |
| Any game → top bar **Deployments** | Save your deployment, or load a saved one. Lists your saves for this army with *Fits this game?* (same zone & terrain / different terrain / different zone). |
| Declare Battle Formations → **Saved deployment … Fill In** | Sets leaders, transports and reserves as saved. Still editable before Confirm. Shown only when the army has saves. |
| Deployment phase → **Place from saved: \<name\> (N left)** | Places your units on their saved spots. One unit per click while the opponent still has units (deployment alternates); everything at once in practice or once they are done. A blocked spot is skipped and left for you to place by hand. |

Saving is possible during Deployment and at any point later in that game (the
end-of-deployment layout is kept). A game loaded from a save made after
deployment has no record to save.

## How it works

- Storage: `user://deployments/<slug>.json`. Each file is a `wh40k_ai_plan` v1
  document (see `PLAN_FORMAT.md`) with `purpose: "player_deployment"` and no
  earmarks. It is **not** on the AI plan search path, so it never auto-matches
  an AI seat.
- Always stored in the **player-1 frame**: a seat-2 recording drops the `_P2`
  mirror-match suffix and is mirrored through `[44-x, 60-y]`. Loading at seat 2
  mirrors it back, so one file works at either seat.
- Recording reuses `PlanRecorder.build_plan`; validation `PlanValidator`;
  placement the AI plan consumer (`AIDecisionMaker._plan_deployment_action`,
  with its overlap / wall / zone repair). Actions go through
  `NetworkIntegration.route_action` like any player action.
- Code: `scripts/SavedDeploymentManager.gd` (static), `dialogs/SavedDeploymentsDialog.gd`,
  the "Saved Deployments" block in `scripts/Main.gd`, the fill row in
  `scripts/FormationsDeclarationDialog.gd`, `MainMenu._launch_sandbox`.

## Tests

- Windowed: `tests/scenarios/sp/saved_deployments_practice_and_reuse.json`
  (practice → save → restart → fill + place → real game vs AI → save from the game).
- Headless: `godot --headless --path . -s tests/unit/test_saved_deployments.gd`
  (seat-2 recording, round trip at both seats, re-keying, save/list/delete).
