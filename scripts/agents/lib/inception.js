/**
 * Inception snapshot for since-start PnL.
 * Since-start = equity_now - snapshot.equity - net flows after snapshot.block.
 * Without a valid snapshot, since-start stays null.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defaultStateDir } from './runner.js';

export const NO_INCEPTION = 'NO_INCEPTION_SNAPSHOT';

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

export function saveInception(snapshot, path = inceptionPath()) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(snapshot, null, 2) + '\n');
  return snapshot;
}

export function sinceStartFromSnapshot({ equityNow, snapshot, flowsAfter, gasUsdc = 0n }) {
  if (!snapshot || snapshot.equity == null || snapshot.block == null) {
    return { sinceStart: null, reason: NO_INCEPTION };
  }
  let net = 0n;
  for (const f of flowsAfter ?? []) {
    const amt = BigInt(f.amount);
    net += f.direction === 'out' ? -amt : amt;
  }
  const gas = gasUsdc == null ? 0n : BigInt(gasUsdc);
  return {
    sinceStart: BigInt(equityNow) - BigInt(snapshot.equity) - net - gas,
    reason: null,
  };
}
