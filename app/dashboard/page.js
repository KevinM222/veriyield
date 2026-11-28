'use client';

import { useState, useEffect } from 'react';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { useAccount, useBalance, useChainId } from 'wagmi';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { Shield, Activity, TrendingUp } from 'lucide-react';

const mockPerformance = [
  { day: 'Day 1', value: 10000 },
  { day: 'Day 7', value: 10120 },
  { day: 'Day 14', value: 10280 },
  { day: 'Day 21', value: 10450 },
  { day: 'Day 30', value: 10620 },
];

const mockActivity = [
  { time: '2h ago', action: 'Monitored yields across Base & Ethereum', detail: 'No rebalance needed. Chainlink Data Streams confirmed rates.' },
  { time: '1d ago', action: 'Initialized SI Agent', detail: 'Risk profile set to Balanced. Guardrails active.' },
  { time: '1d ago', action: 'Verified on-chain', detail: 'CRE consensus report submitted.' },
];

const tokensByChain = {
  1: ['USDC', 'USDT', 'DAI', 'USD1', 'ETH', 'WETH', 'LINK'],
  8453: ['USDC', 'USDT', 'DAI', 'ETH', 'WETH', 'cbBTC'],
  42161: ['USDC', 'USDT', 'DAI', 'ETH', 'WETH', 'ARB'],
  10: ['USDC', 'USDT', 'DAI', 'ETH', 'WETH', 'OP'],
  137: ['USDC', 'USDT', 'DAI', 'MATIC', 'WETH', 'WMATIC'],
  43114: ['USDC', 'USDT', 'DAI', 'AVAX', 'WAVAX'],
  56: ['USDT', 'USDC', 'USD1', 'WBNB', 'BTCB'],
};

// Known token addresses for balance reads (simplified for demo)
const tokenAddresses = {
  1: { USDC: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', USDT: '0xdAC17F958D2ee523a2206206994597C13D831ec7', DAI: '0x6B175474E89094C44Da98b954EedeAC495271d0F' },
  8453: { USDC: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', USDT: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2' },
  // Add more as needed
};

export default function Dashboard() {
  const { address, isConnected, chain } = useAccount();
  const chainId = useChainId();
  const { data: nativeBalance } = useBalance({ address });
  const [risk, setRisk] = useState('Balanced');
  const [showDeposit, setShowDeposit] = useState(false);
  const [showWithdraw, setShowWithdraw] = useState(false);
  const [showGuardrails, setShowGuardrails] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [depositAmount, setDepositAmount] = useState('');
  const [depositAsset, setDepositAsset] = useState('USDC');
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [tokenBalances, setTokenBalances] = useState({});

  const availableAssets = tokensByChain[chainId] || ['USDC', 'ETH'];

  useEffect(() => {
    if (!availableAssets.includes(depositAsset)) {
      setDepositAsset(availableAssets[0] || 'USDC');
    }
  }, [chainId, availableAssets, depositAsset]);

  // Simple balance display: native for ETH/AVAX/MATIC, and note for others (full ERC20 reads require more hooks)
  const getBalanceDisplay = (asset) => {
    if (!isConnected || !address) return '';
    if (['ETH', 'AVAX', 'MATIC'].includes(asset) && nativeBalance) {
      const bal = parseFloat(nativeBalance.formatted);
      return bal > 0 ? ` (${bal.toFixed(4)})` : '';
    }
    // For ERC20s, show placeholder or implement full reads later
    return tokenBalances[asset] ? ` (${tokenBalances[asset]})` : ' (check wallet)';
  };

  const displayBalance = isConnected && nativeBalance
    ? `${parseFloat(nativeBalance.formatted).toFixed(4)} ${nativeBalance.symbol}`
    : 'Connect wallet';

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto min-h-screen">
      <header className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-6 gap-4">
        <h1 className="text-2xl sm:text-3xl font-bold text-cyan-400">VeriYield Dashboard</h1>
        <ConnectButton />
      </header>

      {feedback && (
        <div className="mb-4 p-3 bg-cyan-400/20 text-cyan-300 rounded-lg text-sm border border-cyan-400/40">
          {feedback}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
        <div className="bg-slate-900/70 p-5 rounded-2xl border border-slate-700">
          <h2 className="text-lg mb-2 flex items-center gap-2"><TrendingUp size={18} /> Portfolio</h2>
          <p className="text-2xl font-bold">{displayBalance}</p>
          {isConnected ? (
            <p className="text-emerald-400 text-sm">Target ~8.4% APY</p>
          ) : (
            <p className="text-slate-500 text-sm">Connect to view strategy returns</p>
          )}
          <p className="text-xs text-slate-500 mt-2">
            {isConnected ? `Live ${nativeBalance?.symbol || 'native'} on ${chain?.name || 'chain'}` : 'Wallet not connected'}
          </p>
        </div>
        <div className="bg-slate-900/70 p-5 rounded-2xl border border-slate-700">
          <h2 className="text-lg mb-2 flex items-center gap-2"><Activity size={18} /> SI Agent Status</h2>
          <p className="text-cyan-400">Active • Monitoring</p>
          <p className="text-sm text-slate-400 mt-1">Chainlink Secured • CRE Verified</p>
        </div>
        <div className="bg-slate-900/70 p-5 rounded-2xl border border-slate-700">
          <h2 className="text-lg mb-2 flex items-center gap-2"><Shield size={18} /> Risk Profile</h2>
          <p className="text-lg">{risk}</p>
          <button type="button" onClick={() => { setShowGuardrails(!showGuardrails); setFeedback(showGuardrails ? 'Guardrails closed' : 'Guardrails opened'); }} className="mt-3 bg-cyan-400 text-[#0A1628] text-sm px-4 py-2 rounded-lg font-semibold">Adjust Guardrails</button>
          {showGuardrails && (
            <div className="mt-4 p-4 bg-slate-800 rounded-lg text-sm">
              <p className="font-medium mb-2">Guardrail Settings</p>
              <label className="block mb-1">Max Exposure (%)</label>
              <input type="number" defaultValue={30} className="w-full p-2 bg-slate-700 rounded mb-2 text-white text-sm" />
              <p className="text-xs text-slate-400 mb-2">Allowed: Base, Ethereum, Arbitrum, Optimism, Polygon, Avalanche</p>
              <button type="button" onClick={() => { setShowGuardrails(false); setFeedback('Guardrails saved'); }} className="w-full bg-cyan-400 text-[#0A1628] py-1.5 rounded text-sm font-semibold">Save</button>
            </div>
          )}
        </div>
      </div>

      <div className="mb-6">
        <div className="flex flex-col sm:flex-row gap-3 mb-3">
          <button type="button" onClick={() => { setShowDeposit(!showDeposit); setShowWithdraw(false); setFeedback(showDeposit ? 'Deposit closed' : 'Deposit opened'); }} className="bg-cyan-400 text-[#0A1628] px-6 py-3 rounded-xl font-semibold">
            {showDeposit ? 'Close Deposit' : 'Deposit'}
          </button>
          <button type="button" onClick={() => { setShowWithdraw(!showWithdraw); setShowDeposit(false); setFeedback(showWithdraw ? 'Withdraw closed' : 'Withdraw opened'); }} className="bg-slate-800 text-white px-6 py-3 rounded-xl font-semibold">
            {showWithdraw ? 'Close Withdraw' : 'Withdraw'}
          </button>
        </div>

        {showDeposit && (
          <div className="bg-slate-900/70 border border-cyan-400/40 p-5 rounded-2xl">
            <h3 className="text-lg font-semibold mb-1">Deposit to SI Agent</h3>
            <p className="text-xs text-slate-400 mb-3">Available balances shown for tokens you hold on {chain?.name || 'current network'}</p>
            <div className="flex flex-col sm:flex-row gap-3 mb-3">
              <select value={depositAsset} onChange={(e) => setDepositAsset(e.target.value)} className="flex-1 p-3 bg-slate-800 rounded-lg text-white">
                {availableAssets.map((a) => (
                  <option key={a} value={a}>{a}{getBalanceDisplay(a)}</option>
                ))}
              </select>
              <input type="number" value={depositAmount} onChange={(e) => setDepositAmount(e.target.value)} placeholder={`Amount (${depositAsset})`} className="flex-1 p-3 bg-slate-800 rounded-lg text-white" />
            </div>
            <p className="text-xs text-cyan-300 mb-3">Selected: {depositAsset}{getBalanceDisplay(depositAsset) || ' — 0 available'}</p>
            <div className="flex gap-3">
              <button type="button" onClick={() => { setShowDeposit(false); setFeedback('Deposit cancelled'); setDepositAmount(''); }} className="flex-1 bg-slate-700 py-2.5 rounded-lg">Cancel</button>
              <button type="button" onClick={() => { setShowDeposit(false); setFeedback(`Deposit of ${depositAmount || '0'} ${depositAsset} confirmed (demo)`); setDepositAmount(''); }} className="flex-1 bg-cyan-400 text-[#0A1628] py-2.5 rounded-lg font-semibold">Confirm</button>
            </div>
          </div>
        )}

        {showWithdraw && (
          <div className="bg-slate-900/70 border border-slate-700 p-5 rounded-2xl">
            <h3 className="text-lg font-semibold mb-3">Withdraw from SI Agent</h3>
            <input type="number" value={withdrawAmount} onChange={(e) => setWithdrawAmount(e.target.value)} placeholder="Amount" className="w-full p-3 bg-slate-800 rounded-lg mb-3 text-white" />
            <div className="flex gap-3">
              <button type="button" onClick={() => { setShowWithdraw(false); setFeedback('Withdraw cancelled'); setWithdrawAmount(''); }} className="flex-1 bg-slate-700 py-2.5 rounded-lg">Cancel</button>
              <button type="button" onClick={() => { setShowWithdraw(false); setFeedback(`Withdraw of ${withdrawAmount || '0'} confirmed (demo)`); setWithdrawAmount(''); }} className="flex-1 bg-cyan-400 text-[#0A1628] py-2.5 rounded-lg font-semibold">Confirm</button>
            </div>
          </div>
        )}
      </div>

      <div className="bg-slate-900/70 p-5 rounded-2xl border border-slate-700 mb-6">
        <h2 className="text-lg mb-3">Performance (30d)</h2>
        <ResponsiveContainer width="100%" height={200}>
          <LineChart data={mockPerformance} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#334155" vertical={false} />
            <XAxis dataKey="day" stroke="#94a3b8" fontSize={12} tickLine={false} axisLine={false} />
            <YAxis stroke="#94a3b8" fontSize={12} tickLine={false} axisLine={false} domain={['dataMin - 200', 'dataMax + 200']} />
            <Tooltip contentStyle={{ background: '#0f172a', border: '1px solid #22d3ee', borderRadius: 8 }} />
            <Line type="monotone" dataKey="value" stroke="#22d3ee" strokeWidth={3} dot={{ fill: '#22d3ee', r: 4 }} activeDot={{ r: 6 }} />
          </LineChart>
        </ResponsiveContainer>
      </div>

      <div className="bg-slate-900/70 p-5 rounded-2xl border border-slate-700">
        <h2 className="text-lg mb-3">Activity Log</h2>
        <div className="space-y-3">
          {mockActivity.map((item, i) => (
            <div key={i} className="border-b border-slate-800 pb-2 last:border-0">
              <p className="text-xs text-slate-500">{item.time}</p>
              <p className="font-medium text-sm">{item.action}</p>
              <p className="text-xs text-slate-400">{item.detail}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
