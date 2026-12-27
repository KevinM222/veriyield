import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  ACTIVITY_READING,
  MAX_ACTIVITY_ENTRIES,
  activityListCopy,
  activityStorageKey,
  appendActivity,
  clearActivityStorage,
  clearAddressActivity,
  emptyActivityState,
  readAddressLog,
  reduceActivity,
  visibleEntries,
  writeAddressLog,
} from '../app/dashboard/_lib/activityLog.js';

const ADDRESS_A = '0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa';
const ADDRESS_B = '0xBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBb';
const KEY_A = ADDRESS_A.toLowerCase();
const KEY_B = ADDRESS_B.toLowerCase();

function createStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    get length() {
      return map.size;
    },
    key(index) {
      return [...map.keys()][index] ?? null;
    },
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

test('storage key is session-scoped and includes the lowercased address', () => {
  assert.equal(activityStorageKey(ADDRESS_A), `veriyield.activity.v1.${KEY_A}`);
  const hook = readFileSync(new URL('../app/dashboard/_lib/useActivityLog.js', import.meta.url), 'utf8');
  const lib = readFileSync(new URL('../app/dashboard/_lib/activityLog.js', import.meta.url), 'utf8');
  assert.equal(hook.includes('localStorage'), false);
  assert.equal(lib.includes('localStorage'), false);
  assert.equal(hook.includes('sessionStorage'), true);
});

test('a stored log never returns another address', () => {
  const storage = createStorage();
  writeAddressLog(KEY_A, [
    { id: '1', timestamp: 1, event: 'Wallet connected', chainId: 8453, chain: 'Base', address: KEY_A, detail: '' },
    { id: '2', timestamp: 2, event: 'Wallet connected', chainId: 1, chain: 'Ethereum', address: KEY_B, detail: '' },
  ], storage);
  const loaded = readAddressLog(ADDRESS_A, storage);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].address, KEY_A);
  assert.deepEqual(readAddressLog(ADDRESS_B, storage), []);
});

test('connecting, switching chains, and switching accounts stay address-scoped', () => {
  let state = emptyActivityState();
  state = reduceActivity(state, {
    type: 'sync',
    address: ADDRESS_A,
    chainId: 8453,
    stored: [],
  }, 1_000);
  assert.equal(state.entries.length, 1);
  assert.equal(state.entries[0].event, 'Wallet connected');
  assert.equal(state.entries[0].chain, 'Base');
  assert.equal(state.entries[0].address, KEY_A);
  assert.equal(state.entries.some((entry) => entry.event === 'Network switched'), false);

  const again = reduceActivity(state, {
    type: 'sync',
    address: ADDRESS_A,
    chainId: 8453,
    stored: state.entries,
  }, 2_000);
  assert.equal(again, state);

  state = reduceActivity(state, {
    type: 'sync',
    address: ADDRESS_A,
    chainId: 1,
    stored: state.entries,
  }, 5_000);
  assert.equal(state.entries[0].event, 'Network switched');
  assert.equal(state.entries[0].chain, 'Ethereum');
  assert.equal(state.entries.every((entry) => entry.address === KEY_A), true);

  const switched = reduceActivity(state, {
    type: 'sync',
    address: ADDRESS_B,
    chainId: 10,
    stored: [],
  }, 9_000);
  assert.equal(switched.address, KEY_B);
  assert.equal(switched.entries.length, 1);
  assert.equal(switched.entries[0].event, 'Wallet connected');
  assert.equal(switched.entries[0].chain, 'Optimism');
  assert.equal(visibleEntries(switched, { isConnected: true, address: ADDRESS_A }).length, 0);
  assert.equal(visibleEntries(switched, { isConnected: true, address: ADDRESS_B }).length, 1);
  assert.equal(visibleEntries(switched, { isConnected: false, address: ADDRESS_B }).length, 0);
});

test('disconnect clears every address key and hides the log', () => {
  const storage = createStorage({ 'other.setting': 'keep' });
  writeAddressLog(KEY_A, [{ address: KEY_A }], storage);
  writeAddressLog(KEY_B, [{ address: KEY_B }], storage);
  let state = reduceActivity(emptyActivityState(), {
    type: 'sync',
    address: ADDRESS_A,
    chainId: 137,
    stored: [],
  }, 1_000);
  state = reduceActivity(state, { type: 'disconnect' });
  assert.equal(state.address, null);
  assert.deepEqual(state.entries, []);
  clearActivityStorage(storage);
  assert.equal(storage.getItem('other.setting'), 'keep');
  assert.equal(storage.getItem(activityStorageKey(KEY_A)), null);
  assert.equal(storage.getItem(activityStorageKey(KEY_B)), null);
  assert.equal(visibleEntries(state, { isConnected: false, address: ADDRESS_A }).length, 0);
});

test('clear log removes only this wallet key and keeps the other address', () => {
  const storage = createStorage({ 'other.setting': 'keep' });
  writeAddressLog(KEY_A, [{ address: KEY_A, event: 'Deposit' }], storage);
  writeAddressLog(KEY_B, [{ address: KEY_B, event: 'Deposit' }], storage);
  let state = reduceActivity(emptyActivityState(), {
    type: 'sync',
    address: ADDRESS_A,
    chainId: 84532,
    stored: readAddressLog(ADDRESS_A, storage),
  }, 1_000);
  state = reduceActivity(state, {
    type: 'log',
    event: 'Deposit',
    detail: 'Deposit of 1 USDC. Transaction 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.',
  }, 5_000);
  assert.equal(state.entries.length > 1, true);
  state = reduceActivity(state, { type: 'clear' }, 6_000);
  assert.equal(state.address, KEY_A);
  assert.deepEqual(state.entries, []);
  clearAddressActivity(ADDRESS_A, storage);
  assert.equal(storage.getItem(activityStorageKey(KEY_A)), null);
  assert.notEqual(storage.getItem(activityStorageKey(KEY_B)), null);
  const kept = JSON.parse(storage.getItem(activityStorageKey(KEY_B)));
  assert.equal(kept[0].address, KEY_B);
  assert.equal(storage.getItem('other.setting'), 'keep');
  const again = reduceActivity(state, { type: 'clear' }, 7_000);
  assert.equal(again, state);
});

test('simulated actions and guardrail saves are explicit entries for that address', () => {
  let state = reduceActivity(emptyActivityState(), {
    type: 'sync',
    address: ADDRESS_A,
    chainId: 43114,
    stored: [],
  }, 1_000);
  state = reduceActivity(state, {
    type: 'log',
    event: 'Simulated deposit',
    detail: 'Simulated deposit of 1 USDC. No transaction was sent because the vault is not deployed yet.',
  }, 5_000);
  state = reduceActivity(state, {
    type: 'log',
    event: 'Simulated withdrawal',
    detail: 'Simulated withdrawal of 0.5 AVAX. No transaction was sent because the vault is not deployed yet.',
  }, 6_000);
  state = reduceActivity(state, {
    type: 'log',
    event: 'Guardrails saved',
    detail: 'Balanced, max exposure 30%. Saved on this device only.',
  }, 7_000);
  assert.deepEqual(state.entries.map((entry) => entry.event), [
    'Guardrails saved',
    'Simulated withdrawal',
    'Simulated deposit',
    'Wallet connected',
  ]);
  assert.match(state.entries[2].detail, /Simulated deposit/);
  assert.match(state.entries[1].detail, /Simulated withdrawal/);
  assert.equal(state.entries.every((entry) => entry.address === KEY_A), true);
});

test('reloading a stored log does not add another Wallet connected', () => {
  const stored = [{
    id: '1',
    timestamp: 1,
    event: 'Wallet connected',
    chainId: 8453,
    chain: 'Base',
    address: KEY_A,
    detail: '',
  }];
  const restored = reduceActivity(emptyActivityState(), {
    type: 'sync',
    address: ADDRESS_A,
    chainId: 8453,
    stored,
  }, 20_000);
  assert.equal(restored.entries.filter((entry) => entry.event === 'Wallet connected').length, 1);

  const moved = reduceActivity(emptyActivityState(), {
    type: 'sync',
    address: ADDRESS_A,
    chainId: 1,
    stored,
  }, 25_000);
  assert.equal(moved.entries[0].event, 'Network switched');
  assert.equal(moved.entries[0].chain, 'Ethereum');
  assert.equal(moved.entries.filter((entry) => entry.event === 'Wallet connected').length, 1);
});

test('a vault log can name Base Sepolia while the wallet chain stays put', () => {
  let state = reduceActivity(emptyActivityState(), {
    type: 'sync',
    address: ADDRESS_A,
    chainId: 1,
    stored: [],
  }, 1_000);
  state = reduceActivity(state, {
    type: 'log',
    event: 'Deposit',
    detail: 'Deposit of 1 USDC.',
    chainId: 84532,
  }, 8_000);
  assert.equal(state.chainId, 1);
  assert.equal(state.entries[0].chain, 'Base Sepolia');
  assert.equal(state.entries[0].chainId, 84532);
});

test('identical events inside four seconds are not duplicated, and the log is capped', () => {
  const once = appendActivity(KEY_A, [], { event: 'Wallet connected', chainId: 1 }, 1_000);
  const twice = appendActivity(KEY_A, once, { event: 'Wallet connected', chainId: 1 }, 2_000);
  assert.equal(twice, once);
  let entries = [];
  for (let index = 0; index < MAX_ACTIVITY_ENTRIES + 5; index += 1) {
    entries = appendActivity(KEY_A, entries, {
      event: 'Guardrails saved',
      detail: `save ${index}`,
      chainId: 1,
    }, 10_000 + index * 5000);
  }
  assert.equal(entries.length, MAX_ACTIVITY_ENTRIES);
  assert.equal(entries[0].detail, `save ${MAX_ACTIVITY_ENTRIES + 4}`);
});

const DATA_FEED_IMPORTS = [
  "import { useState, useEffect, useMemo } from 'react';",
  "import Link from 'next/link';",
  "import { ConnectButton } from '@rainbow-me/rainbowkit';",
  "import { useAccount, useBalance, useChainId, useReadContracts } from 'wagmi';",
  "import { ChainlinkEthUsdLine } from './_lib/useChainlinkEthUsd';",
  "import { ChainlinkStatusLines } from './_lib/useChainlinkStatus';",
  "import { parseUnits } from 'viem';",
  "import { useChainlinkPrices, usdcPegStatus, formatUsd, usdNotional } from './_hooks/useChainlinkPrices';",
  "import { hasAnyPriceFeed } from './_lib/chainlinkFeeds';",
  "import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';",
  "import { Shield, Activity, TrendingUp, Zap, Wallet } from 'lucide-react';",
];

const ACTIVITY_IMPORT = "import { ActivityLogList, useActivityLog } from './_lib/useActivityLog';";

const DATA_FEED_MODULES = [
  './_hooks/useChainlinkPrices',
  './_lib/useChainlinkEthUsd',
  './_lib/useChainlinkStatus',
  './_lib/chainlinkFeeds',
  './_lib/chainlinkEthUsd',
  './_lib/aggregatorV3',
  './_lib/validateRound',
];

test('activity-log import follows the data-feed imports and does not collide with those hooks', () => {
  const page = readFileSync(new URL('../app/dashboard/page.js', import.meta.url), 'utf8');
  const imports = page.split('\n').filter((line) => line.startsWith('import '));
  assert.deepEqual(imports.slice(0, DATA_FEED_IMPORTS.length), DATA_FEED_IMPORTS);
  assert.equal(imports[DATA_FEED_IMPORTS.length], ACTIVITY_IMPORT);
  // PR #28's Aave rate and vault panel land in the same restore, after the activity import.
  assert.deepEqual(imports.slice(DATA_FEED_IMPORTS.length + 1), [
    "import { useAaveUsdcSupplyApy } from './_hooks/useAaveUsdcSupplyApy';",
    "import { VaultOraclePanel } from './_components/VaultOraclePanel';",
    "import { VaultActions } from './_components/VaultActions';",
    "import { FirstRunChecklist } from './_components/FirstRunChecklist';",
    "import { unsupportedNetworkCopy } from './_lib/vaultActions';",
    "import { portfolioTokensForChain } from './_lib/baseSepoliaPortfolio';",
    "import { withBaseSepoliaAaveTokens } from './_lib/baseSepoliaAaveTokens';",
    "import { BASE_SEPOLIA_CHAIN_ID } from './_lib/vaultDeployments';",
    "import { allListedBalancesZero, balanceEntriesFromReads, holdingsStatusMessage, portfolioListedHoldings, portfolioNativeSymbol } from './_lib/portfolioBalances';",
    "import { portfolioHeadline, portfolioHeadlineChoices, portfolioVisibleHoldings, showNativeNotional } from './_lib/statusCopy';",
    "import { VaultAccounting } from './_components/VaultAccounting';",
    "import { subscribeVaultReads } from './_lib/vaultReads';",
    "import { guardrailCardExposure, guardrailSessionCopy, readGuardrails, writeGuardrails } from './_lib/guardrailSession';",
    "import { aaveRateDetail, networkActionMode, simulatedActionCopy, simulatedModalTitle } from './_lib/liveSurfaces';",
    "import { selectorChainList } from './_lib/selectorChains';",
    "import { useVaultHistory } from './_hooks/useVaultHistory';",
    "import { useVaultLimits } from './_hooks/useVaultLimits';",
    "import { useAgentStatus } from './_hooks/useAgentStatus';",
    "import { portfolioSnapshotReady, readQueryAccount } from './_lib/portfolioBalances';",
    "import { DetailsSection, InfoTip } from './_components/PlainHelp';",
  ]);

  const activitySource = [
    readFileSync(new URL('../app/dashboard/_lib/activityLog.js', import.meta.url), 'utf8'),
    readFileSync(new URL('../app/dashboard/_lib/useActivityLog.js', import.meta.url), 'utf8'),
  ].join('\n');
  for (const specifier of DATA_FEED_MODULES) {
    assert.equal(activitySource.includes(specifier), false);
  }
  assert.equal(/export function (useChainlinkPrices|ChainlinkEthUsdLine|hasAnyPriceFeed)\b/.test(activitySource), false);
  assert.match(page, /const chainlink = useChainlinkPrices\(activeChainId\)/);
  assert.match(page, /<ChainlinkEthUsdLine /);

  const hook = readFileSync(new URL('../app/dashboard/_lib/useActivityLog.js', import.meta.url), 'utf8');
  assert.match(hook, /confirmedActivityLink/);
  assert.match(page, /subscribeVaultReads/);
  assert.match(page, /Sample chart \(Preview\)/);
  assert.match(page, /data=\{mockPerformance\}/);
  assert.match(hook, /clearAddressActivity/);
  assert.match(hook, /Clear log/);
  assert.match(hook, /rel="noopener noreferrer"/);
  assert.equal(hook.includes('https://sepolia.basescan.org/tx/'), false);
});

test('a chain that arrives after connect names the wallet line, and a restore does not say the log is empty', () => {
  let state = emptyActivityState();
  state = reduceActivity(state, {
    type: 'sync',
    address: ADDRESS_A,
    chainId: null,
    stored: [],
  }, 1_000);
  assert.equal(state.entries[0].event, 'Wallet connected');
  assert.equal(state.entries[0].chain, 'Unknown network');
  state = reduceActivity(state, {
    type: 'sync',
    address: ADDRESS_A,
    chainId: 84532,
    stored: state.entries,
  }, 2_000);
  assert.equal(state.entries.length, 1);
  assert.equal(state.entries[0].event, 'Wallet connected');
  assert.equal(state.entries[0].chain, 'Base Sepolia');
  assert.equal(state.entries[0].chainId, 84532);
  assert.equal(activityListCopy({ isConnected: true, entryCount: 0, status: 'reconnecting' }), ACTIVITY_READING);
  assert.equal(activityListCopy({ isConnected: true, entryCount: 2, status: 'reconnecting' }), '');
  assert.equal(activityListCopy({ isConnected: false, entryCount: 0, status: 'disconnected' }), 'Connect a wallet to see your activity.');
  assert.equal(activityListCopy({ isConnected: true, entryCount: 0, status: 'connected' }), 'No activity yet for this wallet in this session.');
});
