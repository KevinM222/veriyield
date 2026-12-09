import { activityStatusCopy } from './statusCopy';

// Wallet-scoped session log. Entries live in memory and, when a Storage
// object is passed, in sessionStorage under a key that includes the address.
// Nothing here is shared across addresses.

export const STORAGE_PREFIX = 'veriyield.activity.v1.';
export const MAX_ACTIVITY_ENTRIES = 100;

const CHAIN_LABELS = {
  1: 'Ethereum',
  8453: 'Base',
  42161: 'Arbitrum',
  10: 'Optimism',
  137: 'Polygon',
  43114: 'Avalanche',
  4663: 'Robinhood Chain',
  84532: 'Base Sepolia',
};

export function chainLabel(chainId) {
  if (CHAIN_LABELS[chainId]) return CHAIN_LABELS[chainId];
  if (chainId == null) return 'Unknown network';
  return `Chain ${chainId}`;
}

export const ACTIVITY_READING = "Reading this wallet's activity…";

/**
 * While the wallet is reconnecting, an empty list is not proof that the
 * session log is empty. The stored entries have not been read yet.
 */
export function activityListCopy({ isConnected = false, entryCount = 0, status = '' } = {}) {
  const restoring = (status === 'connecting' || status === 'reconnecting') && isConnected && !entryCount;
  if (restoring) return ACTIVITY_READING;
  return activityStatusCopy(Boolean(isConnected), entryCount);
}

export function activityStorageKey(address) {
  return `${STORAGE_PREFIX}${String(address).toLowerCase()}`;
}

export function shortAddress(address) {
  const value = String(address || '').toLowerCase();
  if (value.length < 12) return value;
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

export function formatActivityTime(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString();
}

export function emptyActivityState() {
  return { address: null, chainId: null, entries: [] };
}

export function readAddressLog(address, storage) {
  if (!storage || !address) return [];
  const key = String(address).toLowerCase();
  try {
    const parsed = JSON.parse(storage.getItem(activityStorageKey(key)) || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry) => entry && entry.address === key);
  } catch {
    return [];
  }
}

export function writeAddressLog(address, entries, storage) {
  if (!storage || !address) return;
  storage.setItem(activityStorageKey(String(address).toLowerCase()), JSON.stringify(entries));
}

export function clearActivityStorage(storage) {
  if (!storage) return;
  const keys = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key && key.startsWith(STORAGE_PREFIX)) keys.push(key);
  }
  keys.forEach((key) => storage.removeItem(key));
}

export function clearAddressActivity(address, storage) {
  if (!storage || !address) return;
  storage.removeItem(activityStorageKey(address));
}

export function appendActivity(address, entries, draft, now = Date.now()) {
  const key = String(address).toLowerCase();
  const entry = {
    id: `${now}:${entries.length}:${draft.event}`,
    timestamp: now,
    event: draft.event,
    chainId: draft.chainId ?? null,
    chain: draft.chain || chainLabel(draft.chainId),
    address: key,
    detail: draft.detail || '',
  };
  const latest = entries[0];
  if (
    latest
    && latest.event === entry.event
    && latest.chainId === entry.chainId
    && latest.address === entry.address
    && latest.detail === entry.detail
    && now - latest.timestamp < 4000
  ) {
    return entries;
  }
  return [entry, ...entries].slice(0, MAX_ACTIVITY_ENTRIES);
}

export function reduceActivity(state, action, now = Date.now()) {
  if (action.type === 'disconnect') {
    if (!state.address && state.entries.length === 0) return state;
    return emptyActivityState();
  }

  if (action.type === 'sync') {
    const address = String(action.address || '').toLowerCase();
    if (!address) return reduceActivity(state, { type: 'disconnect' }, now);
    const chainId = action.chainId ?? null;
    if (state.address === address && state.chainId === chainId) return state;
    const stored = (action.stored || []).filter((entry) => entry && entry.address === address);
    let entries = stored;
    if (state.address !== address) {
      // Restoring this tab's log must not add a second Wallet connected line.
      if (state.address == null && stored.length > 0) {
        const previousChain = stored[0]?.chainId ?? null;
        if (previousChain != null && chainId != null && previousChain !== chainId) {
          entries = appendActivity(address, stored, {
            event: 'Network switched',
            chainId,
            chain: chainLabel(chainId),
          }, now);
        }
      } else {
        entries = appendActivity(address, stored, {
          event: 'Wallet connected',
          chainId,
          chain: chainLabel(chainId),
        }, now);
      }
    } else if (state.chainId == null && chainId != null) {
      const chain = chainLabel(chainId);
      entries = state.entries.map((entry) => (
        entry.chainId == null ? { ...entry, chainId, chain } : entry
      ));
    } else if (state.chainId != null && chainId != null && state.chainId !== chainId) {
      entries = appendActivity(
        address,
        state.entries.filter((entry) => entry.address === address),
        { event: 'Network switched', chainId, chain: chainLabel(chainId) },
        now,
      );
    }
    return { address, chainId, entries };
  }

  if (action.type === 'clear') {
    if (!state.address || state.entries.length === 0) return state;
    return { ...state, entries: [] };
  }

  if (action.type === 'log') {
    if (!state.address) return state;
    const chainId = action.chainId ?? state.chainId;
    return {
      ...state,
      entries: appendActivity(state.address, state.entries, {
        event: action.event,
        detail: action.detail,
        chainId,
        chain: chainLabel(chainId),
      }, now),
    };
  }

  return state;
}

export function visibleEntries(model, { isConnected, address }) {
  const key = typeof address === 'string' ? address.toLowerCase() : '';
  if (!isConnected || !key || model.address !== key) return [];
  return model.entries.filter((entry) => entry.address === key);
}
