import testnetVaultAbi from "../../../contracts/abi/TestnetVault.json";
import {
  WALLET_BAD_AMOUNT,
  WALLET_CHAIN_MISMATCH,
  WALLET_FUNDS,
  WALLET_CHAIN_NOT_ADDED,
  WALLET_PAUSED,
  WALLET_REJECTED,
  WALLET_TOO_MUCH_LOSS,
  WALLET_RPC,
  WALLET_SWITCH_NOT_APPROVED,
  humanizeWalletError,
} from "./statusCopy";
import { NO_WALLET_RESPONSE, isNoWalletResponse } from "./walletWait";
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
export const NETWORK_CHANGED_MESSAGE = "Network changed. Choose Base Sepolia in the network menu and try again.";
export const CHAIN_ACCOUNT_MISMATCH_MESSAGE = WALLET_CHAIN_MISMATCH;
export const REPLACED_TX_MESSAGE = "Transaction was replaced and was not confirmed.";

const WITHDRAW_FINAL_MESSAGE = new Set([
  WALLET_REJECTED,
  WALLET_CHAIN_MISMATCH,
  WALLET_CHAIN_NOT_ADDED,
  WALLET_SWITCH_NOT_APPROVED,
  NETWORK_CHANGED_MESSAGE,
  WALLET_FUNDS,
  WALLET_RPC,
  WALLET_BAD_AMOUNT,
  WALLET_TOO_MUCH_LOSS,
  WALLET_PAUSED,
  NO_WALLET_RESPONSE,
]);
export const WITHDRAW_REVERT_HINT = "If it reverts, raise max loss slightly (max 100 bps).";
export const WITHDRAW_ROUNDING_HINT = "May return slightly less.";
export const REDEEM_ALL_HINT = "Redeem all uses every share.";
export const BASE_SEPOLIA_PANEL_NOTICE = "Use the Testnet vault above.";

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
  item.type === "error"
  || (item.type === "function" && KEEP.get(item.name) === item.inputs.length)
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

const LIFECYCLE_NAMES = {
  approve: "USDC approval",
  deposit: "Deposit",
  withdraw: "Withdrawal",
  redeem: "Redeem",
};

export function vaultLifecycleEntry({ kind, phase, error, hash, chainId = BASE_SEPOLIA_CHAIN_ID } = {}) {
  const phaseKind = typeof phase === "string" ? phase.replace(/-pending$/, "") : kind;
  const name = LIFECYCLE_NAMES[phaseKind] || LIFECYCLE_NAMES[kind];
  if (!name) return null;
  const tx = typeof hash === "string" && /^0x[0-9a-fA-F]{64}$/.test(hash) ? ` Transaction ${hash}.` : "";
  if (typeof phase === "string" && phase.endsWith("-pending")) {
    return { event: `${name} pending`, detail: `Waiting for confirmation.${tx}`, chainId };
  }
  if (phase) return null;
  const message = String(error || "");
  if (!message || message === REPLACED_TX_MESSAGE) return null;
  const rejected = /cancelled in your wallet/i.test(message);
  return {
    event: `${name} ${rejected ? "rejected" : "failed"}`,
    detail: rejected ? "Rejected in the wallet before it was sent." : `Not confirmed.${tx}`,
    chainId,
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

export function txFailureMessage(error, kind) {
  if (isNoWalletResponse(error)) return NO_WALLET_RESPONSE;
  const message = humanizeWalletError(error, kind);
  // Unnamed reverts keep the flow string the vault tests lock.
  // Named cases (rejection, gas, chain, timeout, BadAmount, pause) stay on the helper.
  if (message === "The transaction could not be completed.") return "Transaction failed.";
  return message;
}

export function withdrawFailureMessage(error) {
  const base = txFailureMessage(error, "withdraw");
  if (WITHDRAW_FINAL_MESSAGE.has(base)) return base;
  return `${base} ${WITHDRAW_REVERT_HINT}`;
}

export function unsupportedNetworkCopy(chainId, generic) {
  if (Number(chainId) === BASE_SEPOLIA_CHAIN_ID) return BASE_SEPOLIA_PANEL_NOTICE;
  return generic;
}

export function clampWithdrawAssets(amount, maxWithdraw) {
  if (typeof maxWithdraw !== "bigint") return { ok: false, error: "Vault limit is still loading." };
  if (maxWithdraw === 0n) return { ok: false, error: "Unavailable" };
  if (typeof amount !== "bigint" || amount <= 0n) {
    return { ok: false, error: "Enter an amount greater than zero." };
  }
  if (amount <= maxWithdraw) return { ok: true, assets: amount, clamped: false };
  return { ok: true, assets: maxWithdraw, clamped: true };
}

export function withdrawSubmitLabel(amount, maxWithdraw) {
  const clamped = clampWithdrawAssets(amount, maxWithdraw);
  if (!clamped.ok || !clamped.clamped) return "Withdraw";
  return `Withdraw ${formatTokenAmount(clamped.assets)} USDC`;
}

export function redeemMaxShares({ shares, maxRedeem, receiver, owner, maxLoss } = {}) {
  if (typeof maxRedeem !== "bigint") return { ok: false, error: "Vault limit is still loading." };
  if (maxRedeem === 0n) return { ok: false, error: "Unavailable" };
  if (typeof shares !== "bigint") return { ok: false, error: "Balances are still loading." };
  if (shares <= 0n) return { ok: false, error: "Unavailable" };
  const amount = shares < maxRedeem ? shares : maxRedeem;
  const write = vaultWrite("redeem", {
    shares: amount,
    receiver,
    owner,
    maxLoss: maxLoss ?? "",
  });
  if (!write.ok) return write;
  return { ...write, shares: amount };
}

function activeChainId(chainId) {
  const value = typeof chainId === "function" ? chainId() : chainId;
  return typeof value === "bigint" ? Number(value) : value;
}

export function buildChainWrite({ kind, chainId, account, vault, usdc, functionName, args }) {
  if (activeChainId(chainId) !== BASE_SEPOLIA_CHAIN_ID) {
    return { ok: false, submit: false, error: NETWORK_CHANGED_MESSAGE, request: null };
  }
  if (typeof account !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(account)) {
    return { ok: false, submit: false, error: CHAIN_ACCOUNT_MISMATCH_MESSAGE, request: null };
  }
  const address = kind === "approve" ? usdc : vault;
  if (typeof address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(address) || !functionName || !Array.isArray(args)) {
    return { ok: false, submit: false, error: "Transaction failed.", request: null };
  }
  return {
    ok: true,
    submit: true,
    error: "",
    request: {
      address,
      functionName,
      args,
      chainId: BASE_SEPOLIA_CHAIN_ID,
      account,
    },
  };
}

// Refetch after the approve receipt, on success, and from catch/finally.
// A chain change returns before the next write, so that write is never sent.
export async function runVaultFlow(input) {
  const refreshEvents = [];
  const refresh = async (event) => {
    refreshEvents.push(event);
    if (typeof input.refreshReads !== "function") return;
    try {
      await input.refreshReads(event);
    } catch {
      // A failed allowance read must not hide the transaction result.
    }
  };
  const switched = () => (
    (typeof input.isAborted === "function" && input.isAborted())
    || activeChainId(input.chainId) !== BASE_SEPOLIA_CHAIN_ID
  );

  let outcome = { ok: false, error: "Transaction failed.", refreshEvents };

  async function readReceipt(hash) {
    try {
      const receipt = await input.waitForReceipt(hash, input.receiptStep);
      return { receipt: receipt ?? null, error: null };
    } catch (error) {
      return { receipt: null, error };
    }
  }

  // A receipt is the result of a write that already left the wallet.
  // Chain changes after that point do not rewrite a success into a failure.
  function applyReceipt(kind, hash, label, receipt) {
    if (!receipt || typeof receipt.status !== "string") return null;
    const receiptHash = typeof receipt.transactionHash === "string" ? receipt.transactionHash : "";
    if (receiptHash && receiptHash.toLowerCase() !== String(hash).toLowerCase()) {
      input.onActivity?.(
        "Transaction replaced",
        `Replaced before confirmation. Original transaction ${hash} was not confirmed.`,
        BASE_SEPOLIA_CHAIN_ID,
      );
      return { ok: false, error: REPLACED_TX_MESSAGE };
    }
    if (receipt.status !== "success") {
      return {
        ok: false,
        error: kind === "withdraw"
          ? `Transaction failed. ${WITHDRAW_REVERT_HINT}`
          : "Transaction failed.",
      };
    }
    const copy = realActivityCopy(kind, label, hash);
    if (copy) input.onActivity?.(copy.event, copy.detail, BASE_SEPOLIA_CHAIN_ID);
    return {
      ok: true,
      error: "",
      message: copy ? `${copy.event} confirmed.` : "Transaction confirmed.",
    };
  }

  function missingReceipt(waited) {
    if (switched()) return { ok: false, error: NETWORK_CHANGED_MESSAGE, refreshEvents };
    if (waited.error) throw waited.error;
    return { ok: false, error: "Transaction failed.", refreshEvents };
  }

  async function attempt() {
    if (switched()) return { ok: false, error: NETWORK_CHANGED_MESSAGE, refreshEvents };

    if (input.needsApprove) {
      const approve = buildChainWrite({
        kind: "approve",
        chainId: input.chainId,
        account: input.account,
        vault: input.vault,
        usdc: input.usdc,
        functionName: "approve",
        args: [input.vault, input.approveAmount],
      });
      if (!approve.submit) return { ok: false, error: approve.error, refreshEvents };
      input.onPhase?.("approve");
      const approveHash = await input.writeContract(approve.request);
      if (!switched()) input.onPhase?.("approve-pending");
      input.receiptStep = "approve";
      const waited = await readReceipt(approveHash);
      await refresh("approve-receipt");
      const approved = applyReceipt(
        "approve",
        approveHash,
        input.approveLabel || input.amountLabel,
        waited.receipt,
      );
      if (approved && !approved.ok) return { ...approved, refreshEvents };
      if (!approved) return missingReceipt(waited);
      if (switched()) return { ok: false, error: NETWORK_CHANGED_MESSAGE, refreshEvents };
    }

    if (switched()) return { ok: false, error: NETWORK_CHANGED_MESSAGE, refreshEvents };

    const main = buildChainWrite({
      kind: input.kind,
      chainId: input.chainId,
      account: input.account,
      vault: input.vault,
      usdc: input.usdc,
      functionName: input.functionName,
      args: input.args,
    });
    if (!main.submit) return { ok: false, error: main.error, refreshEvents };
    input.onPhase?.(input.kind);
    const hash = await input.writeContract(main.request);
    if (!switched()) input.onPhase?.(`${input.kind}-pending`);
    input.receiptStep = input.kind;
    const waited = await readReceipt(hash);
    const settled = applyReceipt(input.kind, hash, input.amountLabel, waited.receipt);
    if (settled?.ok) {
      await refresh("success");
      return { ...settled, refreshEvents };
    }
    if (settled) return { ...settled, refreshEvents };
    return missingReceipt(waited);
  }

  try {
    outcome = await attempt();
  } catch (error) {
    await refresh("catch");
    const mapped = txFailureMessage(error, input.kind);
    const wrongChain = error?.code === "CHAIN_CHANGED" || switched();
    if (wrongChain && mapped !== CHAIN_ACCOUNT_MISMATCH_MESSAGE) {
      outcome = { ok: false, error: NETWORK_CHANGED_MESSAGE, refreshEvents };
    } else {
      outcome = {
        ok: false,
        error: input.kind === "withdraw" ? withdrawFailureMessage(error) : mapped,
        refreshEvents,
      };
    }
  } finally {
    const stillOwned = typeof input.ownsFlow !== "function" || input.ownsFlow();
    if (stillOwned) input.onPhase?.("");
    await refresh("finally");
  }

  return outcome;
}
