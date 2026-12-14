// SPDX-License-Identifier: AGPL-3.0
pragma solidity >=0.8.20;

/// @notice Uniswap SwapRouter02 `exactInputSingle`. Deadline is not in this struct.
/// The caller checks it. `amountOutMinimum` is enforced by the router.
interface ISwapRouter02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}
