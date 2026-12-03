// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {SeasonRoster} from "../../src/SeasonRoster.sol";
import {MockControl, MockStock} from "../mocks/RosterMocks.sol";

contract ClaimHandler is Test {
    SeasonRoster public immutable roster;
    address[] public actors;
    MockControl[] public targets;

    uint256 public claims;
    uint256 public unclaims;
    uint256 public capRefusals;
    bool public unauthorizedSucceeded;

    constructor(SeasonRoster roster_) {
        roster = roster_;
        for (uint256 i; i < 4; ++i) {
            actors.push(address(uint160(0xF000 + i)));
        }
        for (uint256 i; i < 3; ++i) {
            vm.prank(actors[i]);
            roster.register("Builder", "https://repo", "https://x.com/demo", uint8(i));
        }
        // More targets than one entry may hold, so the cap is reached.
        for (uint256 i; i < 28; ++i) {
            targets.push(new MockControl(address(0)));
        }
    }

    function targetCount() external view returns (uint256) {
        return targets.length;
    }

    function _entry(uint256 seed) private view returns (uint256) {
        return bound(seed, 1, roster.entryCount());
    }

    function _admin(uint256 id) private view returns (address) {
        return roster.entry(id).admin;
    }

    function claim(uint256 entrySeed, uint256 targetSeed, uint256 kindSeed, uint256 blocks) external {
        uint256 id = _entry(entrySeed);
        MockControl target = targets[bound(targetSeed, 0, targets.length - 1)];
        address admin = _admin(id);
        target.setController(admin);
        vm.roll(block.number + bound(blocks, 0, 9));
        vm.prank(admin);
        try roster.claim(id, address(target), uint8(bound(kindSeed, 0, 1))) {
            ++claims;
        } catch (bytes memory err) {
            if (bytes4(err) == SeasonRoster.TooManyTargets.selector) ++capRefusals;
            else revert("unexpected claim failure");
        }
    }

    function fillEntry(uint256 entrySeed, uint256 kindSeed) external {
        // Claims every target into one entry: drives it to the 20-target cap and takeovers.
        uint256 id = _entry(entrySeed);
        address admin = _admin(id);
        uint8 kind = uint8(bound(kindSeed, 0, 1));
        for (uint256 i; i < targets.length; ++i) {
            targets[i].setController(admin);
            vm.prank(admin);
            try roster.claim(id, address(targets[i]), kind) {
                ++claims;
            } catch (bytes memory err) {
                require(bytes4(err) == SeasonRoster.TooManyTargets.selector, "unexpected claim failure");
                ++capRefusals;
            }
        }
    }

    function claimHeld(uint256 entrySeed, uint256 indexSeed, uint256 kindSeed, uint256 blocks) external {
        // Re-prove a target the entry already holds (refresh path).
        uint256 id = _entry(entrySeed);
        (address[] memory held,,) = roster.contractsOf(id);
        if (held.length == 0) return;
        MockControl target = MockControl(held[bound(indexSeed, 0, held.length - 1)]);
        address admin = _admin(id);
        target.setController(admin);
        vm.roll(block.number + bound(blocks, 1, 9));
        vm.prank(admin);
        roster.claim(id, address(target), uint8(bound(kindSeed, 0, 1)));
        ++claims;
    }

    function unclaim(uint256 entrySeed, uint256 indexSeed) external {
        uint256 id = _entry(entrySeed);
        (address[] memory held,,) = roster.contractsOf(id);
        if (held.length == 0) return;
        vm.prank(_admin(id));
        roster.unclaim(id, held[bound(indexSeed, 0, held.length - 1)]);
        ++unclaims;
    }

    function unauthorizedClaim(uint256 entrySeed, uint256 targetSeed, uint256 actorSeed) external {
        uint256 id = _entry(entrySeed);
        address actor = actors[bound(actorSeed, 0, actors.length - 1)];
        if (actor == _admin(id)) return;
        MockControl target = targets[bound(targetSeed, 0, targets.length - 1)];
        target.setController(actor);
        vm.prank(actor);
        try roster.claim(id, address(target), 0) {
            unauthorizedSucceeded = true;
        } catch {}
        vm.prank(actor);
        try roster.unclaim(id, address(target)) {
            unauthorizedSucceeded = true;
        } catch {}
    }

    function transferAdmin(uint256 entrySeed, uint256 actorSeed) external {
        uint256 id = _entry(entrySeed);
        address next = actors[bound(actorSeed, 0, actors.length - 1)];
        vm.prank(_admin(id));
        roster.proposeAdmin(id, next);
        vm.prank(next);
        roster.acceptAdmin(id);
    }

    function register(uint256 actorSeed) external {
        if (roster.entryCount() >= 5) return;
        vm.prank(actors[bound(actorSeed, 0, actors.length - 1)]);
        roster.register("Late", "https://repo", "https://x.com/demo", 1);
    }
}

contract ClaimInvariantTest is Test {
    SeasonRoster private roster;
    ClaimHandler private handler;

    function setUp() public {
        address[] memory stocks = new address[](1);
        stocks[0] = address(new MockStock(8));
        roster = new SeasonRoster(address(0xA11CE0), stocks);
        handler = new ClaimHandler(roster);
        targetContract(address(handler));
    }

    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 200
    function invariant_claimedTargetListedOnceByItsEntry() public view {
        uint256 count = roster.entryCount();
        uint256 claimed;
        for (uint256 t; t < handler.targetCount(); ++t) {
            address target = address(handler.targets(t));
            (uint256 id, uint8 kind, uint256 claimBlock) = roster.entryOf(target);
            if (id == 0) {
                assertEq(kind, 0);
                assertEq(claimBlock, 0);
                continue;
            }
            ++claimed;
            assertLe(id, count, "entryOf points past entryCount");
            assertLe(kind, 1);
            (address[] memory listed, uint8[] memory kinds, uint256[] memory blocks) = roster.contractsOf(id);
            uint256 seen;
            for (uint256 i; i < listed.length; ++i) {
                if (listed[i] == target) {
                    ++seen;
                    assertEq(kinds[i], kind, "contractsOf kind differs from entryOf");
                    assertEq(blocks[i], claimBlock, "contractsOf block differs from entryOf");
                }
            }
            assertEq(seen, 1, "claimed target not listed exactly once");
        }

        uint256 listedTotal;
        for (uint256 id = 1; id <= count; ++id) {
            (address[] memory listed,,) = roster.contractsOf(id);
            assertLe(listed.length, 20, "entry lists more than 20");
            listedTotal += listed.length;
            for (uint256 i; i < listed.length; ++i) {
                (uint256 holder,,) = roster.entryOf(listed[i]);
                assertEq(holder, id, "listed target held by another entry");
            }
        }
        assertEq(listedTotal, claimed, "listed targets differ from claimed targets");
    }

    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 200
    function invariant_noUnauthorizedWrite() public view {
        assertFalse(handler.unauthorizedSucceeded());
    }
}
