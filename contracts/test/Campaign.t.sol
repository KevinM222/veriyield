// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";

import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {VaultRoles} from "../src/libraries/VaultRoles.sol";
import {IAggregatorV3} from "../src/interfaces/IChainlink.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {VeriYieldRoleManager} from "../src/VeriYieldRoleManager.sol";
import {StrategyManagerLock} from "../src/StrategyManagerLock.sol";

interface ICampaignHook {
    function available_deposit_limit(address) external view returns (uint256);
    function post_deposit(address, address, uint256, uint256) external;
}

/// @notice Local vault the campaign drives. It is not Yearn. It exists so the
/// real hook, guard, guardian, and role manager can be called a million times
/// without a fork. Share math rounds down.
contract CampaignVault {
    uint256 public totalSupply;
    uint256 public totalIdle;
    uint256 public totalDebt;
    uint256 public minimum_total_idle;
    uint256 public maxDebt = type(uint256).max;
    address public strategy;
    uint256 public strategyDebt;
    address public deposit_hook;
    address public role_manager;
    address public future_role_manager;
    bool public shutdown;
    bool public paused;
    bool public use_default_queue;
    mapping(address => uint256) public balanceOf;
    mapping(address => uint256) public roles;

    function setStrategy(address strategy_) external {
        strategy = strategy_;
        strategyDebt = 0;
    }

    function setDepositHook(address hook_) external {
        deposit_hook = hook_;
    }

    function totalAssets() public view returns (uint256) {
        return totalIdle + totalDebt;
    }

    function FACTORY() external pure returns (address) {
        return BaseConstants.VAULT_FACTORY;
    }

    function asset() external pure returns (address) {
        return BaseConstants.USDC;
    }

    function strategies(address who) external view returns (uint256, uint256, uint256, uint256) {
        if (who != strategy) return (0, 0, 0, 0);
        return (1, block.timestamp, strategyDebt, maxDebt);
    }

    function isShutdown() external view returns (bool) {
        return shutdown;
    }

    function deposit(uint256 assets, address receiver) external returns (uint256 shares) {
        uint256 limit = deposit_hook == address(0)
            ? type(uint256).max
            : ICampaignHook(deposit_hook).available_deposit_limit(receiver);
        require(assets > 0 && assets <= limit, "over cap");
        uint256 supply = totalSupply;
        uint256 nowAssets = totalIdle + totalDebt;
        shares = (supply == 0 || nowAssets == 0) ? assets : (assets * supply) / nowAssets;
        require(shares > 0, "zero shares");
        totalIdle += assets;
        totalSupply = supply + shares;
        balanceOf[receiver] += shares;
        if (deposit_hook != address(0)) {
            ICampaignHook(deposit_hook).post_deposit(msg.sender, receiver, assets, shares);
        }
    }

    function redeem(uint256 shares, address, address owner) external returns (uint256 assets) {
        require(msg.sender == owner, "not owner");
        require(balanceOf[owner] >= shares && shares > 0, "shares");
        uint256 supply = totalSupply;
        assets = (shares * (totalIdle + totalDebt)) / supply;
        require(assets > 0, "zero assets");
        if (assets > totalIdle) {
            uint256 need = assets - totalIdle;
            require(strategyDebt >= need, "illiquid");
            strategyDebt -= need;
            totalDebt -= need;
            totalIdle += need;
        }
        totalIdle -= assets;
        totalSupply = supply - shares;
        balanceOf[owner] -= shares;
    }

    function update_debt(address who, uint256 target, uint256) external returns (uint256) {
        require(who == strategy, "strategy");
        if (target > maxDebt) target = maxDebt;
        if (target == strategyDebt) return strategyDebt;
        if (target > strategyDebt) {
            if (totalIdle <= minimum_total_idle) return strategyDebt;
            uint256 room = totalIdle - minimum_total_idle;
            uint256 want = target - strategyDebt;
            if (want > room) want = room;
            if (want == 0) return strategyDebt;
            totalIdle -= want;
            totalDebt += want;
            strategyDebt += want;
        } else {
            uint256 back = strategyDebt - target;
            strategyDebt = target;
            totalDebt -= back;
            totalIdle += back;
        }
        return strategyDebt;
    }

    function update_max_debt_for_strategy(address who, uint256 next) external {
        require(who == strategy, "strategy");
        maxDebt = next;
    }

    function shutdown_vault() external {
        shutdown = true;
        deposit_hook = address(0);
    }

    function set_role(address account, uint256 bits) external {
        require(msg.sender == role_manager, "role");
        roles[account] = bits;
    }

    function transfer_role_manager(address next) external {
        require(msg.sender == role_manager, "role");
        future_role_manager = next;
    }

    function accept_role_manager() external {
        require(msg.sender == future_role_manager, "future");
        role_manager = msg.sender;
        future_role_manager = address(0);
    }

    function role_manager_init(address current) external {
        require(role_manager == address(0), "set");
        role_manager = current;
    }

    /// @dev Campaign-only yield. Increases assets without minting shares.
    function donate(uint256 assets) external {
        totalIdle += assets;
    }

    /// @dev Campaign-only loss of idle. Never touches the strategy debt.
    function loseIdle(uint256 assets) external {
        if (assets > totalIdle) assets = totalIdle;
        totalIdle -= assets;
    }
}

contract MockManaged {
    address public management;
    address public pendingManagement;

    function setPending(address next) external {
        pendingManagement = next;
    }

    function acceptManagement() external {
        require(msg.sender == pendingManagement, "pending");
        management = msg.sender;
        pendingManagement = address(0);
    }

    function asset() external pure returns (address) {
        return BaseConstants.USDC;
    }
}

/// @notice Local campaign actor. Foundry's invariant runner calls {step}.
/// A million calls are `FOUNDRY_INVARIANT_RUNS=1000` and `DEPTH=1000`.
contract CampaignHandler is Test {
    uint256 internal constant SEED = 0x5645524959454c44;

    CampaignVault public vault;
    OracleDepositHook public hook;
    AllocatorGuard public guard;
    GuardianModule public gm;
    VeriYieldRoleManager public rm;
    StrategyManagerLock public lock;
    MockManaged public managed;

    address internal owner = makeAddr("c-owner");
    address internal guardian = makeAddr("c-guardian");
    address internal allocator = makeAddr("c-allocator");
    address internal tl48 = makeAddr("c-tl48");
    address internal tl72 = makeAddr("c-tl72");
    address internal reporter = makeAddr("c-reporter");
    address internal strategy = makeAddr("c-strategy");
    address public alice = makeAddr("c-alice");

    int256 internal price = 100_000_000;
    uint256 internal priceAt;
    int256 internal seqAnswer;
    uint256 internal seqStart;
    bool public twoKeyLatched;
    bool public roundTripProfit;
    bool public capBroken;
    bool public idleBroken;
    address[] internal watched;

    function setUp() public {
        vm.warp(1_700_000_000);
        priceAt = block.timestamp;
        seqStart = block.timestamp - 2 hours;
        vault = new CampaignVault();
        vault.role_manager_init(address(this));
        gm = new GuardianModule(owner, guardian, address(vault), tl48, tl72, address(this), false, false);
        hook = new OracleDepositHook(address(vault), address(gm), tl48, address(0), address(0), 0, false, false);
        gm.setHook(address(hook));
        gm.close();
        guard = new AllocatorGuard(address(vault), address(gm), tl72, allocator, strategy);
        vault.setStrategy(strategy);
        vault.setDepositHook(address(hook));
        rm = new VeriYieldRoleManager(
            tl72, tl48, address(this), address(gm), address(guard), reporter, address(0), address(0)
        );
        rm.commitVault(address(vault));
        vault.transfer_role_manager(address(rm));
        rm.acceptVaultRoleManager();
        rm.grantLaunchRoles(tl48);
        rm.close();
        managed = new MockManaged();
        lock = new StrategyManagerLock(tl72, address(this), address(gm));
        managed.setPending(address(lock));
        lock.commitStrategy(address(managed));
        lock.acceptManagement();
        lock.close();
        _pushOracle();
        vm.prank(tl48);
        hook.unpauseDeposits();
        vault.deposit(1_000e6, alice);
        address[12] memory list = [
            alice,
            owner,
            guardian,
            allocator,
            tl48,
            tl72,
            reporter,
            strategy,
            address(gm),
            address(guard),
            address(rm),
            address(lock)
        ];
        for (uint256 i; i < list.length; ++i) {
            watched.push(list[i]);
        }
    }

    uint256 public calls;
    bool public broken;
    uint256 public failWhich;
    uint256 public failWord;

    function step(uint256 word) external {
        if (broken) return;
        calls += 1;
        _step(word);
        _properties(word);
    }

    function _step(uint256 word) internal {
        uint256 kind = word % 10;
        if (kind == 0) {
            uint256 amount = 1e6 + (word % 5_000e6);
            try vault.deposit(amount, alice) {} catch {}
        } else if (kind == 1) {
            uint256 shares = vault.balanceOf(alice);
            if (shares > 1) {
                uint256 burn = 1 + (word % (shares - 1));
                vm.prank(alice);
                try vault.redeem(burn, alice, alice) {} catch {}
            }
        } else if (kind == 2) {
            uint256 amount = 1e6 + (word % 1_000e6);
            uint256 beforeShares = vault.balanceOf(alice);
            try vault.deposit(amount, alice) returns (uint256 minted) {
                vm.prank(alice);
                try vault.redeem(minted, alice, alice) returns (uint256 out) {
                    if (out > amount) roundTripProfit = true;
                } catch {}
            } catch {}
            beforeShares;
        } else if (kind == 3) {
            uint256 assets = vault.totalAssets();
            if (assets > 0) {
                uint256 before = vault.strategyDebt();
                uint256 target = word % (assets + 1);
                vm.prank(allocator);
                try guard.setTargetDebt(strategy, target, word % 30) {
                    uint256 debt = vault.strategyDebt();
                    uint256 nowAssets = vault.totalAssets();
                    if (debt > BaseConstants.AAVE_CAP_ABS) capBroken = true;
                    if (nowAssets > 0 && debt > (nowAssets * BaseConstants.AAVE_CAP_BPS) / BaseConstants.BPS) {
                        capBroken = true;
                    }
                    if (debt > before) {
                        uint256 idle = vault.totalIdle();
                        if (idle * BaseConstants.BPS < nowAssets * BaseConstants.MIN_IDLE_BPS) idleBroken = true;
                    }
                } catch {}
            }
        } else if (kind == 4) {
            vm.warp(block.timestamp + (word % 2 days));
        } else if (kind == 5) {
            uint256 cap = hook.cap();
            vm.prank(guardian);
            try gm.lowerCap(word % (cap + 1)) {} catch {}
        } else if (kind == 6) {
            price = int256(int256(word % 200_000_000));
            priceAt = block.timestamp - (word % 200_000);
            _pushOracle();
        } else if (kind == 7) {
            seqAnswer = word % 5 == 0 ? int256(1) : int256(0);
            seqStart = block.timestamp - (word % 10_000);
            _pushOracle();
        } else if (kind == 8) {
            if (!gm.twoKeyShutdown()) {
                vm.prank(owner);
                try gm.enableTwoKeyShutdown() {
                    twoKeyLatched = true;
                } catch {}
            } else {
                twoKeyLatched = true;
            }
        } else {
            address who = watched[word % watched.length];
            vm.prank(tl72);
            try rm.setRole(who, word >> 16) {} catch {}
        }
    }

    function _properties(uint256 word) internal {
        if (hook.available_deposit_limit(alice) != _expectedAvail()) _fail(word, 7);
        if (roundTripProfit) _fail(word, 8);
        if (twoKeyLatched && !gm.twoKeyShutdown()) _fail(word, 11);
        if (gm.twoKeyShutdown() && !twoKeyLatched) _fail(word, 11);
        if (capBroken) _fail(word, 4);
        if (idleBroken) _fail(word, 12);
        if (vault.paused()) _fail(word, 1);
        if (vault.strategyDebt() > BaseConstants.AAVE_CAP_ABS) _fail(word, 4);
        if (lock.accepted()) {
            if (managed.management() != address(lock) || managed.pendingManagement() != address(0)) _fail(word, 9);
        }
        if (vault.use_default_queue()) _fail(word, 10);
        for (uint256 i; i < watched.length; ++i) {
            uint256 bits = vault.roles(watched[i]);
            if (bits & VaultRoles.FORBIDDEN != 0) _fail(word, 3);
            if (bits & VaultRoles.EMERGENCY_MANAGER != 0 && watched[i] != address(gm)) _fail(word, 3);
            if (bits & VaultRoles.DEBT_MANAGER != 0 && watched[i] != address(gm) && watched[i] != address(guard)) {
                _fail(word, 3);
            }
            if (bits & VaultRoles.REPORTING_MANAGER != 0 && watched[i] != reporter) _fail(word, 3);
            if (bits & VaultRoles.QUEUE_MANAGER != 0) _fail(word, 10);
        }
    }

    function expectedAvail() external view returns (uint256) {
        return _expectedAvail();
    }

    function _expectedAvail() internal view returns (uint256) {
        if (!hook.launchUnpaused()) return 0;
        if (hook.pausedUntil() != 0 && block.timestamp < hook.pausedUntil()) return 0;
        if (seqAnswer != 0 || seqStart == 0 || block.timestamp < seqStart) return 0;
        if (block.timestamp - seqStart <= BaseConstants.SEQUENCER_GRACE) return 0;
        if (price <= 0 || priceAt == 0 || priceAt > block.timestamp) return 0;
        if (block.timestamp - priceAt > BaseConstants.STALENESS) return 0;
        uint256 px = uint256(price);
        if (px < BaseConstants.DEPEG_MIN || px > BaseConstants.DEPEG_MAX) return 0;
        uint256 assets = vault.totalAssets();
        uint256 cap = hook.cap();
        return cap > assets ? cap - assets : 0;
    }

    function _pushOracle() internal {
        vm.mockCall(
            BaseConstants.USDC_USD_FEED,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), price, priceAt, priceAt, uint80(1))
        );
        vm.mockCall(
            BaseConstants.SEQUENCER_FEED,
            abi.encodeWithSelector(IAggregatorV3.latestRoundData.selector),
            abi.encode(uint80(1), seqAnswer, seqStart, block.timestamp, uint80(1))
        );
    }

    function _fail(uint256 word, uint256 which) internal {
        broken = true;
        failWhich = which;
        failWord = word;
    }
}

contract CampaignConstantsTest is Test {
    function test_stalenessMatchesConfirmedHeartbeat() public pure {
        assertEq(BaseConstants.PRICE_HEARTBEAT, 86_400);
        assertEq(BaseConstants.STALENESS_MARGIN, 3_600);
        assertEq(BaseConstants.STALENESS, 90_000);
    }
}

contract CampaignInvariantTest is Test {
    CampaignHandler internal handler;

    function setUp() public {
        handler = new CampaignHandler();
        handler.setUp();
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](1);
        selectors[0] = handler.step.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function invariant_I1_notPaused() public view {
        assertFalse(handler.broken());
        assertFalse(handler.vault().paused());
    }

    function invariant_I3_I10_roles() public view {
        assertFalse(handler.broken());
        assertEq(handler.failWhich(), 0);
    }

    function invariant_I4_I12_allocator() public view {
        assertFalse(handler.capBroken());
        assertFalse(handler.idleBroken());
    }

    function invariant_I7_hookMatchesFeed() public view {
        assertEq(handler.hook().available_deposit_limit(handler.alice()), handler.expectedAvail());
    }

    function invariant_I8_noRoundTripProfit() public view {
        assertFalse(handler.roundTripProfit());
    }

    function invariant_I9_managementLocked() public view {
        assertEq(handler.managed().management(), address(handler.lock()));
        assertEq(handler.managed().pendingManagement(), address(0));
    }

    function invariant_I11_twoKeyMonotone() public view {
        if (handler.twoKeyLatched()) assertTrue(handler.gm().twoKeyShutdown());
    }
}
