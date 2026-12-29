import Link from 'next/link';
import { SolanaActionPanel } from './_components/SolanaActionPanel';
import { SolanaActivity } from './_components/SolanaActivity';
import { SolanaAllocation } from './_components/SolanaAllocation';
import { SolanaConnectButton } from './_components/SolanaConnectButton';
import { SolanaKamino } from './_components/SolanaKamino';
import { SolanaKaminoPositions } from './_components/SolanaKaminoPositions';
import { SolanaPortfolio } from './_components/SolanaPortfolio';
import { SolanaVault } from './_components/SolanaVault';
import { SolanaProvider } from './_components/SolanaProvider';

export default function SolanaPage() {
  return (
    <SolanaProvider>
      <div className="min-h-screen overflow-x-hidden bg-gradient-to-br from-slate-950 via-gray-900 to-black text-white px-4 sm:px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] max-w-7xl mx-auto">
        <header className="sticky top-0 z-30 -mx-4 mb-8 flex flex-col gap-4 border-b border-white/10 bg-slate-950/95 px-4 pb-4 pt-[max(1rem,env(safe-area-inset-top))] backdrop-blur sm:-mx-6 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="min-w-0">
            <h1 className="text-4xl sm:text-5xl font-extrabold bg-gradient-to-r from-cyan via-blue-200 to-purple-200 bg-clip-text text-transparent">VeriYield</h1>
            <p className="text-sm text-cyan mt-1">
              Solana mainnet
              <Link href="/dashboard" className="ml-3 inline-flex min-h-11 items-center whitespace-nowrap text-cyan hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan">Dashboard</Link>
            </p>
          </div>
          <SolanaConnectButton />
        </header>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mb-8">
          <div className="min-w-0 md:col-span-2">
            <SolanaPortfolio />
          </div>
          <div className="min-w-0 bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan/20 shadow-xl">
            <h2 className="text-lg mb-3 text-cyan">Read-only wallet</h2>
            <p className="text-2xl font-semibold text-cyan">Mainnet</p>
            <p className="text-sm text-gray-300 mt-2">Balances are read from the connected wallet. Nothing is signed or sent.</p>
            <p className="text-xs text-gray-400 mt-3">SOL plus a short hand-checked token list.</p>
          </div>
        </div>
        <div className="mb-8">
          <SolanaAllocation />
        </div>
        <div className="mb-8">
          <SolanaActivity />
        </div>
        <div className="mb-8">
          <SolanaKamino />
        </div>
        <div className="mb-8">
          <SolanaKaminoPositions />
        </div>
        <div className="mb-8">
          <SolanaVault />
        </div>
        <SolanaActionPanel />
      </div>
    </SolanaProvider>
  );
}
