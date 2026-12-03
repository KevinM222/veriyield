"use client";

import {
  REDEEM_ALL_HINT,
  REDEEM_DEFAULT_MAX_LOSS_BPS,
  WITHDRAW_ROUNDING_HINT,
} from "../_lib/vaultActions";

const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950";
const fieldClass = `mt-1 w-full min-h-11 p-2 text-base bg-gray-800 rounded-lg text-white border border-gray-600 disabled:opacity-60 ${focusRing}`;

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
}) {
  const hintId = hint ? `vault-${title}-hint` : undefined;
  return (
    <div className="min-w-0 p-3 bg-gray-900/80 rounded-xl border border-gray-700">
      <h3 className="text-sm font-semibold text-white mb-2">{title}</h3>
      <label className="block text-xs text-gray-400">
        {placeholder || title}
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
      {lossNote ? <p className="text-xs text-gray-500 mt-1">{lossNote}</p> : null}
      {extraNote ? <p className="text-xs text-gray-500 mt-1">{extraNote}</p> : null}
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

function SwitchButton({ state, onSwitch }) {
  if (!state.switchChain.visible) return null;
  return (
    <button
      type="button"
      disabled={!state.switchChain.enabled}
            aria-busy={state.switchChain.busy ? "true" : "false"}
      onClick={onSwitch}
      className={`min-h-11 bg-cyan text-black px-4 py-2 rounded-lg font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`}
    >
      {state.switchChain.label}
    </button>
  );
}

function PrimaryBar({ state, onSwitch, onRetry, onDeposit }) {
  let control = null;
  if (state.switchChain.visible) control = <SwitchButton state={state} onSwitch={onSwitch} />;
  else if (state.retry.visible) {
    control = (
      <button
        type="button"
        disabled={!state.retry.enabled}
        onClick={onRetry}
        className={`min-h-11 bg-cyan text-black px-4 py-2 rounded-lg font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`}
      >
        {state.retry.label}
      </button>
    );
  } else if (state.id !== "inactive") {
    control = (
      <button
        type="button"
        disabled={!state.buttons.deposit.enabled}
        onClick={onDeposit}
        className={`min-h-11 w-full bg-cyan text-black px-4 py-2 rounded-lg font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`}
      >
        {state.buttons.deposit.shownLabel}
      </button>
    );
  }
  if (!control && !state.copy) return null;
  return (
    <div className="sm:hidden sticky bottom-0 z-20 -mx-4 mt-4 border-t border-cyan-500/30 bg-slate-950/95 px-4 py-3">
      {state.copy ? <p className="text-xs text-gray-300 mb-2 break-words">{state.copy}</p> : null}
      {control}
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
  onSwitch,
  onRetry,
}) {
  if (state.id === "inactive") {
    return (
      <section className="min-w-0 bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-4 rounded-2xl border border-cyan-500/20 shadow-xl mb-8">
        <h2 className="text-sm mb-2 text-cyan-400">Testnet vault</h2>
        <StatusBlock state={state} />
        <div className="mt-4 flex flex-col sm:flex-row gap-3">
          <button type="button" disabled aria-label="Deposit unavailable until the Base Sepolia vault is deployed" className="min-h-11 bg-slate-700 text-slate-100 px-4 py-2 rounded-lg cursor-not-allowed opacity-60">Deposit</button>
          <button type="button" disabled aria-label="Withdraw unavailable until the Base Sepolia vault is deployed" className="min-h-11 bg-slate-700 text-slate-100 px-4 py-2 rounded-lg cursor-not-allowed opacity-60">Withdraw</button>
          <button type="button" disabled aria-label="Redeem unavailable until the Base Sepolia vault is deployed" className="min-h-11 bg-slate-700 text-slate-100 px-4 py-2 rounded-lg cursor-not-allowed opacity-60">Redeem</button>
        </div>
      </section>
    );
  }

  const showFaucet = state.id === "zero-usdc";
  const feedbackText = feedback?.text && feedback.text !== state.copy ? feedback.text : "";

  return (
    <section className="min-w-0 bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-4 rounded-2xl border border-cyan-500/20 shadow-xl mb-8">
      <h2 className="text-sm mb-2 text-cyan-400">Testnet vault</h2>
      <p className="text-xs text-gray-400 mb-3">Base Sepolia USDC vault. Amounts use 6 decimals. Nothing here runs on any other network.</p>
      <StatusBlock state={state} />
      {feedbackText ? (
        <p role={feedback.tone === "error" ? "alert" : "status"} aria-live={feedback.tone === "error" ? "assertive" : "polite"} className={`text-sm mb-3 break-words ${feedback.tone === "error" ? "text-amber-200" : "text-gray-300"}`}>{feedbackText}</p>
      ) : null}
      {state.switchChain.visible ? (
        <div className="mb-3">
          <SwitchButton state={state} onSwitch={onSwitch} />
        </div>
      ) : null}
      {state.retry.visible ? (
        <button
          type="button"
          disabled={!state.retry.enabled}
          onClick={onRetry}
          className={`min-h-11 mb-3 bg-cyan text-black px-4 py-2 rounded-lg font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`}
        >
          {state.retry.label}
        </button>
      ) : null}
      {showFaucet ? (
        <p className="text-sm text-gray-300 mb-3 break-words">
          <a href={state.faucetUrl} target="_blank" rel="noreferrer" className={`inline-flex min-h-11 items-center text-cyan underline break-all ${focusRing}`}>
            Aave Base Sepolia faucet
          </a>
        </p>
      ) : null}
      {state.showStats && stats ? (
        <div className="space-y-1 mb-4" role="status" aria-live="polite" aria-busy={stats.pending ? "true" : "false"}>
          <h3 className="text-sm font-semibold text-white">Your position</h3>
          <p className="text-sm text-gray-300">Vault shares: {stats.shares}</p>
          <p className="text-sm text-gray-300">Share value: {stats.shareValue}</p>
          <p className="text-sm text-gray-300">Wallet USDC: {stats.usdc}</p>
          <p className="text-xs text-gray-400">Deposit limit: {stats.maxDeposit}</p>
          <p className="text-xs text-gray-400">Withdraw limit: {stats.maxWithdraw}</p>
          <p className="text-xs text-gray-400">Redeem limit: {stats.maxRedeem}</p>
        </div>
      ) : null}
      <div className="grid gap-4 md:grid-cols-3">
        <ActionField
          title="Deposit"
          text={depositText}
          onText={onDepositText}
          placeholder="USDC amount"
          hint={state.buttons.deposit.hint}
          disabled={!state.buttons.deposit.enabled}
          pending={state.buttons.deposit.pending}
          label={state.buttons.deposit.label}
          onSubmit={onDeposit}
        />
        <ActionField
          title="Withdraw"
          text={withdrawText}
          onText={onWithdrawText}
          placeholder="USDC assets"
          hint={state.buttons.withdraw.hint}
          extraNote={WITHDRAW_ROUNDING_HINT}
          lossLabel="Max loss (bps)"
          lossValue={withdrawLoss}
          onLoss={onWithdrawLoss}
          lossNote="Default 0 bps. 10000 bps is not allowed."
          disabled={!state.buttons.withdraw.enabled}
          pending={state.buttons.withdraw.pending}
          label={withdrawLabel || state.buttons.withdraw.label}
          onSubmit={onWithdraw}
        />
        <ActionField
          title="Redeem"
          text={redeemText}
          onText={onRedeemText}
          placeholder="Shares"
          hint={state.buttons.redeem.hint}
          lossLabel="Max loss (bps)"
          lossValue={redeemLoss}
          onLoss={onRedeemLoss}
          extraNote={REDEEM_ALL_HINT}
          lossNote={`Default ${REDEEM_DEFAULT_MAX_LOSS_BPS.toString()} bps (0.10%). 10000 bps is not allowed.`}
          disabled={!state.buttons.redeem.enabled}
          pending={state.buttons.redeem.pending}
          label={state.buttons.redeem.label}
          onSubmit={onRedeem}
          onMax={onRedeemAll}
          maxLabel={maxLabel}
          maxDisabled={!state.buttons.redeemAll.enabled}
        />
      </div>
      <PrimaryBar state={state} onSwitch={onSwitch} onRetry={onRetry} onDeposit={onDeposit} />
    </section>
  );
}
