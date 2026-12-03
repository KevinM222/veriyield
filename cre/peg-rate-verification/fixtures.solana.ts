/** Shared Solana fixtures: real mainnet bytes captured read-only via public RPC on 3 Dec 2026 (~3:25 PM ET). */
import { configSchema } from "./config";
import solanaJson from "./config.solana.json";
import real from "./fixtures/real-solana.json";
import { base58ToBytes, type EvmCrossReading, type SolanaAccountReading, type SolanaReads } from "./solana";

export const solanaCfg = configSchema.parse(JSON.parse(JSON.stringify(solanaJson))).solana!;
export const STORE = base58ToBytes(solanaCfg.storeProgram)!;
export const b64ToBytes = (b64: string) => Uint8Array.from(Buffer.from(b64, "base64"));
/** The real SOL/USD Transmissions account (248 bytes) as the RPC returned it. */
export const REAL_DATA = b64ToBytes(real.solana.dataBase64);
/** Round timestamp in the capture: 1796329545 (SOL/USD 67.36730948). Pretend "now" is 55s later. */
export const ROUND_TS = 1_796_329_545;
export const NOW = ROUND_TS + 55;
export const realAccount = (over: Partial<{ owner: Uint8Array; data: Uint8Array }> = {}): SolanaAccountReading => ({
  owner: over.owner ?? base58ToBytes(real.solana.owner)!,
  data: over.data ?? REAL_DATA,
  lamports: BigInt(real.solana.lamports),
});
export const reads = (a: SolanaAccountReading[] = [realAccount()]): SolanaReads => ({ accounts: a });
/** Real Ethereum SOL/USD proxy round captured at the same time (67.946389 at block 26,552,001). */
export const EVM_REAL: EvmCrossReading = {
  ok: true,
  answer: BigInt(real.ethereum.answer),
  updatedAt: BigInt(real.ethereum.updatedAt),
  decimals: real.ethereum.decimals,
};
/** Copy of the real bytes with some patches: [offset, bytes]. */
export const patched = (...patches: [number, number[]][]) => {
  const d = Uint8Array.from(REAL_DATA);
  for (const [o, bytes] of patches) bytes.forEach((b, i) => (d[o + i] = b));
  return d;
};
