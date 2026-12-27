"use client";

import { useId, useState } from "react";

const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950";

/**
 * Small tap-for-info "?" control. A tap or click toggles a one-line plain
 * explanation, so it works on mobile where hover does not exist.
 */
export function InfoTip({ term, text }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <span className="inline">
      <button
        type="button"
        aria-label={"What does " + term + " mean?"}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
        className={"ml-1 inline-flex h-6 w-6 items-center justify-center rounded-full border border-gray-600 bg-gray-800 text-xs font-semibold text-cyan align-middle " + focusRing}
      >
        ?
      </button>
      {open ? (
        <span id={id} role="note" className="block text-xs text-gray-400 mt-1 break-words">
          {text}
        </span>
      ) : null}
    </span>
  );
}

/** Collapsed-by-default native disclosure for dev and ops detail. */
export function DetailsSection({ title = "Details", children }) {
  return (
    <details className="mt-3 rounded-lg border border-gray-700 bg-gray-900/60 px-3 py-2">
      <summary className={"min-h-11 cursor-pointer text-sm font-semibold text-gray-300 " + focusRing}>{title}</summary>
      <div className="mt-2 space-y-1">{children}</div>
    </details>
  );
}

/** "50" bps -> "0.5%". Returns "" when the text is not a whole number of bps. */
export function bpsToPercent(bps) {
  const text = String(bps ?? "").trim();
  if (!/^\d+$/.test(text)) return "";
  const value = Number(text) / 100;
  return Number(value.toFixed(2)) + "%";
}
