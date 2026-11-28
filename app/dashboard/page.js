'use client';

import { useState } from 'react';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { useAccount, useBalance } from 'wagmi';
import { formatUnits } from 'viem';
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

export default function Dashboard() {
  const { address, isConnected, chain } = useAccount();
  const { data: nativeBalance } = useBalance({ address, query: { enabled: !!address } });

  const [risk, setRisk] = useState('Balanced');
  const [showDeposit, setShowDeposit] = useState(false);
  const [showWithdraw, setShowWithdraw] = useState(false);
  const [showGuardrails, setShowGuardrails] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [depositAmount, setDepositAmount] = useState('');
  const [withdrawAmount, setWithdrawAmount] = useState('');

  const balanceDisplay = isConnected && nativeBalance
    ? `${parseFloat(formatUnits(nativeBalance.value, nativeBalance.decimals)).toFixed(4)} ${nativeBalance.symbol}`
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
          <p className="text-2xl font-bold">{balanceDisplay}</p>
          <p className="text-emerald-400 text-sm">+6.2% (30d) • 8.4% APY</p>
          <p className="text-xs text-slate-500 mt-2">
            {isConnected ? `Live ${nativeBalance?.symbol || 'native'} on ${chain?.name || 'chain'}` : 'Connect wallet for live balance'}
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
          <button
            type="button"
            onClick={() => {
              setShowGuardrails(true);
              setFeedback('Guardrails settings opened');
            }}
            className="mt-3 bg-cyan-400 text-[#0A1628] text-sm px-4 py-2 rounded-lg font-semibold hover:bg-cyan-300 active:scale-95 transition"
          >
            Adjust Guardrails
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-6">
        <div className="bg-slate-900/70 p-5 rounded-2xl border border-slate-700">
          <h2 className="text-lg mb-3">Performance (30d) — Demo</h2>
          <ResponsiveContainer width="100%" height={180}>
            <LineChart data={mockPerformance}>
              <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
              <XAxis dataKey="day" stroke="#94a3b8" fontSize={12} />
              <YAxis stroke="#94a3b8" fontSize={12} />
              <Tooltip contentStyle={{ background: '#0f172a', border: '1px solid #334155' }} />
              <Line type="monotone" dataKey="value" stroke="#22d3ee" strokeWidth={2} />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <div className="bg-slate-900/70 p-5 rounded-2xl border border-slate-700">
          <h2 className="text-lg mb-3">Activity Log — Demo</h2>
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

      <div className="flex flex-col sm:flex-row gap-3">
        <button type="button" onClick={() => { setShowDeposit(true); setFeedback('Deposit modal opened'); }} className="bg-cyan-400 text-[#0A1628] px-6 py-3 rounded-xl font-semibold hover:bg-cyan-300 active:scale-95 transition">Deposit</button>
        <button type="button" onClick={() => { setShowWithdraw(true); setFeedback('Withdraw modal opened'); }} className="bg-slate-800 text-white px-6 py-3 rounded-xl font-semibold hover:bg-slate-700 active:scale-95 transition">Withdraw</button>
      </div>

      {showDeposit && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-[999] p-4">
          <div className="bg-slate-900 border border-slate-700 p-6 rounded-2xl max-w-md w-full">
            <h3 className="text-xl font-semibold mb-2">Deposit to SI Agent</h3>
            <p className="text-xs text-slate-400 mb-3">Demo flow — USDC deposit simulation. Real vault coming soon.</p>
            <input type="number" value={depositAmount} onChange={(e) => setDepositAmount(e.target.value)} placeholder="Amount (USDC)" className="w-full p-3 bg-slate-800 rounded-lg mb-4 text-white outline-none focus:ring-2 focus:ring-cyan-400" />
            <div className="flex gap-3">
              <button type="button" onClick={() => { setShowDeposit(false); setFeedback('Deposit cancelled'); setDepositAmount(''); }} className="flex-1 bg-slate-700 py-2.5 rounded-lg">Cancel</button>
              <button type="button" onClick={() => { setShowDeposit(false); setFeedback(`Deposit of ${depositAmount || '0'} USDC confirmed (demo)`); setDepositAmount(''); }} className="flex-1 bg-cyan-400 text-[#0A1628] py-2.5 rounded-lg font-semibold">Confirm</button>
            </div>
          </div>
        </div>
      )}

      {showWithdraw && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-[999] p-4">
          <div className="bg-slate-900 border border-slate-700 p-6 rounded-2xl max-w-md w-full">
            <h3 className="text-xl font-semibold mb-2">Withdraw from SI Agent</h3>
            <p className="text-xs text-slate-400 mb-3">Demo flow</p>
            <input type="number" value={withdrawAmount} onChange={(e) => setWithdrawAmount(e.target.value)} placeholder="Amount" className="w-full p-3 bg-slate-800 rounded-lg mb-4 text-white outline-none focus:ring-2 focus:ring-cyan-400" />
            <div className="flex gap-3">
              <button type="button" onClick={() => { setShowWithdraw(false); setFeedback('Withdraw cancelled'); setWithdrawAmount(''); }} className="flex-1 bg-slate-700 py-2.5 rounded-lg">Cancel</button>
              <button type="button" onClick={() => { setShowWithdraw(false); setFeedback(`Withdraw of ${withdrawAmount || '0'} confirmed (demo)`); setWithdrawAmount(''); }} className="flex-1 bg-cyan-400 text-[#0A1628] py-2.5 rounded-lg font-semibold">Confirm</button>
            </div>
          </div>
        </div>
      )}

      {showGuardrails && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-[999] p-4">
          <div className="bg-slate-900 border border-slate-700 p-6 rounded-2xl max-w-md w-full">
            <h3 className="text-xl font-semibold mb-4">Guardrail Settings</h3>
            <label className="block text-sm mb-1">Max Exposure per Protocol (%)</label>
            <input type="number" defaultValue={30} className="w-full p-3 bg-slate-800 rounded-lg mb-4 text-white outline-none" />
            <p className="text-sm text-slate-400 mb-4">Allowed: Base, Ethereum, Arbitrum (CCIP)</p>
            <button type="button" onClick={() => { setShowGuardrails(false); setFeedback('Guardrails saved (demo)'); }} className="w-full bg-cyan-400 text-[#0A1628] py-2.5 rounded-lg font-semibold">Save</button>
          </div>
        </div>
      )}
    </div>
  );
}
