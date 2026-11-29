import Link from 'next/link';
import { SolanaActionPanel } from './_components/SolanaActionPanel';
import { SolanaConnectButton } from './_components/SolanaConnectButton';
import { SolanaPortfolio } from './_components/SolanaPortfolio';
import { SolanaProvider } from './_components/SolanaProvider';

export default function SolanaPage() {
  return (
    <SolanaProvider>
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-gray-900 to-black text-white p-4 sm:p-6 max-w-7xl mx-auto">
      <header className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-8 gap-4">
        <div>
          <h1 className="text-4xl sm:text-5xl font-extrabold bg-gradient-to-r from-cyan via-blue-200 to-purple-200 bg-clip-text text-transparent">VeriYield</h1>
          <p className="text-sm text-cyan-300/70 mt-1">
            Solana mainnet
            <Link href="/dashboard" className="ml-3 whitespace-nowrap text-cyan hover:text-white">Dashboard</Link>
          </p>
        </div>
        <SolanaConnectButton />
      </header>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5 mb-8">
        <SolanaPortfolio />
        <SolanaActionPanel />
      </div>
    </div>
    </SolanaProvider>
  );
}
