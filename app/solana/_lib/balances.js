import { address } from '@solana/kit';
import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { TOKEN_2022_PROGRAM_ADDRESS } from '@solana-program/token-2022';
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from './tokens';

const failedSol = { ok: false, raw: null };
const failedTokens = { ok: false, accounts: [] };
const BALANCE_TIMEOUT_MS = 25_000;

function balanceSignal() {
  return AbortSignal.timeout(BALANCE_TIMEOUT_MS);
}

async function readSol(rpc, owner) {
  try {
    const response = await rpc.getBalance(owner).send({ abortSignal: balanceSignal() });
    const raw = response?.value;
    if (raw == null) return failedSol;
    return { ok: true, raw };
  } catch {
    return failedSol;
  }
}

async function readTokenProgram(rpc, owner, programId) {
  try {
    const response = await rpc
      .getTokenAccountsByOwner(owner, { programId }, { encoding: 'jsonParsed' })
      .send({ abortSignal: balanceSignal() });
    if (!response || !Array.isArray(response.value)) return failedTokens;
    return { ok: true, accounts: response.value };
  } catch {
    return failedTokens;
  }
}

export async function readSolanaBalances(rpc, ownerAddress) {
  if (TOKEN_PROGRAM_ADDRESS !== TOKEN_PROGRAM_ID || TOKEN_2022_PROGRAM_ADDRESS !== TOKEN_2022_PROGRAM_ID) {
    return { sol: failedSol, spl: failedTokens, token2022: failedTokens };
  }
  let owner;
  try {
    owner = address(ownerAddress);
  } catch {
    return { sol: failedSol, spl: failedTokens, token2022: failedTokens };
  }
  const [sol, spl, token2022] = await Promise.all([
    readSol(rpc, owner),
    readTokenProgram(rpc, owner, TOKEN_PROGRAM_ADDRESS),
    readTokenProgram(rpc, owner, TOKEN_2022_PROGRAM_ADDRESS),
  ]);
  return { sol, spl, token2022 };
}
