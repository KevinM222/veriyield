// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {VeriYieldTimelock} from "../VeriYieldTimelock.sol";
import {GuardianModule} from "../GuardianModule.sol";
import {OracleDepositHook} from "../OracleDepositHook.sol";
import {Reporter} from "../Reporter.sol";
import {AllocatorGuard} from "../AllocatorGuard.sol";
import {VeriYieldRoleManager} from "../VeriYieldRoleManager.sol";
import {BaseConstants} from "../libraries/BaseConstants.sol";
import {TestnetConstants} from "./TestnetConstants.sol";
import {TestnetSequencerBypass} from "./TestnetSequencerBypass.sol";
import {TestnetVault} from "./TestnetVault.sol";
import {TestnetDirectAaveStrategy} from "./TestnetDirectAaveStrategy.sol";

/// @title TestnetSystem
/// @notice One-transaction deploy of the Base Sepolia profile.
/// Yearn's factory is not on Base Sepolia, so this deploys {TestnetVault} and
/// {TestnetDirectAaveStrategy} instead of the mainnet lender. The price feed is
/// the Sepolia USDC/USD proxy. The sequencer input is {TestnetSequencerBypass},
/// which cannot be constructed on chain id 8453. This constructor also reverts
/// on 8453, with or without VERIYIELD_ALLOW_MAINNET.
contract TestnetSystem {
    using SafeERC20 for IERC20;

    /// @dev Not an on-chain contract. The role manager only compares this value to the vault's FACTORY().
    address public constant FACTORY_MARKER = address(uint160(uint256(keccak256("veriyield.testnet.vault.factory"))));

    address public immutable ownerSafe;
    address public immutable guardian;
    address public immutable allocator;
    address public immutable vault;
    address public immutable strategy;
    address public immutable hook;
    address public immutable guardianModule;
    address public immutable reporter;
    address public immutable allocatorGuard;
    address public immutable roleManager;
    address public immutable timelock48;
    address public immutable timelock72;
    address public immutable sequencerBypass;
    address public immutable priceFeed;

    error MainnetBlocked();
    error WrongChain(uint256 chainId);
    error SeedMissing();
    error BadActors();

    constructor(address ownerSafe_, address guardian_, address allocator_, uint256 seed_) {
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (block.chainid != TestnetConstants.CHAIN_ID && block.chainid != 31337) revert WrongChain(block.chainid);
        if (ownerSafe_ == address(0) || guardian_ == address(0) || allocator_ == address(0)) revert BadActors();
        if (ownerSafe_ == guardian_ || ownerSafe_ == allocator_ || guardian_ == allocator_) revert BadActors();
        if (seed_ == 0 || IERC20(TestnetConstants.USDC).balanceOf(address(this)) < seed_) revert SeedMissing();

        ownerSafe = ownerSafe_;
        guardian = guardian_;
        allocator = allocator_;
        priceFeed = TestnetConstants.USDC_USD_FEED;

        (address tl48, address tl72) = _timelocks(ownerSafe_);
        timelock48 = tl48;
        timelock72 = tl72;

        TestnetVault vault_ = new TestnetVault(TestnetConstants.USDC, address(this), FACTORY_MARKER);
        vault = address(vault_);

        GuardianModule gm = new GuardianModule(ownerSafe_, guardian_, vault, tl48, tl72, address(this), true, false);
        guardianModule = address(gm);
        _grantCanceller(tl48, address(gm));
        _grantCanceller(tl72, address(gm));

        TestnetSequencerBypass bypass = new TestnetSequencerBypass();
        sequencerBypass = address(bypass);

        OracleDepositHook hook_ = new OracleDepositHook(
            vault, address(gm), tl48, priceFeed, address(bypass), TestnetConstants.DEPOSIT_CAP, true, true
        );
        hook = address(hook_);
        gm.setHook(address(hook_));
        gm.close();

        TestnetDirectAaveStrategy strategy_ = new TestnetDirectAaveStrategy(
            vault, TestnetConstants.USDC, TestnetConstants.AAVE_POOL, TestnetConstants.AUSDC
        );
        strategy = address(strategy_);

        Reporter reporter_ = new Reporter(vault);
        reporter = address(reporter_);
        AllocatorGuard guard = new AllocatorGuard(vault, address(gm), tl72, allocator_, strategy);
        allocatorGuard = address(guard);

        VeriYieldRoleManager rm = new VeriYieldRoleManager(
            tl72,
            tl48,
            address(this),
            address(gm),
            address(guard),
            address(reporter_),
            TestnetConstants.USDC,
            FACTORY_MARKER
        );
        roleManager = address(rm);

        IERC20(TestnetConstants.USDC).forceApprove(vault, seed_);
        vault_.deposit(seed_, BaseConstants.BURN);
        vault_.set_deposit_hook(address(hook_), false);
        vault_.add_strategy(strategy, true);
        vault_.update_max_debt_for_strategy(strategy, BaseConstants.AAVE_CAP_ABS);

        rm.commitVault(vault);
        vault_.transfer_role_manager(address(rm));
        rm.acceptVaultRoleManager();
        rm.grantLaunchRoles(tl48);
        rm.close();
    }

    function _timelocks(address ownerSafe_) internal returns (address tl48, address tl72) {
        address[] memory proposers = new address[](1);
        proposers[0] = ownerSafe_;
        address[] memory executors = new address[](1);
        executors[0] = ownerSafe_;
        TimelockController a =
            new VeriYieldTimelock(TestnetConstants.DELAY, proposers, executors, address(this), TestnetConstants.DELAY);
        TimelockController b =
            new VeriYieldTimelock(TestnetConstants.DELAY, proposers, executors, address(this), TestnetConstants.DELAY);
        tl48 = address(a);
        tl72 = address(b);
    }

    function _grantCanceller(address timelock, address module) internal {
        TimelockController tl = TimelockController(payable(timelock));
        tl.grantRole(tl.CANCELLER_ROLE(), module);
        tl.renounceRole(tl.DEFAULT_ADMIN_ROLE(), address(this));
    }
}

/// @notice Pulls the seed and deploys {TestnetSystem} in one transaction.
contract TestnetFactory {
    using SafeERC20 for IERC20;

    uint256 internal nextNonce = 1;

    function deploy(address ownerSafe, address guardian, address allocator, uint256 seed)
        external
        returns (TestnetSystem system)
    {
        address predicted = _predict(address(this), nextNonce);
        IERC20(TestnetConstants.USDC).safeTransferFrom(msg.sender, predicted, seed);
        system = new TestnetSystem(ownerSafe, guardian, allocator, seed);
        if (address(system) != predicted) revert TestnetSystem.SeedMissing();
        nextNonce += 1;
    }

    function _predict(address deployer, uint256 nonce) internal pure returns (address) {
        bytes memory data;
        if (nonce == 0) {
            data = abi.encodePacked(bytes1(0xd6), bytes1(0x94), deployer, bytes1(0x80));
        } else if (nonce <= 0x7f) {
            data = abi.encodePacked(bytes1(0xd6), bytes1(0x94), deployer, uint8(nonce));
        } else {
            data = abi.encodePacked(bytes1(0xd7), bytes1(0x94), deployer, bytes1(0x81), uint8(nonce));
        }
        return address(uint160(uint256(keccak256(data))));
    }
}
