/**
 * Agent 2: Keeper / Reporter (read-only; it signs and sends NOTHING).
 *
 * A pure, deterministic decision engine over one snapshot of the Reporter, the vault and its strategy. For each
 * permissionless Reporter entry point (contracts/src/Reporter.sol) it decides whether a call is due now:
 *   - reportStrategy(strategy): due when the 12h pace allows (block.timestamp >= lastReport + REPORT_INTERVAL) and
 *     there is something to book, or IMMEDIATELY when the strategy is impaired (booked debt more than 1 unit above
 *     strategy.estimatedAssets(), the same test as Reporter._impaired / TestnetKeeper._impaired).
 *   - reportVaultIdle(): due when its own pace allows and the vault's asset balance differs from its booked idle
 *     (above: profit sent straight to the vault; below: a loss). Supported by TestnetVault since #133
 *     (process_report(vault) books idle from the token balance, like Yearn); a vault deployed before #133 reverts
 *     BadAmount() and the preflight catches that.
 *   - tend(strategy): due ONLY when strategy.tendTrigger() returns true. Since #133 Reporter.tend RETURNS (it does not
 *     revert) when the trigger is false, so a successful eth_call proves nothing about work: tendTrigger is the gate.
 *     A strategy without tendTrigger (deployed before #133) makes Reporter.tend revert: TEND_UNSUPPORTED.
 * plus the vault / strategy shutdown state, the reporter's REPORTING_MANAGER role on the vault and the Agent 1
 * sentinel tier. Reports only re-book accounting (callers cannot choose amounts or recipients), so they stay
 * allowed at every sentinel tier, CRITICAL included: an impaired strategy SHOULD book its loss at once so share
 * price stops overstating it. tend moves funds, so it is held from policy.tendBlockedFromTier (WARNING) upward.
 *
 * When the read also simulated each Reporter call (an eth_call "preflight", see keeperRead.ts), a call the engine
 * thinks is due but whose simulation reverted is moved to "skipped" with the decoded revert (for example
 * TestnetVault.BadAmount() for reportVaultIdle on a vault deployed before #133). A simulation that does NOT revert is
 * only "would not revert": for tend it never proves work was done.
 *
 * Output: due actions with exact Reporter calldata (signatures copied from Reporter.sol and drift-tested), the
 * reason, when it became due and when it is next due, and an UNSIGNED transaction object (broadcast: false) that a
 * human or a separately approved signer would send; plus a skipped list with reasons. Nothing here holds a key or
 * opens a network connection.
 *
 * Determinism: evaluateKeeper(snapshot, policy) depends only on its inputs (no clock, no randomness).
 */
import { type Hex, decodeErrorResult, encodeFunctionData, parseAbi, toFunctionSelector } from "viem";
import { z } from "zod";
import { TIERS, type Tier, tierRank } from "./sentinel";

// ---------------------------------------------------------------- Reporter ABI (contracts/src/Reporter.sol)

/** The permissionless Reporter entry points. Copied from Reporter.sol (keeper.test.ts drift-tests them). */
export const REPORTER_SIGNATURES = {
  reportStrategy: "function reportStrategy(address strategy)",
  reportVaultIdle: "function reportVaultIdle()",
  tend: "function tend(address strategy)",
} as const;
export type KeeperAction = keyof typeof REPORTER_SIGNATURES;
/** Order the actions are evaluated and listed in. */
export const KEEPER_ACTIONS: KeeperAction[] = ["reportStrategy", "reportVaultIdle", "tend"];
export const reporterAbi = parseAbi([REPORTER_SIGNATURES.reportStrategy, REPORTER_SIGNATURES.reportVaultIdle, REPORTER_SIGNATURES.tend]);
export const reporterSelector = (a: KeeperAction) => toFunctionSelector(REPORTER_SIGNATURES[a]);

/**
 * Custom errors a preflight can return, by contract. Reporter.sol, TestnetVault.sol and OpenZeppelin
 * ReentrancyGuard (contracts/lib/openzeppelin-contracts). Drift-tested against the sources.
 */
export const KEEPER_ERRORS = {
  Reporter: ["error TooSoon(uint256 next)", "error Inactive()"],
  TestnetVault: ["error NotAllowed()", "error BadAmount()", "error Closed()", "error TooMuchLoss()"],
  ReentrancyGuard: ["error ReentrancyGuardReentrantCall()"],
} as const;
/**
 * Errors only a Reporter deployed BEFORE #133 returns. The deployed v1/v2 Reporters are still those builds, so a
 * preflight against them can return TendNotReady(); the current Reporter.sol no longer has it (tend returns instead).
 * keeper.test.ts asserts these are absent from the current source so they can never be mistaken for current behavior.
 */
export const LEGACY_REPORTER_ERRORS = ["error TendNotReady()"] as const;
const errorsAbi = parseAbi([...KEEPER_ERRORS.Reporter, ...LEGACY_REPORTER_ERRORS, ...KEEPER_ERRORS.TestnetVault, ...KEEPER_ERRORS.ReentrancyGuard]);
const ERROR_SOURCE: Record<string, string> = {
  ...Object.fromEntries(Object.entries(KEEPER_ERRORS).flatMap(([src, sigs]) => sigs.map((s) => [/error (\w+)\(/.exec(s)![1]!, src]))),
  ...Object.fromEntries(LEGACY_REPORTER_ERRORS.map((s) => [/error (\w+)\(/.exec(s)![1]!, "Reporter (pre-#133)"])),
};

export type DecodedRevert = { name: string; source: string; args: string[]; text: string; data: Hex };

/** Turn the revert data of a failed preflight into a readable reason. Never throws. */
export function decodeRevert(data: Hex): DecodedRevert {
  if (!data || data === "0x") return { name: "EmptyRevert", source: "unknown", args: [], text: "reverted without data (a called function is missing, e.g. strategy.tendTrigger() on a strategy deployed before #133)", data: "0x" };
  try {
    const d = decodeErrorResult({ abi: errorsAbi, data });
    const args = (d.args ?? []).map((a) => String(a));
    const errorName: string = d.errorName;
    const source = ERROR_SOURCE[errorName] ?? (errorName === "Error" || errorName === "Panic" ? "builtin" : "unknown");
    const prefix = source === "builtin" || source === "unknown" ? "" : source + ".";
    return { name: d.errorName, source, args, text: prefix + d.errorName + "(" + args.join(", ") + ")", data };
  } catch {
    try {
      // Error(string) / Panic(uint256) are built into viem's decoder.
      const d = decodeErrorResult({ abi: [], data });
      const args = (d.args ?? []).map((a) => String(a));
      return { name: d.errorName, source: "builtin", args, text: d.errorName + "(" + args.join(", ") + ")", data };
    } catch {
      return { name: "UnknownError", source: "unknown", args: [], text: "unknown revert " + data.slice(0, 10), data };
    }
  }
}

export function encodeReporterCall(action: KeeperAction, strategy: string): Hex {
  if (action === "reportVaultIdle") return encodeFunctionData({ abi: reporterAbi, functionName: "reportVaultIdle" });
  return encodeFunctionData({ abi: reporterAbi, functionName: action, args: [strategy as Hex] });
}

// ---------------------------------------------------------------- policy

/** The "keeper" block of config.sepolia-v2.json. */
export const keeperConfigSchema = z.object({
  /** Chain id the unsigned transactions are for (Base Sepolia 84532); drift-tested against the manifest. */
  chainId: z.number().int().positive(),
  /** BaseConstants.REPORT_INTERVAL (Reporter._pace): 12 hours. Drift-tested. */
  reportIntervalSeconds: z.number().int().positive(),
  /** Reporter._impaired ignores a shortfall of this many units (1). */
  impairedDustUnits: z.number().int().min(0),
  /** VaultRoles REPORTING_MANAGER bit the vault's process_report requires of the reporter (32). */
  reportingManagerRole: z.number().int().positive(),
  /** tend (moves funds) is held at this sentinel tier and above. Reports are accounting-only and never held. */
  tendBlockedFromTier: z.enum(TIERS),
  /** Also simulate each Reporter call in the same read (eth_call; nothing is sent). */
  preflight: z.boolean(),
});
export type KeeperPolicy = z.infer<typeof keeperConfigSchema>;

// ---------------------------------------------------------------- snapshot

export type Preflight = { ok: true } | { ok: false; revert: DecodedRevert };
export type TendTrigger = { supported: true; ready: boolean } | { supported: false; error: string };

/** One consistent read of everything the keeper looks at. null = unreadable (the reason is in errors). */
export type KeeperSnapshot = {
  /** "v2" / "v1": which deployment this is. */
  label: string;
  /** Block timestamp of the read (seconds), or the wall clock when the block time was unreadable. */
  readAt: number;
  readAtSource: "block" | "clock";
  blockNumber: string | null;
  /** Set when the whole read failed: nothing is due. */
  readError?: string;
  addresses: { reporter: string; vault: string; strategy: string };
  /** Reporter.VAULT(): must be the vault, or the reporter is wired to another deployment. */
  reporterVault: string | null;
  /** Reporter.lastReport(strategy) / Reporter.lastVaultReport(). */
  lastReport: bigint | null;
  lastVaultReport: bigint | null;
  /** vault.strategies(strategy). */
  strategy: { activation: bigint; lastReport: bigint; currentDebt: bigint; maxDebt: bigint } | null;
  /** strategy.estimatedAssets(); null when that call fails (Reporter then treats the strategy as not impaired). */
  estimatedAssets: bigint | null;
  strategyIsShutdown: boolean | null;
  vaultIsShutdown: boolean | null;
  /** vault.totalIdle() and asset.balanceOf(vault): asset above booked idle is what reportVaultIdle would book. */
  vaultIdle: bigint | null;
  vaultCash: bigint | null;
  /** vault.roles(reporter). */
  reporterRoles: bigint | null;
  tendTrigger: TendTrigger | null;
  /** eth_call simulation of each Reporter call from the same read; null = not run. */
  preflight: Record<KeeperAction, Preflight | null>;
  /** Agent 1 sentinel tier for this vault; null when no sentinel covers it (v1). */
  sentinelTier: Tier | null;
  errors: Record<string, string>;
};

// ---------------------------------------------------------------- output

export type SkipCode =
  | "READ_FAILED"
  | "DATA_UNAVAILABLE"
  | "REPORTER_MISWIRED"
  | "INACTIVE"
  | "TOO_SOON"
  | "NOTHING_TO_BOOK"
  | "REPORTER_LACKS_ROLE"
  | "TEND_UNSUPPORTED"
  | "TEND_NOT_READY"
  | "STRATEGY_SHUTDOWN"
  | "VAULT_SHUTDOWN"
  | "SENTINEL_HOLD"
  | "PREFLIGHT_REVERTED";
export type DueCode = "IMPAIRED" | "PACE_ELAPSED" | "IDLE_UNBOOKED" | "IDLE_SHORTFALL" | "TEND_TRIGGER";

/** The unsigned transaction a human or an approved signer would send. Never signed or sent here. */
export type UnsignedKeeperTx = {
  chainId: number;
  /** Any EOA: Reporter is permissionless. Filled in by whoever signs. */
  from: null;
  to: string;
  data: Hex;
  value: "0";
  /** Estimate at send time (eth_estimateGas); nonce and fees belong to the signer. */
  gas: null;
  nonce: null;
  requiresSignature: true;
  broadcast: false;
};

export type DueAction = {
  action: KeeperAction;
  code: DueCode;
  detail: string;
  /** Reporter address the call goes to. */
  to: string;
  signature: string;
  selector: Hex;
  args: string[];
  calldata: Hex;
  /** Unix seconds when the call became due (the pace time, or readAt for impairment / tendTrigger). */
  dueSince: number;
  /** When it would next be due after this call lands at readAt (null: not paced). */
  nextDueAfterCall: number | null;
  /** true: books accounting only, moves no funds (allowed at every sentinel tier). */
  accountingOnly: boolean;
  preflight: "ok" | "not-run";
  tx: UnsignedKeeperTx;
};

export type SkippedAction = {
  action: KeeperAction;
  code: SkipCode;
  detail: string;
  /** Unix seconds when it can next be due, when known. */
  nextDueAt: number | null;
  /** What the simulation said, when it ran. */
  preflight?: string;
};

export type KeeperResult = {
  schema: "veriyield.keeper/v1";
  label: string;
  chainId: number;
  readAt: number;
  readAtSource: "block" | "clock";
  blockNumber: string | null;
  sentinelTier: Tier | null;
  summary: string;
  due: DueAction[];
  skipped: SkippedAction[];
  facts: Record<string, string | number | boolean | null>;
  errors: Record<string, string>;
  /** Nothing is ever signed or sent by the keeper. */
  broadcast: false;
  requiresSignature: true;
  notice: string;
};

export const KEEPER_NOTICE =
  "Read-only keeper decision. Each due action is an UNSIGNED Reporter call (broadcast: false). Reporter is permissionless, so any EOA may send it after review; this agent holds no key and sends nothing.";

const lc = (a: string | null | undefined) => (a ?? "").toLowerCase();
const iso = (t: number) => new Date(t * 1000).toISOString().replace(".000Z", "Z");
const units6 = (v: bigint) => {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const s = (a / 1_000_000n).toString() + "." + (a % 1_000_000n).toString().padStart(6, "0");
  return (neg ? "-" : "") + s;
};

export function unsignedTx(chainId: number, to: string, data: Hex): UnsignedKeeperTx {
  return { chainId, from: null, to, data, value: "0", gas: null, nonce: null, requiresSignature: true, broadcast: false };
}

// ---------------------------------------------------------------- the engine

export function evaluateKeeper(s: KeeperSnapshot, p: KeeperPolicy): KeeperResult {
  const now = s.readAt;
  const due: DueAction[] = [];
  const skipped: SkippedAction[] = [];
  const interval = BigInt(p.reportIntervalSeconds);
  const roleBit = BigInt(p.reportingManagerRole);
  const skip = (action: KeeperAction, code: SkipCode, detail: string, nextDueAt: number | null = null) => {
    const pf = s.preflight[action];
    const e: SkippedAction = { action, code, detail, nextDueAt };
    if (pf) e.preflight = pf.ok ? (action === "tend" ? "ok (would not revert; Reporter.tend returns without effect when tendTrigger is false, so this proves no work)" : "ok (the call would not revert)") : "reverted: " + pf.revert.text;
    skipped.push(e);
  };
  const propose = (action: KeeperAction, code: DueCode, detail: string, dueSince: number, nextDueAfterCall: number | null, accountingOnly: boolean) => {
    const pf = s.preflight[action];
    if (pf && !pf.ok) return skip(action, "PREFLIGHT_REVERTED", detail + "; but the simulated call reverts " + pf.revert.text + revertHint(action, pf.revert));
    const calldata = encodeReporterCall(action, s.addresses.strategy);
    due.push({
      action,
      code,
      detail,
      to: s.addresses.reporter,
      signature: REPORTER_SIGNATURES[action],
      selector: reporterSelector(action),
      args: action === "reportVaultIdle" ? [] : [s.addresses.strategy],
      calldata,
      dueSince,
      nextDueAfterCall,
      accountingOnly,
      preflight: pf ? "ok" : "not-run",
      tx: unsignedTx(p.chainId, s.addresses.reporter, calldata),
    });
  };

  const facts: KeeperResult["facts"] = { reporter: s.addresses.reporter, vault: s.addresses.vault, strategy: s.addresses.strategy, readAt: iso(now) };

  if (s.readError) {
    for (const a of KEEPER_ACTIONS) skip(a, "READ_FAILED", "the keeper read failed: " + s.readError);
    return finish(s, p, due, skipped, facts);
  }
  if (s.reporterVault != null && lc(s.reporterVault) !== lc(s.addresses.vault)) {
    for (const a of KEEPER_ACTIONS) skip(a, "REPORTER_MISWIRED", "Reporter.VAULT() is " + s.reporterVault + ", not the vault " + s.addresses.vault);
    return finish(s, p, due, skipped, facts);
  }

  const st = s.strategy;
  const active = st ? st.activation !== 0n : null;
  const lacksRole = s.reporterRoles != null && (s.reporterRoles & roleBit) === 0n;
  const tierHeld = s.sentinelTier != null && tierRank(s.sentinelTier) >= tierRank(p.tendBlockedFromTier);
  const critNote = s.sentinelTier === "CRITICAL" ? "; allowed at sentinel CRITICAL because a report only re-books accounting" : "";
  if (st) {
    facts.currentDebt = units6(st.currentDebt);
    facts.vaultLastReport = iso(Number(st.lastReport));
  }
  if (s.estimatedAssets != null) facts.estimatedAssets = units6(s.estimatedAssets);
  if (s.lastReport != null) facts.reporterLastReport = s.lastReport === 0n ? "never" : iso(Number(s.lastReport));
  if (s.lastVaultReport != null) facts.reporterLastVaultReport = s.lastVaultReport === 0n ? "never" : iso(Number(s.lastVaultReport));
  facts.strategyIsShutdown = s.strategyIsShutdown;
  facts.vaultIsShutdown = s.vaultIsShutdown;
  facts.reporterHasRole = s.reporterRoles == null ? null : !lacksRole;

  // ---- reportStrategy
  if (!st || s.lastReport == null) skip("reportStrategy", "DATA_UNAVAILABLE", "vault.strategies() or Reporter.lastReport() unreadable: " + (s.errors["strategy"] ?? s.errors["lastReport"] ?? "unknown"));
  else if (!active) skip("reportStrategy", "INACTIVE", "strategy is not active in the vault (activation 0): Reporter reverts Inactive()");
  else {
    const debt = st.currentDebt;
    const est = s.estimatedAssets;
    const impaired = est != null && debt > est && debt - est > BigInt(p.impairedDustUnits);
    const paceAt = Number(s.lastReport + interval);
    const delta = est == null ? null : est - debt;
    const deltaText = delta == null ? "estimatedAssets unreadable" : (delta >= 0n ? "+" : "") + units6(delta) + " USDC vs booked debt " + units6(debt);
    const shutNote = s.strategyIsShutdown ? "; strategy is shut down (a report still books its value)" : "";
    if (lacksRole) skip("reportStrategy", "REPORTER_LACKS_ROLE", "the reporter lacks the vault's REPORTING_MANAGER role (" + p.reportingManagerRole + "): process_report would revert NotAllowed()");
    else if (impaired) propose("reportStrategy", "IMPAIRED", "strategy impaired: " + deltaText + "; Reporter reports a shortfall immediately (no 12h pace)" + shutNote + critNote, now, now + p.reportIntervalSeconds, true);
    else if (now < paceAt) skip("reportStrategy", "TOO_SOON", "Reporter pace: next report at " + iso(paceAt) + " (" + (paceAt - now) + " s); " + deltaText, paceAt);
    else if (debt === 0n && (est ?? 0n) === 0n) skip("reportStrategy", "NOTHING_TO_BOOK", "no debt and no strategy assets: a report would book 0 (the pace allows it since " + (s.lastReport === 0n ? "the reporter never reported" : iso(paceAt)) + ")", null);
    else {
      const since = s.lastReport === 0n ? "the reporter has never reported this strategy" : "12h pace elapsed " + (now - paceAt) + " s ago (last report " + iso(Number(s.lastReport)) + ")";
      propose("reportStrategy", "PACE_ELAPSED", since + "; " + deltaText + shutNote + critNote, s.lastReport === 0n ? now : paceAt, now + p.reportIntervalSeconds, true);
    }
  }

  // ---- reportVaultIdle (supported by TestnetVault since #133: process_report(vault) books idle from the token balance)
  if (s.lastVaultReport == null) skip("reportVaultIdle", "DATA_UNAVAILABLE", "Reporter.lastVaultReport() unreadable: " + (s.errors["lastVaultReport"] ?? "unknown"));
  else {
    const paceAt = Number(s.lastVaultReport + interval);
    const unbooked = s.vaultCash != null && s.vaultIdle != null ? s.vaultCash - s.vaultIdle : null;
    if (now < paceAt) skip("reportVaultIdle", "TOO_SOON", "Reporter pace: next vault report at " + iso(paceAt) + " (" + (paceAt - now) + " s)", paceAt);
    else if (unbooked == null) skip("reportVaultIdle", "DATA_UNAVAILABLE", "vault.totalIdle() or asset.balanceOf(vault) unreadable");
    else if (unbooked === 0n) skip("reportVaultIdle", "NOTHING_TO_BOOK", "vault asset balance " + units6(s.vaultCash!) + " equals booked idle " + units6(s.vaultIdle!) + ": nothing to book");
    else if (lacksRole) skip("reportVaultIdle", "REPORTER_LACKS_ROLE", "the reporter lacks the vault's REPORTING_MANAGER role: process_report would revert NotAllowed()");
    else if (unbooked > 0n) propose("reportVaultIdle", "IDLE_UNBOOKED", units6(unbooked) + " USDC in the vault above booked idle (books profit)" + critNote, s.lastVaultReport === 0n ? now : paceAt, now + p.reportIntervalSeconds, true);
    else propose("reportVaultIdle", "IDLE_SHORTFALL", units6(-unbooked) + " USDC LESS in the vault than booked idle (books a loss, so share price stops overstating it; the monitor's vault-idle-cash-shortfall check flags the same gap)" + critNote, s.lastVaultReport === 0n ? now : paceAt, now + p.reportIntervalSeconds, true);
  }

  // ---- tend (moves funds: held by shutdown, sentinel and readiness)
  const tt = s.tendTrigger;
  if (!st) skip("tend", "DATA_UNAVAILABLE", "vault.strategies() unreadable");
  else if (!active) skip("tend", "INACTIVE", "strategy is not active in the vault: Reporter reverts Inactive()");
  else if (!tt) skip("tend", "DATA_UNAVAILABLE", "strategy.tendTrigger() unreadable");
  else if (!tt.supported) skip("tend", "TEND_UNSUPPORTED", "the strategy has no working tendTrigger() (" + tt.error + "; strategies deployed before #133 have none): Reporter.tend would revert");
  else if (s.strategyIsShutdown) skip("tend", "STRATEGY_SHUTDOWN", "strategy is shut down: no tend");
  else if (s.vaultIsShutdown) skip("tend", "VAULT_SHUTDOWN", "vault is shut down: no tend");
  else if (!tt.ready) skip("tend", "TEND_NOT_READY", "strategy.tendTrigger() is false: Reporter.tend would return without calling tend (a no-op, not a revert; a Reporter deployed before #133 reverts TendNotReady() instead)");
  else if (tierHeld) skip("tend", "SENTINEL_HOLD", "sentinel tier " + s.sentinelTier + " holds tend (moves funds) from " + p.tendBlockedFromTier + " upward");
  else propose("tend", "TEND_TRIGGER", "strategy.tendTrigger() is true (the gate: a simulation that does not revert is not proof of work)", now, null, false);

  return finish(s, p, due, skipped, facts);
}

function revertHint(action: KeeperAction, r: DecodedRevert): string {
  if (action === "reportVaultIdle" && r.name === "BadAmount") return " (this TestnetVault was deployed before #133, when process_report accepted only its single strategy; #133+ vaults book idle, so reportVaultIdle works after a redeploy)";
  if (action === "tend" && r.name === "TendNotReady") return " (a Reporter deployed before #133; the current Reporter returns instead of reverting)";
  if (r.name === "NotAllowed") return " (the reporter lacks the vault role)";
  if (r.name === "TooSoon") return " (Reporter pace; the read and the chain disagree on time)";
  return "";
}

function finish(s: KeeperSnapshot, p: KeeperPolicy, due: DueAction[], skipped: SkippedAction[], facts: KeeperResult["facts"]): KeeperResult {
  const order = (a: { action: KeeperAction }) => KEEPER_ACTIONS.indexOf(a.action);
  due.sort((a, b) => order(a) - order(b));
  skipped.sort((a, b) => order(a) - order(b));
  const summary = s.readError
    ? "keeper " + s.label + ": read failed, nothing due"
    : "keeper " + s.label + ": " + (due.length ? due.length + " due (" + due.map((d) => d.action).join(", ") + ")" : "nothing due") + ", " + skipped.length + " skipped (" + skipped.map((k) => k.action + " " + k.code).join(", ") + ")";
  return {
    schema: "veriyield.keeper/v1",
    label: s.label,
    chainId: p.chainId,
    readAt: s.readAt,
    readAtSource: s.readAtSource,
    blockNumber: s.blockNumber,
    sentinelTier: s.sentinelTier,
    summary,
    due,
    skipped,
    facts,
    errors: s.errors,
    broadcast: false,
    requiresSignature: true,
    notice: KEEPER_NOTICE,
  };
}

// ---------------------------------------------------------------- markdown

export function keeperMarkdown(r: KeeperResult): string {
  const lines = ["### Agent 2 keeper (" + r.label + "): " + (r.due.length ? r.due.length + " due" : "nothing due"), ""];
  lines.push("Read at " + iso(r.readAt) + " (" + (r.readAtSource === "block" && r.blockNumber ? "block " + r.blockNumber : r.readAtSource + (r.blockNumber ? ", block " + r.blockNumber : "")) + "), sentinel tier " + (r.sentinelTier ?? "n/a") + ".", "");
  if (r.due.length) {
    lines.push("| Due | Reason | To | Calldata |", "| --- | --- | --- | --- |");
    for (const d of r.due) lines.push("| " + d.action + " | " + d.code + ": " + d.detail.replace(/\|/g, "/") + " | " + d.to + " | " + d.calldata + " |");
    lines.push("");
  }
  if (r.skipped.length) {
    lines.push("| Skipped | Code | Why | Next due |", "| --- | --- | --- | --- |");
    for (const k of r.skipped) lines.push("| " + k.action + " | " + k.code + " | " + k.detail.replace(/\|/g, "/") + (k.preflight ? " (preflight " + k.preflight + ")" : "") + " | " + (k.nextDueAt == null ? "-" : iso(k.nextDueAt)) + " |");
    lines.push("");
  }
  lines.push("_" + r.notice + "_");
  return lines.join("\n");
}

// ---------------------------------------------------------------- execution interface (future signer; NOT implemented)

/**
 * What a future signer must implement. Nothing in this repository implements it: Kevin has to approve a signer
 * (key custody, gas funding, rate limits) before any keeper transaction is sent. The runner only uses
 * dryRunExecutor, which returns the unsigned transactions untouched.
 */
export interface KeeperSigner {
  /** The EOA that would pay gas. Reporter is permissionless, so no role is needed. */
  readonly address: string;
  /** Sign and submit ONE unsigned keeper tx; resolve with its hash. Must re-check the plan's freshness first. */
  submit(tx: UnsignedKeeperTx): Promise<{ hash: Hex }>;
}

export type ExecutionPlan = {
  dryRun: true;
  broadcast: false;
  /** Do not send after this unix time: re-read and re-plan instead (one read interval). */
  validUntil: number;
  txs: (UnsignedKeeperTx & { action: KeeperAction; label: string })[];
};

/** Collect every due action of one or more keeper results into an unsigned, dry-run-only execution plan. */
export function planExecution(results: KeeperResult[], validForSeconds = 900): ExecutionPlan {
  const readAt = results.length ? Math.min(...results.map((r) => r.readAt)) : 0;
  return {
    dryRun: true,
    broadcast: false,
    validUntil: readAt + validForSeconds,
    txs: results.flatMap((r) => r.due.map((d) => ({ ...d.tx, action: d.action, label: r.label }))),
  };
}

/** The only executor that exists: it signs nothing and sends nothing. */
export async function executePlan(plan: ExecutionPlan, signer?: KeeperSigner): Promise<{ submitted: 0; dryRun: true; txs: ExecutionPlan["txs"] }> {
  if (signer) throw new Error("keeper signing is not implemented: sending needs Kevin's explicit approval of a signer (see docs/agent-2-keeper.md)");
  return { submitted: 0, dryRun: true, txs: plan.txs };
}
