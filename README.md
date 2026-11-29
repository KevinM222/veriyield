# VeriYield

**Verified SI Agents for Multi-Chain Yield**

Autonomous Super Intelligence agents that manage capital with Chainlink-verified data, on-chain guardrails, and cross-chain execution via CCIP. (Preview, not yet live.)

## Branding
- Tagline: Verified SI Agents for Multi-Chain Yield
- Positioning: Chainlink-secured SI agents for autonomous multi-chain yield optimization. (Preview, not yet live.)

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

Set `NEXT_PUBLIC_WC_PROJECT_ID` in `.env.local` (see `.env.example`) to a project ID from https://dashboard.reown.com. The app reads that env var in `app/providers.js`. Do not commit the ID.

## Deployment
Deployed via Vercel from GitHub.

## Next
- Full vault deployment on Base
- Real Chainlink for Agents skills integration
- Live data feeds
