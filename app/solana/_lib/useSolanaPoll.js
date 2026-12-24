'use client';

import { useEffect, useRef } from 'react';
import { nextRefreshDelay, shouldRunRefresh } from './refreshPolicy';

export function useSolanaPoll(enabled, refresh, { minGapMs } = {}) {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const lastAt = useRef(0);
  const hiddenStreak = useRef(0);

  useEffect(() => {
    if (!enabled) return undefined;
    let timer = 0;
    let cancelled = false;

    function hidden() {
      return typeof document !== 'undefined' && document.visibilityState !== 'visible';
    }

    function online() {
      return typeof navigator === 'undefined' || navigator.onLine !== false;
    }

    function schedule() {
      if (cancelled) return;
      const delay = nextRefreshDelay({ hidden: hidden(), hiddenStreak: hiddenStreak.current });
      timer = window.setTimeout(tick, delay);
    }

    function tick() {
      if (cancelled) return;
      const isHidden = hidden();
      if (isHidden) hiddenStreak.current += 1;
      else hiddenStreak.current = 0;
      const now = Date.now();
      if (shouldRunRefresh({
        hidden: isHidden,
        online: online(),
        lastAt: lastAt.current,
        now,
        minGapMs,
      })) {
        lastAt.current = now;
        refreshRef.current();
      }
      schedule();
    }

    function onVisible() {
      if (hidden()) return;
      hiddenStreak.current = 0;
      const now = Date.now();
      if (!shouldRunRefresh({
        hidden: false,
        online: online(),
        lastAt: lastAt.current,
        now,
        minGapMs: minGapMs ?? 20_000,
      })) return;
      lastAt.current = now;
      refreshRef.current();
    }

    schedule();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, minGapMs]);
}
