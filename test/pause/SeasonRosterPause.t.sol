// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {SeasonRoster} from "../../src/SeasonRoster.sol";
import {MockControl, MockStock} from "../mocks/RosterMocks.sol";

contract SeasonRosterPauseTest is Test {
    uint256 private constant BUDGET = 604_800;
    address private constant OWNER = address(0x100);
    address private constant ADMIN = address(0x101);
    address private constant NOMINEE = address(0x102);
    address private constant WALLET = address(0x103);

    SeasonRoster private roster;
    MockStock private stock;

    function setUp() public {
        stock = new MockStock(8);
        address[] memory stocks = new address[](1);
        stocks[0] = address(stock);
        roster = new SeasonRoster(OWNER, stocks);
    }

    function testPauseDurationBoundsAndAuthorization() public {
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.pause(1);

        vm.startPrank(OWNER);
        vm.expectRevert(SeasonRoster.InvalidPauseDuration.selector);
        roster.pause(0);
        vm.expectRevert(SeasonRoster.InvalidPauseDuration.selector);
        roster.pause(BUDGET + 1);
        vm.stopPrank();
        assertEq(roster.pauseBudgetUsed(), 0);
        assertEq(roster.pausedUntil(), 0);

        _pause(1, 1);
        vm.prank(OWNER);
        vm.expectRevert(SeasonRoster.Paused.selector);
        roster.pause(1);
        assertEq(roster.pauseBudgetUsed(), 1);
        assertEq(roster.pausedUntil(), vm.getBlockTimestamp() + 1);
    }

    function testExactExpiryReopensAllThreeWritesAndAllowsNewPause() public {
        uint256 id = _register();
        MockControl target = new MockControl(ADMIN);
        stock.setBalance(WALLET, 1);
        _pause(30, 30);
        uint256 deadline = roster.pausedUntil();

        vm.warp(deadline - 1);
        _expectBlockedWrites(id, address(target));
        assertEq(roster.entryCount(), 1);
        (uint256 claimedId,,) = roster.entryOf(address(target));
        assertEq(claimedId, 0);
        (uint256[] memory ids,) = roster.endorsementsOf(WALLET);
        assertEq(ids.length, 0);

        vm.warp(deadline);
        vm.prank(OWNER);
        vm.expectRevert(SeasonRoster.NotPaused.selector);
        roster.unpause();
        assertEq(_register(), 2);
        vm.prank(ADMIN);
        roster.claim(id, address(target), 0);
        vm.prank(WALLET);
        roster.endorse(id, 0);
        (claimedId,,) = roster.entryOf(address(target));
        assertEq(claimedId, id);
        (ids,) = roster.endorsementsOf(WALLET);
        assertEq(ids.length, 1);
        assertEq(ids[0], id);
        _pause(1, 31);
    }

    function testUnpauseAuthorizationAndEvent() public {
        vm.prank(OWNER);
        vm.expectRevert(SeasonRoster.NotPaused.selector);
        roster.unpause();
        _pause(30, 30);
        uint256 deadline = roster.pausedUntil();
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.unpause();
        assertEq(roster.pausedUntil(), deadline);

        _unpause(OWNER);
        assertEq(_register(), 1);
        vm.prank(OWNER);
        vm.expectRevert(SeasonRoster.NotPaused.selector);
        roster.unpause();
        _pause(1, 31);
    }

    function testFullBudgetSurvivesUnpauseExpiryTimeAndOwnerTransfer() public {
        _pause(BUDGET, BUDGET);
        uint256 deadline = roster.pausedUntil();
        _unpause(OWNER);
        _expectBudgetExceeded(OWNER, 1);

        vm.prank(OWNER);
        roster.proposeOwner(NOMINEE);
        vm.prank(NOMINEE);
        roster.acceptOwner();
        assertEq(roster.owner(), NOMINEE);
        _expectBudgetExceeded(NOMINEE, 1);

        vm.warp(deadline + BUDGET);
        _expectBudgetExceeded(NOMINEE, 1);
        _expectBudgetExceeded(NOMINEE, BUDGET);
        vm.prank(OWNER);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.pause(1);
    }

    function testLifetimeBudgetAfterNaturalExpiry() public {
        _pause(1, 1);
        vm.warp(roster.pausedUntil());
        _expectBudgetExceeded(OWNER, BUDGET);
        assertEq(roster.pauseBudgetUsed(), 1);
        _pause(BUDGET - 1, BUDGET);
        vm.warp(roster.pausedUntil());
        _expectBudgetExceeded(OWNER, 1);
        assertEq(roster.pauseBudgetUsed(), BUDGET);
    }

    function testAllowedWritesAndViewsWhilePaused() public {
        uint256 id = _register();
        MockControl target = new MockControl(ADMIN);
        vm.prank(ADMIN);
        roster.claim(id, address(target), 0);
        stock.setBalance(WALLET, 1);
        vm.prank(WALLET);
        roster.endorse(id, 0);

        _pause(30, 30);
        vm.startPrank(ADMIN);
        roster.update(id, "Updated", "new repo", "new demo", 2);
        roster.proposeAdmin(id, NOMINEE);
        vm.stopPrank();
        vm.prank(OWNER);
        roster.proposeOwner(NOMINEE);
        _assertPopulatedViews(id, address(target));

        vm.prank(NOMINEE);
        roster.acceptAdmin(id);
        assertEq(roster.entry(id).admin, NOMINEE);
        assertEq(roster.entry(id).pendingAdmin, address(0));
        vm.prank(NOMINEE);
        roster.unclaim(id, address(target));
        (address[] memory targets,,) = roster.contractsOf(id);
        assertEq(targets.length, 0);
        (uint256 claimedId,,) = roster.entryOf(address(target));
        assertEq(claimedId, 0);
        vm.prank(WALLET);
        roster.unendorse(id);
        (uint256[] memory ids,) = roster.endorsementsOf(WALLET);
        assertEq(ids.length, 0);
        (address[] memory wallets,) = roster.endorsersOf(id, 0, 200);
        assertEq(wallets.length, 0);

        vm.prank(NOMINEE);
        roster.acceptOwner();
        assertEq(roster.owner(), NOMINEE);
        assertEq(roster.pendingOwner(), address(0));
        assertEq(roster.pausedUntil(), vm.getBlockTimestamp() + 30);
        assertEq(roster.pauseBudgetUsed(), 30);
        _unpause(NOMINEE);
    }

    function _assertPopulatedViews(uint256 id, address target) private view {
        assertEq(roster.owner(), OWNER);
        assertEq(roster.pendingOwner(), NOMINEE);
        assertEq(roster.entryCount(), 1);
        assertEq(roster.pausedUntil(), vm.getBlockTimestamp() + 30);
        assertEq(roster.pauseBudgetUsed(), 30);
        address[] memory stocks = roster.stockTokens();
        assertEq(stocks.length, 1);
        assertEq(stocks[0], address(stock));

        SeasonRoster.Entry memory item = roster.entry(id);
        assertEq(item.name, "Updated");
        assertEq(item.repoURL, "new repo");
        assertEq(item.demoXURL, "new demo");
        assertEq(item.track, 2);
        assertEq(item.admin, ADMIN);
        assertEq(item.pendingAdmin, NOMINEE);

        (address[] memory targets, uint8[] memory kinds, uint256[] memory blocks) = roster.contractsOf(id);
        assertEq(targets.length, 1);
        assertEq(targets[0], target);
        assertEq(kinds[0], 0);
        assertEq(blocks[0], vm.getBlockNumber());
        (uint256 claimedId, uint8 kind, uint256 claimBlock) = roster.entryOf(target);
        assertEq(claimedId, id);
        assertEq(kind, 0);
        assertEq(claimBlock, vm.getBlockNumber());

        (uint256[] memory ids, uint256[] memory tokenIndexes) = roster.endorsementsOf(WALLET);
        assertEq(ids.length, 1);
        assertEq(ids[0], id);
        assertEq(tokenIndexes[0], 0);
        (address[] memory wallets, uint256[] memory pageIndexes) = roster.endorsersOf(id, 0, 200);
        assertEq(wallets.length, 1);
        assertEq(wallets[0], WALLET);
        assertEq(pageIndexes[0], 0);
    }

    function _expectBlockedWrites(uint256 id, address target) private {
        vm.startPrank(ADMIN);
        vm.expectRevert(SeasonRoster.Paused.selector);
        roster.register("Builder", "repo", "demo", 0);
        vm.expectRevert(SeasonRoster.Paused.selector);
        roster.claim(id, target, 0);
        vm.stopPrank();
        vm.prank(WALLET);
        vm.expectRevert(SeasonRoster.Paused.selector);
        roster.endorse(id, 0);
    }

    function _register() private returns (uint256) {
        vm.prank(ADMIN);
        return roster.register("Builder", "repo", "demo", 0);
    }

    function _pause(uint256 duration, uint256 expectedBudget) private {
        uint256 deadline = vm.getBlockTimestamp() + duration;
        vm.expectEmit(address(roster));
        emit SeasonRoster.PauseStarted(deadline, expectedBudget);
        vm.prank(OWNER);
        roster.pause(duration);
        assertEq(roster.pausedUntil(), deadline);
        assertEq(roster.pauseBudgetUsed(), expectedBudget);
    }

    function _unpause(address account) private {
        uint256 used = roster.pauseBudgetUsed();
        vm.expectEmit(address(roster));
        emit SeasonRoster.PauseEnded();
        vm.prank(account);
        roster.unpause();
        assertEq(roster.pausedUntil(), 0);
        assertEq(roster.pauseBudgetUsed(), used);
    }

    function _expectBudgetExceeded(address account, uint256 duration) private {
        vm.prank(account);
        vm.expectRevert(SeasonRoster.PauseBudgetExceeded.selector);
        roster.pause(duration);
    }
}
