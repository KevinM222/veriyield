import assert from "node:assert/strict";
import test from "node:test";
import { createScenario, rpcResponse } from "./e2e/rpc-fixtures.mjs";

const URL = "https://sepolia.base.org";

function block(scenario, param) {
  return rpcResponse({
    jsonrpc: "2.0",
    id: 1,
    method: "eth_getBlockByNumber",
    params: [param, false],
  }, scenario, URL);
}

function timestamp(response) {
  return BigInt(response.result.timestamp);
}

test("a slow historical read keeps the scripted 30 day window", () => {
  const scenario = createScenario();
  scenario.chainHead = 20_000_000n;
  const realNow = Date.now;
  let now = 1_700_000_000_000;
  Date.now = () => now;
  try {
    const head = timestamp(block(scenario, "latest"));
    now += 5_000;
    // 20,000,000 minus 30 days at 5 blocks per second.
    const thirtyDaysBack = (20_000_000 - 30 * 24 * 60 * 60 * 5).toString(16);
    const old = timestamp(block(scenario, `0x${thirtyDaysBack}`));
    assert.equal(head - old, 2_592_000n);
  } finally {
    Date.now = realNow;
  }
});
