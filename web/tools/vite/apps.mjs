// The apps of the web/ workspace and where each lands in web/dist (Phase 0, .llm/phase0-workspace-design.md §1, D1).
// One Vite build per app, in this order (the builder, at '/', is built first and must not wipe dist/calc or
// dist/terrain). Used by build-all.mjs, check-dist.mjs and the e2e build stamp; each app's vite.config.mjs passes
// the same values to appConfig() (app-preset.mjs).
export const APPS = Object.freeze([
  Object.freeze({ id: 'builder', base: '/', outSub: '', sw: false, devPort: 5173 }),
  Object.freeze({ id: 'calc', base: '/calc/', outSub: 'calc', sw: true, devPort: 5174 }),
  Object.freeze({ id: 'terrain', base: '/terrain/', outSub: 'terrain', sw: true, devPort: 5175 }),
]);

export const appById = (id) => APPS.find(a => a.id === id);
