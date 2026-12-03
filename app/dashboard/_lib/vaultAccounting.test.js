import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VaultAccountingView } from "../_components/VaultAccounting";
import { SHARE_UNIT, accountingContracts, formatAccountingReads } from "./vaultAccounting";
import { readTestnetVaultDeployment } from "./vaultDeployments";

describe("vault accounting reads", () => {
  it("asks for pricePerShare and totalAssets beside convertToAssets of one share", () => {
    const gate = readTestnetVaultDeployment();
    const calls = accountingContracts(gate.vault, 84532);
    expect(calls.map((call) => call.functionName)).toEqual([
      "pricePerShare",
      "totalAssets",
      "convertToAssets",
    ]);
    expect(calls[2].args).toEqual([SHARE_UNIT]);
    expect(calls.every((call) => call.address === gate.vault)).toBe(true);
  });

  it("renders the three reads and never invents a number while they are loading", () => {
    const loading = formatAccountingReads({ enabled: true, pending: true, failed: false, data: undefined });
    expect(loading.pricePerShare).toBe("…");
    expect(loading.totalAssets).toBeNull();
    const html = renderToStaticMarkup(createElement(VaultAccountingView, { model: loading }));
    expect(html).toContain("Price per share: …");
    expect(html).toContain("convertToAssets");
    expect(html).toContain("Total assets: …");
    expect(html).not.toContain("1.000000");

    const ready = formatAccountingReads({
      enabled: true,
      pending: false,
      failed: false,
      data: [
        { status: "success", result: 1_000_000n },
        { status: "success", result: 10_000_000n },
        { status: "success", result: 1_000_000n },
      ],
    });
    expect(ready.pricePerShare).toBe("1 USDC");
    expect(ready.totalAssets).toBe(10_000_000n);
    expect(ready.totalAssetsText).toBe("10 USDC");
    expect(ready.converted).toBe("1 USDC");
    expect(renderToStaticMarkup(createElement(VaultAccountingView, { model: ready }))).toContain("Total assets: 10 USDC");
  });
});
