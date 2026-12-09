# V2 health check

`script/check-v2-health.sh` is a read-only check of the live Base Sepolia v2 deployment. It uses `cast` against `BASE_SEPOLIA_RPC_URL` (default `https://sepolia.base.org`). It does not sign, broadcast, or read a private key, and it does not read or write `deployments/base-sepolia.json`.

The script refuses every chain id other than 84532 and exits before the other checks. Each later item prints `PASS`, `WARN`, or `FAIL`. `WARN` does not change the exit code. Any `FAIL` makes the process exit non-zero. `SKIP` is only the VaultLens path.

```bash
cd contracts
./script/check-v2-health.sh
```

`cast` and `python3` must be on `PATH`. Python is used for integers that do not fit in a shell word (Chainlink round ids) and for the timelock admin log walk.

## What it checks

- Code is present at the v2 vault, strategy, hook, guardian module, allocator guard, reporter, role manager, both timelocks, the migrator, and the v1 keeper.
- USDC/USD `latestRoundData`: answer is positive, the round is complete (`roundId != 0` and `answeredInRound >= roundId`), and `updatedAt` is not zero or in the future. Age above 24h (`86400s`) is `WARN`. Age above the hook's 25h stale limit (`90000s`, `BaseConstants.STALENESS`, strict `>`) is `FAIL`. The hook's `priceFeed()` must be this feed.
- v1 and v2 `totalAssets`, `totalSupply`, `pricePerShare`, and `maxDeposit(address(0))`. A launch pause or an unexpired `pausedUntil` is `WARN`. `isShutdown()` (or `shutdown()` when that is the exposed getter) true is `FAIL`. A vault that exposes neither is `WARN`.
- v2 hook `cap()`, and whether that value is the $50,000 plan launch cap (`50_000e6`). The configured number is reported either way. Sepolia is deployed with the testnet cap, so a mismatch is not a failure. `deposit_limit()` is reported when the vault exposes it.
- v2 strategy is the vault's `strategy()` and has a non-zero `strategies` activation, plus strategy `totalAssets` and vault `current_debt`. Strategy `isShutdown()` true is `WARN`.
- Both timelocks: `getMinDelay` of 60s. Any other delay is `WARN`. Owner (temporary SEC) and the temporary second proposer (CL) hold `PROPOSER_ROLE`, `EXECUTOR_ROLE`, and `CANCELLER_ROLE`. The deployer holds none of those and does not hold `DEFAULT_ADMIN_ROLE`. `EXECUTOR_ROLE` is not granted to the zero address.
- `DEFAULT_ADMIN_ROLE` is held only by the timelock itself. OpenZeppelin `AccessControl` cannot list members, so the script reads `RoleGranted` / `RoleRevoked` for that role from each timelock's creation block through the latest block, on the same RPC, and checks `hasRole` for the timelock and for the known signers. A public endpoint that caps `eth_getLogs` is walked in chunks. On `https://sepolia.base.org` the walk is a few thousand requests and finishes in under a minute.
- Role manager `OWNER()` is TL72, `vault.role_manager()` is the v2 role manager, and that manager's `vault()` is v2.
- `GuardianModule.OWNER_SAFE()` is the temporary SEC address. The value is printed either way.
- Migrator `v1`, `v2`, and `asset` match the two vaults and their shared asset. The migrator's asset balance and both share balances are 0.
- The keeper's `guard()` is the v1 allocator guard, and that guard's `allocators(keeper)` is true.
- ETH balances of the temporary SEC, CL, and guardian signers. Zero is `PASS`. Any balance is `WARN` (expected 0 until rotation).
- `VaultLens`, if `VERIYIELD_VAULT_LENS` is set and that address has code: `LAUNCH_CAP`, `snapshot`, `apy`, and `userView`. It is not deployed. Leave the variable unset and the script prints `SKIP`.

## Addresses

| Role | Address |
| --- | --- |
| v2 vault | `0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0` |
| v2 strategy | `0xF601913951B09889067BaDC2ebD582ec9366db46` |
| v2 hook | `0x8E9EE4FB5Df8896CAb08fef0052BAbDC9F3c18b7` |
| v2 guardian module | `0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD` |
| v2 allocator guard | `0xad43fbe4e03a87db6f4e741eb7a89b0b8ece2aae` |
| v2 reporter | `0x0d0eed81ade020a29eb483d660d73162f5ba550f` |
| v2 role manager | `0x8D81219A877117A613F2Ce6aF68EF843cF1de325` |
| Timelock 48 | `0xf0039755b96FC96351C2C8e6637d0De0958fFeCa` |
| Timelock 72 | `0xCb417C1Fd988f13b82202dcA146A2f3c03a768c2` |
| Migrator | `0xDe26205a831414cd11e2d94FE58daff629c1b848` |
| v1 vault | `0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2` |
| v1 keeper | `0x50fbcf3d2BF63C923b8f710A82AA919714B06513` |
| v1 allocator guard | `0xc0ce57d45B5028fA982ddd9683069F5830b711E5` |
| USDC/USD feed | `0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165` |
| Temporary SEC (owner) | `0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2` |
| Temporary CL (proposer 2) | `0x76360B6e54132e35F009BA5C9467221093b33f75` |
| Deployer | `0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5` |
| Guardian | `0xb1d573Af3cD813530858E675a977DC9D29E51d89` |
