// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {VeriYieldBoundedTradingStrategy} from "../src/VeriYieldBoundedTradingStrategy.sol";
import {VeriYieldCreReceiver} from "../src/VeriYieldCreReceiver.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {FreshConfig, TestnetDeployment, TestnetDeployer} from "../src/testnet/TestnetDeployer.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";

interface IFreshSafe {
    function setup(
        address[] calldata owners,
        uint256 threshold,
        address to,
        bytes calldata data,
        address fallbackHandler,
        address paymentToken,
        uint256 payment,
        address payable paymentReceiver
    ) external;

    function getThreshold() external view returns (uint256);
    function getOwners() external view returns (address[] memory);
    function nonce() external view returns (uint256);
    function getTransactionHash(
        address to,
        uint256 value,
        bytes calldata data,
        uint8 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address refundReceiver,
        uint256 nonce_
    ) external view returns (bytes32);
    function execTransaction(
        address to,
        uint256 value,
        bytes calldata data,
        uint8 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address payable refundReceiver,
        bytes memory signatures
    ) external payable returns (bool);
}

interface IFreshSafeFactory {
    function createProxyWithNonce(address singleton, bytes memory initializer, uint256 saltNonce)
        external
        returns (address proxy);
}

/// @notice Fork-only rehearsal of a new testnet stack whose owner is a real
/// Safe (v1.4.1 L2 factory, threshold 2). The trading strategy is on the vault
/// queue and approved on AllocatorGuard. TL72 is its admin.
///
/// Kevin's wallets below are placeholders, the same ones the signer-rotation
/// dry-run uses. Nothing is broadcast. No private key is read or logged. The
/// two Safe owner keys are derived from public labels and are not printed.
contract DeployFreshStack is Script, TestnetDeployer {
    /// @dev Placeholders, not Kevin's wallets.
    address public constant PLACEHOLDER_A = 0x278153327E62d01aa0702a1941b58942ABf08f2F;
    address public constant PLACEHOLDER_B = 0xa31Cf7629D1c9409fCE0Ed25E9260D0FAeC60249;
    address public constant PLACEHOLDER_GUARDIAN = 0xBfF6a0Aba2a3a09e3B20211D8F11f55c7D4b7FdD;
    address public constant PLACEHOLDER_ALLOCATOR = 0x6cD52D32Cb7102D8bed2303e11b8f12e8B5D7BFe;

    address public constant SAFE_SINGLETON = 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762;
    address public constant SAFE_FACTORY = 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67;
    address public constant SAFE_FALLBACK = 0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99;

    /// @dev Placeholder until `cre workflow deploy` prints the real workflow id.
    /// Replace the whole tuple with `setWorkflow` through TL72. The name and the
    /// owner below are placeholders too. Do not treat this hash as the live id.
    bytes32 public constant PLACEHOLDER_WORKFLOW_ID = keccak256("veriyield.cre.workflow.placeholder");
    /// @dev Plaintext placeholder. The live value is the trading workflow's exact
    /// workflow-name. TL72 replaces the tuple. `"veriyield"` encodes as
    /// `0x30316434663137356333`.
    string public constant PLACEHOLDER_WORKFLOW_NAME = "veriyield";

    uint256 internal constant TRADING_CAP_ABS = 200_000e6;
    uint256 internal constant TRADING_CAP_BPS = 1_500;
    uint256 internal constant TRADING_MAX_LOSS = 100;

    address public ownerSafe;
    address public safeOwnerA;
    address public safeOwnerB;
    address public payer;
    TestnetDeployment internal system;
    uint256 public safeThreshold;
    uint256 public tradingCapBps;
    uint256 public tradingMaxLoss;
    bool public usedRealSafe;
    bool public singleSigBlocked;
    bool public twoKeyFromSafe;
    bool public shutdownConfirmed;
    bool public depositsClosed;
    address public creReceiver;
    bool public receiverIsTrader;
    bool public receiverIsAllocator;

    uint256 internal keyA;
    uint256 internal keyB;

    error BroadcastRefused();
    error NoCode(address who);
    error SafeThreshold(uint256 threshold);
    error MintFailed();
    error NotWired();
    error SafeExecFailed();

    function run() external {
        _run(false);
    }

    /// @notice `true` always reverts. There is no send path and no key is read.
    function runAs(bool broadcasting) external {
        _run(broadcasting);
    }

    function _run(bool broadcasting) internal {
        if (broadcasting || _broadcasting()) revert BroadcastRefused();
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (block.chainid != TestnetConstants.CHAIN_ID) {
            vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        }
        if (block.chainid != TestnetConstants.CHAIN_ID) revert WrongChain(block.chainid);
        if (SAFE_FACTORY.code.length == 0 || SAFE_SINGLETON.code.length == 0) revert NoCode(SAFE_FACTORY);

        _deploySafe();
        _deployStack();
        _assertWired();
        _twoKeyAndShutdown();
        _log();
    }

    function _deployStack() internal {
        payer = makeAddr("fresh-stack-deployer");
        _mint(payer, TestnetConstants.SEED);
        _deployWith(_fresh());
    }

    /// @dev Separate from {_deployStack} so the limits struct and the deploy are not one stack frame.
    function _deployWith(FreshConfig memory fresh) internal {
        vm.startPrank(payer);
        system = _deploy(
            payer, ownerSafe, PLACEHOLDER_GUARDIAN, PLACEHOLDER_ALLOCATOR, TestnetConstants.SEED, PLACEHOLDER_A, fresh
        );
        vm.stopPrank();
    }

    function _fresh() internal pure returns (FreshConfig memory fresh) {
        fresh.trader = PLACEHOLDER_A;
        fresh.proposer3 = PLACEHOLDER_B;
        fresh.tradingCapAbs = TRADING_CAP_ABS;
        fresh.tradingCapBps = TRADING_CAP_BPS;
        fresh.tradingMaxLossBps = TRADING_MAX_LOSS;
        fresh.limits = VeriYieldBoundedTradingStrategy.Limits({
            maxTradeAbs: 2_000e6,
            turnoverAbs: 10_000e6,
            maxExposureBps: 2_000,
            cooldown: 15 minutes,
            maxSlippageBps: 100,
            maxDrawdownBps: 1_000,
            ethStaleAfter: 1 hours,
            usdcStaleAfter: 25 hours
        });
    }

    function _deploySafe() internal {
        keyA = uint256(keccak256("veriyield.fresh-stack.safe-owner.1"));
        keyB = uint256(keccak256("veriyield.fresh-stack.safe-owner.2"));
        keyA = (keyA % (SECP256K1_ORDER - 1)) + 1;
        keyB = (keyB % (SECP256K1_ORDER - 1)) + 1;
        safeOwnerA = vm.addr(keyA);
        safeOwnerB = vm.addr(keyB);
        if (safeOwnerA > safeOwnerB) {
            (safeOwnerA, safeOwnerB) = (safeOwnerB, safeOwnerA);
            (keyA, keyB) = (keyB, keyA);
        }
        ownerSafe = IFreshSafeFactory(SAFE_FACTORY)
            .createProxyWithNonce(SAFE_SINGLETON, _safeInit(), uint256(keccak256("veriyield.fresh-stack.safe")));
        usedRealSafe = true;
        safeThreshold = IFreshSafe(ownerSafe).getThreshold();
        if (safeThreshold != 2) revert SafeThreshold(safeThreshold);
        if (IFreshSafe(ownerSafe).getOwners().length != 2) revert SafeThreshold(safeThreshold);
    }

    function _safeInit() internal view returns (bytes memory) {
        address[] memory owners = new address[](2);
        owners[0] = safeOwnerA;
        owners[1] = safeOwnerB;
        return abi.encodeCall(
            IFreshSafe.setup, (owners, 2, address(0), bytes(""), SAFE_FALLBACK, address(0), uint256(0), payable(address(0)))
        );
    }

    function _assertWired() internal {
        TestnetVault vault = TestnetVault(system.vault);
        address[] memory queue = vault.get_default_queue();
        if (queue.length != 2 || queue[0] != system.strategy || queue[1] != system.tradingStrategy) revert NotWired();
        if (vault.strategy() != system.strategy) revert NotWired();
        (bool approved, uint256 capAbs, uint256 capBps, uint256 maxLoss) =
            AllocatorGuard(system.allocatorGuard).configs(system.tradingStrategy);
        if (!approved || capAbs != TRADING_CAP_ABS || capBps != TRADING_CAP_BPS || maxLoss != TRADING_MAX_LOSS) {
            revert NotWired();
        }
        tradingCapBps = capBps;
        tradingMaxLoss = maxLoss;
        VeriYieldBoundedTradingStrategy book = VeriYieldBoundedTradingStrategy(system.tradingStrategy);
        if (book.TIMELOCK() != system.timelock72 || book.emergencyAdmin() != system.guardianModule) revert NotWired();
        if (!book.isTrader(PLACEHOLDER_A)) revert NotWired();
        if (GuardianModule(system.guardianModule).OWNER_SAFE() != ownerSafe) revert NotWired();
        if (AllocatorGuard(system.allocatorGuard).bootstrapper() != address(0)) revert NotWired();
    }

    function _twoKeyAndShutdown() internal {
        bytes memory enable = abi.encodeCall(GuardianModule.enableTwoKeyShutdown, ());
        _exec(system.guardianModule, enable, false);
        singleSigBlocked = true;
        _exec(system.guardianModule, enable, true);
        if (!GuardianModule(system.guardianModule).twoKeyShutdown()) revert NotWired();
        twoKeyFromSafe = true;
        _wireReceiver();

        vm.prank(PLACEHOLDER_GUARDIAN);
        GuardianModule(system.guardianModule).proposeShutdown();
        bytes memory confirm = abi.encodeCall(GuardianModule.confirmShutdown, ());
        _exec(system.guardianModule, confirm, true);
        shutdownConfirmed = TestnetVault(system.vault).isShutdown();
        depositsClosed = TestnetVault(system.vault).maxDeposit(address(1)) == 0;
        if (!shutdownConfirmed || !depositsClosed) revert NotWired();
    }

    function _wireReceiver() internal {
        creReceiver = _newReceiver();
        _grantReceiver();
        receiverIsTrader = VeriYieldBoundedTradingStrategy(system.tradingStrategy).isTrader(creReceiver);
        receiverIsAllocator = AllocatorGuard(system.allocatorGuard).allocators(creReceiver);
        VeriYieldCreReceiver wired = VeriYieldCreReceiver(payable(creReceiver));
        if (!receiverIsTrader || !receiverIsAllocator) revert NotWired();
        if (!wired.isForwarder(TestnetConstants.CRE_FORWARDER)) revert NotWired();
        if (wired.isForwarder(TestnetConstants.CRE_SIM_FORWARDER)) revert NotWired();
        if (wired.CHAIN_SELECTOR() != TestnetConstants.CRE_CHAIN_SELECTOR) revert NotWired();
    }

    function _newReceiver() internal returns (address) {
        address[] memory forwarders = new address[](1);
        forwarders[0] = TestnetConstants.CRE_FORWARDER;
        return address(
            new VeriYieldCreReceiver(
                VeriYieldCreReceiver.Init({
                    strategy: system.tradingStrategy,
                    guard: system.allocatorGuard,
                    guardianModule: system.guardianModule,
                    timelock: system.timelock72,
                    chainSelector: TestnetConstants.CRE_CHAIN_SELECTOR,
                    workflowId: vm.envOr("CRE_RECEIVER_WORKFLOW_ID", PLACEHOLDER_WORKFLOW_ID),
                    workflowName: vm.envOr("CRE_RECEIVER_WORKFLOW_NAME", PLACEHOLDER_WORKFLOW_NAME),
                    workflowOwner: vm.envOr("CRE_RECEIVER_WORKFLOW_OWNER", PLACEHOLDER_A)
                }),
                forwarders
            )
        );
    }

    function _grantReceiver() internal {
        TimelockController tl = TimelockController(payable(system.timelock72));
        bytes memory traderData = abi.encodeCall(VeriYieldBoundedTradingStrategy.setTrader, (creReceiver, true));
        bytes memory allocData = abi.encodeCall(AllocatorGuard.proposeAllocator, (creReceiver));
        bytes32 traderSalt = keccak256("veriyield.cre.trader");
        bytes32 allocSalt = keccak256("veriyield.cre.allocator");
        uint256 delay = tl.getMinDelay();
        vm.startPrank(PLACEHOLDER_A);
        tl.schedule(system.tradingStrategy, 0, traderData, bytes32(0), traderSalt, delay);
        tl.schedule(system.allocatorGuard, 0, allocData, bytes32(0), allocSalt, delay);
        vm.warp(block.timestamp + delay);
        tl.execute(system.tradingStrategy, 0, traderData, bytes32(0), traderSalt);
        tl.execute(system.allocatorGuard, 0, allocData, bytes32(0), allocSalt);
        vm.stopPrank();
        vm.prank(PLACEHOLDER_GUARDIAN);
        AllocatorGuard(system.allocatorGuard).confirmAllocator(creReceiver);
    }

    function _exec(address to, bytes memory data, bool both) internal {
        uint256[] memory keys = new uint256[](both ? 2 : 1);
        keys[0] = keyA;
        if (both) keys[1] = keyB;
        bytes memory sigs = _sign(ownerSafe, to, data, keys);
        (bool ok, bytes memory ret) = ownerSafe.call(
            abi.encodeCall(
                IFreshSafe.execTransaction, (to, 0, data, 0, 0, 0, 0, address(0), payable(address(0)), sigs)
            )
        );
        if (both) {
            if (!ok) revert SafeExecFailed();
            return;
        }
        if (ok) revert SafeExecFailed();
        if (!_isString(ret, "GS020")) revert SafeExecFailed();
    }

    function _sign(address safe, address to, bytes memory data, uint256[] memory keys)
        internal
        view
        returns (bytes memory sigs)
    {
        uint256 n = keys.length;
        uint256[] memory ordered = new uint256[](n);
        for (uint256 i = 0; i < n; i++) ordered[i] = keys[i];
        if (n == 2 && vm.addr(ordered[1]) < vm.addr(ordered[0])) {
            (ordered[0], ordered[1]) = (ordered[1], ordered[0]);
        }
        bytes32 hash = _safeHash(safe, to, data);
        for (uint256 i = 0; i < n; i++) {
            (uint8 v, bytes32 r, bytes32 s) = vm.sign(ordered[i], hash);
            sigs = abi.encodePacked(sigs, r, s, v);
        }
    }

    function _safeHash(address safe, address to, bytes memory data) internal view returns (bytes32) {
        uint256 nonce_ = IFreshSafe(safe).nonce();
        return IFreshSafe(safe).getTransactionHash(to, 0, data, 0, 0, 0, 0, address(0), address(0), nonce_);
    }

    function _isString(bytes memory ret, string memory word) internal pure returns (bool) {
        if (ret.length < 68) return false;
        bytes memory reason = new bytes(bytes(word).length);
        for (uint256 i = 0; i < reason.length; i++) {
            reason[i] = ret[i + 68];
        }
        return keccak256(reason) == keccak256(bytes(word));
    }

    function _mint(address to, uint256 amount) internal {
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        if (!ok) revert MintFailed();
    }

    function _log() internal view {
        console2.log("fork chain", block.chainid);
        console2.log("safe", ownerSafe);
        console2.log("safe threshold", safeThreshold);
        console2.log("used real Safe", usedRealSafe);
        console2.log("safe owner A", safeOwnerA);
        console2.log("safe owner B", safeOwnerB);
        console2.log("placeholder proposer A", PLACEHOLDER_A);
        console2.log("placeholder proposer B", PLACEHOLDER_B);
        console2.log("placeholder guardian", PLACEHOLDER_GUARDIAN);
        console2.log("placeholder allocator", PLACEHOLDER_ALLOCATOR);
        console2.log("vault", system.vault);
        console2.log("aave strategy", system.strategy);
        console2.log("trading strategy", system.tradingStrategy);
        console2.log("allocator guard", system.allocatorGuard);
        console2.log("guardian module", system.guardianModule);
        console2.log("timelock72", system.timelock72);
        console2.log("trading cap bps", tradingCapBps);
        console2.log("trading max loss bps", tradingMaxLoss);
        console2.log("single sig blocked", singleSigBlocked);
        console2.log("two key from safe", twoKeyFromSafe);
        console2.log("shutdown confirmed", shutdownConfirmed);
        console2.log("deposits closed", depositsClosed);
        console2.log("cre receiver", creReceiver);
        console2.log("receiver is trader", receiverIsTrader);
        console2.log("receiver is allocator", receiverIsAllocator);
        console2.log("no broadcast");
    }

    function _broadcasting() internal view returns (bool) {
        return vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
    }
}
