/**
 * Inception snapshot for since-start PnL.
 * Since-start = equity_now - snapshot.equity - net flows after snapshot.block - gas since inception.
 * A snapshot is valid only for the strategy and chain it records.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defaultStateDir } from './runner.js';

export const NO_INCEPTION = 'NO_INCEPTION_SNAPSHOT';
export const SNAPSHOT_SUBJECT_MISMATCH = 'SNAPSHOT_SUBJECT_MISMATCH';
export const GAS_UNKNOWN = 'GAS_UNKNOWN';
export const GAS_INCOMPLETE = 'GAS_INCOMPLETE';
export const FLOWS_INCOMPLETE = 'FLOWS_INCOMPLETE';
export const READ_FAILED = 'READ_FAILED';

export function inceptionPath(env = process.env) {
  return env.VERIYIELD_PNL_INCEPTION ?? join(defaultStateDir(env), 'pnl-inception.json');
}

export function loadInception(path = inceptionPath()) {
  if (!path || !existsSync(path)) return null;
  try {
    const snap = JSON.parse(readFileSync(path, 'utf8'));
    if (snap?.block == null || snap?.equity == null) return null;
    return snap;
  } catch {
    return null;
  }
}

export function snapshotSubject(cfg) {
  const strategy = cfg.tradingStrategy ?? cfg.aaveStrategy;
  return {
    chainId: Number(cfg.chainId),
    strategy: strategy == null ? null : String(strategy).toLowerCase(),
    kind: cfg.tradingStrategy ? 'trading' : 'aave',
  };
}

export function inceptionSubjectError(snapshot, cfg) {
  if (!snapshot) return NO_INCEPTION;
  const want = snapshotSubject(cfg);
  const gotStrategy = snapshot.strategy == null ? null : String(snapshot.strategy).toLowerCase();
  const gotChain = snapshot.chainId == null ? null : Number(snapshot.chainId);
  if (gotStrategy == null || gotChain == null || gotStrategy !== want.strategy || gotChain !== want.chainId) {
    return SNAPSHOT_SUBJECT_MISMATCH;
  }
  if (snapshot.kind != null && snapshot.kind !== want.kind) return SNAPSHOT_SUBJECT_MISMATCH;
  return null;
}

export function saveInception(snapshot, path = inceptionPath(), { force = false } = {}) {
  if (!force && path && existsSync(path)) {
    const err = new Error('inception snapshot already exists; pass --force to overwrite');
    err.code = 'INCEPTION_EXISTS';
    throw err;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(snapshot, null, 2) + '\n');
  return snapshot;
}

export function sinceStartFromSnapshot({ equityNow, snapshot, flowsAfter, gasUsdc = 0n }) {
  if (!snapshot || snapshot.equity == null || snapshot.block == null) {
    return { sinceStart: null, reason: NO_INCEPTION };
  }
  if (gasUsdc == null) return { sinceStart: null, reason: GAS_UNKNOWN };
  let net = 0n;
  for (const f of flowsAfter ?? []) {
    const amt = BigInt(f.amount);
    net += f.direction === 'out' ? -amt : amt;
  }
  return {
    sinceStart: BigInt(equityNow) - BigInt(snapshot.equity) - net - BigInt(gasUsdc),
    reason: null,
  };
}
