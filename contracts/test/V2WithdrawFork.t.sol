// SPDX-License-Identifier: AGPL-3.0
pragma solidity 0.8.28;

import {Test, console2} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {IAggregatorV3} from "../src/interfaces/IChainlink.sol";
import {AllocatorGuard} from "../src/AllocatorGuard.sol";
import {BaseConstants} from "../src/libraries/BaseConstants.sol";
import {GuardianModule} from "../src/GuardianModule.sol";
import {OracleDepositHook} from "../src/OracleDepositHook.sol";
import {Reporter} from "../src/Reporter.sol";
import {TestnetConstants} from "../src/testnet/TestnetConstants.sol";
import {TestnetDirectAaveStrategy} from "../src/testnet/TestnetDirectAaveStrategy.sol";
import {TestnetKeeper} from "../src/testnet/TestnetKeeper.sol";
import {TestnetVault} from "../src/testnet/TestnetVault.sol";

/// @notice Withdrawals against the live Base Sepolia v2 vault.
/// Block 69,526,565 (2026-12-09): vault `0xf12b…40D0` holds 60 USDC, all idle.
/// The keeper, its allocator grant, and every withdrawal are fork-only.
/// No broadcast and no key. Share holders are read from Transfer logs.
contract V2WithdrawForkTest is Test {
    /// @dev Pinned while totalIdle was 60e6 and totalDebt was 0.
    uint256 internal constant FORK_BLOCK = 69_526_565;
    /// @dev First block that contains the vault's runtime code.
    uint256 internal constant DEPLOY_BLOCK = 68_038_503;
    /// @dev sepolia.base.org rejects eth_getLogs spans wider than this.
    uint256 internal constant LOG_SPAN = 200;

    address internal constant VAULT = 0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0;
    address internal constant STRATEGY = 0xF601913951B09889067BaDC2ebD582ec9366db46;
    address internal constant GUARD = 0xad43fBe4e03a87DB6F4E741EB7A89b0B8ECe2aAE;
    address internal constant REPORTER = 0x0d0eED81Ade020A29eB483D660D73162F5bA550f;

    TestnetVault internal vault;
    TestnetDirectAaveStrategy internal strategy;
    AllocatorGuard internal guard;
    address[] internal holders;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        try vm.createSelectFork(rpc, FORK_BLOCK) {}
        catch {
            try vm.createSelectFork(rpc) {}
            catch {
                vm.skip(true);
                return;
            }
        }
        if (block.chainid != TestnetConstants.CHAIN_ID || VAULT.code.length == 0) {
            vm.skip(true);
            return;
        }

        vault = TestnetVault(VAULT);
        strategy = TestnetDirectAaveStrategy(STRATEGY);
        guard = AllocatorGuard(GUARD);
        if (vault.asset() != TestnetConstants.USDC || vault.strategy() != STRATEGY || guard.VAULT() != VAULT) {
            vm.skip(true);
            return;
        }

        assertEq(vault.totalIdle(), 60e6);
        assertEq(vault.totalDebt(), 0);
        assertEq(vault.totalAssets(), 60e6);
        assertEq(vault.totalSupply(), 60e6);
        assertEq(vault.pricePerShare(), 1e6);
        assertEq(IERC20(TestnetConstants.USDC).balanceOf(VAULT), 60e6);
        assertFalse(vault.isShutdown());
        assertEq(strategy.vault(), VAULT);
        assertEq(strategy.estimatedAssets(), 0);
        assertEq(guard.minIdleBps(), BaseConstants.MIN_IDLE_BPS);
        assertEq(guard.epochMoveBps(), BaseConstants.EPOCH_MOVE_BPS);
        assertEq(vault.roles(GUARD) & 64, 64);
        assertEq(Reporter(REPORTER).VAULT(), VAULT);
        assertGt(vault.maxDeposit(address(1)), 0);

        holders = _loadHolders();
        assertGe(holders.length, 1);
        assertEq(_shareSum(address(0)), vault.totalSupply());
        _assertSolvent(address(0));
    }

    /// @dev Idle USDC pays the quoted amount exactly. maxWithdraw and maxRedeem
    /// are the ceiling: one unit past either view reverts, and exiting the
    /// position pays the view.
    function test_idleHolderWithdrawsAndRedeems() public {
        address holder = _richest();
        _assertViewsMatch(holder);
        _assertAboveMaxReverts(holder);

        uint256 pps = vault.pricePerShare();
        uint256 shares = vault.balanceOf(holder);
        uint256 burned = _withdrawExact(holder, vault.maxWithdraw(holder) / 5);
        assertEq(vault.balanceOf(holder), shares - burned);
        assertEq(vault.totalDebt(), 0);
        assertEq(vault.pricePerShare(), pps);

        _assertViewsMatch(holder);
        shares = vault.balanceOf(holder);
        uint256 part = shares / 4;
        _redeemExact(holder, part);
        assertEq(vault.balanceOf(holder), shares - part);
        assertEq(vault.pricePerShare(), pps);

        uint256 restShares = vault.balanceOf(holder);
        burned = _withdrawExact(holder, vault.maxWithdraw(holder));
        assertEq(burned, restShares);
        assertEq(vault.balanceOf(holder), 0);
        assertEq(vault.maxWithdraw(holder), 0);
        assertEq(vault.maxRedeem(holder), 0);
        assertEq(vault.totalDebt(), 0);
        assertEq(IERC20(TestnetConstants.AUSDC).balanceOf(STRATEGY), 0);
        _assertPps(pps, vault.pricePerShare());
        _assertSolvent(address(0));

        console2.log("idle holder", holder);
        console2.log("idle price per share", vault.pricePerShare());
    }

    /// @dev After the keeper walks idle down to the 20% floor, a withdrawal
    /// that stops at idle does not touch Aave. The USDC paid matches the request.
    function test_withdrawUpToIdleLeavesTheStrategy() public {
        uint256 ppsBefore = vault.pricePerShare();
        _allocateToFloor();
        uint256 pps = vault.pricePerShare();
        _assertPps(ppsBefore, pps);

        address holder = _richest();
        uint256 idle = vault.totalIdle();
        uint256 debt = vault.totalDebt();
        uint256 aToken = IERC20(TestnetConstants.AUSDC).balanceOf(STRATEGY);
        assertGt(idle, 1);
        assertGt(debt, idle);
        assertLt(idle, vault.maxWithdraw(holder));

        uint256 halfIdle = idle / 2;
        _withdrawExact(holder, halfIdle);
        assertEq(vault.totalDebt(), debt);
        assertEq(IERC20(TestnetConstants.AUSDC).balanceOf(STRATEGY), aToken);
        assertEq(vault.totalIdle(), idle - halfIdle);

        uint256 restIdle = vault.totalIdle();
        _withdrawExact(holder, restIdle);
        assertEq(vault.totalIdle(), 0);
        assertEq(vault.totalDebt(), debt);
        assertEq(IERC20(TestnetConstants.AUSDC).balanceOf(STRATEGY), aToken);
        assertEq(IERC20(TestnetConstants.USDC).balanceOf(VAULT), 0);
        _assertPps(pps, vault.pricePerShare());
        _assertSolvent(address(0));

        console2.log("floor idle", idle);
        console2.log("floor debt", debt);
        console2.log("withdrew idle", halfIdle + restIdle);
    }

    /// @dev One withdrawal larger than idle pulls the remainder from Aave.
    /// The shortfall, if Aave rounds, stays inside the 10 bps loss cap, and
    /// the share price does not fall further than that cap.
    function test_withdrawAboveIdlePullsFromStrategy() public {
        _allocateToFloor();
        address holder = _richest();
        uint256 idle = vault.totalIdle();
        uint256 debt = vault.totalDebt();
        uint256 maxOut = vault.maxWithdraw(holder);
        assertGt(maxOut, idle);
        uint256 amount = idle + (maxOut - idle) / 2;
        assertGt(amount, idle);

        uint256 aBefore = strategy.estimatedAssets();
        uint256 paid = _withdraw(holder, amount, BaseConstants.MAX_LOSS_BPS);
        assertGt(paid, idle);
        assertLt(vault.totalDebt(), debt);
        assertLt(strategy.estimatedAssets(), aBefore);
        _redeemPosition(holder);
        _assertSolvent(address(0));

        console2.log("pull requested", amount);
        console2.log("pull paid", paid);
        console2.log("pull shortfall", amount - paid);
        console2.log("pps after exit", vault.pricePerShare());
    }

    /// @dev A stale USDC/USD round closes deposits only. Idle and Aave both
    /// still pay a withdrawal. The 25h boundary itself stays open.
    function test_staleFeedStillPaysWithdrawals() public {
        _allocateOnce();
        address holder = _richest();
        assertGt(vault.maxDeposit(holder), 0);

        (,,, uint256 updatedAt,) = IAggregatorV3(OracleDepositHook(vault.depositHook()).priceFeed()).latestRoundData();
        vm.warp(updatedAt + BaseConstants.STALENESS);
        assertGt(vault.maxDeposit(holder), 0, "exactly 25h is still fresh");
        vm.warp(updatedAt + BaseConstants.STALENESS + 1);
        assertEq(vault.maxDeposit(holder), 0);
        _assertDepositReverts(makeAddr("stale-depositor"));

        uint256 idle = vault.totalIdle();
        uint256 amount = idle + 1e6;
        assertLt(amount, vault.maxWithdraw(holder));
        uint256 debt = vault.totalDebt();
        uint256 paid = _withdraw(holder, amount, BaseConstants.MAX_LOSS_BPS);
        assertGt(paid, idle);
        assertLe(amount - paid, _lossCap(amount));
        assertLt(vault.totalDebt(), debt);
        _assertSolvent(address(0));

        console2.log("stale maxDeposit", vault.maxDeposit(holder));
        console2.log("stale withdraw paid", paid);
    }

    /// @dev Guardian pause zeroes maxDeposit and leaves withdraw, including a
    /// pull from the strategy, open.
    function test_pausedDepositsStillPayWithdrawals() public {
        _allocateOnce();
        address holder = _richest();
        uint256 maxOut = vault.maxWithdraw(holder);
        assertGt(vault.maxDeposit(holder), 0);

        GuardianModule gm = GuardianModule(guard.GUARDIAN_MODULE());
        vm.prank(gm.guardian());
        gm.pauseDeposits();

        assertEq(vault.maxDeposit(holder), 0);
        assertGt(OracleDepositHook(vault.depositHook()).pausedUntil(), block.timestamp);
        assertEq(vault.maxWithdraw(holder), maxOut);
        _assertDepositReverts(makeAddr("paused-depositor"));

        uint256 idle = vault.totalIdle();
        uint256 paid = _withdraw(holder, idle + 1e6, 0);
        assertEq(paid, idle + 1e6);
        assertLt(vault.totalDebt(), 15e6);
        _assertSolvent(address(0));

        console2.log("pausedUntil", OracleDepositHook(vault.depositHook()).pausedUntil());
        console2.log("paused withdraw paid", paid);
    }

    /// @dev Guardian shutdown closes deposits. Withdrawals stay open and can
    /// still pull USDC back from Aave. Two-key mode is off on this vault, so
    /// the guardian can shut it alone.
    function test_shutdownStillPaysWithdrawals() public {
        _allocateOnce();
        address holder = _richest();
        GuardianModule gm = GuardianModule(guard.GUARDIAN_MODULE());
        assertFalse(gm.twoKeyShutdown());
        assertGt(vault.maxDeposit(holder), 0);
        uint256 maxOut = vault.maxWithdraw(holder);

        vm.prank(gm.guardian());
        gm.shutdownVault();
        assertTrue(vault.isShutdown());
        assertEq(vault.maxDeposit(holder), 0);
        assertEq(vault.maxWithdraw(holder), maxOut);
        _assertDepositReverts(makeAddr("shutdown-depositor"));

        assertGt(vault.convertToAssets(vault.balanceOf(holder)), vault.totalIdle());
        uint256 paid = _redeemPosition(holder);
        assertGt(paid, 0);
        _assertSolvent(address(0));
        console2.log("shutdown paid", paid);
    }

    /// @dev Deposit and withdraw sequences on the forked vault, sometimes
    /// after one keeper allocation. The book stays ahead of the shares, and
    /// cash covers that book within Aave's rounding.
    /// forge-config: default.fuzz.runs = 32
    function testFuzz_depositAndWithdrawSequencesStaySolvent(uint256 salt) public {
        address user = makeAddr("fuzz-depositor");
        if (salt % 3 == 0) _allocateOnce();
        uint256 pps = vault.pricePerShare();

        for (uint256 i; i < 6; i++) {
            uint256 roll = uint256(keccak256(abi.encode(salt, i)));
            uint256 op = roll % 4;
            if (op == 0) _fuzzDeposit(user, roll);
            else if (op == 1) _fuzzWithdraw(user, roll);
            else if (op == 2) _fuzzWithdraw(_richest(), roll);
            else _fuzzRedeem(_richest(), roll);

            _assertSolvent(user);
            uint256 next = vault.pricePerShare();
            _assertPps(pps, next);
            pps = next;
        }
    }

    function _allocateToFloor() internal {
        TestnetKeeper keeper = _grantKeeper();
        uint256 pps = vault.pricePerShare();
        for (uint256 i; i < 6; i++) {
            if (_onFloor()) break;
            if (i != 0) vm.warp(block.timestamp + BaseConstants.EPOCH);
            keeper.poke();
        }
        assertGt(vault.totalDebt(), 0);
        assertGt(strategy.estimatedAssets(), 0);
        uint256 minIdle = (vault.totalAssets() * guard.minIdleBps()) / BaseConstants.BPS;
        assertApproxEqAbs(vault.totalIdle(), minIdle, 5);
        assertLt(vault.totalDebt(), vault.totalAssets());
        _assertPps(pps, vault.pricePerShare());
        _assertSolvent(address(0));
        console2.log("floor assets", vault.totalAssets());
        console2.log("floor strategy", strategy.estimatedAssets());
        console2.log("floor pps", vault.pricePerShare());
    }

    function _allocateOnce() internal {
        TestnetKeeper keeper = _grantKeeper();
        assertTrue(keeper.preview().canAllocate);
        uint256 idleBefore = vault.totalIdle();
        assertTrue(keeper.allocate());
        assertEq(vault.totalDebt(), 15e6);
        assertEq(vault.totalIdle(), idleBefore - 15e6);
        assertGt(strategy.estimatedAssets(), 0);
    }

    function _grantKeeper() internal returns (TestnetKeeper keeper) {
        keeper = new TestnetKeeper(VAULT, STRATEGY, REPORTER, GUARD);
        vm.prank(guard.TIMELOCK());
        guard.setAllocator(address(keeper), true);
        assertTrue(guard.allocators(address(keeper)));
    }

    function _onFloor() internal view returns (bool) {
        uint256 assets = vault.totalAssets();
        uint256 minIdle = (assets * guard.minIdleBps()) / BaseConstants.BPS;
        return vault.totalIdle() <= minIdle;
    }

    function _assertViewsMatch(address holder) internal view {
        uint256 shares = vault.balanceOf(holder);
        assertGt(shares, 3);
        assertEq(vault.maxRedeem(holder), shares);
        assertEq(vault.maxWithdraw(holder), vault.convertToAssets(shares));
    }

    function _assertAboveMaxReverts(address holder) internal {
        uint256 assets = vault.maxWithdraw(holder);
        uint256 shares = vault.maxRedeem(holder);
        vm.startPrank(holder);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.withdraw(assets + 1, holder, holder, 0);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.redeem(shares + 1, holder, holder, 0);
        vm.stopPrank();
    }

    function _withdrawExact(address holder, uint256 amount) internal returns (uint256 burned) {
        uint256 expectShares = _sharesUp(amount);
        uint256 before = _usdc(holder);
        vm.prank(holder);
        burned = vault.withdraw(amount, holder, holder, 0);
        assertEq(burned, expectShares);
        assertEq(_usdc(holder) - before, amount);
    }

    function _redeemExact(address holder, uint256 shares) internal returns (uint256 paid) {
        uint256 quote = vault.convertToAssets(shares);
        uint256 before = _usdc(holder);
        vm.prank(holder);
        paid = vault.redeem(shares, holder, holder, 0);
        assertEq(paid, quote);
        assertEq(_usdc(holder) - before, quote);
    }

    function _redeemPosition(address holder) internal returns (uint256 redeemed) {
        uint256 sharesLeft = vault.balanceOf(holder);
        uint256 redeemQuote = vault.convertToAssets(sharesLeft);
        assertEq(vault.maxRedeem(holder), sharesLeft);
        assertEq(vault.maxWithdraw(holder), redeemQuote);
        uint256 usdcBefore = _usdc(holder);
        uint256 pps = vault.pricePerShare();
        vm.prank(holder);
        redeemed = vault.redeem(sharesLeft, holder, holder, BaseConstants.MAX_LOSS_BPS);
        assertEq(vault.balanceOf(holder), 0);
        assertEq(_usdc(holder) - usdcBefore, redeemed);
        assertLe(redeemed, redeemQuote);
        assertLe(redeemQuote - redeemed, _lossCap(redeemQuote));
        _assertPps(pps, vault.pricePerShare());
        console2.log("redeem quote", redeemQuote);
        console2.log("redeem paid", redeemed);
    }

    function _withdraw(address holder, uint256 amount, uint256 maxLoss) internal returns (uint256 paid) {
        uint256 pps = vault.pricePerShare();
        uint256 expectShares = _sharesUp(amount);
        uint256 usdcBefore = _usdc(holder);
        vm.prank(holder);
        uint256 burned = vault.withdraw(amount, holder, holder, maxLoss);
        paid = _usdc(holder) - usdcBefore;
        assertEq(burned, expectShares);
        assertLe(paid, amount);
        assertLe(amount - paid, maxLoss == 0 ? 0 : _lossCap(amount));
        _assertPps(pps, vault.pricePerShare());
    }

    function _assertDepositReverts(address newbie) internal {
        _mint(newbie, 1e6);
        vm.startPrank(newbie);
        IERC20(TestnetConstants.USDC).approve(VAULT, 1e6);
        vm.expectRevert(TestnetVault.BadAmount.selector);
        vault.deposit(1e6, newbie);
        vm.stopPrank();
        assertEq(vault.balanceOf(newbie), 0);
    }

    function _fuzzDeposit(address user, uint256 roll) internal {
        uint256 room = vault.maxDeposit(user);
        if (room < 1) return;
        uint256 amount = bound(roll, 1, room > 20e6 ? 20e6 : room);
        _mint(user, amount);
        vm.startPrank(user);
        IERC20(TestnetConstants.USDC).approve(VAULT, amount);
        try vault.deposit(amount, user) {} catch {}
        vm.stopPrank();
    }

    function _fuzzWithdraw(address who, uint256 roll) internal {
        uint256 maxOut = vault.maxWithdraw(who);
        if (maxOut < 1) return;
        uint256 amount = bound(roll, 1, maxOut);
        uint256 expectShares = _sharesUp(amount);
        vm.prank(who);
        try vault.withdraw(amount, who, who, BaseConstants.MAX_LOSS_BPS) returns (uint256 burned) {
            assertEq(burned, expectShares);
        } catch {}
    }

    function _fuzzRedeem(address who, uint256 roll) internal {
        uint256 shares = vault.balanceOf(who);
        if (shares < 2) return;
        uint256 amount = bound(roll, 1, shares);
        uint256 quote = vault.convertToAssets(amount);
        uint256 usdcBefore = _usdc(who);
        vm.prank(who);
        try vault.redeem(amount, who, who, BaseConstants.MAX_LOSS_BPS) returns (uint256 paid) {
            assertEq(_usdc(who) - usdcBefore, paid);
            assertLe(paid, quote);
            assertLe(quote - paid, _lossCap(quote));
        } catch {}
    }

    function _assertSolvent(address extra) internal view {
        uint256 supply = vault.totalSupply();
        uint256 book = vault.totalAssets();
        assertEq(IERC20(TestnetConstants.USDC).balanceOf(VAULT), vault.totalIdle());
        if (supply == 0) {
            assertLe(book, 1);
            return;
        }

        uint256 quoted = vault.convertToAssets(supply);
        assertGe(book, quoted);
        assertLe(book - quoted, 1);

        uint256 shares = _shareSum(extra);
        assertEq(shares, supply);
        uint256 redeemable = _redeemSum(extra);
        assertLe(redeemable, book);
        uint256 n = _positiveHolders(extra);
        assertLe(book - redeemable, n);

        uint256 cover = vault.totalIdle() + strategy.estimatedAssets();
        if (quoted > cover) assertLe(quoted - cover, 20);
        assertEq(vault.pricePerShare(), book * 1e6 / supply);
    }

    function _assertPps(uint256 beforePps, uint256 afterPps) internal pure {
        if (beforePps == 0) return;
        uint256 allowed = (beforePps * BaseConstants.MAX_LOSS_BPS) / BaseConstants.BPS;
        assertGe(afterPps + 1 + allowed, beforePps);
    }

    function _loadHolders() internal view returns (address[] memory found) {
        bytes32[] memory topics = new bytes32[](1);
        topics[0] = keccak256("Transfer(address,address,uint256)");
        address[] memory acc = new address[](32);
        uint256 n;
        uint256 from = DEPLOY_BLOCK;
        uint256 chunk = LOG_SPAN;
        uint256 supply = vault.totalSupply();
        while (from <= block.number) {
            uint256 to = from + chunk - 1;
            if (to > block.number) to = block.number;
            (bool ok, Vm.EthGetLogs[] memory logs) = _tryLogs(from, to, topics);
            if (!ok) {
                require(chunk > 1, "fork logs unavailable");
                chunk = chunk / 2;
                if (chunk == 0) chunk = 1;
                continue;
            }
            for (uint256 i; i < logs.length; i++) {
                if (logs[i].removed || logs[i].topics.length < 3) continue;
                address toAddr = address(uint160(uint256(logs[i].topics[2])));
                if (toAddr == address(0) || _contains(acc, n, toAddr)) continue;
                require(n < acc.length, "too many holders");
                acc[n++] = toAddr;
            }
            from = to + 1;
            chunk = LOG_SPAN;
            if (n > 0 && _sumBalances(acc, n) == supply) break;
        }
        require(n > 0 && _sumBalances(acc, n) == supply, "holders do not cover supply");
        found = new address[](n);
        for (uint256 i; i < n; i++) found[i] = acc[i];
    }

    function _tryLogs(uint256 from, uint256 to, bytes32[] memory topics)
        internal
        view
        returns (bool ok, Vm.EthGetLogs[] memory logs)
    {
        try this.fetchLogs(from, to, topics) returns (Vm.EthGetLogs[] memory got) {
            return (true, got);
        } catch {
            return (false, logs);
        }
    }

    /// @dev External so a too-wide log query can be caught. The RPC call is read-only.
    function fetchLogs(uint256 from, uint256 to, bytes32[] calldata topics)
        external
        view
        returns (Vm.EthGetLogs[] memory)
    {
        return vm.eth_getLogs(from, to, VAULT, topics);
    }

    function _richest() internal view returns (address who) {
        uint256 best;
        for (uint256 i; i < holders.length; i++) {
            uint256 bal = vault.balanceOf(holders[i]);
            if (bal > best) {
                best = bal;
                who = holders[i];
            }
        }
        require(who != address(0), "no holder");
    }

    function _shareSum(address extra) internal view returns (uint256 shares) {
        for (uint256 i; i < holders.length; i++) {
            shares += vault.balanceOf(holders[i]);
        }
        if (extra != address(0) && !_known(extra)) shares += vault.balanceOf(extra);
    }

    function _redeemSum(address extra) internal view returns (uint256 assets) {
        for (uint256 i; i < holders.length; i++) {
            assets += vault.convertToAssets(vault.balanceOf(holders[i]));
        }
        if (extra != address(0) && !_known(extra)) assets += vault.convertToAssets(vault.balanceOf(extra));
    }

    function _positiveHolders(address extra) internal view returns (uint256 n) {
        for (uint256 i; i < holders.length; i++) {
            if (vault.balanceOf(holders[i]) > 0) n++;
        }
        if (extra != address(0) && !_known(extra) && vault.balanceOf(extra) > 0) n++;
        if (n == 0) n = 1;
    }

    function _sumBalances(address[] memory acc, uint256 n) internal view returns (uint256 sum) {
        for (uint256 i; i < n; i++) {
            sum += vault.balanceOf(acc[i]);
        }
    }

    function _known(address who) internal view returns (bool) {
        return _contains(holders, holders.length, who);
    }

    function _contains(address[] memory acc, uint256 n, address who) internal pure returns (bool) {
        for (uint256 i; i < n; i++) {
            if (acc[i] == who) return true;
        }
        return false;
    }

    function _sharesUp(uint256 assets) internal view returns (uint256) {
        uint256 supply = vault.totalSupply();
        uint256 total = vault.totalAssets();
        if (supply == 0 || total == 0) return assets;
        return (assets * supply + total - 1) / total;
    }

    function _lossCap(uint256 amount) internal pure returns (uint256) {
        return (amount * BaseConstants.MAX_LOSS_BPS) / BaseConstants.BPS;
    }

    function _usdc(address who) internal view returns (uint256) {
        return IERC20(TestnetConstants.USDC).balanceOf(who);
    }

    function _mint(address to, uint256 amount) internal {
        vm.prank(TestnetConstants.USDC_OWNER);
        (bool ok,) = TestnetConstants.USDC.call(abi.encodeWithSignature("mint(address,uint256)", to, amount));
        require(ok, "faucet mint");
    }
}
