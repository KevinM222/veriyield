// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {ChainConfig} from "../libraries/ChainConfig.sol";
import {IYearnVaultFactory} from "../interfaces/IYearnVault.sol";

interface ICreateX {
    function deployCreate2(bytes32 salt, bytes memory initCode) external payable returns (address newContract);
}

interface IYearnFactoryGov {
    function governance() external view returns (address);
    function pendingGovernance() external view returns (address);
    function vault_original() external view returns (address);
    function apiVersion() external view returns (string memory);
    function protocol_fee_config() external view returns (uint16 feeBps, address recipient);
    function protocol_fee_config(address target) external view returns (uint16 feeBps, address recipient);
    function use_custom_protocol_fee(address target) external view returns (bool);
    function shutdown() external view returns (bool);
}

interface ITokenizedStrategyFactory {
    function FACTORY() external view returns (address);
    function apiVersion() external view returns (string memory);
}

/// @notice Deploys Yearn's published V3.1.1 creation bytecode through CreateX.
/// The init code is the payload from Yearn's own CreateX transactions. Nothing
/// is recompiled. CreateX is present on Optimism and Polygon, so the canonical
/// addresses match Ethereum, Base, Arbitrum, and Avalanche.
library YearnV311 {
    address internal constant CREATE_X = 0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed;
    address internal constant VAULT_ORIGINAL = 0xc1F484Dee9a586c122D658B8AFE3436c2F4290be;
    address internal constant FACTORY = 0x311de24e48C360B9A7765E7aB7eCDBABCd27B134;
    address internal constant TOKENIZED_STRATEGY = 0x3110D1Eec90f0651C18e75AD37711A8777342504;
    /// @dev Yearn's published factory constructor governance. Not a VeriYield Safe.
    address internal constant PUBLISHED_GOVERNANCE = 0x6f3cBE2ab3483EC4BA7B672fbdCa0E9B33F88db8;

    bytes32 internal constant SALT_VAULT = bytes32(uint256(0x235b));
    bytes32 internal constant SALT_STRATEGY = bytes32(uint256(0xa47));

    bytes32 internal constant FACTORY_CODEHASH = 0x56914c8f834a9086a79a25bc31533843ea166d2efcd08e7d12793ce231b8b804;
    bytes32 internal constant ORIGINAL_CODEHASH = 0x6909c58e42814ae46cadd909f29f19163751b77ff4a2ccf62c5a87e933e02be6;
    bytes32 internal constant STRATEGY_CODEHASH = 0x38c3b5bb5cd304e4759807d31f37c440ff9cb9811b35c3c61b8c81e3d61fd16f;

    error YearnMismatch(string what);
    error CreateXMissing();

    function needsLocalDeploy(uint256 chainId) internal pure returns (bool) {
        return chainId == 10 || chainId == 137;
    }

    function deployPublished(bytes memory originalInit, bytes memory factoryInit, bytes memory strategyInit) internal {
        if (CREATE_X.code.length == 0) revert CreateXMissing();
        ICreateX createX = ICreateX(CREATE_X);
        if (VAULT_ORIGINAL.code.length == 0) {
            address original = createX.deployCreate2(SALT_VAULT, originalInit);
            if (original != VAULT_ORIGINAL) revert YearnMismatch("original address");
        }
        if (FACTORY.code.length == 0) {
            address factory = createX.deployCreate2(SALT_VAULT, factoryInit);
            if (factory != FACTORY) revert YearnMismatch("factory address");
        }
        if (TOKENIZED_STRATEGY.code.length == 0) {
            address strategy = createX.deployCreate2(SALT_STRATEGY, strategyInit);
            if (strategy != TOKENIZED_STRATEGY) revert YearnMismatch("strategy address");
        }
    }

    /// @notice Runtime bytecode must match the reference hashes. Governance and
    /// the protocol fee recipient are storage, so they are not part of the hash.
    function assertRuntimeMatch() internal view {
        if (FACTORY.codehash != FACTORY_CODEHASH) revert YearnMismatch("factory code");
        if (VAULT_ORIGINAL.codehash != ORIGINAL_CODEHASH) revert YearnMismatch("original code");
        if (TOKENIZED_STRATEGY.codehash != STRATEGY_CODEHASH) revert YearnMismatch("strategy code");
        assertKeyConfig();
    }

    /// @notice Byte-for-byte equality against Yearn's runtime on a reference chain.
    /// `expected` is the `eth_getCode` payload stored from Base.
    function assertRuntimeBytes(bytes memory factoryCode, bytes memory originalCode, bytes memory strategyCode)
        internal
        view
    {
        if (keccak256(FACTORY.code) != keccak256(factoryCode) || FACTORY.code.length != factoryCode.length) {
            revert YearnMismatch("factory bytes");
        }
        if (
            keccak256(VAULT_ORIGINAL.code) != keccak256(originalCode)
                || VAULT_ORIGINAL.code.length != originalCode.length
        ) revert YearnMismatch("original bytes");
        if (
            keccak256(TOKENIZED_STRATEGY.code) != keccak256(strategyCode)
                || TOKENIZED_STRATEGY.code.length != strategyCode.length
        ) revert YearnMismatch("strategy bytes");
        assertRuntimeMatch();
    }

    function assertKeyConfig() internal view {
        IYearnFactoryGov factory = IYearnFactoryGov(FACTORY);
        if (keccak256(bytes(factory.apiVersion())) != keccak256("3.1.1")) revert YearnMismatch("api");
        if (factory.shutdown()) revert YearnMismatch("shutdown");
        if (factory.vault_original() != VAULT_ORIGINAL) revert YearnMismatch("vault original");
        if (factory.governance() != PUBLISHED_GOVERNANCE) revert YearnMismatch("governance");
        if (factory.pendingGovernance() != address(0)) revert YearnMismatch("pending governance");
        if (ITokenizedStrategyFactory(TOKENIZED_STRATEGY).FACTORY() != FACTORY) revert YearnMismatch("strategy factory");
        if (keccak256(bytes(ITokenizedStrategyFactory(TOKENIZED_STRATEGY).apiVersion())) != keccak256("3.1.1")) {
            revert YearnMismatch("strategy api");
        }
        // No-argument protocol_fee_config uses msg.sender as the key, so this
        // is the default fee only. Per-strategy custom fees are checked after launch.
        (uint16 feeBps,) = factory.protocol_fee_config();
        if (feeBps != 0) revert YearnMismatch("protocol fee");
    }

    /// @notice After launch, the effective fee for this vault or strategy must
    /// be 0 and the factory must not have a custom-fee flag for it.
    function assertNoCustomFee(address target) internal view {
        IYearnFactoryGov factory = IYearnFactoryGov(FACTORY);
        if (factory.use_custom_protocol_fee(target)) revert YearnMismatch("custom fee");
        (uint16 feeBps,) = factory.protocol_fee_config(target);
        if (feeBps != 0) revert YearnMismatch("protocol fee");
    }

    /// @notice Launch gate on the six mainnets. Refuses unless the canonical
    /// Yearn V3.1.1 runtime matches, InitGov is governance with no pending
    /// transfer, the factory is not shut down, TokenizedStrategy points at
    /// that factory, and the protocol fee is 0 bps. Testnets and local Anvil
    /// do not use Yearn and return.
    function requireLaunchReady() internal view {
        if (!ChainConfig.isMainnet(block.chainid)) return;
        assertRuntimeMatch();
        ChainConfig.Config memory cfg = ChainConfig.current();
        if (cfg.vaultFactory != FACTORY || cfg.tokenizedStrategy != TOKENIZED_STRATEGY) {
            revert YearnMismatch("chain config");
        }
    }
}
