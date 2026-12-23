// The apps of the web/ workspace and where each lands in web/dist (Phase 0, .llm/phase0-workspace-design.md §1, D1).
// One Vite build per app, in this order (the builder, at '/', is built first and must not wipe dist/calc or
// dist/terrain). Used by build-all.mjs, check-dist.mjs and the e2e build stamp; each app's vite.config.mjs passes
// the same values to appConfig() (app-preset.mjs).
// data40kdc: the app bundles the 40kdc dataset (@w40k/data/40kdc, through @w40k/builder-core's store), so its build
// must ship the data-40kdc-data chunk and the RAW_DATA JSON chunks; check-dist fails when such an app lacks them and
// when an app without the flag has them.
export const APPS = Object.freeze([
  Object.freeze({ id: 'builder', base: '/', outSub: '', sw: false, devPort: 5173, data40kdc: true }),
  Object.freeze({ id: 'calc', base: '/calc/', outSub: 'calc', sw: true, devPort: 5174, data40kdc: true }),
  Object.freeze({ id: 'terrain', base: '/terrain/', outSub: 'terrain', sw: true, devPort: 5175, data40kdc: false }),
  Object.freeze({ id: 'game', base: '/game/', outSub: 'game', sw: true, devPort: 5176, data40kdc: false }),
]);

export const appById = (id) => APPS.find(a => a.id === id);
