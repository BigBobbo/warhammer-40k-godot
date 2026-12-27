// What a phone does that a desktop does not: its screen goes dark, its browser is put away and brought back, and a
// page runs full screen only from the Home Screen.

type Sentinel = { release(): Promise<void>; addEventListener(type: 'release', f: () => void): void };
type WakeLockHost = { wakeLock?: { request(type: 'screen'): Promise<Sentinel> } };

/**
 * Keep the screen on while `want()` (a game is on): asked again when the page is shown again (the browser drops the
 * lock when it is hidden). A browser without the API, or one that refuses (battery saver), only logs it.
 */
export function keepAwake(want: () => boolean, log: (line: string) => void, nav: WakeLockHost = navigator as WakeLockHost): { sync(): Promise<void>; stop(): void } {
  let lock: Sentinel | null = null;
  let busy = false;
  let stopped = false;
  let said = '';
  const sync = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      // (looked at again after each wait: the page may have been hidden, or the game left, meanwhile)
      for (let i = 0; i < 3; i++) {
        const on = !stopped && document.visibilityState === 'visible' && want();
        if (on === (lock !== null) || (on && nav.wakeLock === undefined)) break;
        if (on) {
          const l = await nav.wakeLock!.request('screen');
          lock = l;
          l.addEventListener('release', () => {
            if (lock === l) lock = null;
          });
          log('screen wake lock on');
        } else {
          const l = lock!;
          lock = null;
          await l.release();
          log('screen wake lock off');
        }
      }
    } catch (e) {
      const why = String((e as Error)?.name ?? e);
      if (why !== said) log(`screen wake lock not available: ${why}`);
      said = why;
    }
    busy = false;
  };
  const onShow = (): void => void sync();
  document.addEventListener('visibilitychange', onShow);
  void sync();
  return {
    sync,
    stop() {
      stopped = true;
      document.removeEventListener('visibilitychange', onShow);
      void sync();
    },
  };
}

/** Tell `back(awayMs)` when the page is shown again after being away, and when the network returns (awayMs 0). */
export function onReturn(back: (awayMs: number) => void): () => void {
  let left = 0;
  const onVisible = (): void => {
    if (document.visibilityState === 'hidden') left = Date.now();
    else if (left > 0) {
      const away = Date.now() - left;
      left = 0;
      back(away);
    }
  };
  // (Safari restores a page from its back-forward cache without a visibilitychange)
  const onShow = (e: PageTransitionEvent): void => {
    if (e.persisted) back(Number.POSITIVE_INFINITY);
  };
  const onLine = (): void => back(0);
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('pageshow', onShow);
  window.addEventListener('online', onLine);
  return () => {
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('pageshow', onShow);
    window.removeEventListener('online', onLine);
  };
}

/** How this browser puts the page on the Home Screen: 'ios' by hand (Share), 'prompt' with our button, null: no hint. */
export function homeScreenWay(v: { ua: string; touchPoints: number; standalone: boolean; canPrompt: boolean; coarse: boolean }): 'ios' | 'prompt' | null {
  if (v.standalone || !v.coarse) return null;
  // (an iPad says it is a Macintosh; a Mac has no touch screen)
  if (/iPhone|iPad|iPod/.test(v.ua) || (/Macintosh/.test(v.ua) && v.touchPoints > 1)) return 'ios';
  return v.canPrompt ? 'prompt' : null;
}

const HINT_KEY = 'w40k-home-screen-hint';
export function hintDismissed(kv: { getItem(k: string): string | null } = localStorage): boolean {
  try {
    return kv.getItem(HINT_KEY) === 'no';
  } catch {
    return true;
  }
}
export function dismissHint(kv: { setItem(k: string, v: string): void } = localStorage): void {
  try {
    kv.setItem(HINT_KEY, 'no');
  } catch {
    // (no storage: it is back next time)
  }
}
