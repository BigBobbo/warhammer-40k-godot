// The game app (plan Phase 6/7 shell). See src/ui/app.ts for the screens.
import '@w40k/ui-kit/ui-kit.css';
import './style.css';
import { App } from './ui/app.ts';
import { installAppTestHost } from './ui/test-host.ts';

const app = new App(document.getElementById('app') as HTMLElement);
installAppTestHost(app); // window.__game: @w40k/game-test's API (the App is __game.app; ?scenario=<id>)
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
