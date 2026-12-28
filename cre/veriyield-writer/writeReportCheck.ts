/** SDK 1.23.0 EVM WriteReportReply checks. Numeric enums: TxStatus SUCCESS = 2; receiver execution SUCCESS = 0, REVERTED = 1. */
export const TX_STATUS_SUCCESS = 2;
export const RECEIVER_EXECUTION_SUCCESS = 0;
export const RECEIVER_EXECUTION_REVERTED = 1;

export function assertWriteReportOk(writeResult: {
  txStatus: number;
  txHash?: Uint8Array;
  receiverContractExecutionStatus?: number;
}): Uint8Array {
  if (writeResult.txStatus !== TX_STATUS_SUCCESS) {
    throw new Error(`writeReport failed with status ${writeResult.txStatus}`);
  }
  if (!writeResult.txHash || writeResult.txHash.length === 0) {
    throw new Error("writeReport returned SUCCESS without a txHash");
  }
  if (writeResult.receiverContractExecutionStatus !== RECEIVER_EXECUTION_SUCCESS) {
    throw new Error(`receiver contract execution status ${writeResult.receiverContractExecutionStatus ?? "missing"}`);
  }
  return writeResult.txHash;
}

/** Adapters can emit ReportRejected and return. A successful write must still advance lastNonce. */
export function assertNonceAdvanced(lastNonceAfter: bigint, expectedNonce: bigint): void {
  if (lastNonceAfter !== expectedNonce) {
    throw new Error(
      `adapter lastNonce ${lastNonceAfter} did not advance to ${expectedNonce}; the report was rejected without reverting`,
    );
  }
}
