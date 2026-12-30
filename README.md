# VeriYield

**Verified SI Agents for Multi-Chain Yield**

Preview, not yet live. Planned autonomous Super Intelligence agents to manage capital with Chainlink-verified data, on-chain guardrails, and cross-chain execution via CCIP.

## Branding
- Tagline: Verified SI Agents for Multi-Chain Yield
- Positioning: Preview, not yet live. Planned Chainlink-secured SI agents for autonomous multi-chain yield optimization.

## Features Implemented
- Dark theme dashboard
- RainbowKit wallet connect (wagmi)
- Performance chart (Recharts)
- Activity log with reasoning
- Deposit / Withdraw modals
- Guardrail settings UI
- Yearn v3.1.1 USDC vault contracts under `contracts/` (Base fork tests only; not wired to the UI)

## Tech Stack
- Next.js 14 (App Router)
- Tailwind CSS
- RainbowKit + wagmi + viem
- Recharts
- Solidity (Yearn v3.1.1 vault + OpenZeppelin v5), Foundry

## Getting Started
```bash
npm install
npm run dev
```

Set `NEXT_PUBLIC_WC_PROJECT_ID` in `.env.local` (see `.env.example`) to a project ID from https://dashboard.reown.com. The app reads that env var in `app/providers.js`. Do not commit the ID.

## Deployment
Deployed via Vercel from GitHub.

## Next
- Vault source is in `contracts/` and is tested on a Base fork only. No live deploy yet.
- Solana USDC vault program is in `programs/veriyield-vault`. Build with `npm run build:vault` and test with `npm run test:vault`. No live deploy yet.
- Real Chainlink for Agents skills integration
- Live data feeds
