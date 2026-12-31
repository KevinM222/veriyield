# Yearn health

Read-only. No transaction, no signature, and no private key.

Yearn V3.1.1 on every mainnet uses factory `0x311de24e48C360B9A7765E7aB7eCDBABCd27B134`, governed by Yearn InitGov `0x6f3cBE2ab3483EC4BA7B672fbdCa0E9B33F88db8`. Launch requires the default protocol fee to be 0 bps. After launch, `contracts/script/check-yearn-health.sh` alerts when that default fee is non-zero, when a deployed VeriYield vault or strategy has `use_custom_protocol_fee` set or a non-zero `protocol_fee_config(address)`, when governance is no longer InitGov, or when a governance transfer is pending.

From `contracts/`:

```bash
./script/check-yearn-health.sh
VERIYIELD_RPC_URL=https://mainnet.base.org ./script/check-yearn-health.sh
```

A chain whose factory has no code is `SKIP` while its manifest still marks Yearn undeployed. Optimism and Polygon stay in that state until the published bytecode is deployed. Right after that Yearn deploy, set `coverage.yearn` to `true` on the chain manifest and the index row. After that mark, a missing factory is `FAIL`. After the vault deploy, fill `vault` and `strategy` in the manifest so the health check can read the per-address protocol fee. A failed `use_custom_protocol_fee` or `protocol_fee_config` call fails the run. A live factory that fails a check exits non-zero.

If the alert fires, the response is TL72-governed. The owner Safe schedules and executes through the 72 hour timelock. This protocol-fee risk is accepted. See Yearn-2 in [audit/KNOWN_ISSUES.md](audit/KNOWN_ISSUES.md).
