import assert from 'node:assert/strict';
import test from 'node:test';
import { FailedTransactionMetadata, LiteSVM } from 'litesvm';
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  generateKeyPairSigner,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  signTransaction,
} from '@solana/kit';
import { getCreateAccountInstruction } from '@solana-program/system';
import {
  decodeToken,
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  getInitializeMint2Instruction,
  getMintSize,
  getMintToInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from '@solana-program/token';
import {
  decodeToken as decodeToken2022,
  getInitializeMint2Instruction as getInitializeMint2Instruction2022,
  getMintToInstruction as getMintToInstruction2022,
  TOKEN_2022_PROGRAM_ADDRESS,
} from '@solana-program/token-2022';
import { parseTokenAccount } from '../app/solana/_lib/tokenAccounts.js';
import { collectHeldTokens } from '../app/solana/_lib/tokenMeta.js';
import { computeUnitLimitForSend } from '../app/solana/_lib/cuBudget.js';
import { estimatePriorityFeeForVersion } from '../app/solana/_lib/priorityFee.js';
import { buildVersionedMessage, readAppliedBudget } from '../app/solana/_lib/txMessage.js';
import { KLEND_PROGRAM_ID } from '../app/solana/_lib/kaminoSimulateInput.js';
import { resetClientReads } from '../app/solana/_lib/clientReads.js';
import { readSolanaBalances } from '../app/solana/_lib/balances.js';

function parsedAccount({ mint, owner, amount, decimals, programId, program }) {
  return {
    account: {
      owner: programId,
      data: {
        parsed: {
          program,
          info: {
            mint,
            owner,
            tokenAmount: { amount: String(amount), decimals },
          },
        },
      },
    },
  };
}

async function sendIxs(svm, payer, instructions, extraSigners = []) {
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (tx) => setTransactionMessageFeePayerSigner(payer, tx),
    (tx) => svm.setTransactionMessageLifetimeUsingLatestBlockhash(tx),
    (tx) => appendTransactionMessageInstructions(instructions, tx),
  );
  const signed = await signTransaction(
    [payer.keyPair, ...extraSigners.map((signer) => signer.keyPair)],
    compileTransaction(message),
  );
  const result = svm.sendTransaction(signed);
  if (result instanceof FailedTransactionMetadata) {
    throw new Error(`svm tx failed: ${String(result.err())}`);
  }
  return result;
}

async function createMintAndAta(svm, payer, tokenProgram, initializeMint, mintTo) {
  const mint = await generateKeyPairSigner();
  const mintSize = BigInt(getMintSize());
  await sendIxs(svm, payer, [
    getCreateAccountInstruction({
      payer,
      newAccount: mint,
      lamports: svm.minimumBalanceForRentExemption(mintSize),
      space: mintSize,
      programAddress: tokenProgram,
    }),
    initializeMint({
      mint: mint.address,
      decimals: 6,
      mintAuthority: payer.address,
    }),
  ], [mint]);
  const [ata] = await findAssociatedTokenPda({
    owner: payer.address,
    mint: mint.address,
    tokenProgram,
  });
  await sendIxs(svm, payer, [
    getCreateAssociatedTokenIdempotentInstruction({
      payer,
      ata,
      owner: payer.address,
      mint: mint.address,
      tokenProgram,
    }),
    mintTo({
      mint: mint.address,
      token: ata,
      mintAuthority: payer,
      amount: 2_500_000n,
    }),
  ]);
  return { mint: mint.address, ata };
}

test('LiteSVM loads SPL Token builtins and parses SPL plus Token-2022 accounts', async () => {
  const svm = new LiteSVM();
  svm.withDefaultPrograms();
  assert.equal(Boolean(svm.getAccount(TOKEN_PROGRAM_ADDRESS)), true);
  assert.equal(Boolean(svm.getAccount(TOKEN_2022_PROGRAM_ADDRESS)), true);

  const payer = await generateKeyPairSigner();
  svm.airdrop(payer.address, lamports(5_000_000_000n));

  const spl = await createMintAndAta(
    svm,
    payer,
    TOKEN_PROGRAM_ADDRESS,
    getInitializeMint2Instruction,
    getMintToInstruction,
  );
  const token2022 = await createMintAndAta(
    svm,
    payer,
    TOKEN_2022_PROGRAM_ADDRESS,
    getInitializeMint2Instruction2022,
    getMintToInstruction2022,
  );

  const splAccount = svm.getAccount(spl.ata);
  const decodedSpl = decodeToken(splAccount);
  assert.equal(decodedSpl.data.amount, 2_500_000n);
  const parsedSpl = parseTokenAccount(parsedAccount({
    mint: decodedSpl.data.mint,
    owner: decodedSpl.data.owner,
    amount: decodedSpl.data.amount,
    decimals: 6,
    programId: TOKEN_PROGRAM_ADDRESS,
    program: 'spl-token',
  }));
  assert.equal(parsedSpl.raw, 2_500_000n);
  assert.equal(parsedSpl.program, 'spl-token');

  const decoded2022 = decodeToken2022(svm.getAccount(token2022.ata));
  const parsed2022 = parseTokenAccount(parsedAccount({
    mint: decoded2022.data.mint,
    owner: decoded2022.data.owner,
    amount: decoded2022.data.amount,
    decimals: 6,
    programId: TOKEN_2022_PROGRAM_ADDRESS,
    program: 'spl-token-2022',
  }));
  assert.equal(parsed2022.raw, 2_500_000n);
  assert.equal(parsed2022.program, 'token-2022');

  const held = collectHeldTokens([
    [parsedAccount({
      mint: decodedSpl.data.mint,
      owner: decodedSpl.data.owner,
      amount: decodedSpl.data.amount,
      decimals: 6,
      programId: TOKEN_PROGRAM_ADDRESS,
      program: 'spl-token',
    })],
    [parsedAccount({
      mint: decoded2022.data.mint,
      owner: decoded2022.data.owner,
      amount: decoded2022.data.amount,
      decimals: 6,
      programId: TOKEN_2022_PROGRAM_ADDRESS,
      program: 'spl-token-2022',
    })],
  ]);
  assert.equal(held.length, 2);

  resetClientReads();
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify([
    { jsonrpc: '2.0', id: 1, result: { value: Number(svm.getBalance(payer.address)) } },
    {
      jsonrpc: '2.0',
      id: 2,
      result: {
        value: [parsedAccount({
          mint: decodedSpl.data.mint,
          owner: decodedSpl.data.owner,
          amount: decodedSpl.data.amount,
          decimals: 6,
          programId: TOKEN_PROGRAM_ADDRESS,
          program: 'spl-token',
        })],
      },
    },
    {
      jsonrpc: '2.0',
      id: 3,
      result: {
        value: [parsedAccount({
          mint: decoded2022.data.mint,
          owner: decoded2022.data.owner,
          amount: decoded2022.data.amount,
          decimals: 6,
          programId: TOKEN_2022_PROGRAM_ADDRESS,
          program: 'spl-token-2022',
        })],
      },
    },
  ]), { status: 200, headers: { 'content-type': 'application/json' } });
  try {
    const balances = await readSolanaBalances(null, payer.address);
    assert.equal(balances.sol.ok, true);
    assert.equal(balances.spl.accounts.length, 1);
    assert.equal(balances.token2022.accounts.length, 1);
    assert.equal(parseTokenAccount(balances.spl.accounts[0]).raw, 2_500_000n);
  } finally {
    globalThis.fetch = previousFetch;
    resetClientReads();
  }
});

test('LiteSVM simulation sizes compute units for a token transfer', async () => {
  const svm = new LiteSVM();
  svm.withDefaultPrograms();
  const payer = await generateKeyPairSigner();
  svm.airdrop(payer.address, lamports(5_000_000_000n));
  const spl = await createMintAndAta(
    svm,
    payer,
    TOKEN_PROGRAM_ADDRESS,
    getInitializeMint2Instruction,
    getMintToInstruction,
  );
  const recipient = await generateKeyPairSigner();
  const [recipientAta] = await findAssociatedTokenPda({
    owner: recipient.address,
    mint: spl.mint,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  const instructions = [
    getCreateAssociatedTokenIdempotentInstruction({
      payer,
      ata: recipientAta,
      owner: recipient.address,
      mint: spl.mint,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
    }),
  ];
  const lifetime = { blockhash: svm.latestBlockhash(), lastValidBlockHeight: 150n };
  const first = buildVersionedMessage({
    version: 0,
    feePayer: payer.address,
    instructions,
    lifetime,
    computeUnitLimit: 1_400_000,
  });
  const simulated = svm.simulateTransaction(
    await signTransaction([payer.keyPair], compileTransaction(first)),
  );
  assert.equal(simulated instanceof FailedTransactionMetadata, false);
  const used = Number(simulated.meta().computeUnitsConsumed());
  const suggested = computeUnitLimitForSend(used);
  const fee = estimatePriorityFeeForVersion(0, [{ prioritizationFee: 1_000 }], suggested);
  const sized = buildVersionedMessage({
    version: 0,
    feePayer: payer.address,
    instructions,
    lifetime,
    computeUnitLimit: suggested,
    microLamportsPerComputeUnit: fee.microLamportsPerComputeUnit,
  });
  const budget = readAppliedBudget(sized);
  assert.equal(budget.computeUnitLimit, suggested);
  const sent = svm.sendTransaction(
    await signTransaction([payer.keyPair], compileTransaction(sized)),
  );
  assert.equal(sent instanceof FailedTransactionMetadata, false);
});

test('klend is skipped in LiteSVM because the program binary is not bundled', () => {
  const svm = new LiteSVM();
  svm.withDefaultPrograms();
  // LiteSVM ships System, SPL Token, Token-2022, and ATA. KLend is a separate
  // upgradeable program and would require fetching a mainnet .so, so these
  // tests do not load or invoke it.
  const klend = svm.getAccount(address(KLEND_PROGRAM_ID));
  assert.equal(klend == null || klend.exists === false, true);
});
