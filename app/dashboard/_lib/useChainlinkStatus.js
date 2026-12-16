'use client';

import { useEffect, useState } from 'react';
import { STATUS_PATH, STATUS_REFRESH_MS, normalizeStatus, statusView } from './chainlinkStatus';

export function useChainlinkStatus() {
  const [state, setState] = useState({ state: 'loading', data: null });
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    let controller = null;
    async function load() {
      controller = new AbortController();
      try {
        const response = await fetch(STATUS_PATH, { signal: controller.signal, headers: { accept: 'application/json' } });
        if (!response.ok) throw new Error('status');
        const data = await response.json();
        if (!normalizeStatus(data)) throw new Error('shape');
        if (!cancelled) setState({ state: 'ready', data });
      } catch {
        // Keep showing the last good answer (it carries its own age); only a first failure is an error.
        if (!cancelled) setState((prev) => (prev.state === 'ready' ? prev : { state: 'error', data: null }));
      }
      if (!cancelled) setNowMs(Date.now());
    }
    load();
    const refresh = setInterval(load, STATUS_REFRESH_MS);
    const tick = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => {
      cancelled = true;
      controller?.abort();
      clearInterval(refresh);
      clearInterval(tick);
    };
  }, []);

  return statusView({ state: state.state, data: state.data, nowMs });
}

export function ChainlinkStatusLines() {
  const view = useChainlinkStatus();
  return (
    <>
      <p className={`text-2xl font-semibold ${view.tone === 'critical' ? 'text-rose-300' : view.tone === 'warning' ? 'text-amber-200' : 'text-cyan-300'}`}>{view.headline}</p>
      <p className="text-sm text-gray-300 mt-2" role="status" aria-live="polite">{view.detail}</p>
    </>
  );
}
