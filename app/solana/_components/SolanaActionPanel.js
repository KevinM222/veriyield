export function SolanaActionPanel() {
  return (
    <div className="bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan/20 shadow-xl">
      <h2 className="text-lg mb-3 text-cyan">Deposit and withdraw</h2>
      <p className="text-sm text-gray-300 leading-relaxed">
        Solana deposits and withdrawals come later. This page only reads balances from the connected wallet. No transaction is sent.
      </p>
    </div>
  );
}
