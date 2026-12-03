// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {SeasonRoster} from "../../src/SeasonRoster.sol";
import {SeasonRoster8453} from "../../src/SeasonRoster8453.sol";
import {Stocks8453} from "../../src/Stocks8453.sol";
import {MockStock} from "../mocks/RosterMocks.sol";

contract SeasonRoster8453Test is Test {
    address private constant OWNER = address(0x100);

    function testDeployWithoutStockCode() public {
        address[] memory stocks = Stocks8453.list();
        assertEq(stocks.length, 445);
        for (uint256 i; i < stocks.length; ++i) {
            assertEq(stocks[i].code.length, 0);
        }

        SeasonRoster8453 roster = new SeasonRoster8453(OWNER);
        assertEq(roster.owner(), OWNER);
        assertEq(roster.stockTokens(), stocks);
    }

    function testDeployWithEightDecimalStocks() public {
        address[] memory stocks = Stocks8453.list();
        bytes memory runtime = address(new MockStock(8)).code;
        for (uint256 i; i < stocks.length; ++i) {
            vm.etch(stocks[i], runtime);
            vm.store(stocks[i], bytes32(0), bytes32(uint256(8)));
        }

        SeasonRoster8453 roster = new SeasonRoster8453(OWNER);
        assertEq(roster.stockTokens(), stocks);
    }

    function testDeployRejectsWrongDecimals() public {
        address[] memory stocks = Stocks8453.list();
        address wrong = stocks[stocks.length - 1];
        vm.etch(wrong, address(new MockStock(18)).code);
        vm.store(wrong, bytes32(0), bytes32(uint256(18)));

        vm.expectRevert(abi.encodeWithSelector(SeasonRoster.InvalidStockDecimals.selector, wrong));
        new SeasonRoster8453(OWNER);
    }
}
