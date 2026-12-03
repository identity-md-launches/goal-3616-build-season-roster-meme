// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {SeasonRoster} from "../../src/SeasonRoster.sol";
import {MockStock} from "../mocks/RosterMocks.sol";

contract PauseHandler is Test {
    uint256 private constant BUDGET = 604_800;
    address private constant NEXT_OWNER = address(0x102);

    SeasonRoster private immutable roster;
    address private immutable initialOwner;

    address public expectedOwner;
    uint256 public acceptedDurationSum;
    uint256 public expectedDeadline;
    uint256 public lastPauseTimestamp;

    constructor(SeasonRoster roster_, address owner_) {
        roster = roster_;
        initialOwner = owner_;
        expectedOwner = owner_;
    }

    function pause(uint256 rawDuration) external {
        uint256 duration = bound(rawDuration, 0, BUDGET + 1);
        uint256 nowTimestamp = vm.getBlockTimestamp();
        bytes4 expectedError;
        if (nowTimestamp < expectedDeadline) {
            expectedError = SeasonRoster.Paused.selector;
        } else if (duration == 0 || duration > BUDGET) {
            expectedError = SeasonRoster.InvalidPauseDuration.selector;
        } else if (acceptedDurationSum + duration > BUDGET) {
            expectedError = SeasonRoster.PauseBudgetExceeded.selector;
        } else {
            acceptedDurationSum += duration;
            expectedDeadline = nowTimestamp + duration;
            lastPauseTimestamp = nowTimestamp;
        }

        vm.prank(expectedOwner);
        if (expectedError != bytes4(0)) vm.expectRevert(expectedError);
        roster.pause(duration);
    }

    function unpause() external {
        vm.prank(expectedOwner);
        if (vm.getBlockTimestamp() >= expectedDeadline) {
            vm.expectRevert(SeasonRoster.NotPaused.selector);
        } else {
            expectedDeadline = 0;
        }
        roster.unpause();
    }

    function transferOwner() external {
        address nominee = expectedOwner == initialOwner ? NEXT_OWNER : initialOwner;
        vm.prank(expectedOwner);
        roster.proposeOwner(nominee);
        vm.prank(nominee);
        roster.acceptOwner();
        expectedOwner = nominee;
    }

    function advanceTime(uint256 rawWait) external {
        vm.warp(vm.getBlockTimestamp() + bound(rawWait, 0, BUDGET + 1));
    }
}

contract SeasonRosterPauseInvariantTest is Test {
    uint256 private constant BUDGET = 604_800;
    address private constant OWNER = address(0x100);

    SeasonRoster private roster;
    PauseHandler private handler;

    function setUp() public {
        address[] memory stocks = new address[](1);
        stocks[0] = address(new MockStock(8));
        roster = new SeasonRoster(OWNER, stocks);
        handler = new PauseHandler(roster, OWNER);

        bytes4[] memory selectors = new bytes4[](4);
        selectors[0] = PauseHandler.pause.selector;
        selectors[1] = PauseHandler.unpause.selector;
        selectors[2] = PauseHandler.transferOwner.selector;
        selectors[3] = PauseHandler.advanceTime.selector;
        targetContract(address(handler));
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    /// forge-config: default.invariant.runs = 256
    /// forge-config: default.invariant.depth = 64
    /// forge-config: default.invariant.fail-on-revert = true
    function invariant_PauseBudgetAndDeadlineFollowAcceptedPauses() public view {
        _assertModel();
    }

    function testFuzz_PauseWaitAndUnpauseSequence(uint32[] calldata steps) public {
        uint256 count = steps.length > 64 ? 64 : steps.length;
        // Start with a successful pause so even a short sequence checks a charged budget.
        handler.pause(1);
        _assertModel();
        for (uint256 i; i < count; ++i) {
            uint256 previousBudget = roster.pauseBudgetUsed();
            uint32 step = steps[i];
            uint32 action = step % 3;
            uint32 argument = step / 3;
            if (action == 0) {
                handler.pause(argument);
            } else if (action == 1) {
                handler.advanceTime(argument);
            } else {
                handler.unpause();
            }
            assertGe(roster.pauseBudgetUsed(), previousBudget);
            _assertModel();
        }
    }

    function _assertModel() private view {
        uint256 used = roster.pauseBudgetUsed();
        uint256 deadline = roster.pausedUntil();
        assertLe(used, BUDGET);
        assertEq(used, handler.acceptedDurationSum());
        assertLe(deadline, handler.lastPauseTimestamp() + BUDGET);
        assertEq(deadline, handler.expectedDeadline());
        assertEq(roster.owner(), handler.expectedOwner());
    }
}
