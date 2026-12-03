// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {SeasonRoster} from "../../src/SeasonRoster.sol";
import {Stocks8453} from "../../src/Stocks8453.sol";
import {MockStock} from "../mocks/RosterMocks.sol";

contract SeasonRosterLaunchTest is Test {
    address private constant OWNER = address(0x100);

    function testDeployRejectsCodelessStocksOnBaseChainId() public {
        vm.chainId(8453);
        address[] memory stocks = Stocks8453.list();
        assertEq(stocks.length, 445);
        assertEq(stocks[0].code.length, 0);

        vm.expectRevert(abi.encodeWithSelector(SeasonRoster.InvalidStockDecimals.selector, stocks[0]));
        new SeasonRoster(OWNER, stocks);
    }

    function testDeployWithEightDecimalStocksInSuppliedOrder() public {
        address[] memory stocks = _mockSnapshot();
        (stocks[0], stocks[444]) = (stocks[444], stocks[0]);
        SeasonRoster roster = new SeasonRoster(OWNER, stocks);
        assertEq(roster.owner(), OWNER);
        assertEq(roster.stockTokens(), stocks);
        assertEq(vm.getNonce(address(roster)), 1);

        uint256 id = roster.register("Builder", "repo", "demo", 0);
        MockStock(stocks[444]).setBalance(address(this), 1);
        roster.endorse(id, 444);
        roster.unendorse(id);
        MockStock(stocks[444]).setBalance(address(this), 0);
        MockStock(stocks[0]).setBalance(address(this), 1);
        roster.endorse(id, 0);

        vm.prank(OWNER);
        roster.proposeOwner(address(this));
        roster.acceptOwner();
        roster.pause(1);
        assertEq(roster.stockTokens(), stocks);
    }

    function testDeployRejectsWrongDecimalsAtEndOfSnapshot() public {
        address[] memory stocks = _mockSnapshot();
        address wrong = stocks[stocks.length - 1];
        vm.store(wrong, bytes32(0), bytes32(uint256(18)));

        vm.expectRevert(abi.encodeWithSelector(SeasonRoster.InvalidStockDecimals.selector, wrong));
        new SeasonRoster(OWNER, stocks);
    }

    function _mockSnapshot() private returns (address[] memory stocks) {
        stocks = Stocks8453.list();
        assertEq(stocks.length, 445);
        bytes memory runtime = address(new MockStock(8)).code;
        for (uint256 i; i < stocks.length; ++i) {
            vm.etch(stocks[i], runtime);
            vm.store(stocks[i], bytes32(0), bytes32(uint256(8)));
        }
    }
}
