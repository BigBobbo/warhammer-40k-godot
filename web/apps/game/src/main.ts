// The game app (plan Phase 6/7 shell). See src/ui/app.ts for the screens.
import '@w40k/ui-kit/ui-kit.css';
import './style.css';
import { App } from './ui/app.ts';

const app = new App(document.getElementById('app') as HTMLElement);
// window.__game (@w40k/game-test's API; the App is __game.app; ?scenario=<id>): dev servers and test
// builds only (VITE_W40K_TEST_HOOK=1, set by the e2e scripts' builds). A release build folds the
// condition to false and leaves the test host and @w40k/game-test out of the bundle.
if (import.meta.env.DEV || import.meta.env.VITE_W40K_TEST_HOOK === '1') {
  const { installAppTestHost } = await import('./ui/test-host.ts');
  installAppTestHost(app);
}
window.addEventListener('error', (e) => app.log(`ERROR ${e.message}`));
window.addEventListener('unhandledrejection', (e) => app.log(`ERROR (promise) ${String((e as PromiseRejectionEvent).reason)}`));
await app.start();
document.body.dataset.ready = '1';

// Offline: the service worker the build writes (web/tools/vite/sw-plugin.mjs) caches this version's files.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').then(
    (r) => app.log(`service worker registered (${r.scope})`),
    (e) => app.log(`service worker not registered: ${String(e)}`),
  );
}
