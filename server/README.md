# w40k relay server + Army Builder

Two things live here:

1. **relay-server.js** — the multiplayer relay + persistence server (WebSocket
   game relay, SQLite-backed `/api/saves` and `/api/armies`, static hosting of
   `public/`). Deployed to fly.io as `warhammer-40k-godot` (see `fly.toml`).
2. **public/** — the **Army Builder** web app served at `/`: build 40k lists in
   the browser, import existing ones, edit them, and save them where the game
   reads them.

## Army Builder

The page is a full list builder driven by the
[`@alpaca-software/40kdc-data`](https://40kdc.alpacasoft.dev) engine — the same
dataset + roster/loadout/legality code behind list-builder.alpacasoft.dev —
bundled for the browser at `public/js/vendor/40kdc-data.mjs`.

Player flow:

- **Build**: pick faction (all ~23 dataset factions; Orks / Adeptus Custodes /
  Space Marines / Agents allies have full in-game rule automation, others are
  badged), detachment, points (1000/2000), Force Disposition; add datasheets;
  per unit set squad size (real point tiers, 11e ordinal-banded pricing), edit
  wargear with legal-bounds steppers (swaps auto-balance per the authored
  wargear options), pick an enhancement, designate the warlord, attach leaders.
- **Import**: paste GW app / New Recruit (text or JSON) / ListForge /
  rosterizer exports (package importer), or the old loose format
  (`js/parser.js` fallback), or upload a saved game army JSON. Squad sizes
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

| Path | What |
| --- | --- |
| `public/js/builder/` | the app: `store.js` (roster state over the package engine), `main.js` (views), `dialogs.js`, `importers.js`, `api.js`, `ui.js` |
| `public/js/lib/gameformat.mjs` | **shared** Roster ⇄ schema-2 game JSON converter — also used by `scripts/40kdc/generate-armies.mjs`; change it there for both |
| `public/js/lib/dckit.mjs` | shared pure dataset helpers (faction-scoped resolver etc.) |
| `public/js/lib/canon.mjs` | generated: game-name canonicalization table from the .gd dispatch tables |
| `public/js/vendor/40kdc-data.mjs` | generated: the package (40kdc 1.4.5, the release the game's `40k/data/40kdc` extract uses) + RAW_DATA bundled for the browser (10.9MB, gzipped by the server) |
| `public/js/lib/data-patches.mjs` | patches RAW_DATA at load (`store.js`): the codex datasheet overlay + the codex detachments/enhancements |
| `public/js/lib/codex-11e-datasheets.mjs` | generated (`scripts/40kdc/gen_codex_builder_patch.mjs`): every record the game's `40k/data/40kdc` (Wahapedia codex import) has differently from the bundle — the builder converts exactly what the game loads |
| `public/js/parser.js` | legacy loose-format text parser (fallback import path) |

Regenerate the generated files after bumping the dataset package or when
the game's ability-dispatch tables change (the bundle step also refreshes the
codex overlay; `npm run codex11e` refreshes it after a Wahapedia re-import):

```bash
cd scripts/40kdc && npm install && npm run bundle
```

### The army JSON contract

Exports are schema-2 army files (the format under `40k/armies/`):
`ArmyListManager` validates structured weapon abilities against
`AbilityRegistry`, dispatches faction/ability/enhancement behavior on exact
names, and parses transport capacity from ability text — the converter
(`gameformat.mjs`) emits all of those in the game's expected shapes, with
canonicalized names. Round-trip fidelity is pinned by tests.

## Running locally

```bash
cd server && npm install
node relay-server.js            # http://localhost:9080
```

The desktop game defaults to `http://localhost:9080` (override with a
`40k/server_config.json` containing `{"api_url": "..."}`), so a local server
gives you the full loop: build in the browser → save to cloud → the game's
menu lists it.

Note: the in-game MCP bridge also defaults to port 9080 — when running both,
start the game with `GODOT_MCP_PORT=9082`.

## Tests

```bash
cd server
npm test          # converter round-trip/golden tests + legacy parser tests
npm run test:e2e  # boots the server on a temp DB and drives the real page
                  # headless (Playwright; uses /opt/pw-browsers/chromium)
```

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

The Combat Calc lives in `web/apps/calc` since Phase 0 S7 (built into `web/dist/calc`, which this server serves
first); see `web/README.md`. The commands here forward to `web/`:

- `npm run test:calc`: the unit tests (`cd web && npm run test:calc`). `npm test` here keeps `tests/calc-advise*.test.mjs`, the server side of "Ask for a plan".
- `npm run test:e2e:calc:fast`: the browser tests in four parallel parts, about 4 minutes (`E2E_SHARDS=n` to change the number). `npm run test:e2e:calc` runs the same checks in one process. Both build `web/dist` first when it is stale.
- The calc's data generators (`npm run gen:calc-terrain`, `gen:calc-stratagems`, `gen:calc-abilities`, `gen:calc-wahapedia`, `tools/gen-event-pack.mjs`) write into `web/apps/calc` and `web/packages/data`, and need `cd web && npm ci` first (they import the calc's modules through its `@w40k/*` packages).
- `STATIC_OVERRIDE_DIR` (tests only): a file in that directory is served in place of the one in the static roots (`web/dist`, then `public/`).
- `POST /api/calc-log`: a finished game's prediction record (`web/apps/calc/src/gamelog.mjs`), sent only when the player has switched "Send finished games" on. Stored in the `calc_logs` table as JSON, at most 200,000 characters each. `GET /api/calc-log` returns the number stored.
  To read them: `sqlite3 "$DB_PATH" "select data from calc_logs order by id desc limit 5"`.
