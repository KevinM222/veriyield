"use client";

import { useId, useState } from "react";

const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950";

/**
 * Small inline tap-for-info icon. A tap, click, Enter, or Space toggles a
 * one-line plain explanation, so it works on mobile where hover does not exist.
 *
 * The icon is about 15px and sits on the text baseline. It has no pill, border,
 * or background. The visible button is small, and a transparent ::before
 * pseudo-element widens the tap area to 44px without changing the layout.
 * The global .dashboard-shell button { min-height: 44px } rule is overridden
 * with !min-h-0 so the icon does not make its line taller.
 * The hit area is 44px wide, and vertically it is clamped to the button's own
 * line box (before:h-full), so it never reaches into the row above or below.
 *
 * The leading word joiner (U+2060) glues the icon to the character before it,
 * so the icon never wraps onto a line by itself. Callers should render
 * <InfoTip> directly after the label text, with no space or newline between.
 */
export function InfoTip({ term, text }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <span className="inline whitespace-nowrap">
      {"\u2060"}
      <button
        type="button"
        aria-label={"What does " + term + " mean?"}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
        className={"relative ml-0.5 inline-block !min-h-0 border-0 bg-transparent p-0 align-baseline text-[15px] font-normal leading-none text-cyan before:absolute before:left-1/2 before:top-1/2 before:h-full before:w-11 before:-translate-x-1/2 before:-translate-y-1/2 before:content-[''] " + focusRing}
      >
        <span aria-hidden="true">ⓘ</span>
      </button>
      {open ? (
        <span id={id} role="note" className="block whitespace-normal text-xs text-gray-400 mt-1 break-words">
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
