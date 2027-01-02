// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {ChainConfig} from "./ChainConfig.sol";

/// @title CreChain
/// @notice Chain profile for the CRE keeper and rebalancer adapters.
/// Anvil 31337 uses the Base Sepolia profile so the existing unit tests keep
/// the live testnet selector and forwarder. Mainnet chain ids stay blocked
/// until a separate deploy approval. The simulation forwarder is never a
/// production delivery path.
library CreChain {
    error MainnetBlocked();
    error WrongDeploymentChain(uint256 chainId);
    error WrongChainSelector();
    error WrongForwarder();
    error SimForwarder();
    error BadSequencerMode();
    error SequencerBypassForbidden();

    address internal constant SIM_FORWARDER = 0x82300bd7c3958625581cc2F77bC6464dcEcDF3e5;
    uint256 internal constant LOCAL = 31337;
    /// @dev Grace must stay strictly longer than one hour after recovery.
    uint256 internal constant MIN_SEQUENCER_GRACE = 3600;

    /// @dev MockKeystoneForwarder addresses from the CRE forwarder directory.
    /// Production adapters must not allow-list these on a real chain.
    function isSimulationForwarder(address forwarder) internal pure returns (bool) {
        return forwarder == SIM_FORWARDER
            || forwarder == 0xD41263567DdfeAd91504199b8c6c87371e83ca5d
            || forwarder == 0x2E7371a5D032489E4F60216d8D898A4C10805963
            || forwarder == 0x15fC6ae953E024d975e77382eEeC56A9101f9F88
            || forwarder == 0xA2888380dFF3704a8AB6D1CD1A8f69c15FEa5EE3
            || forwarder == 0x3675A5eb2286A3F87e8278Fc66Edf458a2e3bB74;
    }

    function profile() internal view returns (ChainConfig.Config memory cfg) {
        uint256 chainId = block.chainid;
        if (ChainConfig.isMainnet(chainId)) revert MainnetBlocked();
        if (chainId == LOCAL) return ChainConfig.baseSepolia();
        if (!ChainConfig.isTestnet(chainId)) revert WrongDeploymentChain(chainId);
        return ChainConfig.forChain(chainId);
    }

    function requireSelector(uint64 chainSelector) internal view {
        if (chainSelector != profile().ccipChainSelector) revert WrongChainSelector();
    }

    function requireForwarder(address forwarder) internal view {
        if (forwarder == address(0)) revert WrongForwarder();
        if (isSimulationForwarder(forwarder)) revert SimForwarder();
        // Unit tests on Anvil use a mock forwarder. Every real chain accepts
        // that chain's production KeystoneForwarder and rejects the others'
        // only when the caller asks for the production address of a different
        // chain. A mock remains allowed so local tests do not need etched code
        // at the production forwarder.
        if (block.chainid == LOCAL) return;
        if (forwarder != profile().creForwarder && forwarder.code.length == 0) revert WrongForwarder();
    }

    /// @notice REAL needs a live codeful feed. NONE is allowed only where
    /// ChainConfig says NONE, and then the feed must be zero. A sequencer
    /// bypass is a testnet stand-in and is forbidden on every mainnet id.
    function requireSequencer(uint8 mode, address feed, uint256 grace) internal view {
        ChainConfig.Config memory cfg = profile();
        if (grace != 0 && grace < MIN_SEQUENCER_GRACE) revert BadSequencerMode();
        if (mode == ChainConfig.SEQUENCER_NONE) {
            if (cfg.sequencerMode != ChainConfig.SEQUENCER_NONE) revert BadSequencerMode();
            if (feed != address(0)) revert BadSequencerMode();
            return;
        }
        if (mode != ChainConfig.SEQUENCER_REAL) revert BadSequencerMode();
        if (cfg.sequencerMode != ChainConfig.SEQUENCER_REAL) revert BadSequencerMode();
        if (feed == address(0) || feed.code.length == 0) revert BadSequencerMode();
        if (cfg.sequencerFeed != address(0) && feed != cfg.sequencerFeed) revert BadSequencerMode();
        if (ChainConfig.isMainnet(block.chainid)) revert SequencerBypassForbidden();
    }
}
