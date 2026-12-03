// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {EndorseFixture} from "./EndorseFixture.sol";
import {SeasonRoster} from "../../src/SeasonRoster.sol";

contract EmptyBalanceStock {
    function decimals() external pure returns (uint8) {
        return 8;
    }

    function balanceOf(address) external pure {}
}

contract EndorseTest is EndorseFixture {
    address private constant BUILDER = address(0x101);

    function testUnknownEntry() public {
        _register(BUILDER);
        stocks[0].setBalance(address(this), 1);

        vm.expectRevert(SeasonRoster.InvalidEntry.selector);
        roster.endorse(0, 0);
        vm.expectRevert(SeasonRoster.InvalidEntry.selector);
        roster.endorse(2, 0);
    }

    function testTokenIndexAtAndAboveCount() public {
        uint256 id = _register(BUILDER);
        vm.expectRevert(SeasonRoster.InvalidTokenIndex.selector);
        roster.endorse(id, STOCK_COUNT);
        vm.expectRevert(SeasonRoster.InvalidTokenIndex.selector);
        roster.endorse(id, STOCK_COUNT + 1);
        vm.expectRevert(SeasonRoster.InvalidTokenIndex.selector);
        roster.endorse(id, type(uint256).max);
    }

    function testZeroBalanceRefusedOneUnitAcceptedAndPersistsAtZero() public {
        uint256 id = _register(BUILDER);
        address wallet = _wallet(0);
        vm.prank(wallet);
        vm.expectRevert(SeasonRoster.IneligibleBalance.selector);
        roster.endorse(id, 1);
        _assertNoEndorsement(roster, id, wallet);

        stocks[1].setBalance(wallet, 1);
        vm.expectEmit(address(roster));
        emit SeasonRoster.Endorsed(id, wallet, 1);
        vm.prank(wallet);
        roster.endorse(id, 1);
        _assertOnlyEndorsement(id, wallet, 1);

        stocks[1].setBalance(wallet, 0);
        _assertOnlyEndorsement(id, wallet, 1);
        vm.prank(wallet);
        roster.unendorse(id);
        _assertNoEndorsement(roster, id, wallet);
    }

    function testRevertingBalanceRefused() public {
        uint256 id = _register(BUILDER);
        stocks[0].setBalance(address(this), 1);
        stocks[0].setFailBalance(true);

        vm.expectRevert(SeasonRoster.IneligibleBalance.selector);
        roster.endorse(id, 0);
        _assertNoEndorsement(roster, id, address(this));
    }

    function testEmptyBalanceReturnRefused() public {
        address[] memory tokens = new address[](1);
        tokens[0] = address(new EmptyBalanceStock());
        SeasonRoster emptyBalanceRoster = new SeasonRoster(address(this), tokens);
        uint256 id = emptyBalanceRoster.register("Builder", "repo", "demo", 0);

        vm.expectRevert(SeasonRoster.IneligibleBalance.selector);
        emptyBalanceRoster.endorse(id, 0);
        _assertNoEndorsement(emptyBalanceRoster, id, address(this));
    }

    function testDuplicateSameAndDifferentTokenRefused() public {
        uint256 id = _register(BUILDER);
        address wallet = _wallet(0);
        _fundAndEndorse(wallet, id, 1);
        stocks[2].setBalance(wallet, 1);

        vm.startPrank(wallet);
        vm.expectRevert(SeasonRoster.AlreadyEndorsed.selector);
        roster.endorse(id, 1);
        vm.expectRevert(SeasonRoster.AlreadyEndorsed.selector);
        roster.endorse(id, 2);
        vm.stopPrank();
        _assertOnlyEndorsement(id, wallet, 1);
    }

    function testFourthEntryRefusedUntilUnendorse() public {
        address wallet = _wallet(0);
        uint256 first = _register(BUILDER);
        _fundAndEndorse(wallet, first, 1);
        _fundAndEndorse(wallet, _register(BUILDER), 1);
        _fundAndEndorse(wallet, _register(BUILDER), 2);
        uint256 fourth = _register(BUILDER);

        vm.startPrank(wallet);
        vm.expectRevert(SeasonRoster.TooManyEndorsements.selector);
        roster.endorse(fourth, 2);
        roster.unendorse(first);
        roster.endorse(fourth, 2);
        vm.stopPrank();

        (uint256[] memory ids, uint256[] memory tokens) = roster.endorsementsOf(wallet);
        assertEq(ids.length, 3);
        assertEq(tokens.length, 3);
        _assertEntryMember(fourth, wallet, 2);
        (address[] memory wallets,) = roster.endorsersOf(first, 0, 200);
        assertEq(wallets.length, 0);
    }

    function testWalletCanEndorseOwnEntry() public {
        uint256 id = _register(BUILDER);
        assertEq(roster.entry(id).admin, BUILDER);
        _fundAndEndorse(BUILDER, id, 2);
        _assertOnlyEndorsement(id, BUILDER, 2);
    }

    function testUnendorseWithoutWalletEndorsementRefused() public {
        uint256 id = _register(BUILDER);
        address other = _wallet(0);
        _fundAndEndorse(other, id, 2);

        vm.expectRevert(SeasonRoster.NotEndorsed.selector);
        roster.unendorse(id);
        _assertOnlyEndorsement(id, other, 2);
    }

    function testRemoveFirstFromBothLists() public {
        _checkRemovalAt(0);
    }

    function testRemoveMiddleFromBothLists() public {
        _checkRemovalAt(1);
    }

    function testRemoveLastFromBothLists() public {
        _checkRemovalAt(2);
    }

    function testPaginationLimitsAndEmptyPages() public {
        uint256 id = _register(BUILDER);
        address wallet = _wallet(0);
        _fundAndEndorse(wallet, id, 2);

        _assertEntryMember(id, wallet, 2);
        vm.expectRevert(SeasonRoster.InvalidPageLimit.selector);
        roster.endorsersOf(id, 0, 201);
        _assertEmptyPage(roster, id, 0, 0);
        _assertEmptyPage(roster, id, 1, 200);
        _assertEmptyPage(roster, id, 2, 200);
        _assertEmptyPage(roster, id, type(uint256).max, 200);
    }

    function testPagesOf200Cover450EndorsersExactlyOnce() public {
        uint256 id = _register(BUILDER);
        uint256 count = 450;
        uint256 pageSize = 200;
        for (uint256 i; i < count; ++i) {
            _fundAndEndorse(_wallet(i), id, i % STOCK_COUNT);
        }

        bool[] memory seen = new bool[](count);
        for (uint256 offset; offset < count; offset += pageSize) {
            (address[] memory wallets, uint256[] memory tokens) = roster.endorsersOf(id, offset, pageSize);
            uint256 remaining = count - offset;
            assertEq(wallets.length, remaining < pageSize ? remaining : pageSize);
            assertEq(tokens.length, wallets.length);
            for (uint256 i; i < wallets.length; ++i) {
                uint256 index = uint160(wallets[i]) - uint160(_wallet(0));
                assertLt(index, count);
                assertFalse(seen[index], "duplicate wallet across pages");
                seen[index] = true;
                assertEq(tokens[i], index % STOCK_COUNT);
                _assertWalletEndorsement(wallets[i], id, tokens[i]);
            }
        }
        for (uint256 i; i < count; ++i) {
            assertTrue(seen[i], "wallet missing from pages");
        }
        _assertEmptyPage(roster, id, count, pageSize);
    }

    function _checkRemovalAt(uint256 position) private {
        uint256[3] memory ids;
        for (uint256 i; i < ids.length; ++i) {
            ids[i] = _register(BUILDER);
        }
        uint256 id = ids[position];
        address wallet = _wallet(position);
        for (uint256 i; i < ids.length; ++i) {
            // Insert the intersection at the same position in both lists.
            if (i != position) {
                _fundAndEndorse(_wallet(i), id, i);
            }
            _fundAndEndorse(wallet, ids[i], i);
        }

        vm.expectEmit(address(roster));
        emit SeasonRoster.Unendorsed(id, wallet, position);
        vm.prank(wallet);
        roster.unendorse(id);

        (address[] memory members, uint256[] memory memberTokens) = roster.endorsersOf(id, 0, 200);
        (uint256[] memory remaining, uint256[] memory walletTokens) = roster.endorsementsOf(wallet);
        assertEq(members.length, 2);
        assertEq(memberTokens.length, 2);
        assertEq(remaining.length, 2);
        assertEq(walletTokens.length, 2);

        // Accept any survivor order while requiring each original token to stay attached.
        for (uint256 i; i < ids.length; ++i) {
            if (i == position) continue;
            assertTrue(
                (members[0] == _wallet(i) && memberTokens[0] == i) || (members[1] == _wallet(i) && memberTokens[1] == i)
            );
            assertTrue(
                (remaining[0] == ids[i] && walletTokens[0] == i) || (remaining[1] == ids[i] && walletTokens[1] == i)
            );
            _assertWalletEndorsement(_wallet(i), id, i);
            _assertEntryMember(ids[i], wallet, i);
        }

        // Remove the original tail to check its stored position after a first/middle removal.
        uint256 survivor = position == 2 ? 1 : 2;
        vm.prank(_wallet(survivor));
        roster.unendorse(id);
        uint256 last = position == 0 ? 1 : 0;
        _assertEntryMember(id, _wallet(last), last);
        _assertNoWalletEndorsements(roster, _wallet(survivor));
    }

    function _assertOnlyEndorsement(uint256 id, address wallet, uint256 tokenIndex) private view {
        _assertWalletEndorsement(wallet, id, tokenIndex);
        _assertEntryMember(id, wallet, tokenIndex);
    }

    function _assertWalletEndorsement(address wallet, uint256 id, uint256 tokenIndex) private view {
        (uint256[] memory ids, uint256[] memory tokens) = roster.endorsementsOf(wallet);
        assertEq(ids.length, 1);
        assertEq(tokens.length, 1);
        assertEq(ids[0], id);
        assertEq(tokens[0], tokenIndex);
    }

    function _assertEntryMember(uint256 id, address wallet, uint256 tokenIndex) private view {
        (address[] memory wallets, uint256[] memory tokens) = roster.endorsersOf(id, 0, 200);
        assertEq(wallets.length, 1);
        assertEq(tokens.length, 1);
        assertEq(wallets[0], wallet);
        assertEq(tokens[0], tokenIndex);
    }

    function _assertNoEndorsement(SeasonRoster target, uint256 id, address wallet) private view {
        _assertNoWalletEndorsements(target, wallet);
        _assertEmptyPage(target, id, 0, 200);
    }

    function _assertNoWalletEndorsements(SeasonRoster target, address wallet) private view {
        (uint256[] memory ids, uint256[] memory tokens) = target.endorsementsOf(wallet);
        assertEq(ids.length, 0);
        assertEq(tokens.length, 0);
    }

    function _assertEmptyPage(SeasonRoster target, uint256 id, uint256 offset, uint256 limit) private view {
        (address[] memory wallets, uint256[] memory tokens) = target.endorsersOf(id, offset, limit);
        assertEq(wallets.length, 0);
        assertEq(tokens.length, 0);
    }
}
