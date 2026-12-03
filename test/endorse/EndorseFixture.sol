// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {SeasonRoster} from "../../src/SeasonRoster.sol";
import {MockStock} from "../mocks/RosterMocks.sol";

abstract contract EndorseFixture is Test {
    uint256 internal constant STOCK_COUNT = 3;
    SeasonRoster internal roster;
    MockStock[STOCK_COUNT] internal stocks;

    function setUp() public virtual {
        address[] memory tokens = new address[](STOCK_COUNT);
        for (uint256 i; i < STOCK_COUNT; ++i) {
            address token = address(new MockStock(8));
            uint256 j = i;
            while (j > 0 && token < tokens[j - 1]) {
                tokens[j] = tokens[j - 1];
                --j;
            }
            tokens[j] = token;
        }
        for (uint256 i; i < STOCK_COUNT; ++i) {
            stocks[i] = MockStock(tokens[i]);
        }
        roster = new SeasonRoster(address(this), tokens);
    }

    function _register(address admin) internal returns (uint256) {
        vm.prank(admin);
        return roster.register("Builder", "repo", "demo", 0);
    }

    function _wallet(uint256 index) internal pure returns (address) {
        return address(uint160(0x10000 + index));
    }

    function _fundAndEndorse(address wallet, uint256 id, uint256 tokenIndex) internal {
        stocks[tokenIndex].setBalance(wallet, 1);
        vm.prank(wallet);
        roster.endorse(id, tokenIndex);
    }
}
