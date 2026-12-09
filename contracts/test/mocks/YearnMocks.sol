// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {BaseStrategy} from "@tokenized-strategy/BaseStrategy.sol";

/// @notice 6-decimal USDC stand-in. `mint` is public on purpose and only for tests.
/// Production and testnet deploy scripts must not construct this token. The local
/// migrator rehearsal is the only script that does, and it reverts unless the
/// chain id is 31337.
contract MockUSDC is ERC20 {
    constructor() ERC20("Mock USDC", "USDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice Chainlink aggregator the deposit hook can be pointed at by etching
/// this runtime onto the feed address the production hook already stores.
contract MockAggregator {
    uint80 public roundId;
    int256 public answer;
    uint256 public startedAt;
    uint256 public updatedAt;
    uint80 public answeredInRound;

    function setRound(uint80 roundId_, int256 answer_, uint256 startedAt_, uint256 updatedAt_, uint80 answeredInRound_)
        external
    {
        roundId = roundId_;
        answer = answer_;
        startedAt = startedAt_;
        updatedAt = updatedAt_;
        answeredInRound = answeredInRound_;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (roundId, answer, startedAt, updatedAt, answeredInRound);
    }

    function decimals() external pure returns (uint8) {
        return 8;
    }

    function description() external pure returns (string memory) {
        return "USDC / USD";
    }
}

/// @notice Yield strategy on the real TokenizedStrategy v3.1.1 implementation.
/// Funds stay idle in this contract, so a vault withdraw can pay them out.
/// `realizeLoss` moves asset away so the next report is a loss.
contract MockYieldStrategy is BaseStrategy {
    address public immutable sink;

    constructor(address asset_, address sink_) BaseStrategy(asset_, "Mock Yield") {
        sink = sink_;
    }

    function _deployFunds(uint256) internal override {}

    function _freeFunds(uint256) internal override {}

    function _harvestAndReport() internal view override returns (uint256) {
        return asset.balanceOf(address(this));
    }

    function realizeLoss(uint256 amount) external {
        uint256 bal = asset.balanceOf(address(this));
        if (amount > bal) amount = bal;
        if (amount == 0) return;
        asset.transfer(sink, amount);
    }
}
