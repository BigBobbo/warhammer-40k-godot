# @w40k/ui-kit

Game UI panels rendered from engine `State` through engine queries (no rules
copied). Framework-free TypeScript; every panel is `mountX(host, model, events)`
returning `{ el, update(model), destroy() }`.

## Host contract

- `UiModel { ctx, state, viewer, log?, selectedUnitId?, available? }`.
  `available` overrides the phase's available-actions lookup (the engine's
  per-phase functions, then the handler's `availableActions`).
- `UiEvents { onAction, onSelectUnit, onHover, onHighlight(ids | null), onBoardMove(move | null) }`.
  Panels never dispatch. The host dispatches `onAction(a)` on its session and
  calls `hud.update(model)`.
- Actions whose type starts with `__UI_` (`__UI_CANCEL__`,
  `__UI_RETURN_TO_MENU__`) are host-side. Never dispatch them.

## HUD

`mountHud(host, model, events, { boardPanel?, tab? })` gives you:

- `boardSlot`: the board mounts here.
- `boardPanelSlot`: the "Controls" tab, present when `boardPanel` is set.
- `update(model)`, `prompt(req | null)`, `tab(name)`, `setDraft(draft | null)`, `destroy()`.

The HUD must be given a fixed height, e.g. `height: 100dvh`. With
`height: auto` the board row collapses on phones.

On desktop the side panes are stacked and the tab buttons are hidden, so
switch tabs with `hud.tab(...)` rather than by clicking.

## Prompts

`pendingRequests(ctx, state, available?)` builds the prompts from three sources:

- the open stratagem window;
- the phase's offers, classified by `DIALOGS`, the 33 Godot dialogs;
- pending secondary interactions (Marked for Death, A Tempting Target, Beacon);
- last, the Command-phase mission prompts of `src/missions.ts`: Punishment's Condemn,
  the Disruption relic markers, the Burden of Trust guards. Godot opens them once the
  drawn-missions review is closed.

Two more builders:

- `requestFromResult(state, action, result)` covers result-driven prompts: re-roll,
  epic challenge, Counter-Offensive, weapon sequence, weapon order.
- `src/forms.ts` covers the non-reactive Godot dialogs (`SCRIPT_DIALOGS`) and the
  fight steps.

Show any of them with `mountPrompt` / `hud.prompt`.

## Codex prompts

Faction sessions add `src/codex/<faction>.ts` and list it in `CODEX_PROMPTS`
(`src/codex/index.ts`, Z3's `CodexPrompts`: `offerOptions`, `consumes` +
`phaseRequests`, `formationOption`). A module can also be registered at run time with
`registerCodexPrompts({ id, requests?(ctx, state), fromResult?(ctx, state, action, result) })`,
which can provide:

- `requests`: its pending prompts, shown after the stratagem window and the
  secondary interactions, before the phase's own prompts.
- `fromResult`: tried before the core result prompts.

Rules for modules:

- Every option must be an action the engine accepts. Check with
  `engineAccepts` or `engineValidate` from `forms.ts`.
- A module that throws is skipped; its error is logged.

## End Phase

The HUD sends the phase bar's End through `endPhaseRequest`, which ports
Godot's `_phase_action_needs_confirm`:

| Phase | What is asked first |
|---|---|
| Command | battle-shock warning when tests are left |
| Deployment | deployment summary |
| Shooting | shooting summary |
| Fight | end-of-fight confirm in the Fight step, once every eligible unit has fought |
| Scoring, Movement, Charge | plain confirm |
| Formations, roll-offs | none |

Pass `confirmEndPhase: false` to `mountHud` to skip it.

## Board moves (agreed with @w40k/board)

A `'board'` prompt option carries a `BoardMove`. These are pile in,
consolidate (with its 12.08 objective) and disembark placement.

```ts
interface BoardMove {
  kind: 'pile_in' | 'consolidate' | 'disembark';
  unitId: string; player: number; maxInches: number;
  notes: string[];                 // engine constraints in words
  objective?: string;              // consolidate: chosen_objective
  validate(draft: BoardDraft): { valid: boolean; errors: string[] }; // the phase handler's validate of the full action
  action(draft: BoardDraft): Action;
}
type BoardDraft = { [modelIndex: string]: { x: number; y: number } }; // px
```

The move runs in four steps:

1. When a board option becomes active, the HUD calls `events.onBoardMove(move)`
   and the board enters drag mode for `move.unitId`. A prompt with a single
   board option makes it active straight away.
2. On every drag, the board calls `hud.setDraft(draft)`. ui-kit validates the
   draft, shows the engine's errors and enables Confirm once the move is legal.
   The board may call `move.validate` itself to colour models.
3. Confirm sends `onAction(move.action(draft))`. Skip and decline are ordinary
   actions.
4. Closing the prompt calls `onBoardMove(null)`.

## Tests

- `npm test`: happy-dom tests on cf_g01 engine states. Every emitted action is
  dispatched through the engine.
- `npm run test:e2e`: Vite demo + Playwright at 1440×900 and 390×844.
  Screenshots go to `web/test-results/ui-kit/`.
- `npm run demo:states`, then `npm run dev`: the demo. Its states are fetched at
  run time from `demo/public/` (git-ignored).
