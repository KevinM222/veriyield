'use client';

import { useCallback, useLayoutEffect, useState } from 'react';
import {
  clearActivityStorage,
  emptyActivityState,
  formatActivityTime,
  readAddressLog,
  reduceActivity,
  shortAddress,
  visibleEntries,
  writeAddressLog,
} from './activityLog';
import { activityStatusCopy } from './statusCopy';

function browserStorage() {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function useActivityLog({ address, chainId, isConnected, status }) {
  const [model, setModel] = useState(emptyActivityState);
  const addressKey = typeof address === 'string' ? address.toLowerCase() : '';
  const chainKey = chainId ?? null;

  useLayoutEffect(() => {
    if (status === 'connecting' || status === 'reconnecting') return;
    const storage = browserStorage();

    if (!isConnected || status === 'disconnected' || !addressKey) {
      setModel((current) => {
        const next = reduceActivity(current, { type: 'disconnect' });
        if (next !== current) clearActivityStorage(storage);
        return next;
      });
      return;
    }

    const stored = readAddressLog(addressKey, storage);
    setModel((current) => {
      const next = reduceActivity(current, {
        type: 'sync',
        address: addressKey,
        chainId: chainKey,
        stored,
      });
      if (next !== current) writeAddressLog(addressKey, next.entries, storage);
      return next;
    });
  }, [addressKey, chainKey, isConnected, status]);

  const log = useCallback((event, detail = '') => {
    const storage = browserStorage();
    setModel((current) => {
      const next = reduceActivity(current, { type: 'log', event, detail });
      if (next !== current && next.address) writeAddressLog(next.address, next.entries, storage);
      return next;
    });
  }, []);

  return {
    entries: visibleEntries(model, { isConnected, address: addressKey }),
    log,
  };
}

export function ActivityLogList({ isConnected, entries }) {
  const statusCopy = activityStatusCopy(isConnected, entries?.length || 0);
  let body;
  if (statusCopy) {
    body = <p role="status" aria-live="polite" className="text-sm text-gray-300">{statusCopy}</p>;
  } else {
    body = (
      <div className="space-y-4">
        {entries.map((item) => (
          <div key={item.id} className="border-b border-gray-700/50 pb-3 last:border-0">
            <p className="text-xs text-gray-500">{formatActivityTime(item.timestamp)}</p>
            <p className="font-medium text-sm mt-1 text-white">{item.event}</p>
            <p className="text-xs text-gray-400 mt-1">
              {item.chain} · <span title={item.address}>{shortAddress(item.address)}</span>
            </p>
            {item.detail ? <p className="text-xs text-gray-400 mt-1 break-all">{item.detail}</p> : null}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan-500/20 shadow-xl">
      <h2 className="text-lg mb-2 text-cyan-400">Activity Log</h2>
      <p className="text-xs text-gray-400 mb-4">Local session log on this device. Not on-chain history.</p>
      {body}
    </div>
  );
}
