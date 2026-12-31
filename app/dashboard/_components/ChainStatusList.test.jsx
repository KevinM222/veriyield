import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChainStatusListView } from "./ChainStatusList";

describe("ChainStatusListView", () => {
  it("renders loading and error states", () => {
    const loadingHtml = renderToStaticMarkup(
      createElement(ChainStatusListView, { loading: true, error: false, chains: [] }),
    );
    expect(loadingHtml).toContain("Checking network deployments");

    const errorHtml = renderToStaticMarkup(
      createElement(ChainStatusListView, { loading: false, error: true, chains: [] }),
    );
    expect(errorHtml).toContain("unavailable right now");
  });

  it("renders fallback Base Sepolia plus a read-only Solana slot with no switch buttons", () => {
    const html = renderToStaticMarkup(
      createElement(ChainStatusListView, {
        loading: false,
        error: false,
        stale: false,
        chains: [
          {
            type: "evm",
            chainId: 84532,
            name: "Base Sepolia",
            version: "v1",
            vault: "0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2",
            explorer: "https://sepolia.basescan.org",
            displayStatus: "live",
            label: "Live",
          },
        ],
      }),
    );
    expect(html).toContain("Base Sepolia");
    expect(html).toContain("Live");
    expect(html).toContain("chain-row-solana-slot");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("EVM Chains");
    expect(html).not.toContain("MATIC");
  });

  it("renders Live, Coming soon, Retired, Unavailable, and SVM Solana from index.json without duplicating Solana", () => {
    const html = renderToStaticMarkup(
      createElement(ChainStatusListView, {
        loading: false,
        error: false,
        stale: false,
        chains: [
          { type: "evm", chainId: 84532, name: "Base Sepolia", version: "v1", displayStatus: "live", label: "Live" },
          { type: "evm", chainId: 421614, name: "Arbitrum Sepolia", version: "v2", displayStatus: "coming_soon", label: "Coming soon" },
          { type: "evm", chainId: 80002, name: "Polygon Amoy", version: "v1", displayStatus: "retired", label: "Retired" },
          { type: "evm", chainId: 11155420, name: "OP Sepolia", version: "v2", displayStatus: "unavailable", label: "Unavailable" },
          { type: "svm", chainId: "solana-mainnet", name: "Solana", version: "kamino", displayStatus: "solana_separate", label: "Solana dashboard" },
        ],
      }),
    );
    expect(html).toContain("Base Sepolia");
    expect(html).toContain("Arbitrum Sepolia");
    expect(html).toContain("Coming soon");
    expect(html).toContain("Polygon Amoy");
    expect(html).toContain("Retired");
    expect(html).toContain("OP Sepolia");
    expect(html).toContain("Unavailable");
    expect(html).toContain("Open Solana Dashboard");
    expect(html).not.toContain("chain-row-solana-slot");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("EVM Chains");
    expect(html).not.toContain("MATIC");
  });
});
