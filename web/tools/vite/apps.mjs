// The apps of the web/ workspace and where each lands in web/dist (Phase 0, .llm/phase0-workspace-design.md §1, D1).
// One Vite build per app, in this order (the builder, at '/', is built first and must not wipe dist/calc or
// dist/terrain). Used by build-all.mjs, check-dist.mjs and the e2e build stamp; each app's vite.config.mjs passes
// the same values to appConfig() (app-preset.mjs).
// data40kdc: the app bundles the 40kdc dataset (@w40k/data/40kdc, through @w40k/builder-core's store), so its build
// must ship the data-40kdc-data chunk and the RAW_DATA JSON chunks; check-dist fails when such an app lacks them and
// when an app without the flag has them.
// swLazy (service-worker apps): chunk / asset names (the part before the content hash, e.g. 'enginedata' for
// ./assets/enginedata-Ciz6uitj.js) that sw.js does NOT precache: they leave SHELL for LAZY and are cached on first use
// (and carried over from an older version's cache when unchanged). Only for code the page loads on demand; check-dist
// fails if an eagerly loaded file needs one, or if a name matches no file. Default: none (everything precached).
export const APPS = Object.freeze([
  Object.freeze({ id: 'builder', base: '/', outSub: '', sw: false, devPort: 5173, data40kdc: true }),
  // calc: 🔮 Simulate (one-board S6) loads the engine, the AI and the sim worker on demand: ~3 MiB gzip kept out of the
  // install (.llm/web-deviations.md "Calc Simulate offline after one online open"). 'whatif' / 'whatif-sim': SIM's
  // Play › Table "🔀 What if…" (boardview openWhatIf -> whatif.mjs -> @w40k/whatif/calc-embed with the bundled engine
  // data), also loaded on first use only.
  Object.freeze({ id: 'calc', base: '/calc/', outSub: 'calc', sw: true, devPort: 5174, data40kdc: true,
    swLazy: Object.freeze(['whatiftab', 'whatif', 'whatif-sim', 'livegame', 'boardui', 'enginedata', 'sim.worker', 'abilities-tables', 'ai-data', 'leaders-pairings', 'loadout-index',
      'loadout-legacy-weapons', 'missions-cards', 'stratagems-core', 'stratagems-faction', 'terrain-layouts', 'zones-deployment']) }),
  Object.freeze({ id: 'terrain', base: '/terrain/', outSub: 'terrain', sw: true, devPort: 5175, data40kdc: false }),
  Object.freeze({ id: 'game', base: '/game/', outSub: 'game', sw: true, devPort: 5176, data40kdc: false }),
]);

export const appById = (id) => APPS.find(a => a.id === id);
