/**
 * Dry-run encoder for the action-4 keeper report (VeriYieldCreKeeperAdapter.onReport).
 *
 * The body is the same envelope VeriYieldCreReceiver uses:
 *   abi.encode(uint8 action, uint64 nonce, uint64 expiry, uint64 chainSelector, address receiver, bytes payload)
 * with action 4 (ACTION_POKE) and an empty payload, so the body is 224 bytes. The forwarder prepends the 64-byte
 * metadata; this module does not. encodeCreReport stays limited to actions 1-3 (PAYLOAD_BYTES). This file encodes
 * action 4 on its own so those reports stay byte-identical.
 *
 * The receiver address is the adapter, never the keeper. The adapter is not deployed, so a missing address produces
 * a labeled preview and no report bytes. Nothing here signs, broadcasts, deploys, or calls a forwarder.
 *
 * contracts/test/fixtures/cre-keeper-poke-vector.json is an independent `cast abi-encode` of this tuple.
 * contracts/test/CreKeeperPokeVector.t.sol checks that file with Solidity abi.encode.
 */
import {
  type Hex, decodeAbiParameters, decodeEventLog, encodeAbiParameters, getAddress, isAddress, parseAbi, size, toFunctionSelector,
} from "viem";
import { z } from "zod";
import { BASE_SEPOLIA_CHAIN_SELECTOR, DEFAULT_MAX_NONCE_GAP, MAX_COUNTER_NONCE, nextNonce } from "./creReport";

/** VeriYieldCreKeeperAdapter.ACTION_POKE. */
export const ACTION_POKE = 4;
/** Empty payload. The adapter reverts BadPayload for any other length. */
export const KEEPER_POKE_PAYLOAD = "0x" as const;
/** 6 head words plus the bytes length word. An empty payload adds nothing after that. */
export const KEEPER_REPORT_BYTES = 224;
/**
 * gasLimit for the workflow report. docs/CRE_KEEPER_ADAPTER.md: 950,000, inside the 900,000 to 1,000,000 band.
 * The measured forwarder path around a heavy poke is 615,436.
 */
export const CRE_KEEPER_GAS_LIMIT = 950_000;
export const CRE_KEEPER_GAS_LIMIT_RANGE = { min: 900_000, max: 1_000_000 } as const;
/**
 * Seconds after the read that the report stays valid. The same offset Agent 3A uses
 * (rebalancer reportExpirySeconds in config.sepolia-v2.json). expiry is a unix time in seconds.
 */
export const CRE_KEEPER_REPORT_EXPIRY_SECONDS = 900;

/**
 * Live v1 TestnetKeeper. poke() reports through Reporter and may allocate through AllocatorGuard.
 * DeployCreKeeperAdapter.s.sol binds the adapter to this address. No v2 keeper is set.
 */
export const V1_TESTNET_KEEPER = getAddress("0x50fbcf3d2BF63C923b8f710A82AA919714B06513");

const U64 = (1n << 64n) - 1n;

const REPORT_TYPES = [
  { type: "uint8", name: "action" }, { type: "uint64", name: "nonce" }, { type: "uint64", name: "expiry" },
  { type: "uint64", name: "chainSelector" }, { type: "address", name: "receiver" }, { type: "bytes", name: "payload" },
] as const;

const addressSchema = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

/** Optional `sepolia.creKeeper` block. Absent, or adapter null: the dry run is a preview. */
export const creKeeperConfigSchema = z.object({
  _note: z.string().optional(),
  /** VeriYieldCreKeeperAdapter. The report receiver. Null while the adapter is not deployed. */
  adapter: addressSchema.nullable(),
  /** Overrides CRE_KEEPER_REPORT_EXPIRY_SECONDS when set. */
  reportExpirySeconds: z.number().int().positive().max(86_400).optional(),
});
export type CreKeeperConfig = z.infer<typeof creKeeperConfigSchema>;

function uint(name: string, v: bigint, max: bigint): bigint {
  if (typeof v !== "bigint") throw new Error(name + " must be a bigint");
  if (v < 0n || v > max) throw new Error(name + " out of range: " + v.toString());
  return v;
}
function addr(name: string, a: string): Hex {
  if (!isAddress(a, { strict: false })) throw new Error(name + " is not an address: " + a);
  const c = getAddress(a);
  if (/^0x0{40}$/i.test(c)) throw new Error(name + " is the zero address");
  return c;
}

export type KeeperPokeReport = { nonce: bigint; expiry: bigint; chainSelector: bigint; receiver: string };

/** Action-4 report body. Payload is always empty. The forwarder metadata is not part of this. */
export function encodeKeeperPokeReport(r: KeeperPokeReport): Hex {
  uint("nonce", r.nonce, U64);
  if (r.nonce === 0n) throw new Error("nonce must be >= 1 (the adapter's lastNonce starts at 0 and needs nonce > lastNonce)");
  if (r.nonce >= MAX_COUNTER_NONCE) throw new Error("nonce " + r.nonce.toString() + " looks like a timestamp; use the small counter (max(lastNonce, highestSeenNonce) + 1)");
  uint("expiry", r.expiry, U64);
  if (r.expiry === 0n) throw new Error("expiry must be a unix time (0 is already expired)");
  uint("chainSelector", r.chainSelector, U64);
  if (r.chainSelector === 0n) throw new Error("chainSelector must be set");
  const receiver = addr("receiver", r.receiver);
  const out = encodeAbiParameters(REPORT_TYPES, [ACTION_POKE, r.nonce, r.expiry, r.chainSelector, receiver, KEEPER_POKE_PAYLOAD]);
  if (size(out) !== KEEPER_REPORT_BYTES) throw new Error("internal: poke report length " + size(out));
  return out;
}

export type DecodedKeeperPokeReport = KeeperPokeReport & { action: number; payload: Hex };

/** Inverse of encodeKeeperPokeReport, the adapter's abi.decode of the report body. */
export function decodeKeeperPokeReport(report: Hex): DecodedKeeperPokeReport {
  const [action, nonce, expiry, chainSelector, receiver, payload] = decodeAbiParameters(REPORT_TYPES, report);
  return { action, nonce, expiry, chainSelector, receiver, payload };
}

export type NonceWindow = { lastNonce: bigint; highestSeenNonce: bigint; maxNonceGap: bigint };
export type NoncePick =
  | { ok: true; nonce: bigint; anchor: bigint }
  | { ok: false; code: "NONCE_GAP" | "NONCE_EXHAUSTED" | "BAD_GAP"; detail: string };

/**
 * Next nonce for the adapter: one above the larger of lastNonce and highestSeenNonce.
 * The adapter accepts it when it is at most maxNonceGap above that anchor. With the default gap of 1000, the +1
 * step is inside the window. A gap of 0 is refused (the adapter rejects it in setMaxNonceGap).
 */
export function selectKeeperNonce(w: NonceWindow): NoncePick {
  if (typeof w.maxNonceGap !== "bigint" || w.maxNonceGap <= 0n) {
    return { ok: false, code: "BAD_GAP", detail: "maxNonceGap must be >= 1 (the adapter rejects 0; the default is " + DEFAULT_MAX_NONCE_GAP.toString() + ")" };
  }
  let nonce: bigint;
  try {
    nonce = nextNonce(w.lastNonce, w.highestSeenNonce);
  } catch (e) {
    return { ok: false, code: "NONCE_EXHAUSTED", detail: e instanceof Error ? e.message : String(e) };
  }
  const anchor = w.lastNonce > w.highestSeenNonce ? w.lastNonce : w.highestSeenNonce;
  if (nonce > anchor + w.maxNonceGap) {
    return {
      ok: false,
      code: "NONCE_GAP",
      detail: "next nonce " + nonce.toString() + " is above anchor " + anchor.toString() + " + maxNonceGap " + w.maxNonceGap.toString() + " (the adapter discards NonceGap and does not move highestSeenNonce)",
    };
  }
  return { ok: true, nonce, anchor };
}

/** How the adapter would classify a candidate nonce, before pause, expiry, and chain checks. */
export function classifyNonce(nonce: bigint, w: NonceWindow): "ok" | "StaleNonce" | "NonceGap" | "bad" {
  if (nonce <= 0n || w.maxNonceGap <= 0n) return "bad";
  const anchor = w.lastNonce > w.highestSeenNonce ? w.lastNonce : w.highestSeenNonce;
  if (nonce > anchor + w.maxNonceGap) return "NonceGap";
  if (nonce <= w.lastNonce) return "StaleNonce";
  return "ok";
}

/** TestnetKeeper.preview(), decoded. Skip words are the ASCII of the bytes32 ("TOO_SOON"), or "" when the keeper would not skip. */
export type KeeperPreview = {
  canReport: boolean;
  canAllocate: boolean;
  currentDebt: bigint;
  targetDebt: bigint;
  reportSkip: string;
  allocateSkip: string;
};

export type AdapterState = {
  lastNonce: bigint;
  highestSeenNonce: bigint;
  maxNonceGap: bigint;
  paused: boolean;
  chainSelector: bigint;
  /** Adapter.KEEPER(). Must be the v1 keeper this report is for. */
  keeper: string;
};

export const POKEDUE_REASONS = ["CAN_REPORT", "CAN_ALLOCATE"] as const;
export type PokeDueReason = (typeof POKEDUE_REASONS)[number];

/**
 * Why the poke is due from preview(), and how that lines up with Agent 2.
 * Agent 2 (keeper.ts / keeperRead.ts) decides Reporter calls. It does not read preview() and it does not allocate.
 * The poke follows the keeper contract: canReport or canAllocate means poke() has work to do.
 */
export const POKE_DUE_MAPPING =
  "TestnetKeeper.preview().canReport is the gate poke() uses before Reporter.reportStrategy: the strategy is active, and it is impaired or the 12 hour pace has elapsed. " +
  "Agent 2 (keeper.ts) marks reportStrategy due for IMPAIRED or PACE_ELAPSED on that same condition, and may still skip the call when there is nothing to book, the reporter lacks its role, or the preflight reverts. poke() does not apply those skips. " +
  "preview().canAllocate is the gate poke() uses before AllocatorGuard.setTargetDebt. Agent 2 does not allocate; that flag exists only on the keeper. " +
  "The action-4 poke is due when canReport or canAllocate is true, because poke() reports and may allocate, and either flag is work. Both false means poke() returns (false, false); a delivery would consume a nonce and do no work, so it is not due.";

export function pokeDue(preview: KeeperPreview | null): { due: boolean; reasons: PokeDueReason[] } {
  if (!preview) return { due: false, reasons: [] };
  const reasons: PokeDueReason[] = [];
  if (preview.canReport) reasons.push("CAN_REPORT");
  if (preview.canAllocate) reasons.push("CAN_ALLOCATE");
  return { due: reasons.length > 0, reasons };
}

export type Agent2ReportView = { reportStrategyDue: boolean; reportStrategyCode: string | null; allocates: false };

/** The Agent 2 half of the mapping: reportStrategy due or not, and no allocation action. */
export function agent2ReportView(due: { action: string; code: string }[]): Agent2ReportView {
  const row = due.find((d) => d.action === "reportStrategy");
  return { reportStrategyDue: row != null, reportStrategyCode: row?.code ?? null, allocates: false };
}

const REJECT_ERRORS = [
  "BadMetadata", "WorkflowNotAllowed", "WorkflowExpired", "NonceGap", "WrongChain", "WrongReceiver",
  "ReportPaused", "StaleNonce", "Expired", "CallFailed",
] as const;
export type RejectReasonName = (typeof REJECT_ERRORS)[number];

export const REJECT_SELECTORS: Record<RejectReasonName, Hex> = Object.fromEntries(
  REJECT_ERRORS.map((name) => [name, toFunctionSelector(name + "()")]),
) as Record<RejectReasonName, Hex>;

/**
 * After ReportRejected(CallFailed), lastNonce is unchanged and the forwarder will not redeliver those bytes.
 * The same nonce may be submitted again as a new transmission. selectKeeperNonce still returns max+1, which is
 * also inside the gap; reusing the failed nonce is allowed while it stays above lastNonce.
 */
export const CALL_FAILED_RETRY =
  "ReportRejected(CallFailed) does not revert the forwarder call and does not move lastNonce. The forwarder stores that transmission as success and will not deliver those same bytes again. The same nonce may be retried in a new transmission.";

export const STALE_NONCE_NOTE =
  "ReportRejected(StaleNonce) means nonce <= lastNonce, so poke() was not called. Retrying this nonce is discarded again.";

/**
 * Preview runs have no adapter address. ReportRejected and ReportAccepted use the same signatures on
 * VeriYieldCreReceiver, so a log cannot be attributed until the adapter address is known.
 */
export const UNSET_ADAPTER_EVENTS_NOTE =
  "The adapter address is unset, so supplied logs are not classified. ReportRejected and ReportAccepted share their signatures with VeriYieldCreReceiver.";

const EVENT_ABI = parseAbi([
  "event ReportRejected(bytes32 indexed workflowId, uint64 indexed nonce, uint8 action, bytes4 reason)",
  "event KeeperPoked(bytes32 indexed workflowId, uint64 indexed nonce, bool reported, bool allocated)",
  "event ReportAccepted(bytes32 indexed workflowId, uint64 indexed nonce, uint8 action, address indexed forwarder)",
]);

export type SuppliedLog = { address?: string; topics: Hex[]; data: Hex };

export type ClassifiedKeeperLog = {
  event: "ReportRejected" | "KeeperPoked" | "ReportAccepted";
  workflowId: Hex;
  nonce: string;
  action?: number;
  reason?: Hex;
  reasonName?: RejectReasonName | "unknown";
  reported?: boolean;
  allocated?: boolean;
  forwarder?: string;
  note: string;
};

const reasonName = (sel: Hex): RejectReasonName | "unknown" => {
  const hit = (Object.entries(REJECT_SELECTORS) as [RejectReasonName, Hex][]).find(([, s]) => s.toLowerCase() === sel.toLowerCase());
  return hit ? hit[0] : "unknown";
};

function noteFor(event: ClassifiedKeeperLog["event"], reason: RejectReasonName | "unknown" | undefined): string {
  if (event === "KeeperPoked") return "poke() returned. (false, false) is still a successful poke: ReportAccepted consumes the nonce.";
  if (event === "ReportAccepted") return "The adapter accepted the poke and set lastNonce to this nonce.";
  if (reason === "CallFailed") return CALL_FAILED_RETRY;
  if (reason === "StaleNonce") return STALE_NONCE_NOTE;
  if (reason === "unknown") return "ReportRejected with a reason selector this decoder does not name. UnknownAction, BadPayload, and InsufficientGas revert instead of emitting ReportRejected.";
  return "The adapter discarded the report and did not revert, so the forwarder will not retry this transmission.";
}

export type ClassifiedKeeperLogs = {
  events: ClassifiedKeeperLog[];
  unrecognized: number;
  /** "adapter" counts only logs from that address. "unset" classifies nothing. */
  scope: "adapter" | "unset";
};

function sameAddress(a: string, b: string): boolean {
  try {
    return getAddress(a).toLowerCase() === getAddress(b).toLowerCase();
  } catch {
    return false;
  }
}

/**
 * Decode ReportRejected, KeeperPoked, and ReportAccepted.
 * When `adapter` is set, only logs emitted by that address count. A same-signature log from
 * VeriYieldCreReceiver, or a log with no address, is unrecognized.
 * When `adapter` is null, every log stays unrecognized: the preview has no contract to attribute them to.
 */
export function classifyKeeperLogs(logs: readonly SuppliedLog[], adapter: string | null): ClassifiedKeeperLogs {
  if (!adapter) return { events: [], unrecognized: logs.length, scope: "unset" };
  const events: ClassifiedKeeperLog[] = [];
  let unrecognized = 0;
  for (const log of logs) {
    if (!log.address || !sameAddress(log.address, adapter) || !log.topics?.length || typeof log.data !== "string") {
      unrecognized += 1;
      continue;
    }
    try {
      const decoded = decodeEventLog({ abi: EVENT_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      if (decoded.eventName === "ReportRejected") {
        const args = decoded.args as { workflowId: Hex; nonce: bigint; action: number; reason: Hex };
        const name = reasonName(args.reason);
        events.push({
          event: "ReportRejected", workflowId: args.workflowId, nonce: args.nonce.toString(), action: Number(args.action),
          reason: args.reason, reasonName: name, note: noteFor("ReportRejected", name),
        });
      } else if (decoded.eventName === "KeeperPoked") {
        const args = decoded.args as { workflowId: Hex; nonce: bigint; reported: boolean; allocated: boolean };
        events.push({
          event: "KeeperPoked", workflowId: args.workflowId, nonce: args.nonce.toString(),
          reported: args.reported, allocated: args.allocated, note: noteFor("KeeperPoked", undefined),
        });
      } else if (decoded.eventName === "ReportAccepted") {
        const args = decoded.args as { workflowId: Hex; nonce: bigint; action: number; forwarder: string };
        events.push({
          event: "ReportAccepted", workflowId: args.workflowId, nonce: args.nonce.toString(), action: Number(args.action),
          forwarder: getAddress(args.forwarder), note: noteFor("ReportAccepted", undefined),
        });
      } else unrecognized += 1;
    } catch {
      unrecognized += 1;
    }
  }
  return { events, unrecognized, scope: "adapter" };
}

export type UndeliverableCode =
  | "ADAPTER_NOT_CONFIGURED" | "ADAPTER_UNREADABLE" | "ADAPTER_PAUSED" | "ADAPTER_WRONG_CHAIN"
  | "ADAPTER_KEEPER_MISMATCH" | "RECEIVER_IS_KEEPER" | "NONCE_GAP" | "NONCE_EXHAUSTED" | "BAD_GAP";

export type CreKeeperDecision = {
  schema: "veriyield.cre-keeper/v1";
  summary: string;
  action: 4;
  actionName: "poke";
  keeper: string;
  adapter: string | null;
  /** The report receiver. Always the adapter. Null in a preview. */
  receiver: string | null;
  mode: "report" | "preview";
  previewLabel: string | null;
  due: boolean;
  dueReasons: PokeDueReason[];
  notDueReason: string | null;
  mapping: string;
  preview: { canReport: boolean; canAllocate: boolean; currentDebt: string; targetDebt: string; reportSkip: string; allocateSkip: string } | null;
  nonce: string | null;
  nonceSource: "adapter" | "preview" | null;
  lastNonce: string | null;
  highestSeenNonce: string | null;
  maxNonceGap: string | null;
  expiry: string;
  chainSelector: string;
  payload: "0x";
  payloadBytes: 0;
  report: Hex | null;
  reportBytes: number | null;
  gasLimit: number;
  /** The adapter would accept this body (right receiver, nonce, chain, not paused). */
  deliverable: boolean;
  /** due and deliverable. A workflow could hand `report` to the forwarder. This process does not. */
  transmit: boolean;
  undeliverable: { code: UndeliverableCode; detail: string }[];
  sent: false;
  broadcast: false;
  /** The forwarder prepends 64 bytes. This encoder leaves them off. */
  metadataIncluded: false;
  events: ClassifiedKeeperLog[] | null;
  unrecognizedLogs: number | null;
  /** Set on a preview: logs are not classified until an adapter address is configured. */
  eventsNote: string | null;
  callFailedRetry: string | null;
  staleNonceNote: string | null;
  agent2: Agent2ReportView | null;
  facts: Record<string, string | number | boolean | null>;
  errors: Record<string, string>;
};

export const CRE_KEEPER_NOTICE =
  "Dry-run encoder for VeriYieldCreKeeperAdapter action 4 (poke). The report body is encoded and printed. Nothing is signed, broadcast, deployed, or handed to a forwarder. The 64-byte metadata is not included; the forwarder prepends it.";

const PREVIEW_LABEL =
  "adapter address is unset. VeriYieldCreKeeperAdapter is not deployed, so this is a preview of the action-4 poke and not a report for a receiver.";

export type CreKeeperInput = {
  readAt: number;
  keeper: string;
  adapter: string | null;
  chainSelector?: bigint;
  reportExpirySeconds?: number;
  preview: KeeperPreview | null;
  adapterState: AdapterState | null;
  agent2?: Agent2ReportView | null;
  logs?: readonly SuppliedLog[] | null;
  errors?: Record<string, string>;
};

const skipLabel = (flag: boolean, skip: string) => (flag ? "true" : "false" + (skip ? " " + skip : ""));

function summarize(d: Pick<CreKeeperDecision, "due" | "dueReasons" | "notDueReason" | "report" | "reportBytes" | "nonce" | "nonceSource" | "receiver" | "gasLimit" | "transmit" | "previewLabel">): string {
  const head = d.due ? "poke due (" + d.dueReasons.join(", ") + ")" : "poke not due" + (d.notDueReason ? " (" + d.notDueReason + ")" : "");
  const body = d.report
    ? "action 4 report " + d.reportBytes + " bytes, nonce " + d.nonce + " (" + d.nonceSource + "), receiver " + d.receiver + ", gasLimit " + d.gasLimit + (d.transmit ? ", ready for a later transmission" : ", not for transmission")
    : (d.previewLabel ?? "no report encoded");
  return head + ": " + body + " (dry run: nothing signed or sent)";
}

/** Build the dry-run decision. Pure: the caller supplies the preview and the adapter nonce state. */
export function buildCreKeeperPoke(input: CreKeeperInput): CreKeeperDecision {
  const keeper = addr("keeper", input.keeper);
  const chainSelector = input.chainSelector ?? BASE_SEPOLIA_CHAIN_SELECTOR;
  const expirySeconds = input.reportExpirySeconds ?? CRE_KEEPER_REPORT_EXPIRY_SECONDS;
  const expiry = BigInt(input.readAt) + BigInt(expirySeconds);
  const due = pokeDue(input.preview);
  const errors = { ...(input.errors ?? {}) };
  const undeliverable: CreKeeperDecision["undeliverable"] = [];
  const preview = input.preview
    ? {
      canReport: input.preview.canReport, canAllocate: input.preview.canAllocate,
      currentDebt: input.preview.currentDebt.toString(), targetDebt: input.preview.targetDebt.toString(),
      reportSkip: input.preview.reportSkip, allocateSkip: input.preview.allocateSkip,
    }
    : null;
  const notDueReason = !input.preview
    ? "preview() could not be read, so the poke is not treated as due"
    : due.due
      ? null
      : "canReport " + skipLabel(input.preview.canReport, input.preview.reportSkip) + ", canAllocate " + skipLabel(input.preview.canAllocate, input.preview.allocateSkip);

  let adapter: string | null = null;
  let mode: CreKeeperDecision["mode"] = "preview";
  let previewLabel: string | null = PREVIEW_LABEL;
  let nonce: string | null = "1";
  let nonceSource: CreKeeperDecision["nonceSource"] = "preview";
  let lastNonce: string | null = null;
  let highestSeenNonce: string | null = null;
  let maxNonceGap: string | null = null;
  let report: Hex | null = null;

  if (!input.adapter) {
    undeliverable.push({ code: "ADAPTER_NOT_CONFIGURED", detail: PREVIEW_LABEL });
  } else {
    adapter = addr("adapter", input.adapter);
    mode = "report";
    previewLabel = null;
    nonce = null;
    nonceSource = null;
    maxNonceGap = null;
    if (adapter.toLowerCase() === keeper.toLowerCase()) {
      undeliverable.push({ code: "RECEIVER_IS_KEEPER", detail: "the report receiver is the adapter contract, and the poke target is the keeper. " + keeper + " is the keeper, so it is not used as the receiver" });
    } else if (!input.adapterState) {
      undeliverable.push({ code: "ADAPTER_UNREADABLE", detail: "the adapter's nonce, chain, pause, or KEEPER() could not be read, so no report body is encoded" });
    } else {
      const st = input.adapterState;
      lastNonce = st.lastNonce.toString();
      highestSeenNonce = st.highestSeenNonce.toString();
      maxNonceGap = st.maxNonceGap.toString();
      const pick = selectKeeperNonce(st);
      if (!pick.ok) {
        undeliverable.push({ code: pick.code, detail: pick.detail });
      } else {
        nonce = pick.nonce.toString();
        nonceSource = "adapter";
        if (st.paused) undeliverable.push({ code: "ADAPTER_PAUSED", detail: "the adapter is paused. A delivery is discarded (ReportPaused) after highestSeenNonce advances" });
        if (st.chainSelector !== chainSelector) undeliverable.push({ code: "ADAPTER_WRONG_CHAIN", detail: "the adapter's CHAIN_SELECTOR is " + st.chainSelector.toString() + ", the report's is " + chainSelector.toString() + " (WrongChain, and highestSeenNonce does not move)" });
        if (getAddress(st.keeper).toLowerCase() !== keeper.toLowerCase()) undeliverable.push({ code: "ADAPTER_KEEPER_MISMATCH", detail: "the adapter's KEEPER() is " + getAddress(st.keeper) + ", this dry run targets " + keeper });
        report = encodeKeeperPokeReport({ nonce: pick.nonce, expiry, chainSelector, receiver: adapter });
      }
    }
  }

  const classified = input.logs ? classifyKeeperLogs(input.logs, adapter) : null;
  const callFailed = classified?.events.some((e) => e.reasonName === "CallFailed") ?? false;
  const stale = classified?.events.some((e) => e.reasonName === "StaleNonce") ?? false;
  const deliverable = report != null && undeliverable.length === 0;
  const transmit = due.due && deliverable;

  const decision: CreKeeperDecision = {
    schema: "veriyield.cre-keeper/v1",
    summary: "",
    action: 4,
    actionName: "poke",
    keeper,
    adapter,
    receiver: report ? adapter : null,
    mode,
    previewLabel,
    due: due.due,
    dueReasons: due.reasons,
    notDueReason,
    mapping: POKE_DUE_MAPPING,
    preview,
    nonce,
    nonceSource,
    lastNonce,
    highestSeenNonce,
    maxNonceGap,
    expiry: expiry.toString(),
    chainSelector: chainSelector.toString(),
    payload: "0x",
    payloadBytes: 0,
    report,
    reportBytes: report ? size(report) : null,
    gasLimit: CRE_KEEPER_GAS_LIMIT,
    deliverable,
    transmit,
    undeliverable,
    sent: false,
    broadcast: false,
    metadataIncluded: false,
    events: classified ? classified.events : null,
    unrecognizedLogs: classified ? classified.unrecognized : null,
    eventsNote: adapter ? null : UNSET_ADAPTER_EVENTS_NOTE,
    callFailedRetry: callFailed ? CALL_FAILED_RETRY : null,
    staleNonceNote: stale ? STALE_NONCE_NOTE : null,
    agent2: input.agent2 ?? null,
    facts: {
      readAt: input.readAt,
      expirySeconds,
      keeper,
      adapter,
      canReport: preview ? preview.canReport : null,
      canAllocate: preview ? preview.canAllocate : null,
      reportSkip: preview ? preview.reportSkip : null,
      allocateSkip: preview ? preview.allocateSkip : null,
      agent2ReportStrategyDue: input.agent2 ? input.agent2.reportStrategyDue : null,
      agent2ReportStrategyCode: input.agent2 ? input.agent2.reportStrategyCode : null,
    },
    errors,
  };
  decision.summary = summarize(decision);
  return decision;
}

export function creKeeperMarkdown(d: CreKeeperDecision): string {
  const lines = ["### CRE keeper poke (" + d.mode + "): " + (d.due ? "due" : "not due"), "", d.summary, ""];
  lines.push("Keeper " + d.keeper + ". Receiver " + (d.receiver ?? "(none)") + ". Expiry " + d.expiry + " (unix seconds). gasLimit " + d.gasLimit + ". Metadata included: " + d.metadataIncluded + ".", "");
  if (d.preview) lines.push("preview canReport " + d.preview.canReport + (d.preview.reportSkip ? " (" + d.preview.reportSkip + ")" : "") + ", canAllocate " + d.preview.canAllocate + (d.preview.allocateSkip ? " (" + d.preview.allocateSkip + ")" : "") + ", debt " + d.preview.currentDebt + " -> " + d.preview.targetDebt + ".", "");
  if (d.report) lines.push("Report (" + d.reportBytes + " bytes): `" + d.report + "`", "");
  if (d.undeliverable.length) {
    lines.push("| Not for transmission | Why |", "| --- | --- |");
    for (const u of d.undeliverable) lines.push("| " + u.code + " | " + u.detail.replace(/\|/g, "/") + " |");
    lines.push("");
  }
  if (d.events?.length) {
    lines.push("| Log | Nonce | Detail |", "| --- | --- | --- |");
    for (const e of d.events) lines.push("| " + e.event + (e.reasonName ? " " + e.reasonName : "") + " | " + e.nonce + " | " + e.note.replace(/\|/g, "/") + " |");
    lines.push("");
  }
  lines.push(d.mapping, "", "_" + CRE_KEEPER_NOTICE + "_");
  return lines.join("\n");
}
