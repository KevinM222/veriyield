# VeriYield

**Verified SI Agents for Multi-Chain Yield**

Autonomous Super Intelligence agents that manage capital with Chainlink-verified data, on-chain guardrails, and cross-chain execution via CCIP.

## Branding
- Tagline: Verified SI Agents for Multi-Chain Yield
- Positioning: Chainlink-secured SI agents for autonomous multi-chain yield optimization.

## Features Implemented
- Dark theme dashboard
- RainbowKit wallet connect (wagmi)
- Performance chart (Recharts)
- Activity log with reasoning
- Deposit / Withdraw modals
- Guardrail settings UI
- ERC-4626 vault scaffold with Chainlink CRE / for Agents points

## Tech Stack
- Next.js 14 (App Router)
- Tailwind CSS
- RainbowKit + wagmi + viem
- Recharts
- Solidity (OpenZeppelin ERC-4626)

## Getting Started
```bash
npm install
npm run dev
```

Replace `YOUR_WALLETCONNECT_PROJECT_ID` in `app/providers.js` with a real ID from https://cloud.walletconnect.com

## Deployment
Deployed via Vercel from GitHub.

## Next
- Full vault deployment on Base
- Real Chainlink for Agents skills integration
- Live data feeds
