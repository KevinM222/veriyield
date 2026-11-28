// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import "@openzeppelin/contracts/access/Ownable.sol";

/**
 * @title VeriYieldVault
 * @notice ERC-4626 vault for SI Agents. Integration points for Chainlink for Agents / CRE.
 * @dev Depositors receive shares. SI Agent (via CRE) can rebalance under guardrails.
 */
contract VeriYieldVault is ERC4626, Ownable {
    // Chainlink for Agents / CRE integration points
    address public creForwarder;
    mapping(address => bool) public authorizedAgents;

    event AgentAction(address agent, string action, uint256 amount);

    constructor(IERC20 asset) ERC4626(asset) ERC20("VeriYield USDC", "vyUSDC") Ownable(msg.sender) {}

    function setCREForwarder(address _forwarder) external onlyOwner {
        creForwarder = _forwarder;
    }

    function authorizeAgent(address agent, bool authorized) external onlyOwner {
        authorizedAgents[agent] = authorized;
    }

    // Example: Agent rebalance hook (to be called via CRE report)
    function executeAgentRebalance(uint256 amount, string calldata reason) external {
        require(authorizedAgents[msg.sender] || msg.sender == creForwarder, "Unauthorized");
        // Logic for rebalancing under guardrails would go here
        emit AgentAction(msg.sender, reason, amount);
    }

    // Standard ERC-4626 functions inherited
}
