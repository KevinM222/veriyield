// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetFeeFactory} from "../src/testnet/TestnetFeeFactory.sol";
import {TestnetFeeStrategy} from "../src/testnet/TestnetFeeStrategy.sol";
import {TokenizedStrategy} from "@tokenized-strategy/TokenizedStrategy.sol";
import {ThresholdSafe} from "../test/mocks/ThresholdSafe.sol";
import {IStrategyControl} from "../src/interfaces/IStrategyControl.sol";

interface IStrategyShares {
    function balanceOf(address account) external view returns (uint256);
    function convertToAssets(uint256 shares) external view returns (uint256);
    function deposit(uint256 assets, address receiver) external returns (uint256);
    function report() external returns (uint256 profit, uint256 loss);
}

interface IFeeVaultStrategy {
    function deposit(uint256 assets, address receiver) external returns (uint256);
}

/// @notice Deploy a fee-capable testnet strategy on Base Sepolia, set 8%,
/// trigger a profit report, and assert fee shares minted to a threshold-2 Safe.
///
/// Dry-run by default. `--broadcast` reverts unless
/// `VERIYIELD_ENABLE_FEE_MINT=true`. Chain 8453 always reverts. This file
/// never logs a private key. Yearn is not deployed on Base Sepolia, so the
/// script deploys TokenizedStrategy and a threshold-2 Safe stand-in. The live
/// v1/v2 TestnetVault stacks have no performance fee and are left unchanged.
contract FeeMintSepolia is Script {
    error MainnetBlocked();
    error WrongChain(uint256 chainId);
    error BroadcastRefused();
    error FeeMintFailed(string what);

    uint256 public feeShares;
    address public ownerSafe;
    address public strategy;
    uint256 public profit;

    function run() external returns (uint256 minted) {
        return _run(_broadcasting());
    }

    function runAs(bool broadcasting) external returns (uint256 minted) {
        return _run(broadcasting);
    }

    function _broadcasting() internal view returns (bool) {
        return vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
    }

    function _run(bool broadcasting) internal returns (uint256 minted) {
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (broadcasting && !vm.envOr("VERIYIELD_ENABLE_FEE_MINT", false)) revert BroadcastRefused();

        if (!broadcasting && block.chainid != TestnetConstants.CHAIN_ID) {
            vm.createSelectFork(vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org")));
        }
        if (block.chainid == BaseConstants.CHAIN_ID) revert MainnetBlocked();
        if (block.chainid != TestnetConstants.CHAIN_ID) revert WrongChain(block.chainid);

        if (broadcasting) {
            vm.startBroadcast(_broadcastKey());
        }

        ownerSafe = address(new ThresholdSafe(2));
        TestnetFeeFactory factory = new TestnetFeeFactory();
        TokenizedStrategy impl = new TokenizedStrategy(address(factory));
        FeeMintRunner runner = new FeeMintRunner(address(0), ownerSafe);
        TestnetFeeStrategy lender = new TestnetFeeStrategy(address(impl), address(runner), address(runner));
        strategy = address(lender);
        runner.bind(strategy);

        runner.configure(BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS);
        IStrategyControl control = IStrategyControl(strategy);

        uint256 depositAmount = 100e6;
        uint256 profitDonation = 10e6;
        _fund(broadcasting, address(runner), depositAmount + profitDonation);
        runner.depositAndDonate(depositAmount, profitDonation);
        uint256 before = IStrategyShares(strategy).balanceOf(ownerSafe);
        (uint256 reportedProfit, uint256 reportedLoss) = runner.report();
        uint256 mintedShares = IStrategyShares(strategy).balanceOf(ownerSafe) - before;
        profit = reportedProfit;
        minted = mintedShares;
        feeShares = minted;

        if (broadcasting) vm.stopBroadcast();

        if (control.performanceFee() != BaseConstants.LAUNCH_PERFORMANCE_FEE_BPS) {
            revert FeeMintFailed("fee");
        }
        if (control.performanceFeeRecipient() != ownerSafe) revert FeeMintFailed("recipient");
        if (reportedLoss != 0) revert FeeMintFailed("loss");
        if (reportedProfit == 0) revert FeeMintFailed("profit");
        if (minted == 0) revert FeeMintFailed("shares");

        console2.log("chain", block.chainid);
        console2.log("ownerSafe", ownerSafe);
        console2.log("strategy", strategy);
        console2.log("implementation", address(impl));
        console2.log("performanceFee", control.performanceFee());
        console2.log("profit", reportedProfit);
        console2.log("loss", reportedLoss);
        console2.log("fee shares minted", minted);
        console2.log("fee assets", IStrategyShares(strategy).convertToAssets(minted));
        console2.log("safe threshold 2 stand-in; live v1/v2 vaults unchanged");
    }

    function _fund(bool broadcasting, address runner, uint256 amount) internal {
        IERC20 usdc = IERC20(TestnetConstants.USDC);
        if (broadcasting) {
            if (usdc.balanceOf(msg.sender) < amount) revert FeeMintFailed("need faucet USDC");
            usdc.transfer(runner, amount);
            return;
        }
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", runner, amount));
        if (!ok) revert FeeMintFailed("mint");
    }

    function _broadcastKey() internal view returns (uint256) {
        if (!vm.envExists("VERIYIELD_TESTNET_PRIVATE_KEY")) revert FeeMintFailed("key");
        return vm.envUint("VERIYIELD_TESTNET_PRIVATE_KEY");
    }
}

/// @dev Holds the depositor address so the script contract does not use `address(this)` as a receiver.
/// This contract is the strategy management, so only the deployer may call it.
contract FeeMintRunner {
    address public strategy;
    address public immutable ownerSafe;
    address public immutable owner;

    error NotOwner();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address strategy_, address ownerSafe_) {
        owner = msg.sender;
        strategy = strategy_;
        ownerSafe = ownerSafe_;
    }

    function bind(address strategy_) external onlyOwner {
        if (strategy != address(0)) revert();
        strategy = strategy_;
    }

    function configure(uint16 feeBps) external onlyOwner {
        IStrategyControl control = IStrategyControl(strategy);
        control.setPerformanceFee(feeBps);
        control.setPerformanceFeeRecipient(ownerSafe);
        control.setProfitMaxUnlockTime(0);
    }

    function depositAndDonate(uint256 depositAmount, uint256 profitDonation) external onlyOwner {
        IERC20 usdc = IERC20(TestnetConstants.USDC);
        usdc.approve(strategy, depositAmount);
        IFeeVaultStrategy(strategy).deposit(depositAmount, address(this));
        usdc.transfer(strategy, profitDonation);
    }

    function report() external onlyOwner returns (uint256 profit, uint256 loss) {
        return IStrategyShares(strategy).report();
    }
}
