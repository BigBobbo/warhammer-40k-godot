# w40k relay server (and where the Army Builder it serves lives)

**relay-server.js** is the multiplayer relay + persistence server (WebSocket game relay, SQLite-backed
`/api/saves` and `/api/armies`) and the static host of the web apps. Deployed to fly.io as
`warhammer-40k-godot` (see `fly.toml`; the image is built by `Dockerfile` from the repo root).

The web apps it serves are built from `web/` (Phase 0 S8 moved the last one; the unbundled `public/` tree that used
to live here is gone): the **Army Builder** at `/` (`web/apps/builder`: build 40k lists in the browser, import
existing ones, edit them, and save them where the game reads them), the **Combat Calc** at `/calc/`
(`web/apps/calc`) and **Terrain Setup** at `/terrain/` (`web/apps/terrain`). Build them with
`cd web && npm ci && npm run build`; the relay serves `web/dist` (see `web/README.md`).

## Army Builder

The page is a full list builder driven by the
[`@alpaca-software/40kdc-data`](https://40kdc.alpacasoft.dev) engine — the same
dataset + roster/loadout/legality code behind list-builder.alpacasoft.dev —
bundled for the browser at `web/packages/data/src/40kdc/40kdc-data.mjs` (`@w40k/data/40kdc`).

Player flow:

- **Build**: pick faction (all ~23 dataset factions; Orks / Adeptus Custodes /
  Space Marines / Agents allies have full in-game rule automation, others are
  badged), detachment, points (1000/2000), Force Disposition; add datasheets;
  per unit set squad size (real point tiers, 11e ordinal-banded pricing), edit
  wargear with legal-bounds steppers (swaps auto-balance per the authored
  wargear options), pick an enhancement, designate the warlord, attach leaders.
- **Import**: paste GW app / New Recruit (text or JSON) / ListForge /
  rosterizer exports (package importer), or the old loose format
  (`js/parser.js` fallback, `web/apps/builder/public/js/parser.js`), or upload a saved game army JSON. Squad sizes
  snap to point tiers, loadouts normalize into legal bounds, unmatched units
  stay listed with fuzzy datasheet suggestions.
- **Validate**: live army-construction + per-unit loadout legality
  (`checkRoster`) in the validation panel. Violations never block export —
  the game loads permissively and warns, same as always.
- **Save**: *Save to cloud* (`PUT /api/armies/<name>`) makes the list appear in
  the game's army dropdowns as `<name> (Cloud)` — immediately playable, and
  editable again later via *My Lists*. Also: download game JSON, dev-mode save
  straight into `40k/armies/`, and text export via the package serializers.
- Drafts autosave to localStorage; `/#army=<name>` deep-links a cloud list.

In-game: the main menu has **Army Builder (browser)** (opens this page at the
configured server URL) and **Refresh Cloud Armies** (re-fetches the dropdown
list without restarting).

### Code layout

Since Phase 0 S8 the builder lives in `web/` (paths below are relative to `web/`). The app imports the shared code
through its `@w40k/*` package names; the Combat Calc uses the same packages.

| Path | What |
| --- | --- |
| `apps/builder/src/` | the app: `index.html`, `js/builder/main.js` (views), `dialogs.js`, `ui.js`, `css/style.css` (Vite root; built into `web/dist`) |
| `apps/builder/public/js/parser.js` | legacy loose-format text parser (fallback import path; a classic script, served verbatim at `/js/parser.js`) |
| `packages/builder-core/src/` | `@w40k/builder-core/*`: `store.js` (roster state over the package engine), `importers.js`, `api.js`, `data-patches.mjs` (patches RAW_DATA at load: the codex datasheet overlay + the codex detachments/enhancements), `detachment-rules.mjs`, `enhancement-rules.mjs` |
| `packages/builder-core/src/gameformat.mjs` | **shared** Roster ⇄ schema-2 game JSON converter — also used by `scripts/40kdc/generate-armies.mjs`; change it there for both |
| `packages/builder-core/src/dckit.mjs` | shared pure dataset helpers (faction-scoped resolver etc.) |
| `packages/data/src/canon.mjs` | `@w40k/data/canon`, generated: game-name canonicalization table from the .gd dispatch tables |
| `packages/data/src/40kdc/40kdc-data.mjs` | `@w40k/data/40kdc`, generated: the package (40kdc 1.4.5, the release the game's `40k/data/40kdc` extract uses) + RAW_DATA bundled for the browser (10.9MB, gzipped by the server) |
| `packages/data/src/codex/codex-11e-datasheets.mjs` | generated (`scripts/40kdc/gen_codex_builder_patch.mjs`): every record the game's `40k/data/40kdc` (Wahapedia codex import) has differently from the bundle — the builder converts exactly what the game loads |
| `packages/data/src/codex/{sm,orks,custodes}-codex-11e-data.mjs` | generated (`scripts/40kdc/gen_sm_codex_builder_patch.mjs`, `gen_orks_builder_patch.py`, `gen_custodes_builder_patch.py`): the codex detachments, enhancements and points |
| `apps/builder/tests/`, `apps/builder/e2e/`, `apps/builder/fixtures/` | the unit tests (`parser.test.mjs` included), the browser tests, their lists |

Regenerate the generated files after bumping the dataset package or when
the game's ability-dispatch tables change (the bundle step also refreshes the
codex overlay; `npm run codex11e` refreshes it after a Wahapedia re-import):

```bash
cd scripts/40kdc && npm install && npm run bundle
```

The `scripts/40kdc` generators write into `web/packages/data/src/` and import `web/packages/builder-core/src/`
by relative path (the scripts are outside the `web/` workspace, so `@w40k/*` names do not resolve from them). The
modules they import use `@w40k/*` names themselves, which resolve through `web/node_modules`: run
`cd web && npm ci` once first.

### The army JSON contract

Exports are schema-2 army files (the format under `40k/armies/`):
`ArmyListManager` validates structured weapon abilities against
`AbilityRegistry`, dispatches faction/ability/enhancement behavior on exact
names, and parses transport capacity from ability text — the converter
(`gameformat.mjs`) emits all of those in the game's expected shapes, with
canonicalized names. Round-trip fidelity is pinned by tests.

## Running locally

```bash
cd web && npm ci && npm run build   # the web apps -> web/dist (the relay serves only that)
cd ../server && npm install
node relay-server.js                # http://localhost:9080
```

Without `web/dist` the relay still runs (the API, the game relay) but serves no page; it warns at boot and picks the
build up without a restart once `npm run build` has made it. `STATIC_DIRS` (a `:`-separated list of directories,
first match wins) overrides where it serves from.

The desktop game defaults to `http://localhost:9080` (override with a
`40k/server_config.json` containing `{"api_url": "..."}`), so a local server
gives you the full loop: build in the browser → save to cloud → the game's
menu lists it.

Note: the in-game MCP bridge also defaults to port 9080 — when running both,
start the game with `GODOT_MCP_PORT=9082`.

## Tests

```bash
cd server
npm test               # the relay's own tests: static serving (tests/static.test.mjs) and "Ask for a plan"
                       # (tests/calc-advise*.test.mjs)
npm run test:builder   # the Army Builder's unit tests: converter round-trip/golden tests, codex overlays,
                       # parser test (forwards to cd web && npm run test:builder)
npm run test:e2e       # boots the server on a temp DB and drives the real builder page headless (Playwright;
                       # uses /opt/pw-browsers/chromium); builds web/dist first if it is stale. Forwards to
                       # cd web && npm run test:e2e:builder-main; test:e2e:custodes|orks|codex|multidet|gw-import too
```

The builder's tests live in `web/apps/builder/{tests,e2e}` since Phase 0 S8; the commands above forward there
(Playwright is installed by `cd web && npm ci`; this package no longer depends on it).
`tests/e2e-{orks-codex,custodes-codex,multi-detachment,codex-datasheets}.mjs` stay here as two-line entry points
because the Godot windowed scenarios (`40k/tests/scenarios/sp/*_builder_*.json`, `builder_e2e`) name these paths:
each builds `web/dist` if it is stale and runs the moved script.

## Combat Calc "Ask Claude for a plan" (off by default)

The Board's Your turn card can send what it computed, plus both armies' stratagem and ability text, to Claude
and show a short plan (`calc-advise.js`, `web/apps/calc/src/advise.mjs`). It is **off unless the server has an API key**:

```bash
fly secrets set ANTHROPIC_API_KEY=sk-ant-... -a warhammer-40k-godot
```

Without the key `GET /api/calc-advise` answers `{ "enabled": false }` and the page shows nothing new. To switch it
off again: `fly secrets unset ANTHROPIC_API_KEY -a warhammer-40k-godot`.

| Variable | Default | What it sets |
|---|---|---|
| `CALC_ADVISE_MODEL` | `claude-opus-5-5` | the model |
| `CALC_ADVISE_EFFORT` | `high` | `low` is quicker and cheaper, a little weaker |
| `CALC_ADVISE_PER_CLIENT_DAY` | `30` | plans per client address per day |
| `CALC_ADVISE_GLOBAL_DAY` | `300` | plans per day for everyone: the cap on what a day can cost |
| `CALC_ADVISE_MOCK` | unset | `1`: a fixed answer and no API call (the e2e test) |

Cost and speed, measured in a trial (2026-11-27, list prices): about 15,000 input and 3,000 output tokens a plan,
30 to 45 seconds, roughly $0.12 with Claude Opus 5.5 at high effort. At the default cap a day costs at most about
$40. Every plan is billed to the key's account; there is no login, so the limits are per client address.

## Save & army persistence on fly.io (read this if "online saves disappear")

Saves and army lists are stored in a single **SQLite** file
(`DB_PATH=/data/persistence.db`) on a fly.io **volume** named `game_data`. The
server boots durable — a save survives the machine's auto-stop/auto-start cycle
(verified: write → SIGTERM → reboot → still present) — and on shutdown
`db.close()` checkpoints the WAL. At boot it logs `Persistence at boot: N saved
game(s), M army list(s)` so you can see immediately whether the volume that came
up has the data.

**The one failure mode to know about: more than one machine.** Fly volumes are
*single-attach* — each machine gets its **own** `game_data` volume. If the app
ever runs 2+ machines (an accidental `fly deploy` that leaves the old machine, a
`fly scale count 2`, or fly's HA default), the second machine has a **separate,
empty** database. With `auto_start_machines` + `min_machines_running = 0`,
requests route to whichever machine wakes, so players see their online saves
**appear and vanish at random** depending on which machine served the request.
This looks exactly like "my saved games aren't showing" even though the data is
safe on the *other* machine's volume.

Keep it to **exactly one machine on one volume**:

```bash
fly machines list -a warhammer-40k-godot   # expect ONE machine
fly volumes  list -a warhammer-40k-godot   # expect ONE game_data volume
# If there are extras: identify the volume WITH the data (its machine's boot log
# shows "Persistence at boot: N saved game(s)" with N > 0), then destroy the
# empty extra machine + its volume:
fly machines destroy <empty-machine-id> -a warhammer-40k-godot --force
fly volumes  destroy <empty-volume-id>  -a warhammer-40k-godot
```

Do not add HA machines without first moving to a replicated store
([LiteFS](https://fly.io/docs/litefs/)) or an external database (fly Postgres);
plain SQLite-on-a-volume assumes a single node.

The game client is resilient to a briefly-unreachable server (it retries
cold-start failures and shows a **⟳ Refresh** button + a clear error instead of
a blank list), but it cannot paper over a split database — that must be fixed
here, at the deployment.

## Licensing

The dataset is CC BY 4.0 (Alpaca Software and the 40kdc community
contributors). Public deployments must keep the visible **"Powered by
40kdc-data"** credit + link (page footer here; main-menu credit in the game).

## Combat Calc: tests, and the game records players choose to send

The Combat Calc lives in `web/apps/calc` since Phase 0 S7 (built into `web/dist/calc`, which this server serves);
see `web/README.md`. The commands here forward to `web/`:

- `npm run test:calc`: the unit tests (`cd web && npm run test:calc`). `npm test` here keeps `tests/calc-advise*.test.mjs`, the server side of "Ask for a plan".
- `npm run test:e2e:calc:fast`: the browser tests in four parallel parts, about 4 minutes (`E2E_SHARDS=n` to change the number). `npm run test:e2e:calc` runs the same checks in one process. Both build `web/dist` first when it is stale.
- The calc's data generators (`npm run gen:calc-terrain`, `gen:calc-stratagems`, `gen:calc-abilities`, `gen:calc-wahapedia`, `tools/gen-event-pack.mjs`) write into `web/apps/calc` and `web/packages/data`, and need `cd web && npm ci` first (they import the calc's modules and the builder store, `web/packages/builder-core`, which use `@w40k/*` packages; `gen:calc-abilities`, `gen:calc-wahapedia` and `gen-event-pack` stop with that message if it is missing).
- `STATIC_OVERRIDE_DIR` (tests only): a file in that directory is served in place of the one in the static roots (`web/dist` by default).
- `POST /api/calc-log`: a finished game's prediction record (`web/apps/calc/src/gamelog.mjs`), sent only when the player has switched "Send finished games" on. Stored in the `calc_logs` table as JSON, at most 200,000 characters each. `GET /api/calc-log` returns the number stored.
  To read them: `sqlite3 "$DB_PATH" "select data from calc_logs order by id desc limit 5"`.
