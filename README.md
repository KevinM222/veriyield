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

## Beta disclaimer

`NEXT_PUBLIC_BETA_DISCLAIMER` controls the "Beta: use at your own risk" banner and the first-deposit acknowledgement. Change only this environment variable; no code change is needed to turn it off.

- `auto` (default when unset): shown on mainnet chains, on the Solana mainnet dashboard, and when no wallet is connected. Hidden on testnets such as Base Sepolia.
- `on`: shown everywhere.
- `off`: hidden everywhere.

The acknowledgement is stored in localStorage per wallet address. It disables Deposit until checked, and never blocks Withdraw.

## Network menu testnets

The RainbowKit network menu always lists Base, Ethereum, Arbitrum, Optimism, Polygon, Avalanche, Robinhood Chain and Base Sepolia, in that order. New EVM testnets (Ethereum Sepolia, Arbitrum Sepolia, OP Sepolia, Avalanche Fuji, Polygon Amoy) are appended after Base Sepolia automatically, driven by `contracts/deployments/index.json`, which is read at build time.

A testnet joins the menu on the next deploy after its index row has all of the following:

- `type` is `evm`
- `status` is `deployed` or `live`
- a real `vault` address (or `addresses.vault`), not the zero address
- it is not retired

The build sends the browser only the selected testnets and their plain https RPC URLs. RPC URLs with a username, a password, a query string or a fragment are dropped; the testnet still appears and uses its default RPC if no backup remains.

When the Vault bot marks a deployed testnet stack in `index.json`, no app change is needed. The menu order of newly added testnets is fixed: Ethereum Sepolia, Arbitrum Sepolia, OP Sepolia, Avalanche Fuji, Polygon Amoy.

To keep a live testnet out of the menu because it is not needed for testing, use either opt-out:

- add `"menu": false` to that chain's row in `index.json`, or
- add its chain ID to `MENU_OPT_OUT_CHAIN_IDS` in `app/menuTestnets.js`.

The dashboard's vault actions still work only on Base Sepolia. On a newly listed testnet, the vault panel shows the existing "Choose Base Sepolia in the network menu." state, and the portfolio shows the existing unsupported-network message.
