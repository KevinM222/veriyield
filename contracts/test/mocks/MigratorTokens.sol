// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {TestnetMigrator} from "../../src/testnet/TestnetMigrator.sol";

/// @notice Test-only lender for {TestnetVault}. It custodies the asset, reports
/// its own balance, and can pay `shortWei` less than a withdraw asks for.
/// Not a production strategy and not part of any deploy script.
contract LocalLender {
    address public immutable asset;
    address public immutable vault;
    uint256 public shortWei;

    error NotVault();
    error TransferFailed();

    constructor(address asset_, address vault_) {
        asset = asset_;
        vault = vault_;
    }

    function setShortWei(uint256 shortWei_) external {
        shortWei = shortWei_;
    }

    function estimatedAssets() external view returns (uint256) {
        return IERC20(asset).balanceOf(address(this));
    }

    function deposit(uint256 assets, address) external returns (uint256) {
        if (msg.sender != vault) revert NotVault();
        if (!IERC20(asset).transferFrom(msg.sender, address(this), assets)) revert TransferFailed();
        return assets;
    }

    function withdraw(uint256 assets, address receiver, address) external returns (uint256 got) {
        if (msg.sender != vault) revert NotVault();
        got = assets > shortWei ? assets - shortWei : 0;
        uint256 bal = IERC20(asset).balanceOf(address(this));
        if (got > bal) got = bal;
        if (got > 0 && !IERC20(asset).transfer(receiver, got)) revert TransferFailed();
    }

    /// @dev Moves asset out so the next vault report books a loss.
    function skim(address to, uint256 amount) external {
        if (!IERC20(asset).transfer(to, amount)) revert TransferFailed();
    }
}

/// @notice 6-decimal token with open mint. The sender is debited the full amount
/// and the receiver is credited `amount - fee` (1%, or 1 wei on a smaller amount).
contract FeeOnTransferUSDC {
    string public constant name = "Fee USDC";
    string public constant symbol = "fUSDC";
    uint8 public constant decimals = 6;
    uint256 public constant FEE_BPS = 100;
    address public constant FEE_SINK = address(0xFEE);

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        return _move(msg.sender, to, amount);
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            if (allowed < amount) return false;
            allowance[from][msg.sender] = allowed - amount;
        }
        return _move(from, to, amount);
    }

    function _move(address from, address to, uint256 amount) internal returns (bool) {
        if (to == address(0) || balanceOf[from] < amount) return false;
        uint256 fee = amount * FEE_BPS / 10_000;
        if (fee == 0) fee = 1;
        if (fee >= amount) return false;
        balanceOf[from] -= amount;
        balanceOf[to] += amount - fee;
        balanceOf[FEE_SINK] += fee;
        return true;
    }
}

/// @notice 6-decimal token with open mint. `setFail` makes transfer, transferFrom,
/// and approve return false without moving balances.
contract FalseReturnUSDC {
    string public constant name = "False USDC";
    string public constant symbol = "noUSDC";
    uint8 public constant decimals = 6;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    bool public fail;

    function setFail(bool fail_) external {
        fail = fail_;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        if (fail) return false;
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        if (fail) return false;
        return _move(msg.sender, to, amount);
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        if (fail) return false;
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            if (allowed < amount) return false;
            allowance[from][msg.sender] = allowed - amount;
        }
        return _move(from, to, amount);
    }

    function _move(address from, address to, uint256 amount) internal returns (bool) {
        if (to == address(0) || balanceOf[from] < amount) return false;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

/// @notice Share token whose `transferFrom` returns false. `redeem` counts calls
/// so a test can show the migrator reverted before redeeming.
contract FalseShareVault {
    address public asset;
    uint256 public redeemCalls;
    mapping(address => uint256) public balanceOf;

    constructor(address asset_) {
        asset = asset_;
    }

    function setBalance(address who, uint256 amount) external {
        balanceOf[who] = amount;
    }

    function convertToAssets(uint256 shares) external pure returns (uint256) {
        return shares;
    }

    function maxDeposit(address) external pure returns (uint256) {
        return type(uint256).max;
    }

    function transferFrom(address, address, uint256) external pure returns (bool) {
        return false;
    }

    function redeem(uint256, address, address, uint256) external returns (uint256) {
        redeemCalls += 1;
        return 0;
    }
}

/// @notice Share token that reenters {TestnetMigrator.migrate} from `transferFrom`.
contract ReenteringVault {
    address public asset;
    address public migrator;
    uint256 public redeemCalls;
    mapping(address => uint256) public balanceOf;

    constructor(address asset_) {
        asset = asset_;
    }

    function setBalance(address who, uint256 amount) external {
        balanceOf[who] = amount;
    }

    function setMigrator(address migrator_) external {
        migrator = migrator_;
    }

    function convertToAssets(uint256 shares) external pure returns (uint256) {
        return shares;
    }

    function maxDeposit(address) external pure returns (uint256) {
        return type(uint256).max;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        if (migrator != address(0)) {
            address next = migrator;
            migrator = address(0);
            TestnetMigrator(payable(next)).migrate(amount, 1, 1);
        }
        return true;
    }

    function redeem(uint256, address, address, uint256) external returns (uint256) {
        redeemCalls += 1;
        return 0;
    }
}

/// @notice Pair that would drain a migrator's USDC if `migrate` took vault addresses.
/// `redeem` reports `loot` without paying it. `deposit` pulls that amount to `thief`.
contract DrainVault {
    address public asset;
    address public thief;
    uint256 public loot;

    constructor(address asset_, address thief_, uint256 loot_) {
        asset = asset_;
        thief = thief_;
        loot = loot_;
    }

    function balanceOf(address) external view returns (uint256) {
        return loot;
    }

    function convertToAssets(uint256) external view returns (uint256) {
        return loot;
    }

    function maxDeposit(address) external pure returns (uint256) {
        return type(uint256).max;
    }

    function transferFrom(address, address, uint256) external pure returns (bool) {
        return true;
    }

    function redeem(uint256, address, address, uint256) external view returns (uint256) {
        return loot;
    }

    function deposit(uint256 amount, address) external returns (uint256) {
        require(IERC20(asset).transferFrom(msg.sender, thief, amount), "drain");
        return amount;
    }
}
