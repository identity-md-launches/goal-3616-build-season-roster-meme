// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {SeasonRoster} from "../../src/SeasonRoster.sol";

contract ReleaseStock {
    function decimals() external pure returns (uint8) {
        return 8;
    }

    function balanceOf(address) external view returns (uint256) {
        return address(this).balance;
    }
}

contract ReleaseCatalogTest is Test {
    function testEveryIndexAtMinimumCount() public {
        address[] memory stocks = new address[](1);
        stocks[0] = address(uint160(uint256(keccak256("release minimum"))));
        _assertCatalog(stocks);
    }

    function testEveryIndexAtSnapshotCountInPermutedOrder() public {
        address[] memory snapshot = vm.parseJsonAddressArray(vm.readFile("data/stocks.json"), ".addresses");
        assertEq(snapshot.length, 445);
        address[] memory stocks = new address[](snapshot.length);
        for (uint256 i; i < stocks.length; ++i) {
            // 137 and 445 are coprime, so every input appears once.
            stocks[i] = snapshot[(i * 137 + 19) % stocks.length];
        }
        _assertCatalog(stocks);
    }

    function testEveryIndexAtMaximumCountWithFullWidthAddresses() public {
        address[] memory stocks = new address[](500);
        for (uint256 i; i < stocks.length; ++i) {
            stocks[i] = address(uint160(uint256(keccak256(abi.encode("release maximum", i)))));
        }
        _assertCatalog(stocks);
    }

    function _assertCatalog(address[] memory stocks) private {
        bytes memory stockCode = type(ReleaseStock).runtimeCode;
        for (uint256 i; i < stocks.length; ++i) {
            vm.etch(stocks[i], stockCode);
        }

        SeasonRoster roster = new SeasonRoster(address(this), stocks);
        assertEq(vm.getNonce(address(roster)), 1, "constructor issued a creation");
        assertEq(roster.stockTokens(), stocks);

        uint256 id = roster.register("Release", "repo", "demo", 2);
        address nextOwner = makeAddr("release next owner");
        roster.pause(1);
        roster.proposeOwner(nextOwner);
        vm.startPrank(nextOwner);
        roster.acceptOwner();
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.update(id, "Modified", "repo", "demo", 0);
        roster.unpause();
        vm.stopPrank();

        for (uint256 i; i < stocks.length; ++i) {
            vm.expectRevert(SeasonRoster.IneligibleBalance.selector);
            roster.endorse(id, i);
            vm.deal(stocks[i], 1);
            roster.endorse(id, i);
            (uint256[] memory ids, uint256[] memory indexes) = roster.endorsementsOf(address(this));
            assertEq(ids.length, 1);
            assertEq(ids[0], id);
            assertEq(indexes[0], i);
            roster.unendorse(id);
            vm.deal(stocks[i], 0);
        }

        vm.expectRevert(SeasonRoster.InvalidTokenIndex.selector);
        roster.endorse(id, stocks.length);
        vm.expectRevert(SeasonRoster.InvalidTokenIndex.selector);
        roster.endorse(id, type(uint256).max);
        assertEq(roster.stockTokens(), stocks);
        assertEq(vm.getNonce(address(roster)), 1, "roster issued a creation");
    }
}
