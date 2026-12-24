const ROADMAP = [
  {
    title: 'Deposit',
    detail: 'The planner above only estimates. Sending a deposit is still off.',
  },
  {
    title: 'Withdraw',
    detail: 'Move a position back to this wallet.',
  },
  {
    title: 'Borrow',
    detail: 'Borrow against a Kamino deposit. Sending a borrow is still off.',
  },
  {
    title: 'Repay',
    detail: 'Repay a Kamino borrow. Sending a repay is still off.',
  },
];

export function SolanaActionPanel() {
  return (
    <section className="min-w-0 bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan/20 shadow-xl">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg text-cyan">Coming soon</h2>
        <span className="rounded-full border border-gray-600 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-gray-300">
          Disabled
        </span>
      </div>
      <p className="text-sm text-gray-300">
        Deposit, withdraw, borrow, and repay stay off. The Kamino section above is view-only. This page does not sign or send a transaction.
      </p>
      <ul className="mt-4 space-y-3">
        {ROADMAP.map((item) => (
          <li
            key={item.title}
            className="flex min-h-11 flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-700 bg-gray-800/80 px-4 py-3"
          >
            <div className="min-w-0">
              <p className="font-semibold text-white">{item.title}</p>
              <p className="text-xs text-gray-400">{item.detail}</p>
            </div>
            <button
              type="button"
              disabled
              className="min-h-11 shrink-0 cursor-not-allowed rounded-lg border border-gray-600 bg-slate-700 px-4 text-sm font-semibold text-slate-100"
            >
              Coming soon
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
