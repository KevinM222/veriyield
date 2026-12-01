import testnetVaultAbi from "../../../contracts/abi/TestnetVault.json";
import {
  BASE_SEPOLIA_CHAIN_ID,
  TESTNET_VAULT_NOT_DEPLOYED,
  readTestnetVaultDeployment,
} from "./vaultDeployments";

export { BASE_SEPOLIA_CHAIN_ID, TESTNET_VAULT_NOT_DEPLOYED, readTestnetVaultDeployment };

export const USDC_DECIMALS = 6;
export const WITHDRAW_DEFAULT_MAX_LOSS_BPS = 0n;
export const REDEEM_DEFAULT_MAX_LOSS_BPS = 10n;
export const MAX_LOSS_BPS_LIMIT = 100n;
export const FORBIDDEN_MAX_LOSS_BPS = 10_000n;

const KEEP = new Map([
  ["asset", 0],
  ["balanceOf", 1],
  ["convertToAssets", 1],
  ["decimals", 0],
  ["deposit", 2],
  ["maxDeposit", 1],
  ["maxRedeem", 1],
  ["maxWithdraw", 1],
  ["redeem", 4],
  ["withdraw", 4],
]);

// The full ABI also has 3-arg withdraw/redeem. Those overloads default
// redeem's maxLoss to 10000. The UI calls this filtered ABI only.
export const vaultUserAbi = testnetVaultAbi.filter((item) => (
  item.type === "function" && KEEP.get(item.name) === item.inputs.length
));

export const erc20Abi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
];

export function testnetVaultGate(manifest) {
  return readTestnetVaultDeployment(manifest);
}

export function parseTokenAmount(input, decimals = USDC_DECIMALS) {
  const text = String(input ?? "").trim();
  if (!text) return { ok: false, error: "Enter an amount." };
  if (!/^\d+(\.\d+)?$/.test(text)) return { ok: false, error: "Enter a positive amount." };
  const [whole, fraction = ""] = text.split(".");
  if (fraction.length > decimals) {
    return { ok: false, error: `Use at most ${decimals} decimal places.` };
  }
  const scale = 10n ** BigInt(decimals);
  const padded = (fraction + "0".repeat(decimals)).slice(0, decimals);
  const amount = BigInt(whole) * scale + BigInt(padded || "0");
  if (amount <= 0n) return { ok: false, error: "Enter an amount greater than zero." };
  return { ok: true, amount };
}

export function formatTokenAmount(value, decimals = USDC_DECIMALS) {
  if (typeof value !== "bigint" || value < 0n) return "—";
  const scale = 10n ** BigInt(decimals);
  const whole = value / scale;
  const fraction = (value % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole.toString()}.${fraction}` : whole.toString();
}

export function selectMaxLoss(kind, requested) {
  if (kind !== "withdraw" && kind !== "redeem") {
    return { ok: false, error: "Unknown action." };
  }
  const fallback = kind === "withdraw" ? WITHDRAW_DEFAULT_MAX_LOSS_BPS : REDEEM_DEFAULT_MAX_LOSS_BPS;
  if (requested == null || requested === "") return { ok: true, maxLoss: fallback };

  let text = requested;
  if (typeof text === "bigint") text = text.toString();
  if (typeof text === "number") {
    if (!Number.isInteger(text) || text < 0) {
      return { ok: false, error: "Max loss must be a whole number of basis points." };
    }
    text = String(text);
  }
  text = String(text).trim();
  if (!/^\d+$/.test(text)) {
    return { ok: false, error: "Max loss must be a whole number of basis points." };
  }
  const maxLoss = BigInt(text);
  if (maxLoss === FORBIDDEN_MAX_LOSS_BPS || maxLoss > MAX_LOSS_BPS_LIMIT) {
    return { ok: false, error: "Max loss must be 100 bps or less. 10000 bps is not allowed." };
  }
  return { ok: true, maxLoss };
}

export function canSubmitAmount(amount, limit) {
  if (typeof limit !== "bigint") return { ok: false, error: "Vault limit is still loading." };
  if (limit === 0n) return { ok: false, error: "Unavailable" };
  if (typeof amount !== "bigint" || amount <= 0n) {
    return { ok: false, error: "Enter an amount greater than zero." };
  }
  if (amount > limit) return { ok: false, error: "Amount is above the vault limit." };
  return { ok: true };
}

export function needsApproval(allowance, amount) {
  if (typeof allowance !== "bigint" || typeof amount !== "bigint") return true;
  return allowance < amount;
}

export function vaultWrite(kind, { assets, shares, receiver, owner, maxLoss }) {
  if (kind === "deposit") {
    if (typeof assets !== "bigint" || assets <= 0n) {
      return { ok: false, error: "Enter an amount greater than zero." };
    }
    return { ok: true, functionName: "deposit", args: [assets, receiver] };
  }
  if (kind !== "withdraw" && kind !== "redeem") return { ok: false, error: "Unknown action." };
  const selected = selectMaxLoss(kind, maxLoss);
  if (!selected.ok) return selected;
  const amount = kind === "withdraw" ? assets : shares;
  if (typeof amount !== "bigint" || amount <= 0n) {
    return { ok: false, error: "Enter an amount greater than zero." };
  }
  return {
    ok: true,
    functionName: kind,
    args: [amount, receiver, owner, selected.maxLoss],
  };
}

export function realActivityCopy(kind, amountLabel, hash) {
  const events = {
    approve: "USDC approval",
    deposit: "Deposit",
    withdraw: "Withdrawal",
    redeem: "Redeem",
  };
  const event = events[kind];
  if (!event) return null;
  if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) return null;
  const detail = `${event} of ${amountLabel}. Transaction ${hash}.`;
  if (/simulated/i.test(event) || /simulated/i.test(detail)) return null;
  return { event, detail };
}

export function txFailureMessage(error) {
  const parts = [];
  let current = error;
  for (let depth = 0; current && depth < 4; depth += 1) {
    parts.push(current.name, current.shortMessage, current.message, current.code);
    current = current.cause;
  }
  const blob = parts.filter((part) => part != null && part !== "").join(" ");
  if (/UserRejected|user rejected|user denied|denied transaction|ACTION_REJECTED|\b4001\b/i.test(blob)) {
    return "Transaction rejected.";
  }
  return "Transaction failed.";
}
