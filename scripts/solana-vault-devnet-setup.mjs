#!/usr/bin/env node
// Devnet setup plan. Dry-run by default. Does not send, sign, or read a key.
// Market, reserve, mint, and Scope prices are written to the pins file only
// after a later send path creates them. This script does not invent those addresses.

import { existsSync } from 'node:fs';

const SEND = process.argv.includes('--send');
const KEY_PATH = process.env.SOLANA_DEVNET_KEYPAIR || '';
const CLUSTER = process.env.SOLANA_CLUSTER || '';
const RPC = process.env.SOLANA_RPC_URL || '';
const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const GENESIS_TIMEOUT_MS = Number(process.env.SOLANA_GENESIS_TIMEOUT_MS || 10_000);

// Measured on public devnet. The dry run prints these so 5 SOL can be checked
// before any later send.
const RENT = {
  programdata: 1_142_385_875,
  buffer: 1_142_365_275,
  market: 12_339_400,
  reserve: 22_536_400,
  scopePrices: 74_263_000,
  mint: 540_750,
  token: 754_475,
  vault: 1_359_600,
};

async function genesisHash(rpc) {
  const response = await fetch(rpc, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getGenesisHash' }),
    signal: AbortSignal.timeout(GENESIS_TIMEOUT_MS),
  });
  const body = await response.json();
  if (!body?.result) throw new Error('genesis hash unavailable');
  return body.result;
}

function estimate() {
  const tokenAccounts = 8;
  const accounts =
    RENT.market
    + RENT.reserve
    + RENT.scopePrices
    + RENT.mint * 3
    + RENT.token * tokenAccounts
    + RENT.vault
    + 20_000_000; // two Squads accounts, upper bound until the later send measures them
  const deployPeak = RENT.buffer + RENT.programdata;
  const fees = 50_000_000;
  const peak = deployPeak + accounts + fees;
  const netAfterBufferClose = RENT.programdata + accounts + fees;
  return {
    deployPeakLamports: deployPeak,
    accountLamports: accounts,
    feeLamports: fees,
    peakLamports: peak,
    netLamports: netAfterBufferClose,
    fiveSolLamports: 5_000_000_000,
    fiveSolEnough: peak < 5_000_000_000,
  };
}

function plan() {
  return [
    'Confirm SOLANA_CLUSTER=devnet and the RPC genesis hash. Do not read the key file.',
    'Create our own devnet test USDC mint. Do not use a public Kamino devnet market.',
    'Create our own klend market and USDC reserve against that mint.',
    'Create a Scope prices account on the devnet Scope program and point the reserve at it. A mock oracle is not used, because the vault checks the Scope program owner and a fresh timestamp.',
    'Write market, reserve, mint, Scope prices, and the reserve vault accounts to programs/veriyield-vault/devnet-pins.json.',
    'Build the vault with the devnet feature. The release and verifiable builds refuse that feature.',
    'Deploy the vault, initialize it, and create the vault cToken account.',
    'Set up the admin and upgrade Squads. Leave send disabled in this script.',
    'Rehearse deposit, withdraw, redeem, rebalance, and pause. Withdrawals stay open while paused.',
  ];
}

async function main() {
  if (CLUSTER !== 'devnet') {
    throw new Error('setup requires SOLANA_CLUSTER=devnet');
  }
  if (!KEY_PATH || !existsSync(KEY_PATH)) {
    throw new Error('setup requires an existing SOLANA_DEVNET_KEYPAIR file');
  }
  if (!RPC) {
    throw new Error('setup requires SOLANA_RPC_URL for the genesis check');
  }
  const genesis = await genesisHash(RPC);
  if (genesis !== DEVNET_GENESIS) {
    throw new Error('RPC genesis hash is not devnet');
  }

  const rent = estimate();
  console.log(JSON.stringify({
    dryRun: !SEND,
    cluster: CLUSTER,
    genesis,
    keyPresent: true,
    pinsFile: 'programs/veriyield-vault/devnet-pins.json',
    pinsWritten: false,
    rent,
    steps: plan(),
  }, null, 2));

  if (!SEND) return;
  throw new Error('setup send is not enabled in this script');
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
