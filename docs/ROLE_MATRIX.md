# Role matrix

Privileged allocator and related control roles. Live v1 and v2 guards still use the old one-key `setAllocator` until those stacks are replaced. A freshly deployed `AllocatorGuard` uses the rows below.

| Action | Caller | Keys |
| --- | --- | --- |
| Constructor allocator | Deployer only, before `sealBootstrap` | Deploy ceremony |
| `bootstrapAllocator` | Deployer only, before `sealBootstrap` | Deploy ceremony |
| `proposeAllocator` | Timelock 72 | First or second add key |
| `confirmAllocator` | Guardian EOA or guardian module | First or second add key |
| `cancelAllocatorAdd` | Timelock 72, guardian, or module | One key |
| `setAllocator(who, false)` | Timelock 72, guardian, or module | One key |
| `setAllocator(who, true)` | Timelock 72, guardian, or module | Reverts `TwoKeyRequired`. Any other caller reverts `NotTimelock` first. |
| `setParams` / `setMaxLossBps` | Timelock 72 | Unchanged. Loosening still needs two-key shutdown |
| Role manager `DEBT_MANAGER` | Pinned to the guard | The manager does not keep the allocator allow-list |
| `proposePerformanceFee` / `confirmPerformanceFee` | Timelock 72 and guardian or module | Two keys. Raise only, and never above 2,500 bps |
| `setPerformanceFee` (lower) | Timelock 72 | One key. New fee must be at most the current fee |
| `zeroPerformanceFee` | Guardian, module, or timelock 72 | One key. Sets the fee to 0 |
| `proposeFeeRecipient` / `confirmFeeRecipient` | Timelock 72 and guardian or module | Two keys. Recipient must have code and `getThreshold() >= 2` |

Pending adds expire after 7 days. An expired pending add must be cancelled by either key before a new round can start. `GuardianModule.confirmOperation` does not confirm an allocator add. The CRE keeper adapter does not need the allocator role. The keeper does.

See [SETALLOCATOR_TWO_KEY.md](SETALLOCATOR_TWO_KEY.md) and [V2_FRESH_REDEPLOY.md](V2_FRESH_REDEPLOY.md).
