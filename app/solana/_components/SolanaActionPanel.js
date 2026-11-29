export function SolanaActionPanel() {
  return (
    <div className="bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan-500/20 shadow-xl hover:shadow-cyan-500/20 transition-all duration-300">
      <h2 className="text-lg mb-3 text-cyan-400">Deposit and withdraw</h2>
      <p className="text-2xl font-semibold text-cyan-300">Read-only</p>
      <p className="text-sm text-gray-300 mt-2">
        Solana deposits and withdrawals come later. This page only reads balances from the connected wallet. No transaction is sent.
      </p>
    </div>
  );
}
