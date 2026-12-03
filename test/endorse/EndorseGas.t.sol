// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {EndorseFixture} from "./EndorseFixture.sol";

abstract contract EndorseGasTest is EndorseFixture {
    uint256 private id;

    function initialCount() internal pure virtual returns (uint256);

    function setUp() public override {
        super.setUp();
        id = _register(address(this));
        uint256 count = initialCount();
        for (uint256 i; i < count; ++i) {
            _fundAndEndorse(_wallet(i), id, 1);
        }
        stocks[1].setBalance(_wallet(count), 1);
    }

    function testGasEndorse() public {
        uint256 entryId = id;
        uint256 count = initialCount();
        vm.prank(_wallet(count));
        uint256 beforeCall = gasleft();
        roster.endorse(entryId, 1);
        uint256 gasUsed = beforeCall - gasleft();

        emit log_named_uint("endorse gas", gasUsed);
        (address[] memory page,) = roster.endorsersOf(entryId, count, 2);
        assertEq(page.length, 1);
        assertEq(page[0], _wallet(count));
    }

    function testGasUnendorseTail() public {
        uint256 entryId = id;
        uint256 tail = initialCount() - 1;
        vm.prank(_wallet(tail));
        uint256 beforeCall = gasleft();
        roster.unendorse(entryId);
        uint256 gasUsed = beforeCall - gasleft();

        emit log_named_uint("unendorse gas", gasUsed);
        (address[] memory page,) = roster.endorsersOf(entryId, tail, 1);
        assertEq(page.length, 0);
        (uint256[] memory ids,) = roster.endorsementsOf(_wallet(tail));
        assertEq(ids.length, 0);
    }
}

contract EndorseGasOneTest is EndorseGasTest {
    function initialCount() internal pure override returns (uint256) {
        return 1;
    }
}

contract EndorseGasFiveThousandTest is EndorseGasTest {
    function initialCount() internal pure override returns (uint256) {
        return 5_000;
    }
}
