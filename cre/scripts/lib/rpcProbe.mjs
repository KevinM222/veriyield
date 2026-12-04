/**
 * Read-only health probe for the public RPC fallback list (peg-rate-verification/live.rpcs.json).
 * Pure functions plus an injectable fetch, so the logic is unit-tested without a network. Sends only
 * eth_chainId, one eth_call of a Chainlink feed's latestRoundData at `finalized`, and Solana getHealth.
 * Never signs, never sends a transaction, never uses a key.
 *
 * Why it checks "finalized lag": providers disagree on what `finalized` means (observed 3 Dec 2026: Optimism's own
 * endpoint returned a feed round 998 s old while two third-party endpoints returned one 1,850 s old; Avalanche on dRPC
 * was 366 s behind its siblings). A fallback endpoint that is much further behind makes cross-chain spreads wider, so
 * a candidate must answer within `lagToleranceSeconds` of the first (primary) endpoint's round to be called comparable.
 */

const LATEST_ROUND_DATA = "0xfeaf968c";

const hostOf = (u) => {
  try {
    return new URL(u).host;
  } catch {
    return "invalid-url";
  }
};

async function rpc(fetchImpl, url, method, params, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    if (body.error) throw new Error(`rpc error ${body.error.code ?? ""} ${String(body.error.message ?? "").slice(0, 60)}`.trim());
    return body.result;
  } finally {
    clearTimeout(timer);
  }
}

/** updatedAt is the 4th 32-byte word of latestRoundData(). */
export function updatedAtOf(hex) {
  if (typeof hex !== "string" || !/^0x[0-9a-fA-F]+$/.test(hex) || hex.length < 2 + 64 * 5) return null;
  return Number(BigInt(`0x${hex.slice(2 + 64 * 3, 2 + 64 * 4)}`));
}

/**
 * @param {typeof fetch} fetchImpl
 * @param {{ url: string, kind: "evm"|"solana", chainId?: number, feed?: string }} t
 * @returns {Promise<{ host: string, ok: boolean, ms: number, updatedAt: number|null, problem?: string }>}
 */
export async function probeEndpoint(fetchImpl, t, { timeoutMs = 12000, now = () => Date.now() } = {}) {
  const started = now();
  const done = (o) => ({ host: hostOf(t.url), ms: now() - started, updatedAt: null, ...o });
  try {
    if (t.kind === "solana") {
      const h = await rpc(fetchImpl, t.url, "getHealth", [], timeoutMs);
      return h === "ok" ? done({ ok: true }) : done({ ok: false, problem: `getHealth returned ${JSON.stringify(h)}` });
    }
    const cid = await rpc(fetchImpl, t.url, "eth_chainId", [], timeoutMs);
    if (Number(BigInt(cid)) !== t.chainId) return done({ ok: false, problem: `chain id ${Number(BigInt(cid))}, expected ${t.chainId}` });
    const out = await rpc(fetchImpl, t.url, "eth_call", [{ to: t.feed, data: LATEST_ROUND_DATA }, "finalized"], timeoutMs);
    const updatedAt = updatedAtOf(out);
    if (updatedAt == null) return done({ ok: false, problem: "eth_call at finalized returned no round data" });
    return done({ ok: true, updatedAt });
  } catch (e) {
    return done({ ok: false, problem: `${e instanceof Error ? e.message : String(e)}`.slice(0, 80) });
  }
}

/**
 * Compare one chain's endpoints. The first endpoint that answers is the reference (by list order, the primary).
 * @param {{ host: string, ok: boolean, updatedAt: number|null, problem?: string }[]} results in list order
 */
export function assessChain(results, { lagToleranceSeconds = 300 } = {}) {
  const ref = results.find((r) => r.ok && r.updatedAt != null);
  const rows = results.map((r) => {
    if (!r.ok) return { ...r, verdict: "fail" };
    if (!ref || r.updatedAt == null || ref.updatedAt == null) return { ...r, verdict: "ok" };
    const skew = r.updatedAt - ref.updatedAt;
    return Math.abs(skew) > lagToleranceSeconds ? { ...r, skew, verdict: "lag" } : { ...r, skew, verdict: "ok" };
  });
  const usable = rows.filter((r) => r.verdict === "ok").length;
  return { rows, usable, severity: usable === 0 ? "critical" : usable === 1 ? "warning" : "ok" };
}

/** Targets from live.rpcs.json plus the configs: chain ids and one known feed per EVM chain. */
export function buildTargets(rpcs, simulationConfig, sepoliaConfig, { sepoliaChainId = 84532 } = {}) {
  const byName = new Map(simulationConfig.monitor.chains.map((c) => [c.chainName, c]));
  const out = [];
  for (const [name, urls] of Object.entries(rpcs)) {
    if (name.startsWith("_") || !Array.isArray(urls)) continue;
    if (name === "solana-mainnet") {
      out.push({ chain: name, targets: urls.map((url) => ({ url, kind: "solana" })) });
    } else if (byName.has(name)) {
      const c = byName.get(name);
      const f = c.feeds.find((x) => x.pair === "ETH/USD") ?? c.feeds[0];
      out.push({ chain: name, targets: urls.map((url) => ({ url, kind: "evm", chainId: c.chainId, feed: f.address })) });
    } else if (name === sepoliaConfig.sepolia.chainName) {
      out.push({ chain: name, targets: urls.map((url) => ({ url, kind: "evm", chainId: sepoliaChainId, feed: sepoliaConfig.sepolia.usdcUsdFeed })) });
    }
  }
  return out;
}

export function formatReport(chains) {
  const lines = [];
  for (const c of chains) {
    lines.push(`${c.chain}: ${c.assessment.usable} usable of ${c.assessment.rows.length} (${c.assessment.severity})`);
    for (const r of c.assessment.rows) {
      const extra = r.verdict === "fail" ? r.problem : r.skew != null ? `round ${r.skew >= 0 ? "+" : ""}${r.skew}s vs primary${r.verdict === "lag" ? " (finalized lag differs: not comparable)" : ""}` : "primary";
      lines.push(`  [${r.verdict.toUpperCase().padEnd(4)}] ${r.host.padEnd(44)} ${String(r.ms).padStart(5)} ms  ${extra}`);
    }
  }
  return lines.join("\n");
}
