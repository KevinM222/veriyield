'use client';

import { useCallback, useLayoutEffect, useState } from 'react';
import {
  activityListCopy,
  clearActivityStorage,
  clearAddressActivity,
  emptyActivityState,
  formatActivityTime,
  readAddressLog,
  reduceActivity,
  shortAddress,
  visibleEntries,
  writeAddressLog,
} from './activityLog';
import { confirmedActivityLink } from './positionReadout';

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

  const log = useCallback((event, detail = '', chainId) => {
    const storage = browserStorage();
    setModel((current) => {
      const next = reduceActivity(current, {
        type: 'log',
        event,
        detail,
        chainId: chainId ?? current.chainId,
      });
      if (next !== current && next.address) writeAddressLog(next.address, next.entries, storage);
      return next;
    });
  }, []);

  const clear = useCallback(() => {
    const storage = browserStorage();
    setModel((current) => {
      if (!current.address) return current;
      const next = reduceActivity(current, { type: 'clear' });
      if (next !== current) clearAddressActivity(current.address, storage);
      return next;
    });
  }, []);

  return {
    entries: visibleEntries(model, { isConnected, address: addressKey }),
    log,
    clear,
  };
}

export function ActivityLogList({ isConnected, entries, onClear, status }) {
  const statusCopy = activityListCopy({
    isConnected,
    entryCount: entries?.length || 0,
    status,
  });
  const canClear = Boolean(isConnected && onClear && entries?.length);
  let body;
  if (statusCopy) {
    body = <p role="status" aria-live="polite" className="text-sm text-gray-300">{statusCopy}</p>;
  } else {
    body = (
      <div className="space-y-4">
        {entries.map((item) => {
          const txLink = confirmedActivityLink(item);
          return (
            <div key={item.id} className="border-b border-gray-700/50 pb-3 last:border-0">
              <p className="text-xs text-gray-500">{formatActivityTime(item.timestamp)}</p>
              <p className="font-medium text-sm mt-1 text-white">{item.event}</p>
              <p className="text-xs text-gray-400 mt-1">
                {item.chain} · <span title={item.address}>{shortAddress(item.address)}</span>
              </p>
              {item.detail ? <p className="text-xs text-gray-400 mt-1 break-all">{item.detail}</p> : null}
              {txLink ? (
                <p className="text-sm mt-1">
                  <a
                    href={txLink.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-11 items-center text-cyan underline break-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
                  >
                    {txLink.label}
                  </a>
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan-500/20 shadow-xl">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg text-cyan-400">Activity Log</h2>
          <p className="text-xs text-gray-400 mt-1">Local session log on this device. Not on-chain history.</p>
        </div>
        {canClear ? (
          <button
            type="button"
            onClick={onClear}
            className="min-h-11 shrink-0 rounded-lg border border-gray-600 bg-gray-800 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
          >
            Clear log
          </button>
        ) : null}
      </div>
      {body}
    </div>
  );
}
