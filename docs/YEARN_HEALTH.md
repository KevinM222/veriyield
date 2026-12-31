# Yearn health

Read-only. No transaction, no signature, and no private key.

Yearn V3.1.1 on every mainnet uses factory `0x311de24e48C360B9A7765E7aB7eCDBABCd27B134`, governed by Yearn InitGov `0x6f3cBE2ab3483EC4BA7B672fbdCa0E9B33F88db8`. Launch requires the protocol fee to be 0 bps. After launch, `contracts/script/check-yearn-health.sh` alerts when `protocol_fee_config()` returns a non-zero bps, when governance is no longer InitGov, or when a governance transfer is pending.

From `contracts/`:

```bash
./script/check-yearn-health.sh
VERIYIELD_RPC_URL=https://mainnet.base.org ./script/check-yearn-health.sh
```

A chain whose factory has no code is `SKIP`. Optimism and Polygon stay in that state until the published bytecode is deployed. A live factory that fails a check exits non-zero.

If the alert fires, the response is TL72-governed. The owner Safe schedules and executes through the 72 hour timelock. This protocol-fee risk is accepted. See Yearn-2 in [audit/KNOWN_ISSUES.md](audit/KNOWN_ISSUES.md).
