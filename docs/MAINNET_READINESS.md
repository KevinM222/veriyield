# Mainnet readiness

Kevin's sequence as of 29 Dec 2026: build and test everything on testnet, then the mainnet deploy, then a full internal audit, then a paid external audit. Nothing in this checklist broadcasts, signs, or reads a private key. Kevin decides when a gate is closed. The script below only reports what a deployment currently does. No gate code is audit-gated.

The six EVM mainnets are Ethereum (1), Base (8453), Arbitrum (42161), OP (10), Polygon (137), and Avalanche (43114). Testnets are Base Sepolia (84532), Arbitrum Sepolia (421614), OP Sepolia (11155420), Ethereum Sepolia (11155111), Avalanche Fuji (43113), and Polygon Amoy (80002). Chain addresses live in `contracts/src/libraries/ChainConfig.sol`. Amoy is fork-only because Aave v3 and Uniswap v3 have no code there. Fuji is fork-only for trading because Uniswap v3 has no code there.

`BaseConstants.DEPOSIT_CAP` is `50_000e6` (50,000 USDC). That is the launch cap. `TestnetConstants.DEPOSIT_CAP` is `1_000_000e6` (1,000,000 USDC). Both live Base Sepolia hooks read `cap() = 1000000000000`. That cap is accepted on testnet. It is not the mainnet cap.

Testnet timelocks are 60 seconds. That short `minDelay` is the testnet profile only. On live Base Sepolia v1, TL72 `getMinDelay()` is 60 seconds, so a 72 hour wait was only honored when a caller scheduled with an explicit longer delay. The mainnet launch path does not do that. `VeriYieldLaunch` deploys TL48 with `minDelay` 172800 and TL72 with `minDelay` 259200, and each `VeriYieldTimelock` floor is that same minimum, so `updateDelay` cannot go under it. `DeployFork` and `MainnetReadiness.requireProfileDelays` refuse the mainnet profile, and refuse chain 8453, when TL48 is under 48 hours or TL72 is under 72 hours. `PostDeployAssertions` requires `getMinDelay() >= 172800` and `getMinDelay() >= 259200`. A longer delay meets the gate. A shorter one does not. The testnet profile may still deploy 60 second timelocks on Base Sepolia. It cannot deploy on chain 8453.

On v2 Base Sepolia the temporary owner is VeriYield Security `0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2`. The second proposer is VeriYield Chainlink `0x76360B6e54132e35F009BA5C9467221093b33f75`. `GuardianModule.OWNER_SAFE` is immutable and is that Security address. The temporary keys sit on one shared box, so one operator can propose and execute as both signers inside the 60 second delay. Those keys are not a mainnet Safe.

Values below were read from `https://sepolia.base.org` on 2026-12-09. Run the script again before treating a row as current.

## Gates

| Gate | Expected on mainnet | Current Base Sepolia | Verify | Who decides |
| --- | --- | --- | --- | --- |
| Deposit cap | `50000000000` (50,000 USDC). A higher cap fails. | v1 hook `0x0F7e0f9725E1c7F30dEF1b30a55A39385dCE1B33` and v2 hook `0x8E9EE4FB5Df8896CAb08fef0052BAbDC9F3c18b7` both return `1000000000000` (1,000,000 USDC). Accepted on testnet. | `cast call 0x8E9EE4FB5Df8896CAb08fef0052BAbDC9F3c18b7 "cap()(uint256)" --rpc-url https://sepolia.base.org` | Kevin |
| Timelock 48 delay | `getMinDelay() >= 172800` | v2 `0xf0039755b96FC96351C2C8e6637d0De0958fFeCa` returns `60`. v1 `0x2E4EF8b0c529e67D14ff08D324c2b3abE5fe643f` also returns `60`. Accepted on testnet. | `cast call 0xf0039755b96FC96351C2C8e6637d0De0958fFeCa "getMinDelay()(uint256)" --rpc-url https://sepolia.base.org` | Kevin |
| Timelock 72 delay | `getMinDelay() >= 259200` | v2 `0xCb417C1Fd988f13b82202dcA146A2f3c03a768c2` returns `60`. v1 `0xebfa105406cf8856a2a7147Cf4e1F13350261c8e` also returns `60`. Accepted on testnet. | `cast call 0xCb417C1Fd988f13b82202dcA146A2f3c03a768c2 "getMinDelay()(uint256)" --rpc-url https://sepolia.base.org` | Kevin |
| Owner is a contract | `OWNER_SAFE` code size is greater than 0 (a Safe or another contract, not an EOA). | v2 module `0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD` returns `0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2`. That address has code size 0. | `cast call 0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD "OWNER_SAFE()(address)" --rpc-url https://sepolia.base.org` then `cast codesize 0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2 --rpc-url https://sepolia.base.org` | Kevin |
| Multisig | The owner contract's `getThreshold()` is at least 2. `enableTwoKeyShutdown` requires that when the module enforces the Safe threshold. | The owner is the temporary Security EOA, so `getThreshold()` has no code to answer. Not a mainnet Safe. | `cast call 0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2 "getThreshold()(uint256)" --rpc-url https://sepolia.base.org` | Kevin |
| `DEFAULT_ADMIN_ROLE` only the timelock | The only holder is the timelock itself. `hasRole` for `address(0)` is false. | On both v2 timelocks the role was granted to the timelock and the deployer in the creation block, then revoked from the deployer `0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5`. The timelock still has the role. Code first appears at block `68038503`. | Replay `RoleGranted` and `RoleRevoked` for role `0x00` from that block, then `cast call <timelock> "hasRole(bytes32,address)(bool)" 0x0000000000000000000000000000000000000000000000000000000000000000 <timelock> --rpc-url https://sepolia.base.org`. `https://sepolia.base.org` allows 200 blocks per `eth_getLogs`, so pass `--query-size 200`. | Kevin |
| Deployer holds no timelock role | Deployer `hasRole` is false for admin, proposer, executor, and canceller on both timelocks. | On both v2 timelocks the deployer holds none of the four. On both v1 timelocks the same deployer still holds proposer, executor, and canceller, and does not hold admin. | `cast call <timelock> "hasRole(bytes32,address)(bool)" $(cast keccak "PROPOSER_ROLE") 0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5 --rpc-url https://sepolia.base.org` and the same for `EXECUTOR_ROLE`, `CANCELLER_ROLE`, and admin `0x00`. | Kevin |
| Rotate the temporary and shared-box keys | Security `0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2` and Chainlink `0x76360B6e54132e35F009BA5C9467221093b33f75` hold no proposer, executor, or canceller role. The owner is not that shared box. | Both addresses are EOAs and both hold proposer, executor, and canceller on both v2 timelocks. The keys are the temporary shared-box set. | `cast call 0xf0039755b96FC96351C2C8e6637d0De0958fFeCa "hasRole(bytes32,address)(bool)" $(cast keccak "PROPOSER_ROLE") 0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2 --rpc-url https://sepolia.base.org` and the same for executor, canceller, the Chainlink address, and timelock 72. | Kevin |
| Internal audit package ready | Invariants, fuzzing, `docs/audit/KNOWN_ISSUES.md`, and the audit package are complete, and Security and Functionality both pass on the deploy commit. | The package is in `docs/audit/`. No gate code is audit-gated. | Review the package and the two full passes on the deploy commit. | Kevin |
| Live manifest is v2 | `contracts/deployments/base-sepolia.json` names the v2 vault, and that vault has code. | The live file's `vault` is v1 `0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2` (code size 8646). v2 vault `0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0` has code size 8838 and is not the live manifest. | `cast codesize 0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2 --rpc-url https://sepolia.base.org` and `cast codesize 0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0 --rpc-url https://sepolia.base.org` | Kevin |
| v2 keeper | A keeper contract is an allocator on the v2 guard, and that keeper's vault is the v2 vault. | v1 keeper `0x50fbcf3d2BF63C923b8f710A82AA919714B06513` is an allocator on the v1 guard `0xc0ce57d45B5028fA982ddd9683069F5830b711E5` and is not an allocator on the v2 guard. No v2 keeper is recorded. | `cast call 0xad43fbe4e03a87db6f4e741eb7a89b0b8ece2aae "allocators(address)(bool)" 0x50fbcf3d2BF63C923b8f710A82AA919714B06513 --rpc-url https://sepolia.base.org` | Kevin |
| Idle and strategy cap | Guard `minIdleBps` is 0, vault `minimum_total_idle` is 0, strategy `capBps` is 10000, and `capAbs` is 50,000 USDC, the deposit cap. `use_default_queue` is true and the queue is the Aave strategy. There is no idle buffer, so every withdrawal depends on Aave liquidity. | Live v1 now uses a 0% floor and a 100% cap. Live v2 still uses the old 20% floor and 80% cap. | Read `minIdleBps`, `configs(strategy)`, `minimum_total_idle`, and `use_default_queue` on the launched system. | Kevin |
| Performance fee | Strategy `performanceFee()` equals the deploy-time launch value, default 800 (8%), allowed range 0 to 2,500. Later changes stay inside 0 to 2,500 through timelock 72. The vault accountant stays the zero address. The fee recipient is the owner Safe, with code and `getThreshold() >= 2`. | v2 strategy `0xF601913951B09889067BaDC2ebD582ec9366db46` is the testnet lender. It has no `performanceFee` function (the call reverts) and moves USDC 1:1. Live v1 and v2 stay fee-free. A fresh mainnet launch reads the configured fee and pays the owner Safe. | `cast call <strategy> "performanceFee()(uint16)"` and `cast call <strategy> "performanceFeeRecipient()(address)"` on the launched Yearn strategy. Confirm the recipient equals `OWNER_SAFE` and `getThreshold()` is at least 2. | Kevin |
| Yearn V3.1.1 | On all six mainnets, factory, vault original, and TokenizedStrategy runtime match Yearn's reference bytecode. Factory `apiVersion` is 3.1.1, shutdown is false, governance is Yearn InitGov `0x6f3cBE2ab3483EC4BA7B672fbdCa0E9B33F88db8`, pending governance is zero, TokenizedStrategy `FACTORY()` is the canonical factory, and protocol fee is 0 bps. | Live OP and Polygon still have no V3.1.1 code. The other four chains already match. | `VERIYIELD_RPC_URL=... ./script/check-yearn-predeploy.sh` after any local Yearn deploy. Ongoing: `./script/check-yearn-health.sh`. | Kevin |

`OWNER_SAFE` cannot be pointed at a later Safe. A mainnet deployment has to be constructed with the Safe. Rotating timelock roles does not change the immutable.

The mainnet profile sets `GuardianModule.requiresLooseningConfirm()` true. That is `enforceSafeThreshold` true and `testnetMode` false, which is how `VeriYieldLaunch` constructs the module. The testnet profile leaves `requiresLooseningConfirm()` false (`TestnetDeployer` passes `testnetMode` true and `enforceSafeThreshold` false). The constructor rejects both flags at once. `PostDeployAssertions` reverts a mainnet launch whose module does not report `requiresLooseningConfirm()`. Hook and guard loosenings on that profile use `confirmOperation`. CRE receiver and keeper-adapter loosenings use the `confirm*` functions on those contracts. A Safe guardian calls the contract directly. `confirmOperation` does not arm them.

## Script

`contracts/script/check-mainnet-readiness.sh` is bash and cast. It does not send a transaction and it does not read a key. It takes the RPC and the addresses from the environment or from `VERIYIELD_MANIFEST`.

The manifest is JSON with `hook`, `timelock48`, `timelock72`, `guardianModule`, and `deployer`. An environment variable of the same address overrides the file. If the file has `chainId`, it must match the RPC. The live v1 file has no `deployer` key, so that address has to be passed in the environment when that file is the manifest.

Checked gates, in order:

- Hook `cap()` against `50000000000`. Above that is `FAIL` on 8453 and `INFO` on 84532.
- Each timelock `getMinDelay()` against 48 hours and 72 hours. Shorter is `FAIL` on 8453 and `INFO` on 84532.
- `OWNER_SAFE` code size greater than 0.
- `DEFAULT_ADMIN_ROLE` held only by that timelock. Holders come from `RoleGranted` and `RoleRevoked` logs starting at the first block that has code. `hasRole` on the timelock must be true, and `hasRole` on the zero address must be false.
- The deployer holds none of admin, proposer, executor, or canceller on either timelock.

`INFO` does not change the exit code. Any `FAIL` exits non-zero, including on testnet. A chain id other than 84532 or 8453 exits non-zero before the other gates. The cap and the delays are the testnet `INFO` lines. The temporary EOA owner is a `FAIL` until the owner is a contract.

v2 Base Sepolia, from `contracts/`:

```bash
VERIYIELD_RPC_URL=https://sepolia.base.org \
VERIYIELD_HOOK=0x8E9EE4FB5Df8896CAb08fef0052BAbDC9F3c18b7 \
VERIYIELD_TIMELOCK48=0xf0039755b96FC96351C2C8e6637d0De0958fFeCa \
VERIYIELD_TIMELOCK72=0xCb417C1Fd988f13b82202dcA146A2f3c03a768c2 \
VERIYIELD_GUARDIAN_MODULE=0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD \
VERIYIELD_DEPLOYER=0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5 \
./script/check-mainnet-readiness.sh
```

Mainnet uses the same variables with `VERIYIELD_RPC_URL` pointed at chain 8453 and with that deployment's addresses. Do not set a private key.

The classification rules are `MainnetReadiness` in `contracts/src/launch/MainnetReadiness.sol`. `contracts/test/MainnetReadiness.t.sol` checks those rules and checks that `BaseConstants.DEPOSIT_CAP` is `50_000e6` and `TestnetConstants.DEPOSIT_CAP` is `1_000_000e6`. A cap above the launch cap, or a delay under 48h / 72h, fails on every EVM mainnet and is info on every listed testnet.

## Launch checklist

These steps run at deploy. They do not broadcast by themselves.

- After each mainnet vault deploy, write that vault address and strategy address into the chain manifest and the matching `contracts/deployments/index.json` row. The health check reads those addresses for the per-vault and per-strategy protocol fee.
- Right after the Optimism Yearn deploy, and before the Optimism vault launch, set `coverage.yearn` to `true` on `contracts/deployments/optimism.json` and on the Optimism row in `index.json`. Set `coverage.mode` to `live` when Aave, Uniswap, and the feeds are already true.
- Right after the Polygon Yearn deploy, and before the Polygon vault launch, set `coverage.yearn` to `true` on `contracts/deployments/polygon.json` and on the Polygon row in `index.json`. Set `coverage.mode` to `live` when Aave, Uniswap, and the feeds are already true.
- Until those Yearn flags are true, `check-yearn-health.sh` skips Optimism and Polygon when the factory has no code. After the flag is true, a missing factory is a failure.

## Post-launch audit

After the six mainnet deploys, the internal audit runs on that deploy commit: invariants, fuzzing, known issues, and the Security and Functionality passes. The paid external audit starts only after that internal package is accepted. Gate contracts do not read an audit flag. A missing report does not change bytecode or block a read-only readiness check.

## Addresses Kevin supplies per chain

These are deploy-time parameters. None of them is hardcoded.

| Role | Requirement |
| --- | --- |
| Owner Safe | Contract with `getThreshold() >= 2` |
| Guardian | Distinct from the owner and the allocator |
| Allocator | Distinct from the owner and the guardian |
| Second proposer | Distinct testnet proposer; optional on a mainnet launch |
| Trader | Optional bounded-trading trader |
| RPC | Archive-capable RPC for the target chain |

## Testnet gas, 2026-12-30

Estimates use a full testnet stack near 25 million gas. Cost is estimate times the gas price read that day. Recheck before a broadcast.

| Testnet | Gas price | Est. deploy gas | Est. native cost |
| --- | --- | --- | --- |
| Base Sepolia | 0.006 gwei | 25,000,000 | 0.00015 ETH |
| Arbitrum Sepolia | 0.022 gwei | 25,000,000 | 0.00055 ETH |
| OP Sepolia | 0.001 gwei | 25,000,000 | 0.000025 ETH |
| Ethereum Sepolia | 0.0013 gwei | 25,000,000 | 0.000033 ETH |
| Avalanche Fuji | 160 wei | 25,000,000 | 0.000004 AVAX |
| Polygon Amoy | 58 gwei | 25,000,000 | 1.45 POL |

Amoy's full stack cannot run until Aave and Uniswap exist. The gas row is the same stack size for comparison only.
