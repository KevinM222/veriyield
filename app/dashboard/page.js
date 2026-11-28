'use client';

import { useState } from 'react';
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
  1: ['ETH', 'USDC', 'USDT', 'DAI', 'WETH', 'LINK'], // Ethereum
  8453: ['ETH', 'USDC', 'USDT', 'DAI', 'WETH', 'cbBTC'], // Base
  42161: ['ETH', 'USDC', 'USDT', 'DAI', 'WETH', 'ARB'], // Arbitrum
  10: ['ETH', 'USDC', 'USDT', 'DAI', 'WETH', 'OP'], // Optimism
  137: ['MATIC', 'USDC', 'USDT', 'DAI', 'WETH', 'WMATIC'], // Polygon
  43114: ['AVAX', 'USDC', 'USDT', 'DAI', 'WAVAX'], // Avalanche
};

export default function Dashboard() {
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const { data: balanceData } = useBalance({ address });
  const [risk, setRisk] = useState('Balanced');
  const [showDeposit, setShowDeposit] = useState(false);
  const [showWithdraw, setShowWithdraw] = useState(false);
  const [showGuardrails, setShowGuardrails] = useState(false);
  const [feedback, setFeedback] = useState('Interactive mode active');
  const [depositAmount, setDepositAmount] = useState('');
  const [depositAsset, setDepositAsset] = useState('');
  const [withdrawAmount, setWithdrawAmount] = useState('');

  const availableAssets = tokensByChain[chainId] || ['USDC', 'USDT', 'DAI', 'ETH'];

  if (depositAsset === '' || !availableAssets.includes(depositAsset)) {
    setDepositAsset(availableAssets[0] || 'USDC');
  }

  const displayBalance = isConnected && balanceData
    ? `${parseFloat(balanceData.formatted).toFixed(4)} ${balanceData.symbol}`
    : 'Connect wallet for live balance';

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto">
      <header className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-6 gap-4">
        <h1 className="text-2xl sm:text-3xl font-bold text-cyan">VeriYield Dashboard</h1>
        <ConnectButton />
      </header>

      <div className="mb-4 p-3 bg-cyan/20 text-cyan rounded text-sm border border-cyan/30">{feedback}</div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
        <div className="bg-gray-900/50 p-5 rounded-xl border border-gray-800">
          <h2 className="text-lg mb-2 flex items-center gap-2"><TrendingUp size={18} /> Portfolio</h2>
          <p className="text-2xl font-bold">{displayBalance}</p>
          <p className="text-green-400 text-sm">+6.2% (30d) • 8.4% APY <span className="text-yellow-400 text-xs">(demo yield)</span></p>
          <p className="text-xs text-gray-400 mt-2">
            {isConnected ? 'Live native balance' : 'Connect to see real balance'}
          </p>
        </div>
        <div className="bg-gray-900/50 p-5 rounded-xl border border-gray-800">
          <h2 className="text-lg mb-2 flex items-center gap-2"><Activity size={18} /> SI Agent Status</h2>
          <p className="text-cyan">Active • Monitoring</p>
          <p className="text-sm text-gray-400 mt-1">Chainlink Secured • CRE Verified</p>
        </div>
        <div className="bg-gray-900/50 p-5 rounded-xl border border-gray-800">
          <h2 className="text-lg mb-2 flex items-center gap-2"><Shield size={18} /> Risk Profile</h2>
          <p className="text-lg">{risk}</p>
          <button
            type="button"
            onClick={() => {
              setShowGuardrails(!showGuardrails);
              setFeedback(showGuardrails ? 'Guardrails closed' : 'Guardrails opened');
            }}
            className="mt-2 bg-cyan text-navy text-sm px-4 py-2 rounded font-semibold hover:bg-cyan/90"
          >
            Adjust Guardrails
          </button>
          {showGuardrails && (
            <div className="mt-4 p-4 bg-gray-800 rounded-lg text-sm">
              <p className="font-medium mb-2">Guardrail Settings</p>
              <label className="block mb-1">Max Exposure (%)</label>
              <input type="number" defaultValue={30} className="w-full p-2 bg-gray-700 rounded mb-2 text-white text-sm" />
              <p className="text-xs text-gray-400 mb-2">Allowed: Base, Ethereum, Arbitrum, Optimism, Polygon, Avalanche</p>
              <button type="button" onClick={() => { setShowGuardrails(false); setFeedback('Guardrails saved'); }} className="w-full bg-cyan text-navy py-1 rounded text-sm font-semibold">Save</button>
            </div>
          )}
        </div>
      </div>

      {/* Deposit / Withdraw together, form opens inline under buttons */}
      <div className="mb-6">
        <div className="flex flex-col sm:flex-row gap-3">
          <button
            type="button"
            onClick={() => {
              setShowDeposit(!showDeposit);
              setShowWithdraw(false);
              setFeedback(showDeposit ? 'Deposit closed' : 'Deposit opened');
            }}
            className="bg-cyan text-navy px-6 py-3 rounded-lg font-semibold hover:bg-cyan/90"
          >
            Deposit
          </button>
          <button
            type="button"
            onClick={() => {
              setShowWithdraw(!showWithdraw);
              setShowDeposit(false);
              setFeedback(showWithdraw ? 'Withdraw closed' : 'Withdraw opened');
            }}
            className="bg-gray-800 px-6 py-3 rounded-lg font-semibold hover:bg-gray-700"
          >
            Withdraw
          </button>
        </div>

        {showDeposit && (
          <div className="mt-4 p-5 bg-gray-900/70 rounded-xl border border-cyan/30">
            <h3 className="text-lg mb-3">Deposit to SI Agent</h3>
            <p className="text-xs text-gray-400 mb-3">Tokens available on current network (includes USDC, USDT, DAI, and more stables)</p>
            <label className="block mb-1 text-sm">Asset</label>
            <select value={depositAsset} onChange={(e) => setDepositAsset(e.target.value)} className="w-full p-3 bg-gray-800 rounded mb-3 text-white">
              {availableAssets.map((asset) => (
                <option key={asset} value={asset}>{asset}</option>
              ))}
            </select>
            <input type="number" value={depositAmount} onChange={(e) => setDepositAmount(e.target.value)} placeholder={`Amount (${depositAsset})`} className="w-full p-3 bg-gray-800 rounded mb-3 text-white" />
            <div className="flex gap-2">
              <button type="button" onClick={() => { setShowDeposit(false); setFeedback('Deposit cancelled'); }} className="flex-1 bg-gray-700 py-2 rounded">Cancel</button>
              <button type="button" onClick={() => { setShowDeposit(false); setFeedback(`Deposit of ${depositAmount || '0'} ${depositAsset} confirmed (demo)`); setDepositAmount(''); }} className="flex-1 bg-cyan text-navy py-2 rounded font-semibold">Confirm</button>
            </div>
          </div>
        )}

        {showWithdraw && (
          <div className="mt-4 p-5 bg-gray-900/70 rounded-xl border border-gray-700">
            <h3 className="text-lg mb-3">Withdraw from SI Agent</h3>
            <input type="number" value={withdrawAmount} onChange={(e) => setWithdrawAmount(e.target.value)} placeholder="Amount" className="w-full p-3 bg-gray-800 rounded mb-3 text-white" />
            <div className="flex gap-2">
              <button type="button" onClick={() => { setShowWithdraw(false); setFeedback('Withdraw cancelled'); }} className="flex-1 bg-gray-700 py-2 rounded">Cancel</button>
              <button type="button" onClick={() => { setShowWithdraw(false); setFeedback(`Withdraw of ${withdrawAmount || '0'} confirmed (demo)`); setWithdrawAmount(''); }} className="flex-1 bg-cyan text-navy py-2 rounded font-semibold">Confirm</button>
            </div>
          </div>
        )}
      </div>

      <div className="bg-gray-900/50 p-5 rounded-xl border border-gray-800 mb-6">
        <h2 className="text-lg mb-3">Performance (30d) — Demo</h2>
        <ResponsiveContainer width="100%" height={200}>
          <LineChart data={mockPerformance}>
            <CartesianGrid strokeDasharray="3 3" stroke="#374151" />
            <XAxis dataKey="day" stroke="#9ca3af" fontSize={12} />
            <YAxis stroke="#9ca3af" fontSize={12} />
            <Tooltip contentStyle={{ backgroundColor: '#1f2937', border: '1px solid #374151' }} />
            <Line type="monotone" dataKey="value" stroke="#00f0ff" strokeWidth={2} dot={{ fill: '#00f0ff' }} />
          </LineChart>
        </ResponsiveContainer>
      </div>

      <div className="bg-gray-900/50 p-5 rounded-xl border border-gray-800">
        <h2 className="text-lg mb-3">Activity Log</h2>
        <div className="space-y-3">
          {mockActivity.map((item, i) => (
            <div key={i} className="border-b border-gray-800 pb-2">
              <p className="text-xs text-gray-400">{item.time}</p>
              <p className="font-medium text-sm">{item.action}</p>
              <p className="text-xs text-gray-300">{item.detail}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
