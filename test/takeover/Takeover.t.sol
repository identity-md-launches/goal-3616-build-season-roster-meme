// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {SeasonRoster} from "../../src/SeasonRoster.sol";
import {MockStock, MockControl} from "../mocks/RosterMocks.sol";

contract CallerOwner {
    function owner() external view returns (address) {
        return msg.sender;
    }
}

contract TakeoverTest is Test {
    SeasonRoster roster;
    address constant A = address(0x101);
    address constant B = address(0x102);
    address constant C = address(0x103);

    function setUp() public {
        address[] memory stocks = new address[](1);
        stocks[0] = address(new MockStock(8));
        roster = new SeasonRoster(C, stocks);
    }

    function register(address who) internal returns (uint256) {
        vm.prank(who);
        return roster.register("name", "repo", "demo", 0);
    }

    function testAdminTransferAuthorityAndSelfNomination() public {
        uint256 id = register(A);
        MockControl target = new MockControl(A);
        vm.prank(A);
        roster.claim(id, address(target), 0);
        vm.prank(B);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.proposeAdmin(id, B);
        vm.prank(A);
        vm.expectRevert(SeasonRoster.ZeroAddress.selector);
        roster.proposeAdmin(id, address(0));
        vm.prank(A);
        roster.proposeAdmin(id, B);
        vm.prank(A);
        roster.proposeAdmin(id, C);
        vm.prank(B);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.acceptAdmin(id);
        vm.prank(C);
        roster.acceptAdmin(id);
        assertEq(roster.entry(id).admin, C);
        assertEq(roster.entry(id).pendingAdmin, address(0));
        vm.prank(C);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.acceptAdmin(id);
        vm.startPrank(A);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.update(id, "n", "r", "d", 0);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.claim(id, address(target), 0);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.unclaim(id, address(target));
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.proposeAdmin(id, A);
        vm.stopPrank();
        target.setController(C);
        vm.startPrank(C);
        roster.update(id, "n", "r", "d", 1);
        roster.claim(id, address(target), 0);
        roster.unclaim(id, address(target));
        roster.proposeAdmin(id, C);
        roster.acceptAdmin(id);
        vm.stopPrank();
        assertEq(roster.entry(id).admin, C);
        assertEq(roster.entry(id).pendingAdmin, address(0));
    }

    function testOwnerTransferAndEntryIsolation() public {
        uint256 id = register(A);
        MockControl target = new MockControl(A);
        vm.prank(A);
        roster.claim(id, address(target), 0);
        vm.prank(B);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.proposeOwner(B);
        vm.prank(C);
        vm.expectRevert(SeasonRoster.ZeroAddress.selector);
        roster.proposeOwner(address(0));
        vm.prank(C);
        roster.proposeOwner(B);
        vm.prank(C);
        roster.proposeOwner(A);
        vm.prank(B);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.acceptOwner();
        vm.prank(A);
        roster.acceptOwner();
        assertEq(roster.owner(), A);
        assertEq(roster.pendingOwner(), address(0));
        vm.prank(A);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.acceptOwner();
        vm.prank(C);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.proposeOwner(C);
        vm.prank(C);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.pause(1);
        vm.startPrank(A);
        roster.proposeOwner(A);
        roster.acceptOwner();
        roster.pause(1);
        roster.unpause();
        vm.stopPrank();
        assertEq(roster.pendingOwner(), address(0));
        // An owner has entry powers only when also its admin.
        uint256 other = register(B);
        MockControl otherTarget = new MockControl(B);
        vm.prank(B);
        roster.claim(other, address(otherTarget), 0);
        vm.startPrank(A);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.update(other, "n", "r", "d", 0);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.claim(other, address(otherTarget), 0);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.unclaim(other, address(otherTarget));
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.proposeAdmin(other, A);
        vm.stopPrank();
        vm.prank(A);
        roster.update(id, "n", "r", "d", 0);
    }

    function testTakeoverOwnerProof() public {
        _takeover(0);
    }

    function testTakeoverRoleProof() public {
        _takeover(1);
    }

    function _takeover(uint8 kind) internal {
        uint256 first = register(A);
        uint256 second = register(B);
        MockControl moving = new MockControl(A);
        MockControl remaining = new MockControl(A);
        MockControl existing = new MockControl(B);
        vm.startPrank(A);
        roster.claim(first, address(moving), kind);
        roster.claim(first, address(remaining), 0);
        vm.stopPrank();
        vm.prank(B);
        roster.claim(second, address(existing), 0);
        moving.setController(B);
        vm.roll(vm.getBlockNumber() + 1);
        vm.expectEmit(address(roster));
        emit SeasonRoster.Unclaimed(first, address(moving));
        vm.expectEmit(address(roster));
        emit SeasonRoster.Claimed(second, address(moving), kind, vm.getBlockNumber());
        vm.prank(B);
        roster.claim(second, address(moving), kind);
        (uint256 id, uint8 recordedKind, uint256 claimedBlock) = roster.entryOf(address(moving));
        assertEq(id, second);
        assertEq(recordedKind, kind);
        assertEq(claimedBlock, vm.getBlockNumber());
        (address[] memory oldList,,) = roster.contractsOf(first);
        (address[] memory newList,,) = roster.contractsOf(second);
        assertEq(oldList.length, 1);
        assertEq(oldList[0], address(remaining));
        assertEq(newList.length, 2);
        assertEq(newList[0], address(existing));
        assertEq(newList[1], address(moving));
        vm.prank(A);
        vm.expectRevert(SeasonRoster.InvalidProof.selector);
        roster.claim(first, address(moving), kind);
    }

    function testFullAndPausedTakeoversPreserveClaim() public {
        uint256 first = register(A);
        uint256 second = register(B);
        MockControl moving = new MockControl(A);
        vm.prank(A);
        roster.claim(first, address(moving), 0);
        for (uint256 i; i < 20; i++) {
            MockControl target = new MockControl(B);
            vm.prank(B);
            roster.claim(second, address(target), 0);
        }
        moving.setController(B);
        vm.prank(B);
        vm.expectRevert(SeasonRoster.TooManyTargets.selector);
        roster.claim(second, address(moving), 0);
        vm.prank(C);
        roster.pause(10);
        vm.prank(B);
        vm.expectRevert(SeasonRoster.Paused.selector);
        roster.claim(second, address(moving), 1);
        (uint256 id,,) = roster.entryOf(address(moving));
        assertEq(id, first);
        (address[] memory oldList,,) = roster.contractsOf(first);
        (address[] memory newList,,) = roster.contractsOf(second);
        assertEq(oldList.length, 1);
        assertEq(oldList[0], address(moving));
        assertEq(newList.length, 20);
        for (uint256 i; i < newList.length; i++) {
            assertTrue(newList[i] != address(moving));
        }
    }

    function testCallerAsOwnerIsNotAdminProof() public {
        uint256 id = register(A);
        CallerOwner target = new CallerOwner();
        vm.prank(A);
        vm.expectRevert(SeasonRoster.InvalidProof.selector);
        roster.claim(id, address(target), 0);
        (uint256 claimed,,) = roster.entryOf(address(target));
        assertEq(claimed, 0);
    }

    function testManyRegistrationsDoNotDislodge() public {
        uint256 id = register(A);
        MockControl target = new MockControl(A);
        vm.prank(A);
        roster.claim(id, address(target), 0);
        for (uint256 i; i < 100; i++) {
            register(B);
        }
        (uint256 claimed,,) = roster.entryOf(address(target));
        assertEq(claimed, id);
        (address[] memory targets,,) = roster.contractsOf(id);
        assertEq(targets.length, 1);
        assertEq(targets[0], address(target));
    }

    function testFuzz_ControlSequences(bytes32 seed) public {
        address[3] memory actors = [A, B, C];
        for (uint256 i; i < 3; i++) {
            register(actors[i]);
        }
        MockControl[3] memory targets;
        address[3] memory controllers;
        for (uint256 i; i < 3; i++) {
            controllers[i] = actors[i];
            targets[i] = new MockControl(actors[i]);
        }
        for (uint256 step; step < 60; step++) {
            uint256 random = uint256(keccak256(abi.encode(seed, step)));
            uint256 id = (random % 3) + 1;
            address actor = actors[(random >> 8) % 3];
            address other = actors[(random >> 16) % 3];
            uint256 t = (random >> 24) % 3;
            uint256 action = (random >> 32) % 7;
            SeasonRoster.Entry memory beforeEntry = roster.entry(id);
            bool expected;
            bool ok;
            if (action == 0) {
                expected = actor == beforeEntry.admin;
                vm.prank(actor);
                (ok,) = address(roster).call(abi.encodeCall(roster.proposeAdmin, (id, other)));
            } else if (action == 1) {
                expected = actor == beforeEntry.pendingAdmin;
                vm.prank(actor);
                (ok,) = address(roster).call(abi.encodeCall(roster.acceptAdmin, (id)));
            } else if (action == 2) {
                controllers[t] = other;
                targets[t].setController(other);
                ok = true;
                expected = true;
            } else if (action == 3 || action == 4) {
                expected = actor == beforeEntry.admin && actor == controllers[t];
                vm.prank(actor);
                (ok,) = address(roster).call(abi.encodeCall(roster.claim, (id, address(targets[t]), uint8(action - 3))));
            } else if (action == 5) {
                expected = actor == roster.owner();
                vm.prank(actor);
                (ok,) = address(roster).call(abi.encodeCall(roster.proposeOwner, (other)));
            } else {
                expected = actor == roster.pendingOwner();
                vm.prank(actor);
                (ok,) = address(roster).call(abi.encodeCall(roster.acceptOwner, ()));
            }
            assertEq(ok, expected, "authorization mismatch");
            _assertUnique(targets);
        }
    }

    function _assertUnique(MockControl[3] memory targets) internal view {
        for (uint256 j; j < 3; j++) {
            (uint256 claimed,,) = roster.entryOf(address(targets[j]));
            uint256 occurrences;
            for (uint256 k = 1; k <= 3; k++) {
                (address[] memory list,,) = roster.contractsOf(k);
                for (uint256 n; n < list.length; n++) {
                    if (list[n] == address(targets[j])) {
                        occurrences++;
                        assertEq(claimed, k);
                    }
                }
            }
            assertEq(occurrences, claimed == 0 ? 0 : 1);
        }
    }
}
