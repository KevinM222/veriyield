const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

export const DEFAULT_EXPLORER_BY_CHAIN_ID = Object.freeze({
  84532: "https://sepolia.basescan.org",
});

export const AGENT_DEFINITIONS = Object.freeze([
  Object.freeze({
    key: "sentinel",
    title: "Sentinel",
    subtitle: "Agent 1 · Read-only monitor (no signer)",
    aliases: Object.freeze(["agent-1-sentinel", "sentinel", "agent1", "agent-1"]),
  }),
  Object.freeze({
    key: "keeper",
    title: "Keeper",
    subtitle: "Agent 2 · Report & allocate",
    aliases: Object.freeze(["agent-2-keeper", "keeper", "agent2", "agent-2"]),
  }),
  Object.freeze({
    key: "rebalancer",
    title: "Rebalancer (3B)",
    subtitle: "Agent 3B · Guarded rebalance",
    aliases: Object.freeze(["agent-3b-rebalancer", "rebalancer", "rebalancer-3b", "rebalancer3b", "agent-3b", "3b"]),
  }),
  Object.freeze({
    key: "trading",
    title: "Trading (4)",
    subtitle: "Agent 4 · Bounded strategy",
    aliases: Object.freeze(["agent-4-trading", "trading", "trading4", "agent4", "agent-4", "4"]),
  }),
]);

export function shortHex(value, head = 6, tail = 4) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length <= head + tail + 1) return trimmed || null;
  return `${trimmed.slice(0, head)}…${trimmed.slice(-tail)}`;
}

export function isValidTxHash(value) {
  return typeof value === "string" && TX_HASH_RE.test(value.trim());
}

export function sanitizeExplorerBase(value) {
  if (typeof value !== "string") return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== "https:") return null;
    return parsed.origin + parsed.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function buildTxUrl(txHash, chainId, explorerByChainId = DEFAULT_EXPLORER_BY_CHAIN_ID) {
  if (!isValidTxHash(txHash)) return null;
  const numericChainId = Number(chainId);
  const rawBase = (explorerByChainId && explorerByChainId[numericChainId])
    ?? DEFAULT_EXPLORER_BY_CHAIN_ID[numericChainId]
    ?? null;
  const base = sanitizeExplorerBase(rawBase);
  if (!base) return null;
  return `${base}/tx/${txHash.trim()}`;
}

export function parseTimeMs(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value <= 0) return null;
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (!Number.isFinite(n) || n <= 0) return null;
      return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function formatRelativeAge(timeValue, nowMs = Date.now()) {
  const ts = parseTimeMs(timeValue);
  if (ts === null || !Number.isFinite(nowMs)) return "—";
  const diffSec = Math.floor((nowMs - ts) / 1000);
  if (diffSec < 0) return "Unavailable";
  if (diffSec < 60) return "<1m ago";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

export function formatDurationSeconds(value) {
  if (value == null || value === "") return "—";
  if (typeof value === "string" && /[a-zA-Z]/.test(value)) {
    return value.trim() || "—";
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 60) return `${Math.floor(n)}s`;
  if (n < 3600) return `${Math.floor(n / 60)}m`;
  if (n < 86400) return `${Math.floor(n / 3600)}h`;
  return `${Math.floor(n / 86400)}d`;
}

function parseFiniteNumber(value) {
  if (value == null || value === "" || typeof value === "boolean") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function formatSignedUsdc(value) {
  const n = parseFiniteNumber(value);
  if (n === null) return "—";
  const sign = n > 0 ? "+" : n < 0 ? "-" : "";
  const abs = Math.abs(n);
  const formatted = abs.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${sign}$${formatted}`;
}

export function formatSignedPct(value) {
  const n = parseFiniteNumber(value);
  if (n === null) return "—";
  const sign = n > 0 ? "+" : n < 0 ? "-" : "";
  return `${sign}${Math.abs(n).toFixed(2)}%`;
}

export function formatUnsignedPct(value) {
  const n = parseFiniteNumber(value);
  if (n === null) return "—";
  return `${Math.abs(n).toFixed(2)}%`;
}

export function formatUsdPrice(value) {
  const n = parseFiniteNumber(value);
  if (n === null) return "—";
  return "$" + n.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function humanizeKey(key) {
  return String(key)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/^\w/, (c) => c.toUpperCase());
}

const LIMIT_LABELS = new Map(Object.entries({
  capAbs: "Max deposit cap",
  capBps: "Max invested",
  minIdleBps: "Min idle",
  epochMoveBps: "Max move per epoch",
  cooldown: "Cooldown",
  maxLossBps: "Max loss",
  depegWarningBps: "Depeg warning",
  feedStaleSeconds: "Price feed stale after",
  maxDepegBps: "Max depeg",
  maxFeedAgeSeconds: "Max price feed age",
  reportIntervalSeconds: "Report interval",
  isAllocator: "Authorized allocator",
  maxDeltaBps: "Max change",
  maxTradeUsdc: "Max trade",
  maxTradeAbs: "Max trade",
  turnoverAbs: "Max turnover",
  maxExposureBps: "Max exposure",
  maxSlippageBps: "Max slippage",
  maxDrawdownBps: "Max drawdown",
  maxDrawdownPct: "Max drawdown",
}));

function limitLabel(key) {
  return LIMIT_LABELS.get(String(key)) ?? humanizeKey(key);
}

const REASON_TEXT = new Map(Object.entries({
  NO_INCEPTION_SNAPSHOT: "Tracking starts after the first snapshot",
  "flows incomplete, PnL null": "Some transfers could not be read",
  "gas unknown: receipt missing": "Transaction fees are not available yet",
  "day-start equity unavailable": "Starting value for today is not available yet",
  "trading strategy is not deployed": "Trading strategy is not deployed",
  "day-start equity is not read on this route; daily PnL is reported by the daily report": "Daily PnL is available in the daily report",
}));

function reasonText(raw) {
  return typeof raw === "string" ? (REASON_TEXT.get(raw.trim()) ?? "Not available yet") : "Not available yet";
}

function formatLimitValue(key, raw) {
  if (raw == null || raw === "") return "—";
  if (typeof raw === "boolean") return raw ? "Yes" : "No";
  const lower = String(key).toLowerCase();
  const n = parseFiniteNumber(raw);
  if (n !== null) {
    if (lower.endsWith("bps")) return `${(n / 100).toFixed(n % 100 === 0 ? 0 : 2)}%`;
    if (lower.endsWith("pct") || lower.endsWith("percent")) return `${n}%`;
    if (lower.endsWith("usdc") || lower.endsWith("usd")) return `${n.toLocaleString("en-US")} USDC`;
    if (lower === "capabs") return `${n.toLocaleString("en-US")} USDC`;
    if (lower === "maxtradeabs" || lower === "turnoverabs") return `${n.toLocaleString("en-US")} USDC`;
    if (lower.endsWith("seconds") || lower.endsWith("sec") || lower === "cooldown") return formatDurationSeconds(n);
    return n.toLocaleString("en-US");
  }
  return String(raw);
}

export function normalizeLimits(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    const out = [];
    for (const item of raw) {
      if (typeof item === "string" && item.trim()) {
        out.push({ label: "Limit", value: item.trim() });
      } else if (item && typeof item === "object") {
        const label = typeof item.label === "string" && item.label.trim()
          ? item.label.trim()
          : typeof item.name === "string" && item.name.trim()
            ? item.name.trim()
            : typeof item.id === "string" && item.id.trim()
              ? limitLabel(item.id)
              : null;
        if (!label) continue;
        const val = item.value == null || item.value === ""
          ? "—"
          : item.unit
            ? `${item.value} ${item.unit}`
            : String(item.value);
        out.push({ label, value: val });
      }
    }
    return out;
  }
  if (typeof raw === "object") {
    const out = [];
    for (const [key, val] of Object.entries(raw)) {
      if (val == null || val === "") continue;
      if (typeof val === "object") continue;
      out.push({ label: limitLabel(key), value: formatLimitValue(key, val) });
    }
    return out;
  }
  return [];
}

function normalizeStatusValue(raw) {
  if (typeof raw !== "string") return null;
  const lower = raw.trim().toLowerCase();
  if (lower === "live" || lower === "active" || lower === "running") return "live";
  if (lower === "paused" || lower === "hold" || lower === "degraded") return "paused";
  if (lower === "off" || lower === "disabled" || lower === "inactive" || lower === "stopped") return "off";
  if (lower === "simulation" || lower === "preview") return "simulation";
  if (lower === "idle") return "idle";
  if (lower === "unknown") return "unknown";
  return null;
}

function statusBadgeFor(code, { readOnly = false } = {}) {
  if (code === "live") {
    return { code: "live", label: readOnly ? "Live (read-only)" : "Live", tone: "live" };
  }
  if (code === "paused") {
    return { code: "paused", label: "Paused", tone: "warn" };
  }
  if (code === "off") {
    return { code: "off", label: "Off", tone: "muted" };
  }
  if (code === "simulation") {
    return { code: "simulation", label: "Simulation only", tone: "preview" };
  }
  if (code === "idle") {
    return { code: "idle", label: "Live · holding, no recent transactions", tone: "live" };
  }
  if (code === "unknown") {
    return { code: "unknown", label: "Unknown", tone: "warn" };
  }
  return { code: "unavailable", label: "Unavailable", tone: "muted" };
}

function findAgentRecord(payload, aliases) {
  if (!payload || typeof payload !== "object") return null;
  const lowerAliases = new Set(aliases.map((a) => a.toLowerCase()));
  const agents = payload.agents;
  if (Array.isArray(agents)) {
    for (const item of agents) {
      if (!item || typeof item !== "object") continue;
      const id = String(item.agentId ?? item.id ?? item.key ?? item.name ?? "").trim().toLowerCase();
      if (id && lowerAliases.has(id)) return item;
    }
  } else if (agents && typeof agents === "object") {
    for (const [k, v] of Object.entries(agents)) {
      if (!v || typeof v !== "object") continue;
      if (lowerAliases.has(k.toLowerCase())) return v;
      const innerId = String(v.agentId ?? v.id ?? "").trim().toLowerCase();
      if (innerId && lowerAliases.has(innerId)) return v;
    }
  }
  return null;
}

function findLegacyEntries(payload, aliases) {
  if (!payload || !Array.isArray(payload.entries)) return [];
  const lowerAliases = new Set(aliases.map((a) => a.toLowerCase()));
  return payload.entries.filter((entry) => {
    const id = String(entry?.agentId ?? "").trim().toLowerCase();
    return id && lowerAliases.has(id);
  });
}

function pickLatestAction(record, legacyEntries, defaultChainId, nowMs, explorerByChainId) {
  const candidates = [];
  const rawActions = record?.actions ?? record?.lastActions ?? (record?.lastAction ? [record.lastAction] : null);
  if (Array.isArray(rawActions)) {
    for (const action of rawActions) {
      if (!action || typeof action !== "object") continue;
      const timeRaw = action.time ?? action.at ?? action.timestamp ?? null;
      const ts = parseTimeMs(timeRaw);
      const chainId = action.chainId ?? record?.chainId ?? defaultChainId ?? null;
      const txHash = isValidTxHash(action.txHash) ? action.txHash.trim() : null;
      const type = typeof action.type === "string" && action.type.trim()
        ? action.type.trim()
        : typeof action.summary === "string" && action.summary.trim()
          ? action.summary.trim()
          : typeof action.title === "string" && action.title.trim()
            ? action.title.trim()
            : null;
      if (!type && !txHash) continue;
      candidates.push({
        type: type || "Action",
        timeRaw,
        ts,
        age: timeRaw != null ? formatRelativeAge(timeRaw, nowMs) : "—",
        chainId,
        txHash,
        txShort: txHash ? shortHex(txHash, 6, 4) : null,
        txUrl: txHash ? buildTxUrl(txHash, chainId, explorerByChainId) : null,
        simulated: false,
      });
    }
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => {
      if (a.ts === null && b.ts === null) return 0;
      if (a.ts === null) return 1;
      if (b.ts === null) return -1;
      return b.ts - a.ts;
    });
    return candidates[0];
  }

  // Fallback to legacy v2 entries (only as labeled simulation / read-time decisions).
  if (Array.isArray(legacyEntries) && legacyEntries.length > 0) {
    const first = legacyEntries[0];
    const txHash = isValidTxHash(first?.txHash) ? first.txHash.trim() : null;
    const chainId = first?.chainId ?? defaultChainId ?? null;
    const label = typeof first?.title === "string" && first.title.trim()
      ? first.title.trim()
      : typeof first?.decision?.code === "string"
        ? first.decision.code
        : null;
    if (label) {
      return {
        type: label,
        timeRaw: first.timestamp ?? null,
        ts: parseTimeMs(first.timestamp),
        age: first.mode === "simulation" ? "Simulation" : formatRelativeAge(first.timestamp, nowMs),
        chainId,
        txHash,
        txShort: txHash ? shortHex(txHash, 6, 4) : null,
        txUrl: txHash ? buildTxUrl(txHash, chainId, explorerByChainId) : null,
        simulated: first.mode === "simulation" || first?.decision?.sent === false,
      };
    }
  }

  return null;
}

function formatMarkSource(raw) {
  if (!raw) return "—";
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return "—";
    return ADDRESS_RE.test(trimmed) ? shortHex(trimmed) : trimmed;
  }
  if (typeof raw === "object") {
    const addr = raw.feed ?? raw.feedAddress ?? raw.address ?? null;
    const label = typeof raw.label === "string" && raw.label.trim() ? raw.label.trim() : null;
    const roundTime = raw.roundTime ?? raw.updatedAt ?? null;
    const parts = [];
    if (label) parts.push(label);
    if (typeof addr === "string" && addr.trim()) {
      parts.push(ADDRESS_RE.test(addr.trim()) ? shortHex(addr.trim()) : addr.trim());
    }
    if (typeof roundTime === "string" && roundTime.trim()) {
      const ts = parseTimeMs(roundTime);
      if (ts !== null) {
        parts.push(new Date(ts).toISOString().replace(".000Z", "Z"));
      }
    }
    return parts.length > 0 ? parts.join(" · ") : "—";
  }
  return "—";
}

function parsePnlPeriod(raw, label, nowMs) {
  if (!raw || typeof raw !== "object") {
    return {
      label,
      available: false,
      pnlUsdc: "—",
      pnlPct: "—",
      maxDrawdownPct: "—",
      shadowMainnetPnlUsdc: "—",
      shadowMainnetPnlPct: "—",
      markPrice: "—",
      markSource: "—",
      markAge: "—",
      periodStart: null,
      periodEnd: null,
    };
  }
  const pnlUsdc = formatSignedUsdc(raw.pnlUsdc);
  const pnlPct = formatSignedPct(raw.pnlPct);
  const maxDrawdownPct = formatUnsignedPct(raw.maxDrawdownPct);
  const shadowMainnetPnlUsdc = formatSignedUsdc(raw.shadowMainnetPnlUsdc);
  const shadowMainnetPnlPct = formatSignedPct(raw.shadowMainnetPnlPct);
  const markPrice = formatUsdPrice(raw.markPrice);
  const markSource = formatMarkSource(raw.markSource);
  const markNameCandidates = [
    raw.markPair, raw.pair, raw.feedName, raw.feedDescription, raw.markAsset, raw.asset,
    ...(raw.markSource && typeof raw.markSource === "object"
      ? [raw.markSource.pair, raw.markSource.feedName, raw.markSource.description, raw.markSource.asset]
      : typeof raw.markSource === "string" && /^[A-Za-z0-9]+\s*\/\s*[A-Za-z0-9]+$/.test(raw.markSource.trim())
        ? [raw.markSource.trim()]
        : []),
  ];
  const markName = markNameCandidates.find((v) => typeof v === "string" && v.trim() && !ADDRESS_RE.test(v.trim()));
  let markAge = "—";
  if (raw.markAge != null && raw.markAge !== "") {
    markAge = formatDurationSeconds(raw.markAge);
  } else if (raw.markSource && typeof raw.markSource === "object" && (raw.markSource.roundTime || raw.markSource.updatedAt)) {
    markAge = formatRelativeAge(raw.markSource.roundTime ?? raw.markSource.updatedAt, nowMs);
  }

  const available = [pnlUsdc, pnlPct, maxDrawdownPct, shadowMainnetPnlUsdc, shadowMainnetPnlPct, markPrice]
    .some((v) => v !== "—");

  return {
    label,
    available,
    pnlUsdc,
    pnlPct,
    maxDrawdownPct,
    shadowMainnetPnlUsdc,
    shadowMainnetPnlPct,
    markPrice,
    ...(markName ? { markLabel: `${markName.trim().replace(/\s*\/\s*/, "/")} mark` } : {}),
    markSource,
    markAge,
    periodStart: typeof raw.periodStart === "string" ? raw.periodStart : null,
    periodEnd: typeof raw.periodEnd === "string" ? raw.periodEnd : null,
  };
}

function detectLegacySimulation(activityPayload) {
  if (!activityPayload || typeof activityPayload !== "object") return false;
  if (activityPayload.agents && (Array.isArray(activityPayload.agents) ? activityPayload.agents.length > 0 : Object.keys(activityPayload.agents).length > 0)) {
    return false;
  }
  if (activityPayload.persisted === false) return true;
  if (Array.isArray(activityPayload.entries) && activityPayload.entries.length > 0) {
    return activityPayload.entries.every((entry) => entry?.mode === "simulation" || entry?.decision?.sent === false);
  }
  return false;
}

/**
 * Tolerant parser for /api/agent-activity + /api/chainlink-status.
 * Accepts both the existing v2 simulation payload and Chainlink's new live schema.
 * Never hardcodes values; missing fields render as "Unavailable" or "—".
 */
export function parseAgentCards(
  activityPayload,
  chainlinkStatusPayload = null,
  { nowMs = Date.now(), explorerByChainId = DEFAULT_EXPLORER_BY_CHAIN_ID } = {},
) {
  const activityOk = Boolean(activityPayload && typeof activityPayload === "object" && activityPayload.ok === true);
  const statusOk = Boolean(chainlinkStatusPayload && typeof chainlinkStatusPayload === "object" && chainlinkStatusPayload.ok === true);
  const isSimulation = activityOk && detectLegacySimulation(activityPayload);
  const defaultChainId = activityOk
    ? (activityPayload.chainId ?? activityPayload.read?.chainId ?? null)
    : null;
  const vaultAddress = activityOk
    ? (activityPayload.vault ?? activityPayload.read?.vault ?? null)
    : null;

  const cards = AGENT_DEFINITIONS.map((def) => {
    const record = activityOk ? findAgentRecord(activityPayload, def.aliases) : null;
    const legacyEntries = activityOk ? findLegacyEntries(activityPayload, def.aliases) : [];
    const chainId = record?.chainId ?? defaultChainId ?? null;

    // Status
    let statusCode = null;
    if (record) {
      statusCode = normalizeStatusValue(record.status);
      if (record.mode === "simulation" && statusCode === "live") {
        statusCode = "simulation";
      }
    } else if (def.key === "sentinel" && statusOk) {
      // Sentinel is read-only and sourced from /api/chainlink-status.
      if (isSimulation) {
        statusCode = "simulation";
      } else if (chainlinkStatusPayload.severity === "critical" || chainlinkStatusPayload.dataQuality?.status === "degraded") {
        statusCode = "paused";
      } else {
        statusCode = "live";
      }
    } else if (isSimulation) {
      statusCode = "simulation";
    } else if (activityOk) {
      statusCode = "unavailable";
    } else {
      statusCode = "unavailable";
    }

    const badge = statusBadgeFor(statusCode, { readOnly: def.key === "sentinel" });

    // Heartbeat
    let heartbeatRaw = record?.heartbeat ?? record?.heartbeatAt ?? record?.lastHeartbeatAt ?? null;
    if (!heartbeatRaw && def.key === "sentinel" && statusOk && chainlinkStatusPayload.checkedAt) {
      heartbeatRaw = chainlinkStatusPayload.checkedAt;
    }
    const heartbeatAge = heartbeatRaw ? formatRelativeAge(heartbeatRaw, nowMs) : "—";

    // Last action
    let lastAction = pickLatestAction(record, legacyEntries, chainId, nowMs, explorerByChainId);
    if (!lastAction && def.key === "sentinel" && statusOk) {
      const passed = chainlinkStatusPayload.passed;
      const total = chainlinkStatusPayload.total;
      if (typeof passed === "number" && typeof total === "number") {
        lastAction = {
          type: `Chainlink status: ${passed}/${total} checks passed`,
          timeRaw: chainlinkStatusPayload.checkedAt ?? null,
          ts: parseTimeMs(chainlinkStatusPayload.checkedAt),
          age: chainlinkStatusPayload.checkedAt ? formatRelativeAge(chainlinkStatusPayload.checkedAt, nowMs) : "—",
          chainId: null,
          txHash: null,
          txShort: null,
          txUrl: null,
          simulated: isSimulation,
        };
      }
    }

    // Limits
    const limits = normalizeLimits(record?.limits ?? record?.limitsInEffect ?? null);
    if (limits.length === 0 && def.key === "sentinel" && statusOk) {
      if (typeof chainlinkStatusPayload.passed === "number" && typeof chainlinkStatusPayload.total === "number") {
        limits.push({ label: "Monitor checks", value: `${chainlinkStatusPayload.passed}/${chainlinkStatusPayload.total}` });
      }
      if (activityOk && activityPayload.read?.sentinelTier) {
        limits.push({ label: "Risk tier", value: String(activityPayload.read.sentinelTier) });
      }
    }

    const card = {
      key: def.key,
      title: def.title,
      subtitle: def.subtitle,
      chainId,
      badge,
      heartbeatAge,
      lastAction,
      limits,
      signer: typeof record?.signer === "string" && ADDRESS_RE.test(record.signer) ? shortHex(record.signer) : null,
      contract: typeof record?.contract === "string" && ADDRESS_RE.test(record.contract) ? shortHex(record.contract) : null,
    };

    if (def.key === "rebalancer" && !card.lastAction && record && Array.isArray(record.lastActions) && record.lastActions.length === 0) {
      const decision = record.lastDecision ?? record.decision ?? null;
      const code = typeof decision === "string" ? decision : decision?.code;
      const holding = statusCode === "idle" || statusCode === "live";
      card.lastAction = {
        type: holding
          ? ((code ? "Holding / " + code : "Holding") + " · No transactions yet")
          : "No transactions yet",
        timeRaw: null,
        ts: null,
        age: "—",
        chainId,
        txHash: null,
        txShort: null,
        txUrl: null,
        simulated: false,
      };
    }
    if (def.key === "trading" && !card.lastAction && record && Array.isArray(record.lastActions) && record.lastActions.length === 0 && (statusCode === "idle" || statusCode === "live")) {
      card.lastAction = {
        type: "Holding · No transactions yet",
        timeRaw: null,
        ts: null,
        age: "—",
        chainId,
        txHash: null,
        txShort: null,
        txUrl: null,
        simulated: false,
      };
    }
    if (record?.statusReason && statusCode === "unknown") {
      const scanReason = String(record.statusReason);
      if (["log scan failed before covering the live window", "scan ended before covering the live window", "scan did not cover the live window"].includes(scanReason)) {
        card.statusReason = scanReason;
      } else if (scanReason.startsWith("live-window start block unavailable")) {
        card.statusReason = "Could not determine the start of the recent activity period";
      } else {
        card.statusReason = reasonText(scanReason);
      }
    }

    if (def.key === "trading") {
      const rawPnl = (activityOk && activityPayload.trading?.pnl)
        || record?.pnl
        || null;
      const flat = Boolean(rawPnl && typeof rawPnl === "object" && (rawPnl.dailyPnlUsdc !== undefined || rawPnl.sinceStartPnlUsdc !== undefined));
      const dailyRaw = flat
        ? {
            pnlUsdc: rawPnl.dailyPnlUsdc,
            pnlPct: rawPnl.dailyPnlPct,
            markPrice: rawPnl.markPrice,
            markSource: rawPnl.feed ?? rawPnl.markSource,
            markAge: rawPnl.roundAgeSeconds ?? rawPnl.markAge,
            markPair: rawPnl.markPair,
            pair: rawPnl.pair,
            feedName: rawPnl.feedName,
            feedDescription: rawPnl.feedDescription,
            markAsset: rawPnl.markAsset,
            asset: rawPnl.asset,
          }
        : (rawPnl?.daily ?? null);
      const sinceRaw = flat
        ? { pnlUsdc: rawPnl.sinceStartPnlUsdc, pnlPct: rawPnl.sinceStartPnlPct }
        : (rawPnl?.sinceStart ?? rawPnl?.since_start ?? rawPnl?.sinceInception ?? null);
      const dailyLabel = flat && rawPnl.subject === "v1-aave" ? "Daily PnL (v1 Aave strategy)" : "Daily";
      const daily = parsePnlPeriod(dailyRaw, dailyLabel, nowMs);
      const sinceStart = parsePnlPeriod(sinceRaw, "Since start", nowMs);
      const sinceReason = (flat ? rawPnl.sinceStartReason : sinceRaw?.reason) ?? record?.pnl?.sinceStartReason ?? null;
      if (rawPnl?.sinceStartPnlUsdc == null && sinceReason && !sinceStart.available) {
        sinceStart.pnlUsdc = "Not available yet";
        sinceStart.reason = reasonText(sinceReason);
      }
      card.tradingPnl = {
        available: daily.available || sinceStart.available,
        daily,
        sinceStart,
      };
    }

    return card;
  });

  const modeBanner = !activityOk
    ? "Agent activity could not be read. Showing unavailable states."
    : isSimulation
      ? "Preview — Simulation only: /api/agent-activity is currently returning read-time v2 simulation decisions, not live on-chain runs."
      : null;

  return {
    ok: activityOk,
    isSimulation,
    stale: Boolean(activityOk && activityPayload.stale === true),
    modeBanner,
    vaultShort: vaultAddress && ADDRESS_RE.test(vaultAddress) ? shortHex(vaultAddress) : null,
    chainId: defaultChainId,
    updatedAt: activityOk && typeof activityPayload.updatedAt === "string" ? activityPayload.updatedAt : null,
    cards,
  };
}
