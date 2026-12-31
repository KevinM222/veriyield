import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getLogsChunked, vaultStrategyTransfers } from '../scripts/agents/lib/logs.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('log retry delay rejects immediately when its signal aborts', async () => {
  const controller = new AbortController();
  let calls = 0;
  let failed;
  const firstFailure = new Promise((resolve) => { failed = resolve; });
  const client = {
    async getLogs() {
      calls += 1;
      failed();
      throw new Error('rpc failed');
    },
  };
  const pending = getLogsChunked(client, { fromBlock: 1n, toBlock: 10n }, { retries: 3, signal: controller.signal });
  const rejected = assert.rejects(pending, /SCAN_BUDGET/);
  await firstFailure;
  await sleep(10);
  const started = Date.now();
  controller.abort(new Error('SCAN_BUDGET'));
  await rejected;
  assert.ok(Date.now() - started < 150, 'abort should not wait for the retry delay');
  await sleep(450);
  assert.equal(calls, 1);
});

test('vault transfer retries use the client abort signal', async () => {
  const controller = new AbortController();
  let calls = 0;
  const client = {
    _abortSignal: controller.signal,
    async getLogs() {
      calls += 1;
      if (calls === 2) setTimeout(() => controller.abort(new Error('SCAN_BUDGET')), 10);
      throw new Error('rpc failed');
    },
  };
  await assert.rejects(
    vaultStrategyTransfers(client, { asset: '0x1', vault: '0x2', strategy: '0x3', fromBlock: 1n, toBlock: 10n }),
    /SCAN_BUDGET/,
  );
  await sleep(450);
  assert.equal(calls, 2);
});

test('an already aborted signal stops the retry delay', async () => {
  const controller = new AbortController();
  controller.abort(new Error('SCAN_BUDGET'));
  let calls = 0;
  const client = { async getLogs() { calls += 1; throw new Error('rpc failed'); } };
  await assert.rejects(
    getLogsChunked(client, { fromBlock: 1n, toBlock: 10n }, { signal: controller.signal }),
    /SCAN_BUDGET/,
  );
  assert.equal(calls, 1);
});

test('log retries still succeed when an active signal is not aborted', async () => {
  const controller = new AbortController();
  let calls = 0;
  const client = {
    async getLogs() {
      calls += 1;
      if (calls === 1) throw new Error('temporary');
      return [{ blockNumber: 1n }];
    },
  };
  const logs = await getLogsChunked(client, { fromBlock: 1n, toBlock: 10n }, { signal: controller.signal });
  assert.deepEqual(logs, [{ blockNumber: 1n }]);
  assert.equal(calls, 2);
});

test('log retry delay rejects with the abort reason provided by its signal', async () => {
  for (const preAborted of [false, true]) {
    const controller = new AbortController();
    const reason = new Error('custom cancellation');
    let failed;
    const failure = new Promise((resolve) => { failed = resolve; });
    const client = {
      async getLogs() {
        failed();
        throw new Error('rpc failed');
      },
    };
    if (preAborted) controller.abort(reason);
    const pending = getLogsChunked(client, { fromBlock: 1n, toBlock: 10n }, { signal: controller.signal });
    const rejected = assert.rejects(pending, (error) => error === reason);
    if (!preAborted) {
      await failure;
      await sleep(10);
      controller.abort(reason);
    }
    await rejected;
  }
});

test('log retry delay falls back to SCAN_BUDGET when the abort reason is absent', async () => {
  const signal = {
    aborted: false,
    reason: undefined,
    addEventListener(type, listener) { this.listener = listener; },
    removeEventListener() {},
  };
  const client = {
    async getLogs() {
      signal.aborted = true;
      throw new Error('rpc failed');
    },
  };
  await assert.rejects(
    getLogsChunked(client, { fromBlock: 1n, toBlock: 10n }, { signal }),
    { message: 'SCAN_BUDGET' },
  );
});
