import assert from 'node:assert/strict';
import test from 'node:test';
import { readVaultView } from '../app/api/solana-vault/_lib/read.js';
import { deriveVaultPdas } from '../app/solana/_lib/vaultAccounts.js';

test('vault read fails when a core vault account is missing', async () => {
  const previous = {
    program: process.env.SOLANA_VAULT_PROGRAM_ID,
    vault: process.env.SOLANA_VAULT_ADDRESS,
    fetch: globalThis.fetch,
  };
  const programId = '11111111111111111111111111111111';
  const pdas = await deriveVaultPdas(programId);
  process.env.SOLANA_VAULT_PROGRAM_ID = programId;
  process.env.SOLANA_VAULT_ADDRESS = pdas.vault;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      result: {
        value: [
          { data: [Buffer.concat([Buffer.from([211, 8, 232, 43, 2, 152, 117, 119]), Buffer.alloc(292)]).toString('base64'), 'base64'] },
          null,
          null,
          null,
          null,
          null,
        ],
      },
    }),
  });
  try {
    await assert.rejects(() => readVaultView(null), /missing/);
  } finally {
    globalThis.fetch = previous.fetch;
    if (previous.program === undefined) delete process.env.SOLANA_VAULT_PROGRAM_ID;
    else process.env.SOLANA_VAULT_PROGRAM_ID = previous.program;
    if (previous.vault === undefined) delete process.env.SOLANA_VAULT_ADDRESS;
    else process.env.SOLANA_VAULT_ADDRESS = previous.vault;
  }
});
