import { describe, expect, it } from "vitest";
import { dryRunVaultManifest, injectedVaultManifest } from "../../../tests/fixtures/baseSepoliaManifests";
import { readTestnetVaultDeployment } from "./vaultDeployments";
import { NETWORK_CHANGED_MESSAGE, testnetVaultGate } from "./vaultActions";
import { PHASE_LABEL, VAULT_COPY, deriveVaultPanelState, reduceVaultNotice, sepoliaTxUrl, vaultNoticeKey, vaultNoticeVisible } from "./vaultPanelState";

const ADDRESS = "0x1111111111111111111111111111111111111111";
const HASH = `0x${"ab".repeat(32)}`;

function panel(overrides = {}) {
  return deriveVaultPanelState({
    gateEnabled: true,
    gateLabel: "Base Sepolia testnet vault",
    connected: true,
    address: ADDRESS,
    chainId: 84532,
    readStatus: "ready",
    usdcBalance: 5_000_000n,
    allowance: 0n,
    shares: 2_000_000n,
    maxDeposit: 5_000_000n,
    maxWithdraw: 1_500_000n,
    maxRedeem: 2_000_000n,
    phase: "",
    outcome: null,
    depositText: "",
    withdrawText: "",
    redeemText: "",
    withdrawLoss: "0",
    redeemLoss: "10",
    ...overrides,
  });
}

function enabled(state) {
  return {
    deposit: state.buttons.deposit.enabled,
    withdraw: state.buttons.withdraw.enabled,
    redeem: state.buttons.redeem.enabled,
    redeemAll: state.buttons.redeemAll.enabled,
    retry: state.retry.enabled,
  };
}

describe("deriveVaultPanelState", () => {
  it("keeps a dry-run manifest inactive and a broadcast manifest able to open", () => {
    const dry = testnetVaultGate(dryRunVaultManifest());
    const inactive = panel({
      gateEnabled: dry.enabled,
      gateLabel: dry.label,
      connected: false,
      address: "",
      chainId: 1,
      readStatus: "off",
    });
    expect(dry.enabled).toBe(false);
    expect(inactive.id).toBe("inactive");
    expect(inactive.copy).toBe(dry.label);
    expect(inactive.detail).toBe(VAULT_COPY.inactiveDetail);
    expect(enabled(inactive)).toEqual({
      deposit: false, withdraw: false, redeem: false, redeemAll: false, retry: false,
    });
    expect(inactive.switchChain).toBeUndefined();

    const live = testnetVaultGate(injectedVaultManifest());
    expect(live.enabled).toBe(true);
    const open = panel({ gateEnabled: live.enabled, gateLabel: live.label, depositText: "1" });
    expect(open.id).toBe("ready");
    expect(open.buttons.deposit.enabled).toBe(true);
    expect(open.buttons.deposit.label).toBe("Approve, then deposit");
  });

  it("says a deposit follows the USDC approval and leaves the button enabled", () => {
    const needsApproval = panel({ allowance: 0n, depositText: "1" });
    expect(needsApproval.buttons.deposit.enabled).toBe(true);
    expect(needsApproval.buttons.deposit.label).toBe("Approve, then deposit");
    const funded = panel({ allowance: 5_000_000n, depositText: "1" });
    expect(funded.buttons.deposit.enabled).toBe(true);
    expect(funded.buttons.deposit.label).toBe("Deposit");
  });

  it("describes a disconnected wallet", () => {
    const state = panel({ connected: false, address: "", chainId: 84532, readStatus: "off" });
    expect(state.id).toBe("disconnected");
    expect(state.copy).toBe(VAULT_COPY.disconnected);
    expect(state.showStats).toBe(false);
    expect(enabled(state).deposit).toBe(false);
    expect(state.switchChain).toBeUndefined();
  });

  it("asks for Base Sepolia in the network dropdown and keeps actions off", () => {
    const wrong = panel({ chainId: 1, readStatus: "off" });
    expect(wrong.id).toBe("wrong-network");
    expect(wrong.copy).toBe(VAULT_COPY.wrongNetwork);
    expect(wrong.copy).toMatch(/network dropdown at the top of the page/);
    expect(wrong.switchChain).toBeUndefined();
    expect(enabled(wrong).deposit).toBe(false);
    expect(enabled(wrong).withdraw).toBe(false);
    expect(enabled(wrong).redeem).toBe(false);

    const mid = panel({ chainId: 8453, phase: "deposit-pending", readStatus: "ready" });
    expect(mid.id).toBe("switch-chain-mid-flow");
    expect(mid.copy).toBe(NETWORK_CHANGED_MESSAGE);
    expect(mid.copy).toMatch(/network dropdown/);
    expect(mid.switchChain).toBeUndefined();
    expect(enabled(mid)).toMatchObject({ deposit: false, withdraw: false, redeem: false, redeemAll: false });
  });

  it("shows a loading read and a failed read with retry, never a false zero", () => {
    const loading = panel({ readStatus: "loading", usdcBalance: null, shares: null, maxDeposit: null });
    expect(loading.id).toBe("loading");
    expect(loading.copy).toBe(VAULT_COPY.loading);
    expect(loading.copy).not.toMatch(/\b0\b/);
    expect(enabled(loading).deposit).toBe(false);
    expect(loading.retry.visible).toBe(false);

    const failed = panel({
      readStatus: "error",
      usdcBalance: null,
      shares: null,
      maxDeposit: null,
      maxWithdraw: null,
      maxRedeem: null,
    });
    expect(failed.id).toBe("read-error");
    expect(failed.copy).toBe(VAULT_COPY.readError);
    expect(failed.retry.visible).toBe(true);
    expect(failed.retry.enabled).toBe(true);
    expect(enabled(failed).deposit).toBe(false);
  });

  it("explains zero USDC, zero shares, and a zero deposit limit", () => {
    const zeroUsdc = panel({
      usdcBalance: 0n,
      shares: 0n,
      maxDeposit: 5_000_000n,
      maxWithdraw: 0n,
      maxRedeem: 0n,
      depositText: "1",
    });
    expect(zeroUsdc.id).toBe("zero-usdc");
    expect(zeroUsdc.copy).toBe(VAULT_COPY.zeroUsdc);
    expect(zeroUsdc.copy).toMatch(/Test Mode/);
    expect(zeroUsdc.copy).toMatch(/faucet\.circle\.com/);
    expect(zeroUsdc.copy).toContain(readTestnetVaultDeployment().usdc);
    expect(zeroUsdc.faucetUrl).toBe("https://app.aave.com/faucet/?marketName=proto_base_sepolia_v3");
    expect(zeroUsdc.faucetLabel).toBe("Aave Base Sepolia faucet");
    expect(zeroUsdc.notices.map((notice) => notice.id)).toEqual(["no-shares"]);
    expect(zeroUsdc.buttons.deposit.enabled).toBe(false);
    expect(zeroUsdc.buttons.redeem.enabled).toBe(false);
    expect(zeroUsdc.buttons.redeemAll.enabled).toBe(false);

    const noShares = panel({
      usdcBalance: 5_000_000n,
      shares: 0n,
      maxWithdraw: 0n,
      maxRedeem: 0n,
      depositText: "1",
      redeemText: "1",
    });
    expect(noShares.id).toBe("no-shares");
    expect(noShares.copy).toBe(VAULT_COPY.noShares);
    expect(noShares.buttons.deposit.enabled).toBe(true);
    expect(noShares.buttons.redeem.enabled).toBe(false);
    expect(noShares.buttons.redeemAll.enabled).toBe(false);

    const paused = panel({
      maxDeposit: 0n,
      depositText: "1",
      withdrawText: "1",
      redeemText: "1",
    });
    expect(paused.id).toBe("paused");
    expect(paused.copy).toBe(VAULT_COPY.paused);

    const now = 1_700_000_000n;
    const pausedWindow = panel({
      maxDeposit: 0n,
      depositLimitFacts: { pausedUntil: now + 60n, nowSeconds: now, feedUpdatedAt: now - 10n, cap: 100n, totalAssets: 1n },
    });
    expect(pausedWindow.copy).toMatch(/pause window/i);
    expect(pausedWindow.copy).not.toMatch(/price feed is stale/i);

    const staleFeed = panel({
      maxDeposit: 0n,
      depositLimitFacts: { pausedUntil: 0n, nowSeconds: now, feedUpdatedAt: now - 90_001n, cap: 100n, totalAssets: 1n },
    });
    expect(staleFeed.id).toBe("feed-stale");
    expect(staleFeed.copy).toMatch(/25 hours/);

    const exactMargin = panel({
      maxDeposit: 0n,
      depositLimitFacts: { pausedUntil: 0n, nowSeconds: now, feedUpdatedAt: now - 90_000n, cap: 100n, totalAssets: 1n },
    });
    expect(exactMargin.copy).not.toMatch(/25 hours/);

    const capFull = panel({
      maxDeposit: 0n,
      withdrawText: "1",
      depositLimitFacts: { pausedUntil: 0n, nowSeconds: now, feedUpdatedAt: now - 10n, cap: 100n, totalAssets: 100n },
    });
    expect(capFull.id).toBe("cap-full");
    expect(capFull.copy).toMatch(/deposit cap/);
    expect(capFull.buttons.deposit.enabled).toBe(false);
    expect(capFull.buttons.withdraw.enabled).toBe(true);
    expect(paused.buttons.deposit.enabled).toBe(false);
    expect(paused.buttons.deposit.hint).toBe(VAULT_COPY.paused);
    expect(paused.buttons.deposit.hint).not.toBe("Unavailable");
    expect(paused.buttons.withdraw.enabled).toBe(true);
    expect(paused.buttons.withdraw.label).toBe("Withdraw");
    expect(paused.buttons.redeem.enabled).toBe(true);
    expect(paused.buttons.redeemAll.enabled).toBe(true);
  });

  it("labels pending approve and pending deposit and disables the actions", () => {
    const approve = panel({ phase: "approve", depositText: "1" });
    expect(approve.id).toBe("pending-approve");
    expect(approve.copy).toBe(PHASE_LABEL.approve);
    expect(approve.buttons.deposit.shownLabel).toBe(PHASE_LABEL.approve);
    expect(enabled(approve).deposit).toBe(false);
    expect(approve.ariaLive).toBe("polite");

    const pending = panel({ phase: "deposit-pending", depositText: "1" });
    expect(pending.id).toBe("pending-deposit");
    expect(pending.copy).toBe(PHASE_LABEL["deposit-pending"]);
    expect(pending.buttons.deposit.enabled).toBe(false);
    expect(pending.buttons.withdraw.enabled).toBe(false);
  });

  it("links a confirmed transaction on BaseScan and shows a readable failure", () => {
    const confirmed = panel({
      outcome: { ok: true, message: "Deposit confirmed.", hash: HASH },
      depositText: "1",
    });
    expect(confirmed.id).toBe("confirmed");
    expect(confirmed.copy).toBe("Deposit confirmed.");
    expect(confirmed.explorerUrl).toBe(sepoliaTxUrl(HASH));
    expect(confirmed.explorerUrl).toBe(`https://sepolia.basescan.org/tx/${HASH}`);
    expect(confirmed.txHash).toBe(HASH);
    expect(confirmed.buttons.deposit.enabled).toBe(true);
    const otherAccount = panel({
      connected: false,
      outcome: { ok: true, message: "Deposit confirmed.", hash: HASH },
    });
    expect(otherAccount.explorerUrl).toBeNull();
    expect(otherAccount.txHash).toBe("");
    expect(otherAccount.id).toBe("disconnected");
    const account = { address: ADDRESS, chainId: 84532, connected: true };
    const key = vaultNoticeKey(account);
    expect(vaultNoticeVisible(key, account)).toBe(true);
    expect(vaultNoticeVisible(key, { ...account, address: "0x2222222222222222222222222222222222222222" })).toBe(false);
    expect(vaultNoticeVisible(key, { ...account, chainId: 1 })).toBe(false);
    expect(vaultNoticeVisible(key, { ...account, connected: false })).toBe(false);

    const failed = panel({
      outcome: { ok: false, message: "The vault rejected this amount because of rounding (BadAmount). Withdraw a little less, raise max loss up to 100 bps, or redeem all shares. 10000 bps is not allowed.", hash: "0x123" },
    });
    expect(failed.id).toBe("failed");
    expect(failed.copy).toMatch(/rounding/);
    expect(failed.explorerUrl).toBeNull();
    expect(failed.ariaLive).toBe("assertive");
    expect(sepoliaTxUrl("0x123")).toBeNull();
    expect(sepoliaTxUrl(HASH)).toMatch(/^https:\/\/sepolia\.basescan\.org\/tx\/0x/);
  });

  it("clamps the withdraw label and rejects a 10000 bps max loss", () => {
    const clamped = panel({ withdrawText: "2", maxWithdraw: 1_500_000n });
    expect(clamped.buttons.withdraw.enabled).toBe(true);
    expect(clamped.buttons.withdraw.label).toBe("Withdraw 1.5 USDC");
    expect(clamped.buttons.withdraw.hint).toBe("Limited to 1.5 USDC.");

    const forbidden = panel({ withdrawText: "1", withdrawLoss: "10000" });
    expect(forbidden.buttons.withdraw.enabled).toBe(false);
    expect(forbidden.buttons.withdraw.hint).toMatch(/10000 bps is not allowed/);
    expect(forbidden.buttons.redeemAll.enabled).toBe(true);
  });

  it("names why deposit, withdraw, and redeem are off", () => {
    const disconnected = panel({
      connected: false,
      address: "",
      chainId: 84532,
      readStatus: "off",
      depositText: "1",
      withdrawText: "1",
      redeemText: "1",
    });
    expect(disconnected.buttons.deposit.enabled).toBe(false);
    expect(disconnected.buttons.withdraw.enabled).toBe(false);
    expect(disconnected.buttons.redeem.enabled).toBe(false);
    expect(disconnected.buttons.deposit.hint).toBe(VAULT_COPY.disconnected);
    expect(disconnected.buttons.withdraw.hint).toBe(VAULT_COPY.disconnected);
    expect(disconnected.buttons.deposit.hint).not.toMatch(/still loading/i);
    expect(disconnected.buttons.deposit.label).toBe("Deposit");

    const wrong = panel({
      chainId: 137,
      readStatus: "off",
      depositText: "1",
      withdrawText: "1",
      redeemText: "1",
    });
    expect(wrong.buttons.deposit.enabled).toBe(false);
    expect(wrong.buttons.withdraw.enabled).toBe(false);
    expect(wrong.buttons.redeem.enabled).toBe(false);
    expect(wrong.buttons.redeemAll.enabled).toBe(false);
    expect(wrong.buttons.deposit.hint).toBe(VAULT_COPY.wrongNetwork);
    expect(wrong.buttons.redeem.hint).toBe(VAULT_COPY.wrongNetwork);
    expect(wrong.buttons.deposit.hint).not.toMatch(/still loading/i);

    const zeroBalance = panel({
      usdcBalance: 0n,
      allowance: 0n,
      shares: 2_000_000n,
      maxDeposit: 5_000_000n,
      depositText: "1",
    });
    expect(zeroBalance.buttons.deposit.enabled).toBe(false);
    expect(zeroBalance.buttons.deposit.label).toBe("Deposit");
    expect(zeroBalance.buttons.deposit.hint).toBe("Amount is above your balance.");

    const noShares = panel({
      usdcBalance: 5_000_000n,
      shares: 0n,
      maxWithdraw: 0n,
      maxRedeem: 0n,
      withdrawText: "1",
      redeemText: "1",
    });
    expect(noShares.buttons.withdraw.enabled).toBe(false);
    expect(noShares.buttons.redeem.enabled).toBe(false);
    expect(noShares.buttons.redeemAll.enabled).toBe(false);
    expect(noShares.buttons.withdraw.hint).toBe(VAULT_COPY.noShares);
    expect(noShares.buttons.redeem.hint).toBe(VAULT_COPY.noShares);

    const now = 1_700_000_000n;
    const pausedWindow = panel({
      maxDeposit: 0n,
      depositText: "1",
      withdrawText: "1",
      redeemText: "1",
      depositLimitFacts: {
        pausedUntil: now + 60n,
        nowSeconds: now,
        feedUpdatedAt: now - 10n,
        cap: 100n,
        totalAssets: 1n,
      },
    });
    expect(pausedWindow.buttons.deposit.enabled).toBe(false);
    expect(pausedWindow.buttons.deposit.hint).toMatch(/pause window/i);
    expect(pausedWindow.buttons.withdraw.enabled).toBe(true);
    expect(pausedWindow.buttons.redeem.enabled).toBe(true);

    const capFull = panel({
      maxDeposit: 0n,
      depositText: "1",
      withdrawText: "1",
      depositLimitFacts: {
        pausedUntil: 0n,
        nowSeconds: now,
        feedUpdatedAt: now - 10n,
        cap: 100n,
        totalAssets: 100n,
      },
    });
    expect(capFull.buttons.deposit.enabled).toBe(false);
    expect(capFull.buttons.deposit.hint).toMatch(/deposit cap/);
    expect(capFull.buttons.withdraw.enabled).toBe(true);

    const shortAllowance = panel({ allowance: 0n, depositText: "1" });
    expect(shortAllowance.buttons.deposit.enabled).toBe(true);
    expect(shortAllowance.buttons.deposit.label).toBe("Approve, then deposit");
    expect(shortAllowance.buttons.deposit.hint).toMatch(/allowance/i);

    const partial = panel({
      readStatus: "error",
      usdcBalance: null,
      allowance: null,
      shares: 2_000_000n,
      maxDeposit: 5_000_000n,
      maxWithdraw: 1_500_000n,
      maxRedeem: 2_000_000n,
      depositText: "1",
      withdrawText: "1",
      redeemText: "1",
    });
    expect(partial.id).toBe("read-error");
    expect(partial.buttons.deposit.enabled).toBe(false);
    expect(partial.buttons.withdraw.enabled).toBe(false);
    expect(partial.buttons.redeem.enabled).toBe(false);
    expect(partial.buttons.redeemAll.enabled).toBe(false);
    expect(partial.buttons.withdraw.hint).toBe(VAULT_COPY.readError);
    expect(partial.buttons.deposit.label).toBe("Deposit");
  });

  it("shows a wallet rejection once and clears it when the next action starts", () => {
    const rejected = "Cancelled in your wallet. Nothing was sent.";
    const shown = reduceVaultNotice(null, { type: "flow-error", message: rejected, hash: "" });
    expect(shown.message).toBe(rejected);
    expect(shown.outcome.message).toBe(rejected);
    const panelState = panel({ outcome: shown.outcome });
    expect(panelState.copy).toBe(rejected);
    expect(panelState.copy).not.toBe("Transaction failed.");

    const started = reduceVaultNotice(shown, { type: "start" });
    expect(started.message).toBe("");
    expect(started.outcome).toBeNull();
    const reverted = reduceVaultNotice(null, { type: "flow-error", message: "Transaction failed." });
    expect(reverted.message).toBe("Transaction failed.");
    expect(reverted.message).not.toBe(rejected);
  });
});
