// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {SeasonRoster} from "../src/SeasonRoster.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {MockControl, MockGasLimit, MockReturn, MockStock} from "./mocks/RosterMocks.sol";

contract SeasonRosterTest is Test {
    SeasonRoster private roster;
    MockStock private stock;
    MockStock private secondStock;
    address private constant OWNER = address(0x100);
    address private constant ALICE = address(0x101);
    address private constant BOB = address(0x102);

    function setUp() public {
        stock = new MockStock(8);
        secondStock = new MockStock(8);
        if (address(stock) > address(secondStock)) (stock, secondStock) = (secondStock, stock);
        address[] memory stocks = new address[](2);
        stocks[0] = address(stock);
        stocks[1] = address(secondStock);
        roster = new SeasonRoster(OWNER, stocks);
    }

    function testConstructorAndInitialViews() public {
        address[] memory stocks = roster.stockTokens();
        assertEq(stocks.length, 2);
        assertEq(stocks[0], address(stock));
        assertEq(stocks[1], address(secondStock));
        vm.expectEmit();
        emit SeasonRoster.OwnerTransferred(address(0), OWNER);
        SeasonRoster deployed = new SeasonRoster(OWNER, stocks);
        assertEq(deployed.owner(), OWNER);
        assertEq(deployed.pendingOwner(), address(0));
        assertEq(deployed.entryCount(), 0);
        assertEq(deployed.pausedUntil(), 0);
        assertEq(deployed.pauseBudgetUsed(), 0);
    }

    function testConstructorRejectsInvalidOwnerAndCounts() public {
        address[] memory stocks = roster.stockTokens();
        vm.expectRevert(SeasonRoster.ZeroAddress.selector);
        new SeasonRoster(address(0), stocks);
        vm.expectRevert(SeasonRoster.InvalidStockCount.selector);
        new SeasonRoster(OWNER, new address[](0));
        vm.expectRevert(SeasonRoster.InvalidStockCount.selector);
        new SeasonRoster(OWNER, new address[](501));
    }

    function testConstructorRejectsZeroAndNonAdjacentDuplicateStocks() public {
        address[] memory stocks = new address[](3);
        stocks[1] = address(secondStock);
        stocks[2] = address(new MockStock(8));
        vm.expectRevert(SeasonRoster.ZeroAddress.selector);
        new SeasonRoster(OWNER, stocks);

        stocks[0] = stocks[2];
        vm.expectRevert(abi.encodeWithSelector(SeasonRoster.DuplicateStock.selector, stocks[2]));
        new SeasonRoster(OWNER, stocks);
    }

    function testConstructorPreservesDescendingStocks() public {
        address[] memory stocks = new address[](2);
        stocks[0] = address(secondStock);
        stocks[1] = address(stock);
        SeasonRoster deployed = new SeasonRoster(OWNER, stocks);
        assertEq(deployed.stockTokens(), stocks);
    }

    function testConstructorRejectsCodelessAndInvalidDecimals() public {
        address[] memory stocks = new address[](1);
        assertEq(ALICE.code.length, 0);
        _rejectDecimals(stocks, ALICE);
        _rejectDecimals(stocks, address(new MockStock(18)));
        _rejectDecimals(stocks, address(new MockReturn(8, 0, false)));
        _rejectDecimals(stocks, address(new MockReturn(8, 31, false)));
        _rejectDecimals(stocks, address(new MockReturn(8, 32, true)));
        _rejectDecimals(stocks, address(new MockReturn(264, 32, false)));
    }

    function testEndorseUsesBalanceAfterDecimalsChange() public {
        uint256 id = _register(ALICE);
        vm.store(address(stock), bytes32(0), bytes32(uint256(18)));
        assertEq(stock.decimals(), 18);
        vm.expectRevert(SeasonRoster.IneligibleBalance.selector);
        roster.endorse(id, 0);

        stock.setBalance(address(this), 1);
        roster.endorse(id, 0);
        (, uint256[] memory indexes) = roster.endorsementsOf(address(this));
        assertEq(indexes.length, 1);
        assertEq(indexes[0], 0);
    }

    function testRegisterUpdateAndEntryViews() public {
        vm.expectEmit(address(roster));
        emit SeasonRoster.EntryRegistered(1, ALICE, "Builder", "repo", "demo", 0);
        uint256 id = _register(ALICE);
        assertEq(id, 1);
        assertEq(_register(ALICE), 2);
        assertEq(roster.entryCount(), 2);

        string memory name = string(new bytes(64));
        string memory url = string(new bytes(200));
        vm.expectEmit(address(roster));
        emit SeasonRoster.EntryUpdated(id, name, url, url, 2);
        vm.prank(ALICE);
        roster.update(id, name, url, url, 2);
        SeasonRoster.Entry memory item = roster.entry(id);
        assertEq(item.name, name);
        assertEq(item.repoURL, url);
        assertEq(item.demoXURL, url);
        assertEq(item.track, 2);
        assertEq(item.admin, ALICE);
        assertEq(item.pendingAdmin, address(0));
        vm.prank(BOB);
        assertEq(roster.register("n", "r", "d", 1), 3);
    }

    function testFieldBoundsOnRegisterAndUpdate() public {
        uint256 id = _register(ALICE);
        _rejectFields(id, "", "r", "d", 0);
        _rejectFields(id, string(new bytes(65)), "r", "d", 0);
        _rejectFields(id, "n", "", "d", 0);
        _rejectFields(id, "n", string(new bytes(201)), "d", 0);
        _rejectFields(id, "n", "r", "", 0);
        _rejectFields(id, "n", "r", string(new bytes(201)), 0);
        _rejectFields(id, "n", "r", "d", 3);
    }

    function testUnknownEntryAndWrongAdmin() public {
        vm.expectRevert(SeasonRoster.InvalidEntry.selector);
        roster.entry(0);
        vm.expectRevert(SeasonRoster.InvalidEntry.selector);
        roster.contractsOf(1);
        vm.expectRevert(SeasonRoster.InvalidEntry.selector);
        roster.endorsersOf(1, 0, 0);
        vm.expectRevert(SeasonRoster.InvalidEntry.selector);
        roster.acceptAdmin(1);
        vm.expectRevert(SeasonRoster.InvalidEntry.selector);
        roster.endorse(1, 0);
        vm.expectRevert(SeasonRoster.InvalidEntry.selector);
        roster.claim(1, ALICE, 0);
        uint256 id = _register(ALICE);
        vm.startPrank(OWNER);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.update(id, "n", "r", "d", 0);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.proposeAdmin(id, BOB);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.claim(id, OWNER, 0);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.unclaim(id, OWNER);
        vm.stopPrank();
    }

    function testAdminTransferAndNomineeReplacement() public {
        uint256 id = _register(ALICE);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.acceptAdmin(id);
        vm.prank(ALICE);
        vm.expectRevert(SeasonRoster.ZeroAddress.selector);
        roster.proposeAdmin(id, address(0));

        vm.expectEmit(address(roster));
        emit SeasonRoster.AdminProposed(id, ALICE, BOB);
        vm.prank(ALICE);
        roster.proposeAdmin(id, BOB);
        assertEq(roster.entry(id).pendingAdmin, BOB);

        vm.prank(ALICE);
        roster.proposeAdmin(id, OWNER);
        vm.prank(BOB);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.acceptAdmin(id);

        vm.expectEmit(address(roster));
        emit SeasonRoster.AdminTransferred(id, ALICE, OWNER);
        vm.prank(OWNER);
        roster.acceptAdmin(id);
        assertEq(roster.entry(id).admin, OWNER);
        assertEq(roster.entry(id).pendingAdmin, address(0));
        vm.prank(ALICE);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.update(id, "n", "r", "d", 0);
        vm.prank(OWNER);
        roster.update(id, "n", "r", "d", 0);
    }

    function testOwnerTransferAndNomineeReplacement() public {
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.acceptOwner();
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.proposeOwner(BOB);
        vm.prank(OWNER);
        vm.expectRevert(SeasonRoster.ZeroAddress.selector);
        roster.proposeOwner(address(0));

        vm.expectEmit(address(roster));
        emit SeasonRoster.OwnerProposed(OWNER, ALICE);
        vm.prank(OWNER);
        roster.proposeOwner(ALICE);
        assertEq(roster.pendingOwner(), ALICE);

        vm.prank(OWNER);
        roster.proposeOwner(BOB);
        vm.prank(ALICE);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.acceptOwner();
        vm.expectEmit(address(roster));
        emit SeasonRoster.OwnerTransferred(OWNER, BOB);
        vm.prank(BOB);
        roster.acceptOwner();
        assertEq(roster.owner(), BOB);
        assertEq(roster.pendingOwner(), address(0));
        vm.prank(OWNER);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.pause(1);
        vm.prank(BOB);
        roster.pause(1);
    }

    function testClaimRefreshTakeoverAndRemoval() public {
        uint256 first = _register(ALICE);
        uint256 second = _register(BOB);
        MockControl target = new MockControl(ALICE);
        MockControl other = new MockControl(ALICE);
        _assertClaim(address(target), 0, 0, 0);
        vm.roll(123);
        _claimWithEvent(ALICE, first, address(target), 0);
        _claimWithEvent(ALICE, first, address(other), 0);
        _assertClaim(address(target), first, 0, 123);

        vm.roll(124);
        _claimWithEvent(ALICE, first, address(target), 1);
        _assertClaim(address(target), first, 1, 124);

        target.setController(BOB);
        _rejectProof(ALICE, first, address(target), 0);
        _assertClaim(address(target), first, 1, 124);
        vm.roll(125);
        vm.expectEmit(address(roster));
        emit SeasonRoster.Unclaimed(first, address(target));
        _claimWithEvent(BOB, second, address(target), 1);
        _assertClaim(address(target), second, 1, 125);
        (address[] memory targets, uint8[] memory kinds, uint256[] memory blocks) = roster.contractsOf(first);
        assertEq(targets.length, 1);
        assertEq(targets[0], address(other));
        assertEq(kinds[0], 0);
        assertEq(blocks[0], 123);

        vm.prank(ALICE);
        vm.expectRevert(SeasonRoster.NotClaimed.selector);
        roster.unclaim(first, address(target));
        _unclaimWithEvent(ALICE, first, address(other));
        _unclaimWithEvent(BOB, second, address(target));
        _assertClaim(address(target), 0, 0, 0);
        (targets,,) = roster.contractsOf(first);
        assertEq(targets.length, 0);
    }

    function testProofValidationAndBoundedReturn() public {
        uint256 id = _register(ALICE);
        MockControl controlledByBob = new MockControl(BOB);
        vm.prank(ALICE);
        vm.expectRevert(SeasonRoster.InvalidProofKind.selector);
        roster.claim(id, address(controlledByBob), 2);
        _rejectProof(ALICE, id, BOB, 0);
        _rejectProof(ALICE, id, address(controlledByBob), 0);
        _rejectProof(ALICE, id, address(controlledByBob), 1);
        _rejectProof(ALICE, id, address(new MockReturn(1, 31, false)), 1);
        _rejectProof(ALICE, id, address(new MockReturn(1, 32, true)), 1);
        _rejectProof(ALICE, id, address(new MockReturn(2, 32, false)), 1);
        _rejectProof(ALICE, id, address(new MockReturn((1 << 160) | uint160(ALICE), 32, false)), 0);
        _rejectProof(ALICE, id, address(new MockGasLimit()), 1);
        _claimWithEvent(ALICE, id, address(new MockReturn(1, 80000, false)), 1);
    }

    function testTargetCapAndFailedTakeoverPreserveOldClaim() public {
        uint256 first = _register(ALICE);
        uint256 second = _register(BOB);
        address refresh;
        for (uint256 i; i < 20; ++i) {
            address target = address(new MockControl(BOB));
            _claimWithEvent(BOB, second, target, 0);
            refresh = target;
        }
        _claimWithEvent(BOB, second, refresh, 1);
        MockControl moving = new MockControl(ALICE);
        _claimWithEvent(ALICE, first, address(moving), 0);
        moving.setController(BOB);
        vm.prank(BOB);
        vm.expectRevert(SeasonRoster.TooManyTargets.selector);
        roster.claim(second, address(moving), 0);
        _assertClaim(address(moving), first, 0, block.number);
        _unclaimWithEvent(BOB, second, refresh);
        vm.expectEmit(address(roster));
        emit SeasonRoster.Unclaimed(first, address(moving));
        _claimWithEvent(BOB, second, address(moving), 0);
        (address[] memory targets,,) = roster.contractsOf(second);
        assertEq(targets.length, 20);
    }

    function testEndorsementsCapsLiveBalancesAndSwapRemoval() public {
        uint256 first = _register(ALICE);
        uint256 second = _register(ALICE);
        uint256 third = _register(ALICE);
        uint256 fourth = _register(ALICE);
        stock.setBalance(ALICE, 1);
        secondStock.setBalance(ALICE, 2);
        stock.setBalance(BOB, 1);
        _endorseWithEvent(ALICE, first, 0);
        _endorseWithEvent(ALICE, second, 0);
        _endorseWithEvent(ALICE, third, 1);
        _endorseWithEvent(BOB, first, 0);
        vm.startPrank(ALICE);
        vm.expectRevert(SeasonRoster.AlreadyEndorsed.selector);
        roster.endorse(first, 1);
        vm.expectRevert(SeasonRoster.TooManyEndorsements.selector);
        roster.endorse(fourth, 0);
        vm.stopPrank();

        (uint256[] memory ids, uint256[] memory indexes) = roster.endorsementsOf(ALICE);
        assertEq(ids.length, 3);
        assertEq(ids[0], first);
        assertEq(ids[1], second);
        assertEq(ids[2], third);
        assertEq(indexes[0], 0);
        assertEq(indexes[1], 0);
        assertEq(indexes[2], 1);
        stock.setBalance(ALICE, 0);
        (ids,) = roster.endorsementsOf(ALICE);
        assertEq(ids.length, 3);
        _unendorseWithEvent(ALICE, first, 0);
        (ids, indexes) = roster.endorsementsOf(ALICE);
        assertEq(ids.length, 2);
        assertEq(ids[0], third);
        assertEq(indexes[0], 1);
        _unendorseWithEvent(BOB, first, 0);
        (address[] memory wallets,) = roster.endorsersOf(first, 0, 200);
        assertEq(wallets.length, 0);
        _endorseWithEvent(ALICE, fourth, 1);
        vm.prank(ALICE);
        vm.expectRevert(SeasonRoster.NotEndorsed.selector);
        roster.unendorse(first);
    }

    function testEndorsementEligibilityAndPagination() public {
        uint256 id = _register(ALICE);
        vm.expectRevert(SeasonRoster.InvalidTokenIndex.selector);
        roster.endorse(id, 2);
        vm.expectRevert(SeasonRoster.IneligibleBalance.selector);
        roster.endorse(id, 0);
        stock.setBalance(address(this), 1);
        stock.setFailBalance(true);
        vm.expectRevert(SeasonRoster.IneligibleBalance.selector);
        roster.endorse(id, 0);
        stock.setFailBalance(false);

        for (uint256 i; i < 201; ++i) {
            address wallet = address(uint160(0x10000 + i));
            uint256 tokenIndex = i % 2;
            (tokenIndex == 0 ? stock : secondStock).setBalance(wallet, 1);
            vm.prank(wallet);
            roster.endorse(id, tokenIndex);
        }
        (address[] memory wallets, uint256[] memory indexes) = roster.endorsersOf(id, 0, 200);
        assertEq(wallets.length, 200);
        for (uint256 i; i < wallets.length; ++i) {
            assertEq(wallets[i], address(uint160(0x10000 + i)));
            assertEq(indexes[i], i % 2);
        }
        (wallets, indexes) = roster.endorsersOf(id, 200, 200);
        assertEq(wallets.length, 1);
        assertEq(wallets[0], address(0x100c8));
        assertEq(indexes[0], 0);
        (wallets,) = roster.endorsersOf(id, type(uint256).max, 200);
        assertEq(wallets.length, 0);
        (wallets,) = roster.endorsersOf(id, 0, 0);
        assertEq(wallets.length, 0);
        vm.expectRevert(SeasonRoster.InvalidPageLimit.selector);
        roster.endorsersOf(id, 0, 201);
    }

    function testPauseBlocksOnlyThreeWrites() public {
        uint256 id = _register(ALICE);
        MockControl target = new MockControl(ALICE);
        _claimWithEvent(ALICE, id, address(target), 0);
        stock.setBalance(ALICE, 1);
        _endorseWithEvent(ALICE, id, 0);
        _pauseWithEvent(OWNER, 30, 30);

        vm.startPrank(ALICE);
        vm.expectRevert(SeasonRoster.Paused.selector);
        roster.register("n", "r", "d", 0);
        vm.expectRevert(SeasonRoster.Paused.selector);
        roster.claim(id, address(target), 0);
        vm.expectRevert(SeasonRoster.Paused.selector);
        roster.endorse(id, 0);
        roster.update(id, "new", "repo", "demo", 1);
        roster.proposeAdmin(id, BOB);
        vm.stopPrank();
        vm.prank(BOB);
        roster.acceptAdmin(id);
        _unclaimWithEvent(BOB, id, address(target));
        _unendorseWithEvent(ALICE, id, 0);
        vm.prank(OWNER);
        roster.proposeOwner(BOB);
        vm.prank(BOB);
        roster.acceptOwner();
        vm.expectEmit(address(roster));
        emit SeasonRoster.PauseEnded();
        vm.prank(BOB);
        roster.unpause();
        assertEq(roster.pausedUntil(), 0);
        assertEq(roster.pauseBudgetUsed(), 30);
        assertEq(_register(ALICE), 2);
    }

    function testPauseAuthorizationExpiryAndLifetimeBudget() public {
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.pause(1);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.unpause();
        vm.startPrank(OWNER);
        vm.expectRevert(SeasonRoster.NotPaused.selector);
        roster.unpause();
        vm.expectRevert(SeasonRoster.InvalidPauseDuration.selector);
        roster.pause(0);
        vm.expectRevert(SeasonRoster.InvalidPauseDuration.selector);
        roster.pause(7 days + 1);
        vm.stopPrank();

        _pauseWithEvent(OWNER, 1, 1);
        vm.prank(OWNER);
        vm.expectRevert(SeasonRoster.Paused.selector);
        roster.pause(1);
        vm.warp(roster.pausedUntil());
        assertEq(_register(ALICE), 1);
        vm.startPrank(OWNER);
        vm.expectRevert(SeasonRoster.NotPaused.selector);
        roster.unpause();
        vm.expectRevert(SeasonRoster.PauseBudgetExceeded.selector);
        roster.pause(7 days);
        vm.stopPrank();
        _pauseWithEvent(OWNER, 7 days - 1, 7 days);
        vm.prank(OWNER);
        roster.unpause();
        vm.prank(OWNER);
        vm.expectRevert(SeasonRoster.PauseBudgetExceeded.selector);
        roster.pause(1);
    }

    function testDeployScriptRejectsWrongChain() public {
        Deploy deploy = new Deploy();
        vm.chainId(84532);
        vm.expectRevert(abi.encodeWithSelector(Deploy.WrongChain.selector, 84532));
        deploy.run(OWNER);
    }

    function testDeploymentGasOneStock() public {
        _measureDeployment(1);
    }

    function testDeploymentGasFourHundredFortyFiveStocks() public {
        _measureDeployment(445);
    }

    function testDeploymentGasFiveHundredStocks() public {
        _measureDeployment(500);
    }

    function _measureDeployment(uint256 count) private {
        address[] memory stocks = new address[](count);
        MockStock template = new MockStock(8);
        bytes memory runtime = address(template).code;
        // Bit-reversed ranks interleave the runs being merged during uniqueness validation.
        uint256 index;
        for (uint256 i; index < count; ++i) {
            uint256 rank;
            for (uint256 bit; bit < 9; ++bit) {
                rank = (rank << 1) | ((i >> bit) & 1);
            }
            if (rank >= count) continue;
            address token = address(type(uint160).max - uint160(count - rank));
            vm.etch(token, runtime);
            vm.store(token, bytes32(0), bytes32(uint256(8)));
            vm.cool(token);
            vm.coolSlot(token, bytes32(0));
            stocks[index++] = token;
        }
        bytes memory initcode = abi.encodePacked(type(SeasonRoster).creationCode, abi.encode(OWNER, stocks));
        uint256 intrinsicGas = 21_000;
        for (uint256 i; i < initcode.length; ++i) {
            intrinsicGas += initcode[i] == 0 ? 4 : 16;
        }
        uint256 before = gasleft();
        SeasonRoster deployed;
        assembly ("memory-safe") {
            deployed := create(0, add(initcode, 0x20), mload(initcode))
        }
        uint256 deploymentGas = before - gasleft() + intrinsicGas;
        emit log_named_uint("Deployment gas estimate including transaction intrinsic gas", deploymentGas);
        assertTrue(address(deployed) != address(0));
        emit log_named_uint("Runtime bytes", address(deployed).code.length);
        emit log_named_uint("Creation bytes including constructor arguments", initcode.length);
        assertLe(address(deployed).code.length, 24_576);
        assertLe(initcode.length, 49_152);
        assertLt(deploymentGas, 16_000_000);
        assertEq(deployed.stockTokens(), stocks);
    }

    function _register(address admin) private returns (uint256) {
        vm.prank(admin);
        return roster.register("Builder", "repo", "demo", 0);
    }

    function _rejectFields(uint256 id, string memory name, string memory repo, string memory demo, uint8 track)
        private
    {
        vm.expectRevert(SeasonRoster.InvalidFields.selector);
        roster.register(name, repo, demo, track);
        vm.prank(ALICE);
        vm.expectRevert(SeasonRoster.InvalidFields.selector);
        roster.update(id, name, repo, demo, track);
    }

    function _rejectDecimals(address[] memory stocks, address token) private {
        stocks[0] = token;
        vm.expectRevert(abi.encodeWithSelector(SeasonRoster.InvalidStockDecimals.selector, token));
        new SeasonRoster(OWNER, stocks);
    }

    function _rejectProof(address admin, uint256 id, address target, uint8 kind) private {
        vm.prank(admin);
        vm.expectRevert(SeasonRoster.InvalidProof.selector);
        roster.claim(id, target, kind);
    }

    function _assertClaim(address target, uint256 id, uint8 kind, uint256 claimBlock) private view {
        (uint256 actualId, uint8 actualKind, uint256 actualBlock) = roster.entryOf(target);
        assertEq(actualId, id);
        assertEq(actualKind, kind);
        assertEq(actualBlock, claimBlock);
    }

    function _claimWithEvent(address admin, uint256 id, address target, uint8 kind) private {
        vm.expectEmit(address(roster));
        emit SeasonRoster.Claimed(id, target, kind, vm.getBlockNumber());
        vm.prank(admin);
        roster.claim(id, target, kind);
    }

    function _unclaimWithEvent(address admin, uint256 id, address target) private {
        vm.expectEmit(address(roster));
        emit SeasonRoster.Unclaimed(id, target);
        vm.prank(admin);
        roster.unclaim(id, target);
    }

    function _endorseWithEvent(address wallet, uint256 id, uint256 tokenIndex) private {
        vm.expectEmit(address(roster));
        emit SeasonRoster.Endorsed(id, wallet, tokenIndex);
        vm.prank(wallet);
        roster.endorse(id, tokenIndex);
    }

    function _unendorseWithEvent(address wallet, uint256 id, uint256 tokenIndex) private {
        vm.expectEmit(address(roster));
        emit SeasonRoster.Unendorsed(id, wallet, tokenIndex);
        vm.prank(wallet);
        roster.unendorse(id);
    }

    function _pauseWithEvent(address account, uint256 duration, uint256 budget) private {
        vm.expectEmit(address(roster));
        emit SeasonRoster.PauseStarted(vm.getBlockTimestamp() + duration, budget);
        vm.prank(account);
        roster.pause(duration);
        assertEq(roster.pausedUntil(), vm.getBlockTimestamp() + duration);
        assertEq(roster.pauseBudgetUsed(), budget);
    }
}
