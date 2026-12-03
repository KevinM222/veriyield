import { formatTokenAmount } from "./vaultActions";

/** One whole share. Testnet vault decimals are 6, and pricePerShare is quoted per 1e6 shares. */
export const SHARE_UNIT = 1_000_000n;

export const vaultAccountingAbi = [
  {
    type: "function",
    name: "pricePerShare",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "totalAssets",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "convertToAssets",
    stateMutability: "view",
    inputs: [{ name: "shares", type: "uint256" }],
    outputs: [{ type: "uint256" }],
  },
];

export function accountingContracts(vault, chainId) {
  const base = { address: vault, abi: vaultAccountingAbi, chainId };
  return [
    { ...base, functionName: "pricePerShare" },
    { ...base, functionName: "totalAssets" },
    { ...base, functionName: "convertToAssets", args: [SHARE_UNIT] },
  ];
}

function labelAmount(entry, { pending, failed }) {
  if (pending) return "…";
  if (failed || !entry || entry.status !== "success" || typeof entry.result !== "bigint") return "Unavailable";
  const text = formatTokenAmount(entry.result);
  if (text == null || text === "" || text === "—") return "Unavailable";
  return `${text} USDC`;
}

/**
 * pricePerShare and totalAssets sit beside convertToAssets(1 share).
 * Nothing here is invented when a read is missing.
 */
export function formatAccountingReads({ enabled, pending, failed, data } = {}) {
  if (!enabled) {
    return {
      visible: false,
      status: "off",
      pricePerShare: "",
      converted: "",
      totalAssets: null,
      totalAssetsText: "",
    };
  }
  const priceEntry = pending ? undefined : data?.[0];
  const assetsEntry = pending ? undefined : data?.[1];
  const convertedEntry = pending ? undefined : data?.[2];
  const totalAssets = !pending && !failed && assetsEntry?.status === "success" && typeof assetsEntry.result === "bigint"
    ? assetsEntry.result
    : null;
  return {
    visible: true,
    status: pending ? "loading" : "ready",
    pricePerShare: labelAmount(priceEntry, { pending, failed }),
    converted: labelAmount(convertedEntry, { pending, failed }),
    totalAssets,
    totalAssetsText: labelAmount(assetsEntry, { pending, failed }),
  };
}
