// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("wagmi", () => ({
  useReadContracts: () => ({ data: undefined, isError: false, isPlaceholderData: false, refetch: () => Promise.resolve() }),
}));

import { VaultOraclePanel } from "./VaultOraclePanel";

function renderPanel(chainId, chainlink) {
  return render(createElement(VaultOraclePanel, { chainId, chainlink, peg: null, address: "", connected: false }));
}

function detailsFor(text) {
  return screen.queryByText(text)?.closest("details") || null;
}

afterEach(() => cleanup());

describe("VaultOraclePanel sequencer line (L-1)", () => {
  it("keeps the bypassed testnet sequencer line inside collapsed Details", () => {
    renderPanel(84532, { status: "live" });
    const details = detailsFor("Sequencer check: bypassed (testnet)");
    expect(details).toBeTruthy();
    expect(details.open).toBe(false);
  });

  it("keeps a healthy sequencer line inside collapsed Details", () => {
    renderPanel(42161, { status: "live", sequencerOk: true });
    const details = detailsFor("Sequencer up");
    expect(details).toBeTruthy();
    expect(details.open).toBe(false);
  });

  it("shows a down sequencer in the main view, outside Details", () => {
    renderPanel(42161, { status: "live", sequencerOk: false });
    const line = screen.getByText("Sequencer down or in grace period");
    expect(line.closest("details")).toBeNull();
  });

  it("shows a loading sequencer read in the main view, outside Details", () => {
    renderPanel(10, { status: "loading" });
    const line = screen.getByText("Sequencer …");
    expect(line.closest("details")).toBeNull();
  });

  it("shows the no-feed sequencer line in the main view, outside Details", () => {
    renderPanel(1, { status: "live" });
    const line = screen.getByText("No L2 sequencer feed on this network");
    expect(line.closest("details")).toBeNull();
  });
});
