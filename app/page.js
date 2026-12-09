import Link from 'next/link';

export default function Home() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-6 sm:p-8 bg-navy">
      <div className="text-center max-w-3xl">
        <h1 className="text-4xl sm:text-5xl font-bold mb-4 bg-gradient-to-r from-cyan to-blue-400 bg-clip-text text-transparent">
          VeriYield
        </h1>
        <p className="text-xl sm:text-2xl mb-6 text-white">Verified SI Agents for Multi-Chain Yield</p>
        <p className="text-base sm:text-lg text-gray-300 mb-10 leading-relaxed">
          Preview, not yet live. Planned autonomous Super Intelligence agents to manage capital with Chainlink-verified data, on-chain guardrails, and cross-chain execution via CCIP. The Base Sepolia testnet vault is live from the EVM dashboard. No mainnet vault is deployed.
        </p>
        <div className="grid w-full grid-cols-1 gap-4 sm:grid-flow-col sm:grid-cols-2 sm:grid-rows-2 sm:gap-x-8 sm:gap-y-3">
          <Link
            href="/dashboard"
            className="inline-flex h-full w-full items-center justify-center border-2 border-transparent bg-cyan px-10 py-4 text-center text-lg font-bold text-navy rounded-xl shadow-lg shadow-cyan/30 transition hover:bg-cyan/90 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-navy"
          >
            Multichain EVM Dashboard
          </Link>
          <p className="text-sm leading-snug text-gray-300">
            Base · Ethereum · Arbitrum · Optimism · Polygon · Avalanche · Robinhood Chain
          </p>
          <Link
            href="/solana"
            className="inline-flex h-full w-full items-center justify-center border-2 border-cyan bg-transparent px-10 py-4 text-center text-lg font-bold text-cyan rounded-xl transition hover:bg-cyan/10 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan focus-visible:ring-offset-2 focus-visible:ring-offset-navy"
          >
            Solana Dashboard
          </Link>
          <p className="text-sm leading-snug text-gray-300">
            Solana mainnet · read-only balances
          </p>
        </div>
      </div>
    </main>
  );
}
