# Chainlink CCIP and Data Streams: design notes for VeriYield

**DESIGN ONLY. Nothing here is built, deployed or sent.** VeriYield does not move funds cross-chain today. This
document says what CCIP would involve if it ever needs to, and what a CRE monitor for it would read. No contract, key
or transaction is part of this change. Facts were checked against the official docs on 3 Dec 2026 and each carries its
source URL. Anything marked **(unverified)** is a design assumption, not a documented fact.

Chains in scope: Ethereum, Base, Arbitrum One, OP Mainnet (the four EVM chains the CRE monitor already reads).

## 1. What CCIP is now (CCIP 2.0)

- A **lane** is a configured route from a source chain to a destination chain. A message goes Send -> Verify -> Index ->
  Execute. Verification is done by **Cross-Chain Verifiers (CCVs)**; every lane runs a default **Committee Verifier**
  network of 16 independent node operators, and additional CCVs can be added. Execution on the destination is
  permissionless (the Chainlink executor is the default, anyone can deliver). The Router address stays fixed across
  upgrades while OnRamp/OffRamp contracts can be swapped behind it.
  Source: https://docs.chain.link/ccip/concepts/architecture/overview
- The **RMN contract** (an `RMNProxy` plus an implementation) holds a registry of "cursed" subjects, typically chain
  selectors. When a subject is cursed the affected operations revert; it is an emergency stop that the Router, OnRamp,
  OffRamp, token pools and CCVs check.
  Source: https://docs.chain.link/ccip/concepts/architecture/overview (RMN Contract)
- Limits: message `data` up to 32 KB, **1 token transfer per message**, token-pool execution gas limit 90,000, message
  execution gas limit 15M on Arbitrum, Base and Ethereum (6M on Unichain).
  Source: https://docs.chain.link/ccip/evm/service-limits

## 2. Lanes among the four chains (verified from the CCIP Directory)

All 12 directed lanes exist and are v2.0.0 (OnRamp/OffRamp). Routers are v1.2.0. Data was read from the directory pages:
https://docs.chain.link/ccip/directory/mainnet/chain/mainnet (Ethereum),
https://docs.chain.link/ccip/directory/mainnet/chain/ethereum-mainnet-base-1,
https://docs.chain.link/ccip/directory/mainnet/chain/ethereum-mainnet-arbitrum-1,
https://docs.chain.link/ccip/directory/mainnet/chain/ethereum-mainnet-optimism-1.

| Chain | CCIP chain selector | Router (v1.2.0) | RMN proxy | Token Admin Registry |
| --- | --- | --- | --- | --- |
| Ethereum | `5009297550715157269` | `0x80226fc0Ee2b096224EeAc085Bb9a8cba1146f7D` | `0x411dE17f12D1A34ecC7F45f49844626267c75e81` | `0xb22764f98dD05c789929716D677382Df22C05Cb6` |
| Base | `15971525489660198786` | `0x881e3A65B4d4a04dD529061dd0071cf975F58bCD` | `0xC842c69d54F83170C42C4d556B4F6B2ca53Dd3E8` | `0x6f6C373d09C07425BaAE72317863d7F6bb731e37` |
| Arbitrum One | `4949039107694359620` | `0x141fa059441E0ca23ce184B6A78bafD2A517DdE8` | `0xC311a21e6fEf769344EB1515588B9d535662a145` | `0x39AE1032cF4B334a1Ed41cdD0833bdD7c7E7751E` |
| OP Mainnet | `3734403246176062136` | `0x3206695CaE29952f4b0c22a169725a865bc8Ce0f` | `0x55b3FCa23EdDd28b1f5B4a3C7975f63EFd2d06CE` | `0x657c42abE4CD8aa731Aec322f871B5b90cf6274F` |

The Committee Verifier address is `0x2CaAfd3B4Cf606220580c885Bd2B448FB93dC03b` on all four. Fee tokens: LINK, WETH and
the native gas token on all four, plus GHO on Ethereum, Base and Arbitrum (not OP Mainnet).
Source: the directory pages above.

OnRamps (the same OnRamp serves every lane out of a chain) and the OffRamp the directory lists next to it on the same lane entries, v2.0.0 (the OffRamp column is how the directory presents it; confirm which side it belongs to on a block explorer before relying on it):

| Source | OnRamp | OffRamp |
| --- | --- | --- |
| Ethereum | `0xc3423F3FB30857D9C14717b119884b1B63d250b7` | `0x408428bca0e24A25ac8baAc1b70f64AF257717c3` |
| Base | `0xF75bf16b03aaE98677926F0987F195A2153996B9` | `0x16E577f1724AE2598F9b43a52C19E6f67eE13808` |
| Arbitrum One | `0x7B73923E101950eFe098C2Eca74C8320b2813f48` | `0xD4ad79ed3372460F1e63Feb8fC41C3b757198C6e` |
| OP Mainnet | `0xcBfaAbCb95358817d2FE859f1ca223Cf83FaE199` | `0x4Ef20b2071ecc7653d5Ba12e758383d1542cFD90` |

**On-chain cross-check (3 Dec 2026, read-only `eth_call`, no transactions):** `Router.isChainSupported(selector)` on each of
the four Routers returned `true` for all three peers, so all 12 directed lanes are live, not just listed.

Tokens listed per lane in the directory include USDC on every one of the 12 lanes and USDT on the Base/Ethereum/Optimism
pairs. The Ethereum<->Base lane lists 100 tokens, the Arbitrum->Optimism lane 19.
**These addresses will change on upgrades. Do not hard-code them in a contract; re-read the directory** (and, once a
monitor exists, `verify:sources` should re-check them, section 6).

## 3. Token pools, USDC and rate limits

- A **token pool** is a per-token contract on each chain: `lockOrBurn` on the source (callable only by the OnRamp) and
  `releaseOrMint` on the destination (only the OffRamp). Four mechanisms exist: burn-and-mint, lock-and-mint,
  burn-and-unlock, lock-and-unlock. The **Token Admin Registry** maps each CCIP token to its admin and active pool.
  Source: https://docs.chain.link/ccip/concepts/cross-chain-token/evm
- **Native USDC** transfers use Circle's CCTP when both chains support it: USDC is burned on the source chain and minted
  on the destination, with a CCTP Verifier checking Circle's attestation in addition to the default Committee Verifier.
  Source: https://docs.chain.link/ccip/tutorials/evm/usdc
- **Rate limits** are token-bucket limits (max capacity = per-transaction cap, refill rate = sustained throughput), set on
  the source pool (outbound) and destination pool (inbound), per lane, and separately for standard vs
  Faster-Than-Finality transfers. "If a rate limit is not enabled on the pool, transfers are unlimited."
  Source: https://docs.chain.link/ccip/concepts/cross-chain-token/evm (Token Pool Rate Limits)
- **What the directory shows today** (read 3 Dec 2026, token amounts in the token's base unit):
  - **USDC on all 12 lanes: outbound and inbound rate limiter `isEnabled: false`, capacity 0, rate 0.** The directory does
    not show a CCIP-pool limit for USDC. Do not read that as "unlimited for real": the CCTP path has its own constraints
    that the directory does not show; confirm with Circle/Chainlink before sizing any transfer.
  - WETH (18 dec): Ethereum->Base outbound capacity 90.75 WETH, refill 0.025208333 WETH/s (about 90.75 per hour); inbound
    capacity 100.83 WETH, refill 0.028008333 WETH/s.
  - GHO (18 dec): 5,000,000 GHO capacity, refill 1,000 GHO/s on every lane among Ethereum, Base and Arbitrum (OP Mainnet has no GHO).
  - LINK Ethereum<->Base: capacity 50,000 LINK, refill 13.88 LINK/s.
  Source: the four directory pages in section 2 (the `rateLimiterConfig` of each lane's supported tokens).
- Pools expose read-only getters for the current bucket per remote chain selector, e.g.
  `getCurrentInboundRateLimiterState(uint64)` / `getCurrentOutboundRateLimiterState(uint64)`, returning a TokenBucket
  (enabled, capacity, rate, current tokens, last refill).
  Source: https://docs.chain.link/ccip/v1/concepts/rate-limit-management/inspect-current-rate-limits (a **v1** page;
  verify the getter names on the deployed v2.0 pool before relying on them **(unverified for v2.0 pools)**).

## 4. Fee model

Fee = Executor fee + CCV fee + Token pool fee + CCIP network fee, quoted at send time by `getFee()` and paid at
`ccipSend`. Fees are added on top of the transferred amount (send $100, fee $0.50, pay $100.50, receive $100).
You are billed for the `gasLimit` you set, not the gas used; unused gas is not refunded.
Source: https://docs.chain.link/ccip/billing (the page's canonical URL is https://docs.chain.link/ccip/concepts/fees-and-billing).

CCIP network fee table for token transfers (LINK / other fee token), "subject to change" per the docs:

| Source -> Destination | LINK | Other fee token |
| --- | --- | --- |
| Ethereum -> Base / Arbitrum / OP (not Ethereum or Solana) | $0.45 | $0.50 |
| Not Ethereum -> Ethereum (e.g. Base -> Ethereum) | $1.35 | $1.50 |
| Not Ethereum -> not Ethereum or Solana (e.g. Base -> Arbitrum) | $0.225 | $0.25 |

Source: https://docs.chain.link/ccip/billing. Add the destination-chain execution gas (can dominate on Ethereum), any CCV
fee (the default Chainlink-operated CCV currently charges none), and any token pool fee (set by the token pool owner;
the CCTP route can deduct its own fee from the USDC).
`Router.getFee(destChainSelector, message)` returns the quote and `Router.isChainSupported(selector)` tells whether a
destination is supported. Source: https://docs.chain.link/ccip/evm/api-reference/v2.0.0/i-router-client

A cheap rebalance rule of thumb that follows from the table: moving USDC Base -> Ethereum costs the highest protocol fee
($1.35 to $1.50 plus Ethereum gas), Ethereum -> L2 and L2 -> L2 are much cheaper. Any real decision needs a live
`getFee` quote, not this table.

## 5. Security considerations

From https://docs.chain.link/ccip/concepts/best-practices/evm unless stated otherwise:

- On the **sender**: only allow trusted destination chains before `ccipSend`.
- On the **receiver** (`ccipReceive`): check the source chain selector, the sender address and that `msg.sender` is the
  Router. Decouple message reception from business logic so a failing action does not strand the message.
- Set `extraArgs.gasLimit` deliberately (too low fails execution, too high is not refunded).
- Soak-test within the directory's service limits and rate limits; "create your own monitoring alerts based on
  deviations from normal activity".
- Token administration: monitor token admins, token pool owners and rate-limit admins; delegate the **rate limit admin**
  role instead of giving full owner rights; use multisig and hardware wallets for owner keys.
- Liquidity (lock-and-unlock pools): compute the time to deplete the lockbox at max-capacity transfers and alert at low
  thresholds (the docs suggest 50 % warning, 30 % critical).
- RMN: a cursed chain selector stops transfers on the affected lanes (section 1).
- Private/permissioned networks depend on one RPC provider and can be manipulated by it; use more conservative rate limits
  there. None of the four chains here is in that category. Source: https://docs.chain.link/ccip/evm/service-limits
- Chainlink's disclaimer: CCIP behaviour depends on integrator and token issuer configuration, CCVs may be run by third
  parties, and each integrator must audit and test. Source: https://docs.chain.link/ccip/evm/service-limits
- VeriYield-specific: a vault is only as safe as its pool and receiver allowlists. A cross-chain feature would be a new
  trust boundary and would need its own contract audit before any mainnet value. Out of scope for this PR.

## 6. What a CRE monitor for CCIP would read (design; not implemented)

CRE can read EVM chains (see `cre/README.md`); no CCIP-specific capability is documented, so these are plain
`callContract` reads batched through Multicall3, like the existing profiles. Budget: 15 EVM reads per run, so **one
multicall per chain (4 reads)** fits.

| Check | Read | Fail severity | Basis |
| --- | --- | --- | --- |
| Lane live | `Router.isChainSupported(destSelector)` for each of the 3 peers, per chain | critical | https://docs.chain.link/ccip/evm/api-reference/v2.0.0/i-router-client |
| Directory drift | Router / OnRamp / OffRamp / RMN addresses in config vs the directory page (add to `verify:sources`, off-chain) | warning | directory pages, section 2 |
| Chain not cursed | RMN proxy curse status for each peer selector **(function name to be confirmed in the RMN API reference; unverified)** | critical | https://docs.chain.link/ccip/concepts/architecture/overview |
| Fee drift | `Router.getFee` for a fixed reference message vs a stored band (needs a receiver address only for the quote) | warning | https://docs.chain.link/ccip/billing |
| Rate-limit headroom | pool `getCurrent*RateLimiterState(remoteSelector)` for the USDC pool: alert when tokens in bucket < N times VeriYield's largest planned transfer | warning | rate-limit docs above **(getter names unverified for v2.0)** |
| Pool registered | Token Admin Registry points USDC at the expected pool (`getPool(token)`) **(unverified name)** | critical | https://docs.chain.link/ccip/concepts/cross-chain-token/evm |

In-flight message tracking (stuck or manually-executable messages) is not a CRE read: use CCIP Explorer
(https://ccip.chain.link) and the CCIP APIs/SDK referenced in the CCIP docs (https://docs.chain.link/ccip). A CRE
workflow could call an HTTP API through its HTTP capability (https://docs.chain.link/cre) but the CCIP API's
shape was not verified here.

Effort if Kevin approves: about the same as the Solana profile (config schema + decoder + tests + handler tests + docs),
roughly one PR. Not started because no VeriYield feature needs cross-chain yet.

## 7. Data Streams: feasibility, cost and credentials

Data Streams is Chainlink's **pull-based, low-latency** oracle: you fetch signed reports over REST or WebSocket and can
verify them onchain against a verifier proxy contract.
Source: https://docs.chain.link/data-streams/architecture

- **Credentials:** every request needs an API key (a UUID "username"), a timestamp and an HMAC-SHA256 signature made with
  the secret; the SDKs (Go, Rust, TypeScript) do this for you; the Discovery endpoint needs no authentication.
  Source: https://docs.chain.link/data-streams/reference/data-streams-api/authentication
- **Cost:** the sign-up guide says "All Data Streams subscriptions are paid. There is no free account tier", billed in
  30-day cycles through Stripe, via the self-service portal at app.chain.link (needs the Data Streams Admin role).
  Source: https://docs.chain.link/data-streams/sign-up. The billing page, however, says "Contact us to learn more about
  Mainnet pricing and subscription options" and that the per-verification model is deprecated
  (https://docs.chain.link/data-streams/billing). **The docs disagree on whether pricing is self-serve or sales-led; no
  price is published in either page.** Treat cost as unknown until Kevin checks the portal.
- **Networks:** verifier proxies exist on many chains for onchain verification, and Solana has an onchain and an offchain
  verification path (https://docs.chain.link/data-streams/supported-networks,
  https://docs.chain.link/data-streams/reference/data-streams-api). The older Chainlink-Automation "Streams Trade" flow is
  described as being deprecated in favor of CRE (https://docs.chain.link/data-streams/architecture).
- **Fit for VeriYield today: not needed.** The monitors check stablecoin pegs, vault accounting and sequencer health at
  15-minute to hourly cadence; Data Feeds heartbeats of 180 s to 86,400 s are enough. Data Streams matters for
  sub-second trading, liquidations or derivatives. It also needs a paid subscription and a secret, which this repo's
  rules (no secrets, no spend) do not allow us to create. A CRE workflow could in principle call it over HTTP with the
  HMAC headers, but that needs the key in CRE secrets and HMAC-SHA256 support inside the workflow runtime
  **(unverified; not tested)**. Recommendation: do not pursue unless a feature needs sub-minute prices.

## 8. CCIP 2.0 notes

Design only. No CCIP client, key, or transaction is added here. Pages below were opened on docs.chain.link on 28 Dec 2026.

- **CCIP REST API.** JSON API at `https://api.ccip.chain.link/v2` for message status, lane latency, and intent quotes. Most endpoints are public; intent endpoints may require an `x-api-key`. Source: https://docs.chain.link/ccip/tools/api
- **TypeScript SDK.** `@chainlink/ccip-sdk` (Node.js v20+) connects with an RPC URL, tracks messages, quotes fees, and can send or manually execute when a wallet is supplied. Source: https://docs.chain.link/ccip/tools/sdk
- **CLI.** `@chainlink/ccip-cli` tracks a message (`show` is the default), estimates fees with `--only-get-fee`, and can send or manually execute. Source: https://docs.chain.link/ccip/tools/cli
- **Compliance.** CCIP 2.0 can attach Chainlink ACE policies to token pools through `AdvancedPoolHooks` (`preflightCheck` on the source, `postflightCheck` on the destination). Token developers who enable those hooks own the Policy Engine and policy quality. Sources: https://docs.chain.link/ccip/overview, https://docs.chain.link/ccip/concepts/cross-chain-token/advanced-pool-hooks, https://docs.chain.link/ace/guides/policy-manager/ccip-token-pools, https://docs.chain.link/ccip/concepts/service-responsibility
- **Settlement speed.** Default CCIP 2.0 waits for full source-chain finality. Faster-Than-Finality (FTF) is opt-in: the sender requests a lower confirmation depth, and the lane, token pool, CCVs, and executor must all allow it. FTF carries reorg risk and can use a separate rate-limit bucket and fee. Sources: https://docs.chain.link/ccip/overview, https://docs.chain.link/ccip/tools/sdk/guides/ftf, https://docs.chain.link/ccip/concepts/cross-chain-token/overview, https://docs.chain.link/ccip/concepts/service-responsibility

VeriYield still has no cross-chain transfer path. These notes do not authorize building one.

## 9. Recommendation

1. Keep monitoring only; CCIP and Data Streams are not blocked on anything in this repo and are not needed by a shipped
   feature.
2. If cross-chain USDC is ever wanted, start with CCIP's CCTP-based USDC lanes (section 3) between Base and the chain
   with the best Aave USDC rate (the six-chain monitor already reports it), and build the section 6 monitor first, in
   read-only form, before any contract is written.
3. Re-verify every address in section 2 against the directory at that time.
