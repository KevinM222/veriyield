// Relay an already-signed transaction. This module never signs.

import {
  getBase64Encoder,
  getTransactionDecoder,
  isSendableTransaction,
} from '@solana/kit';
import { sendRpcUrls } from '../../solana-upstream';
import { inspectSignedTransaction } from './inspect.js';

const MAX_WIRE_CHARS = 8_192;

export function parseSendRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'invalid request' };
  }
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== 'transaction') {
    return { ok: false, error: 'invalid request' };
  }
  const transaction = typeof body.transaction === 'string' ? body.transaction.trim() : '';
  if (!transaction || transaction.length > MAX_WIRE_CHARS) {
    return { ok: false, error: 'invalid request' };
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(transaction)) {
    return { ok: false, error: 'invalid request' };
  }
  return { ok: true, transaction };
}

export function assertAlreadySigned(wire) {
  try {
    const bytes = getBase64Encoder().encode(wire);
    const decoded = getTransactionDecoder().decode(bytes);
    if (!isSendableTransaction(decoded)) return { ok: false, error: 'transaction is not signed' };
    return { ok: true };
  } catch {
    return { ok: false, error: 'invalid request' };
  }
}

export async function relaySignedTransaction(wire, expectedWallet, urls = sendRpcUrls(), inspectOptions = {}) {
  if (typeof expectedWallet !== 'string' || !expectedWallet) {
    return { ok: false, status: 400, error: 'invalid request' };
  }
  const signed = assertAlreadySigned(wire);
  if (!signed.ok) return { ok: false, status: 400, error: 'invalid request' };
  const inspected = await inspectSignedTransaction(wire, { ...inspectOptions, expectedWallet });
  if (!inspected.ok) return { ok: false, status: 400, error: 'invalid request' };

  const payload = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'sendTransaction',
    params: [
      wire,
      {
        encoding: 'base64',
        maxRetries: 0,
        skipPreflight: false,
        preflightCommitment: 'confirmed',
      },
    ],
  });

  for (const url of urls) {
    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: payload,
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      continue;
    }
    if (response.status === 429 || response.status >= 500) {
      await response.body?.cancel().catch(() => {});
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return { ok: false, status: 503, error: 'unavailable' };
    }
    const text = await response.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, status: 503, error: 'unavailable' };
    }
    if (parsed?.error) return { ok: false, status: 400, error: 'send rejected' };
    if (typeof parsed?.result !== 'string' || !parsed.result) {
      return { ok: false, status: 503, error: 'unavailable' };
    }
    return { ok: true, signature: parsed.result };
  }
  return { ok: false, status: 503, error: 'unavailable' };
}
