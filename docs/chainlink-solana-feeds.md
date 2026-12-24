# Chainlink Data Feeds on Solana: verified feeds and the VeriYield read-only monitor

Status: **implemented as a read-only CRE profile (`solana-settings`), simulation-only, never deployed.**
Everything below was checked on 3 Dec 2026. Each claim carries its source URL. Where the docs and the chain
disagree, the doc says so and says which one this repo trusts and why.

Nothing here signs, sends or funds anything. No keys, no secrets, no `app/` changes.

## 1. Short answers

| Question | Answer | Source |
| --- | --- | --- |
| Does CRE support Solana reads? | **Yes.** Solana Mainnet and Devnet: read, write, log trigger, CLI/SDK v1.33.0+. Mainnet chain selector `124615329519749607`. | https://docs.chain.link/cre/supported-networks-ts |
| Which SDK call reads accounts? | `SolanaClient.getAccountInfoWithOpts` (one account) and `getMultipleAccountsWithOpts` (batched). Commitments: finalized / confirmed / processed. | https://docs.chain.link/cre/reference/sdk/solana-client-ts and https://docs.chain.link/cre/guides/workflow/using-solana-client/onchain-read-ts |
| Is there an official **SOL / USD** feed on Solana mainnet? | **Yes**, 8 decimals, 180 s heartbeat, 0.5 % deviation threshold. | https://reference-data-directory.vercel.app/feeds-solana-mainnet.json (the data behind https://docs.chain.link/data-feeds/price-feeds/addresses?network=solana) |
| Is there an official **USDC / USD** feed on Solana mainnet? | **No.** The Solana mainnet list has 14 feeds and USDC / USD is not one of them (see the table below). The list does include USD stablecoin-related feeds: EURC / USD, OUSD / USD, USDAI / USD and three exchange-rate feeds. | same JSON |
| Can `cre workflow simulate` run a Solana workflow here? | **No, not under this repo's rules.** The docs and CLI require `CRE_SOLANA_PRIVATE_KEY`, a funded 64-byte keypair, "for every Solana simulation, including a read-only workflow". Creating or funding a key is forbidden here. | https://docs.chain.link/cre/guides/workflow/using-solana-client/onchain-read-ts (Prerequisites and Step 4); CLI v1.42.0 error text reproduced in the PR |

So: the code exists and is tested, but its end-to-end CRE simulation is a documented blocker. It is covered by
the SDK's own `SolanaMock` test runtime plus a live read-only harness that runs the same pure code
(`npm run solana:live`).

## 2. Every official Solana mainnet feed (14)

From https://reference-data-directory.vercel.app/feeds-solana-mainnet.json, fetched 3 Dec 2026. "Price account" is the
`transmissionsAccount` (what you read for the answer). "Aggregator" is the `contractAddress` (the OCR2 configuration
account: it holds oracle peer ids, not the price). All feeds are owned by the Store program (section 3).

| Feed | Price account (Transmissions) | Aggregator (OCR2 config) | Dec | Heartbeat | Deviation % |
| --- | --- | --- | --- | --- | --- |
| BTC / USD | `Cv4T27XbjVoKUYwP72NQQanvZeA7W4YF9L4EnYT9kx5o` | `4NSNfkSgEdAtD8AKyyiu7QsavyR3GSXLXecwDEFbZCZ3` | 8 | 180 s | 0.5 |
| **SOL / USD** | `CH31Xns5z3M1cTAbKW34jcxPPciazARpijcHj9rxtemt` | `B4vR6BW4WpLh1mFs6LL6iqL4nydbmE5Uzaz2LLsoAXqk` | 8 | 180 s | 0.5 |
| WBTC / USD | `6ZQGhGCYPySaET2ktqJ893KA8J5SmgYVUYCvR9aCdoMg` | `ENKFcRtugDBqNiY35aijHR9KwsPq95uwjjw5J6SeVVs9` | 8 | 180 s | 0.5 |
| JUP / USD | `HasZT2Yt6GqneB6b9JVqUtGYWLqMTfS6HC9dK3LYgpQH` | `Di2MLgNV6LSZKr89jSio7YW5WAERQjhU5vvG4j8MJJqc` | 8 | 180 s | 1.5 |
| JLP / USD | `AyxByfn15hAEhR4G2jR89kqEXZwbaWX4sgyTpGCxSom8` | `Daex2yfLGBTPKhjPVrLjgC84mSipZkAfn67YRdhFFbtr` | 8 | 180 s | 0.5 |
| EURC / USD | `6GAPXtBGkRY81eUPevQpyhmm6oyT7tdFnHHHLxvZ8SAT` | `5S3cJKchKbmXJiKmWeEZr4bf74kbacD1k8AyShF1qMF4` | 8 | 180 s | 0.3 |
| OUSD / USD | `B5QmDzPCyBQWR8ffwNHwWYrmFsHVBHtWtxAwqzHeYoni` | `6VVSNVELX3CnkhaLdEgr6BH8FyhFk92iighLwrfn7fMK` | 8 | 480 s | 0.5 |
| USDAI / USD | `9zHV4DyFdhMeD4fzjwnQKiopk7FNCBSJ6wyFYUcdvqD` | `21caR5qeNFVAejENco8LnXRU6bPFUkqT888PBhNrfwmN` | 8 | 600 s | 0.05 |
| Bullish BLSH | `7pvL5847JJ3WsGDZgqSamLzZYNcS7sHSekeqCgSmyQqL` | `7LTEWzMTxhEqPUqbJwcGDWNMqrnmFe9sw3AiaKVMa2PE` | 8 | 480 s | 0.5 |
| LBTC-BTC exchange rate | `J9B7zSGyq2P3yUb61DVeDKiEvcLGNM9TqeyFi8AodCDM` | `7hrKgwkCoCova8xJNLJeLduraPPvKQGLoJk1oKVLkb6C` | 8 | 180 s | 0.05 |
| SYRUPUSDC-USDC exchange rate | `CpNyiFt84q66665Kx64bobxZuMgZ2EecrhAJs1HikS2T` | `3TP6aEQ1VEt4VhwkpzccjVfvJUnvUDkziQ7pLFvZxir5` | 6 | 180 s | 0.05 |
| SOLVBTC-BTC exchange rate | `2Fe8mUyrqKrwcwUkWEpkw9GAMhXCnAHZknPu4saFxSop` | `633uH4KXaiBgy26cLW1mTkykrRMJNTG1KJz9qUeYVqDi` | 18 | 300 s | 0.01 |
| REUSD / USD exchange rate | `8jW6E21Wx3CuzoFaBquzCCh8Cji7NC7S7TAf9bwBP5pM` | `CXERq6JVJYveu5G8hVWLdaTim25kpCHSETA4ocbyaE5H` | 18 | 600 s | 0.0000001 |
| SUSDAI / USDAI exchange rate | `DXSLbLNfjYrjp4KKoDnLXT5j5Wdcr9hZCGCwpeeyDxZV` | `CrxxUvNH55XDiE3ef934bLurG2B7vvct6fYgWr7fUMeE` | 18 | 480 s | 0.05 |

Not on the list: **USDC / USD, USDT / USD, ETH / USD**. VeriYield's USDC peg checks therefore stay on the EVM chains
(Ethereum, Base, Arbitrum, Optimism, Polygon, Avalanche), where the USDC / USD feeds exist
(see `docs/cre-feeds.md`). Do not add a Solana USDC peg check unless a feed appears in that JSON; the
`solanaConfigGate` predeploy gate and the config schema both refuse an unsourced feed.

The monitor reads **SOL / USD only**, because that is the one Solana feed VeriYield's Solana bot uses (it prices SOL
and held tokens; see section 6).

## 3. The two Solana programs and a docs inconsistency

- **Store program** `HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny`: the owner of every feed's price account. The
  on-chain guide says "The program that owns the data feeds on both Devnet and Mainnet is `HEvSKof...`... the program ID
  that you use to retrieve Chainlink Price Data onchain" (https://docs.chain.link/data-feeds/solana/using-data-feeds-solana).
- **OCR2 program** `cjg3oHmg9uuPsP8D6g29NWvhySJkdYdAo9D25PRbKXJ`: owns the aggregator (`contractAddress`) accounts.
- **Inconsistency:** the off-chain guide calls `cjg3o...` the program that "owns" the data feeds, while the on-chain guide
  says `HEvSK...` (https://docs.chain.link/data-feeds/solana/using-data-feeds-off-chain vs the page above). We resolved
  it on chain: `getAccountInfo` of the SOL / USD price account `CH31Xns5...` returns owner `HEvSKof...`, and the account
  at `contractAddress` (`B4vR6BW4...`) is owned by `cjg3o...` and contains no price. The monitor reads the
  Transmissions account and requires its owner to be the Store program; the `solana:sol-usd:account` check fails
  critical otherwise. A live injection demo of both mistakes is in the PR.

## 4. Account layout the monitor decodes (fail closed)

Chainlink publishes the helper crate `chainlink_solana` (v2.0.8) with `read_feed_v2`
(https://docs.rs/chainlink_solana/2.0.8/chainlink_solana/) and the Store program source
(https://github.com/smartcontractkit/chainlink-solana/blob/develop/contracts/programs/store/src/state.rs). CRE has no
Solana feed helper, so `cre/peg-rate-verification/solana.ts` ports the read path in pure TypeScript:

| Offset | Bytes | Field | Handling |
| --- | --- | --- | --- |
| 0 | 8 | Anchor discriminator `[96,179,69,66,128,129,73,117]` | must match, else fail |
| 8 | 1 | header `version` (after the 8-byte discriminator; header = version, state, owner, proposed_owner, writer, description, decimals, ...) | must be 2 (`FEED_VERSION`), else fail |
| 9 | 1 | header `state` | informational only: it reads 1 on every live feed, so it is **not** treated as a fault |
| 106 | 32 | `description` (UTF-8, NUL padded) | compared with the configured pair (e.g. `SOL / USD`) |
| 138 | 1 | `decimals` | compared with the config |
| 143 | 4 | `latest_round_id` | must be > 0 |
| 148 | 4 | `live_length` | must be 1 (one live transmission) |
| 200 | 48 | one `Transmission`: `slot` u64, `timestamp` u32, pad, `answer` i128 LE, pad | answer must be positive and inside the price band |

Header size is 192 bytes (`HEADER_SIZE`) so the live transmission starts at 8 + 192 = 200 (crate constants above).
If a field does not match, the monitor reports a failed check and never guesses a price. The offsets were
validated against 248 bytes captured live (fixture `cre/peg-rate-verification/fixtures/real-solana.json`).

## 5. What the monitor checks (per run: 5 checks, one Solana read, one Ethereum read)

| Check | Severity on failure | What it proves |
| --- | --- | --- |
| `solana:sol-usd:account` | critical | account exists, owner is the Store program, layout/version decode |
| `solana:sol-usd:identity` | critical | on-chain description and decimals equal the config (wrong account or replaced feed) |
| `solana:sol-usd:price` | warning (asset) | answer positive and inside the 10-1000 USD sanity band |
| `solana:sol-usd:freshness` | warning | transmission timestamp within heartbeat 180 s + 120 s margin |
| `cross:sol-usd:solana-vs-ethereum-mainnet` | warning above 300 bps, critical above 1000 bps | Solana SOL / USD vs Ethereum mainnet SOL / USD proxy (`0x4ffC43a60e009B551865A93d232E33Fce9f01507`). The Ethereum side is fresh within heartbeat 86,400 s + `crossCheckStalenessMarginSeconds` 3,600 s. The Solana 120 s margin is not applied to that 24 h feed. |

Live observation (3 Dec 2026, ~3:30 PM ET): Solana 67.37 vs Ethereum 67.95, ~85-93 bps apart, which is normal: the
Ethereum feed has an 86,400 s heartbeat and only updates on its deviation threshold
(https://reference-data-directory.vercel.app/feeds-mainnet.json), so a sub-threshold gap is expected. The 300 bps
warning level leaves room for that.

Commitment is `finalized`; that is a CRE read parameter
(https://docs.chain.link/cre/reference/sdk/solana-client-ts). `confirmed` is available in the config.

## 6. Safe read-only integration design for the VeriYield Solana bot (design only, `app/` not touched)

Facts about the app from reading the repo (not edited): `app/api/solana-prices/route.js` + `app/solana/_lib/priceSource.js`
fetch USD prices from Jupiter Price API v3 (host `api.jup.ag`), and `app/api/solana-rpc/route.js` is a server-side
JSON-RPC proxy that allows only `getBalance` and `getTokenAccountsByOwner`. The signing design says the confirm step
stays closed if the displayed price is missing or stale (`docs/solana-deposit-design.md`, "Slippage and price checks").

Proposal, if Kevin wants it (each step is read-only; nothing signs or sends):

1. **Second opinion, not a replacement.** Read the SOL / USD Transmissions account through the same server RPC proxy
   and compare it with the Jupiter price. Show Jupiter as today; use Chainlink only to flag disagreement. Requires
   allowlisting `getAccountInfo` for exactly one address (`CH31Xns5...`) in the proxy: an `app/` change, so not done here.
2. **Reuse the tested decoder.** `solana.ts` is pure TypeScript with no SDK imports. Copy it (or move it to a shared
   package) instead of writing a new parser. It already refuses wrong owner, wrong version, wrong description/decimals,
   non-positive answers and stale rounds.
3. **Guard rails for a future signing release.** Block the confirm step when the Chainlink round is older than
   300 s, when the two prices differ by more than a configured bps, or when either read fails.
4. **No USDC peg on Solana from Chainlink.** Keep USDC peg monitoring on EVM feeds (section 2).
5. **Keep CRE out of the user path.** The CRE profile is a monitor (alerts for operators). The bot should read the
   account directly; CRE is not on the request path.

## 7. How to run it

```bash
cd cre/peg-rate-verification
npm run solana:live                         # live, read-only, same pure code; exits 0 / 1 (warning) / 2 (critical)
npm run solana:live -- --json
npm run solana:live -- --config /tmp/x.json # local failure-injection copy
npm run verify:sources                      # also checks the Solana accounts, program id and cross-check proxy
bun test ./handler_spec.ts                  # CRE SDK SolanaMock + EvmMock handler tests
```

The real CRE simulation would be `cre workflow simulate peg-rate-verification --target solana-settings`, which needs
`CRE_SOLANA_PRIVATE_KEY` pointing at a funded account (https://docs.chain.link/cre/guides/workflow/using-solana-client/onchain-read-ts).
If Kevin ever chooses to provide a throwaway, funded **devnet** key out of band, the target is ready for it; the
profile would need devnet feed addresses (the committed config is mainnet). That decision and that key are not part of
this change.

## 8. Remaining risks

- The 300 bps cross-check warning is a judgment call; tune after a week of runs.
- Public RPCs (`solana-rpc.publicnode.com`) are rate-limited and unauthenticated. Fine for a monitor, not for a product.
- The account layout is a port of Chainlink's helper crate. If Chainlink bumps the feed version the monitor will fail
  closed (a loud critical `account` check), which is intended.
- CRE's Solana capability is newer than its EVM one (CLI 1.33+); handler tests use the SDK mock, not a real DON.
