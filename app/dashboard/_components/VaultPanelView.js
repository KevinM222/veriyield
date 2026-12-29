"use client";

import { useState } from "react";
import {
  REDEEM_ALL_HINT,
  REDEEM_DEFAULT_MAX_LOSS_BPS,
  WITHDRAW_ROUNDING_HINT,
} from "../_lib/vaultActions";
import { DetailsSection, InfoTip, bpsToPercent } from "./PlainHelp";
import { VaultFeeLine } from "./VaultFeeLine";

const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950";
const fieldClass = `mt-1 w-full min-h-11 p-2 text-base bg-gray-800 rounded-lg text-white border border-gray-600 disabled:opacity-60 ${focusRing}`;

// Every balance carries its unit. Shares are vyUSDC-test, not USDC.
function sharesWithUnit(shares, shareValue) {
  const text = String(shares ?? "");
  if (!/^\d/.test(text)) return text;
  const value = String(shareValue ?? "");
  const approx = /^\d/.test(value) ? `(≈ ${value})` : "";
  return `${text} vyUSDC-test ${approx}`;
}

function walletUsdcText(usdc) {
  const text = String(usdc ?? "");
  return /^\d/.test(text) && !/USDC$/.test(text) ? `${text} USDC` : text;
}

function ActionField({
  title,
  text,
  onText,
  placeholder,
  hint,
  extraNote,
  lossLabel,
  lossValue,
  onLoss,
  lossNote,
  disabled,
  pending,
  label,
  onSubmit,
  onMax,
  maxLabel,
  maxDisabled,
  available,
  titleHelp,
  lossPercent,
  collapseLoss = false,
  compact = false,
  showExtraNote = false,
}) {
  const hintId = hint ? `vault-${title}-hint` : undefined;
  const lossFields = (
    <>
      {lossLabel ? (
        <label className="block mt-2 text-xs text-gray-400">
          {lossLabel}
          <input
            type="text"
            inputMode="numeric"
            value={lossValue}
            onChange={(event) => onLoss(event.target.value)}
            disabled={Boolean(pending)}
            className={fieldClass}
          />
        </label>
      ) : null}
      {lossNote ? <p className="text-xs text-gray-500 mt-1">{lossNote}{lossPercent ? " (" + lossPercent + ")" : ""}</p> : null}
    </>
  );
  return (
    <div className="min-w-0 p-3 bg-gray-900/80 rounded-xl border border-gray-700">
      <div className="mb-2 flex items-center">
        <h3 className="text-base font-semibold text-white">{title}</h3>
        {titleHelp || null}
      </div>
      <label className="block text-xs text-gray-400">
        {compact ? <span className="sr-only">{placeholder || title}</span> : (placeholder || title)}
        <input
          type="text"
          inputMode="decimal"
          aria-invalid={Boolean(hint)}
          aria-describedby={hintId}
          value={text}
          onChange={(event) => onText(event.target.value)}
          placeholder={placeholder}
          disabled={Boolean(pending)}
          className={fieldClass}
        />
      </label>
      {available ? <p className="text-xs text-gray-300 mt-1 break-words">{available}</p> : null}
      {collapseLoss && lossLabel ? (
        <details className="mt-2">
          <summary className={"min-h-11 cursor-pointer text-xs text-gray-400 " + focusRing}>
            {lossLabel}{lossPercent ? ": " + lossPercent : ""}
          </summary>
          {lossFields}
        </details>
      ) : lossFields}
      {extraNote && (!compact || showExtraNote) ? <p className="text-xs text-gray-500 mt-1">{extraNote}</p> : null}
      {hint ? <p id={hintId} role="status" aria-live="polite" className="text-xs text-gray-300 mt-2 break-words">{hint}</p> : null}
      <div className="mt-3 flex gap-2">
        {onMax ? (
          <button
            type="button"
            disabled={maxDisabled}
            onClick={onMax}
            className={`min-h-11 px-3 bg-slate-700 text-white py-2 rounded-lg font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`}
          >
            {maxLabel || "Max"}
          </button>
        ) : null}
        <button
          type="button"
          disabled={disabled}
          aria-busy={Boolean(pending)}
          onClick={onSubmit}
          className={`min-h-11 flex-1 bg-cyan text-black py-2 rounded-lg font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`}
        >
          {pending || label}
        </button>
      </div>
    </div>
  );
}

function StatusBlock({ state }) {
  if (!state.copy && state.notices.length === 0 && !state.explorerUrl) return null;
  const live = state.ariaLive === "assertive" ? "assertive" : "polite";
  return (
    <div role={live === "assertive" ? "alert" : "status"} aria-live={live} aria-atomic="true" className="mb-3 space-y-2">
      {state.copy ? <p className="text-sm text-gray-300 break-words">{state.copy}</p> : null}
      {state.detail ? <p className="text-xs text-gray-400 break-words">{state.detail}</p> : null}
      {state.notices.map((notice) => (
        <p key={notice.id} className="text-sm text-gray-300 break-words">
          {notice.text}
          {notice.href ? (
            <>
              {" "}
              <a href={notice.href} target="_blank" rel="noreferrer" className={`inline-flex min-h-11 items-center underline text-cyan break-all ${focusRing}`}>
                {notice.hrefLabel || notice.href}
              </a>
            </>
          ) : null}
        </p>
      ))}
      {state.explorerUrl ? (
        <p className="text-sm">
          <a href={state.explorerUrl} target="_blank" rel="noreferrer" className={`inline-flex min-h-11 items-center text-cyan underline break-all ${focusRing}`}>
            {state.explorerLabel}
          </a>
        </p>
      ) : null}
      {state.txHash ? <p className="text-xs text-gray-400 break-all">{state.txHash}</p> : null}
    </div>
  );
}

function PrimaryBar({ state, onRetry }) {
  if (!state.retry.visible) return null;
  return (
    <div className="sm:hidden sticky bottom-0 z-20 -mx-4 mt-4 border-t border-cyan-500/30 bg-slate-950/95 px-4 py-3">
      <button
        type="button"
        disabled={!state.retry.enabled}
        onClick={onRetry}
        className={`min-h-11 bg-cyan text-black px-4 py-2 rounded-lg font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`}
      >
        {state.retry.label}
      </button>
    </div>
  );
}

export function VaultPanelView({
  state,
  stats,
  feedback,
  depositText,
  withdrawText,
  redeemText,
  withdrawLoss,
  redeemLoss,
  withdrawLabel,
  maxLabel = "Redeem all",
  onDepositText,
  onWithdrawText,
  onRedeemText,
  onWithdrawLoss,
  onRedeemLoss,
  onDeposit,
  onWithdraw,
  onRedeem,
  onRedeemAll,
  onRetry,
  initialWithdrawMode = "usdc",
  initialActionTab,
}) {
  if (state.id === "inactive") {
    return (
      <section className="min-w-0 bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-4 rounded-2xl border border-cyan-500/20 shadow-xl mb-8">
        <h2 className="text-lg font-semibold mb-2 text-cyan-400">Testnet vault</h2>
        <VaultFeeLine />
        <StatusBlock state={state} />
        <div className="mt-4 flex flex-col sm:flex-row gap-3">
          <button type="button" disabled aria-label="Deposit unavailable until the Base Sepolia vault is deployed" className="min-h-11 bg-slate-700 text-slate-100 px-4 py-2 rounded-lg cursor-not-allowed opacity-60">Deposit</button>
          <button type="button" disabled aria-label="Withdraw unavailable until the Base Sepolia vault is deployed" className="min-h-11 bg-slate-700 text-slate-100 px-4 py-2 rounded-lg cursor-not-allowed opacity-60">Withdraw</button>
        </div>
      </section>
    );
  }

  return (
    <ActivePanel
      state={state}
      stats={stats}
      feedback={feedback}
      depositText={depositText}
      withdrawText={withdrawText}
      redeemText={redeemText}
      withdrawLoss={withdrawLoss}
      redeemLoss={redeemLoss}
      withdrawLabel={withdrawLabel}
      maxLabel={maxLabel}
      onDepositText={onDepositText}
      onWithdrawText={onWithdrawText}
      onRedeemText={onRedeemText}
      onWithdrawLoss={onWithdrawLoss}
      onRedeemLoss={onRedeemLoss}
      onDeposit={onDeposit}
      onWithdraw={onWithdraw}
      onRedeem={onRedeem}
      onRedeemAll={onRedeemAll}
      onRetry={onRetry}
      initialWithdrawMode={initialWithdrawMode}
      initialActionTab={initialActionTab}
    />
  );
}

function TabSwitch({ tab, onTab }) {
  const base = "min-h-11 flex-1 rounded-lg px-3 text-sm font-semibold";
  const on = "bg-cyan text-navy";
  const off = "border border-gray-600 bg-gray-800 text-white";
  return (
    <div className="mb-3 flex gap-2" role="group" aria-label="Vault action">
      <button type="button" aria-pressed={tab === "deposit"} onClick={() => onTab("deposit")} className={base + " " + (tab === "deposit" ? on : off) + " " + focusRing}>Deposit</button>
      <button type="button" aria-pressed={tab === "withdraw"} onClick={() => onTab("withdraw")} className={base + " " + (tab === "withdraw" ? on : off) + " " + focusRing}>Withdraw</button>
    </div>
  );
}

const WITHDRAW_USDC_HELP = "Withdraw: choose how much USDC to get back.";
const WITHDRAW_SHARES_HELP = "Shares: choose how many shares to cash in for USDC.";
const MAX_LOSS_HELP = "Max loss is the most you accept losing to rounding or fees. It is in bps: 100 bps = 1%, so 50 bps = 0.5%.";

function ModeToggle({ mode, onMode }) {
  const base = "min-h-11 flex-1 rounded-lg px-3 text-sm font-semibold";
  const on = "bg-cyan text-navy";
  const off = "border border-gray-600 bg-gray-800 text-white";
  return (
    <div className="mb-3 flex gap-2" role="group" aria-label="Amount in">
      <span className="self-center text-xs text-gray-400">Amount in:</span>
      <button type="button" aria-pressed={mode === "usdc"} onClick={() => onMode("usdc")} className={base + " " + (mode === "usdc" ? on : off) + " " + focusRing}>USDC</button>
      <button type="button" aria-pressed={mode === "shares"} onClick={() => onMode("shares")} className={base + " " + (mode === "shares" ? on : off) + " " + focusRing}>Shares</button>
    </div>
  );
}

function ActivePanel({
  state,
  stats,
  feedback,
  depositText,
  withdrawText,
  redeemText,
  withdrawLoss,
  redeemLoss,
  withdrawLabel,
  maxLabel,
  onDepositText,
  onWithdrawText,
  onRedeemText,
  onWithdrawLoss,
  onRedeemLoss,
  onDeposit,
  onWithdraw,
  onRedeem,
  onRedeemAll,
  onRetry,
  initialWithdrawMode,
  initialActionTab,
}) {
  const [mode, setMode] = useState(initialWithdrawMode === "shares" ? "shares" : "usdc");
  const [tab, setTab] = useState(
    initialActionTab === "withdraw" || initialActionTab === "deposit"
      ? initialActionTab
      : initialWithdrawMode === "shares" ? "withdraw" : "deposit",
  );
  const sharesMode = mode === "shares";
  const showFaucet = state.id === "zero-usdc";
  const feedbackText = feedback?.text && feedback.text !== state.copy ? feedback.text : "";

  return (
    <section className="min-w-0 bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-3 rounded-2xl border border-cyan-500/20 shadow-xl mb-8">
      <h2 className="text-lg font-semibold mb-2 text-cyan-400">Testnet vault</h2>
      <VaultFeeLine />
      <StatusBlock state={state} />
      {feedbackText ? (
        <p role={feedback.tone === "error" ? "alert" : "status"} aria-live={feedback.tone === "error" ? "assertive" : "polite"} className={"text-sm mb-3 break-words " + (feedback.tone === "error" ? "text-amber-200" : "text-gray-300")}>{feedbackText}</p>
      ) : null}
      {state.retry.visible ? (
        <button
          type="button"
          disabled={!state.retry.enabled}
          onClick={onRetry}
          className={"min-h-11 mb-3 bg-cyan text-black px-4 py-2 rounded-lg font-semibold disabled:cursor-not-allowed disabled:opacity-40 " + focusRing}
        >
          {state.retry.label}
        </button>
      ) : null}
      {state.showStats && stats ? (
        <div className="space-y-1 mb-4" role="status" aria-live="polite" aria-busy={stats.pending ? "true" : "false"}>
          <h3 className="sr-only">Your balance</h3>
          <p className="text-2xl font-bold text-white break-words">
            Your vault shares: {sharesWithUnit(stats.shares, stats.shareValue)}<InfoTip term="vault shares" text="Vault shares are your slice of the vault. The USDC value is shown in brackets." />
          </p>
          <p className="text-sm text-gray-300">Wallet USDC (Base Sepolia): {stats.usdc}</p>
        </div>
      ) : null}
      <TabSwitch tab={tab} onTab={setTab} />
      {tab === "deposit" ? (
        <ActionField
          compact
          title="Deposit"
          titleHelp={<InfoTip term="Deposit" text="Deposit moves USDC from your wallet into the vault and gives you vault shares." />}
          available={stats ? "Available: " + walletUsdcText(stats.usdc) + " (wallet USDC)" : null}
          text={depositText}
          onText={onDepositText}
          placeholder="USDC amount"
          hint={state.buttons.deposit.hint}
          disabled={!state.buttons.deposit.enabled}
          pending={state.buttons.deposit.pending}
          label={state.buttons.deposit.label}
          onSubmit={onDeposit}
        />
      ) : (
        <div className="min-w-0">
          <ModeToggle mode={mode} onMode={setMode} />
          {sharesMode ? (
            <ActionField
              compact
              title="Withdraw"
              titleHelp={<InfoTip term="Shares" text={WITHDRAW_SHARES_HELP + " " + REDEEM_ALL_HINT + " " + MAX_LOSS_HELP} />}
              available={stats ? "Your vault shares: " + sharesWithUnit(stats.shares, stats.shareValue) : null}
              text={redeemText}
              onText={onRedeemText}
              placeholder="Shares"
              hint={state.buttons.redeem.hint}
              lossLabel="Max loss (bps)"
              lossValue={redeemLoss}
              onLoss={onRedeemLoss}
              extraNote={REDEEM_ALL_HINT}
              lossNote={"Default " + REDEEM_DEFAULT_MAX_LOSS_BPS.toString() + " bps, max 100 bps."}
              lossPercent={bpsToPercent(redeemLoss) ? bpsToPercent(redeemLoss) + " max loss" : ""}
              disabled={!state.buttons.redeem.enabled}
              pending={state.buttons.redeem.pending}
              label={state.buttons.redeem.label}
              onSubmit={onRedeem}
              onMax={onRedeemAll}
              maxLabel={maxLabel}
              maxDisabled={!state.buttons.redeemAll.enabled}
              collapseLoss
            />
          ) : (
            <ActionField
              compact
              title="Withdraw"
              titleHelp={<InfoTip term="USDC" text={WITHDRAW_USDC_HELP + " " + WITHDRAW_ROUNDING_HINT + " " + MAX_LOSS_HELP} />}
              available={stats ? "Withdrawable: " + stats.maxWithdraw + " (from your vault shares)" : null}
              text={withdrawText}
              onText={onWithdrawText}
              placeholder="USDC assets"
              hint={state.buttons.withdraw.hint}
              extraNote={WITHDRAW_ROUNDING_HINT}
              showExtraNote
              lossLabel="Max loss (bps)"
              lossValue={withdrawLoss}
              onLoss={onWithdrawLoss}
              lossNote="Max loss 0–100 bps."
              lossPercent={bpsToPercent(withdrawLoss) ? bpsToPercent(withdrawLoss) + " max loss" : ""}
              collapseLoss
              disabled={!state.buttons.withdraw.enabled}
              pending={state.buttons.withdraw.pending}
              label={withdrawLabel || state.buttons.withdraw.label}
              onSubmit={onWithdraw}
            />
          )}
        </div>
      )}
      <DetailsSection>
        <p className="text-xs text-gray-400">Base Sepolia USDC vault.</p>
        {state.showStats && stats ? (
          <>
            <p className="text-xs text-gray-400">Share value: {stats.shareValue}</p>
            <p className="text-xs text-gray-400">Deposit limit: {stats.maxDeposit}</p>
            <p className="text-xs text-gray-400">Withdraw limit: {stats.maxWithdraw}</p>
            <p className="text-xs text-gray-400">Redeem limit: {stats.maxRedeem}</p>
          </>
        ) : null}
        {showFaucet ? (
          <p className="text-sm text-gray-300 break-words">
            <a href={state.faucetUrl} target="_blank" rel="noreferrer" className={"inline-flex min-h-11 items-center text-cyan underline break-all " + focusRing}>
              {state.faucetLabel || "Aave Base Sepolia faucet"}
            </a>
          </p>
        ) : null}
      </DetailsSection>
      <PrimaryBar state={state} onRetry={onRetry} />
    </section>
  );
}
