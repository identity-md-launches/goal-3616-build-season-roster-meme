// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {SeasonRoster} from "../../src/SeasonRoster.sol";
import {MockStock} from "../mocks/RosterMocks.sol";

contract PackingStock {
    uint8 public constant decimals = 8;
    mapping(address => uint256) public balanceOf;

    function setBalance(address wallet, uint256 amount) external {
        balanceOf[wallet] = amount;
    }
}

contract GasWindowControl {
    function hasRole(bytes32 role, address account) external view returns (bool) {
        uint256 available = gasleft();
        return role == bytes32(0) && account != address(0) && available >= 18_000 && available <= 30_000;
    }
}

contract DelegatedSelfOwner {
    function owner() external view returns (address) {
        return address(this);
    }
}

contract SeasonRosterAuditTest is Test {
    address private constant OWNER = address(0xa001);
    address private constant ALICE = address(0xa002);
    address private constant BOB = address(0xa003);

    SeasonRoster private roster;
    address[] private stocks;

    function setUp() public {
        for (uint256 i; i < 2; ++i) {
            stocks.push(address(new MockStock(8)));
        }
        if (stocks[0] > stocks[1]) (stocks[0], stocks[1]) = (stocks[1], stocks[0]);
        roster = new SeasonRoster(OWNER, stocks);
    }

    function testPackedStockListOne() public {
        _checkPackedStockList(1);
    }

    function testPackedStockListTwo() public {
        _checkPackedStockList(2);
    }

    function testPackedStockListFiveHundred() public {
        _checkPackedStockList(500);
    }

    function testProofGasCapWithConstrainedCallerGas() public {
        uint256 id = _register(ALICE);
        address target = address(new GasWindowControl());
        bytes memory input = abi.encodeCall(SeasonRoster.claim, (id, target, 1));
        vm.cool(target);
        vm.prank(ALICE);
        (bool success, bytes memory data) = address(roster).call{gas: 18_000}(input);
        assertFalse(success);
        assertEq(data, abi.encodeWithSelector(SeasonRoster.InvalidProof.selector));
        (uint256 entryId,,) = roster.entryOf(target);
        assertEq(entryId, 0);

        vm.cool(target);
        vm.prank(ALICE);
        (success,) = address(roster).call{gas: 150_000}(input);
        assertTrue(success);
        (entryId,,) = roster.entryOf(target);
        assertEq(entryId, id);
    }

    function testDelegatedSelfOwnershipMatchesRuntimeSupport() public {
        uint256 id = _register(ALICE);
        address implementation = address(new DelegatedSelfOwner());
        vm.etch(ALICE, abi.encodePacked(hex"ef0100", implementation));
        assertEq(ALICE.code.length, 23);
        (bool valid, bytes memory response) = ALICE.staticcall(abi.encodeCall(DelegatedSelfOwner.owner, ()));
        if (!valid) {
            // Some test runtimes do not resolve EIP-7702 delegation markers.
            vm.prank(ALICE);
            vm.expectRevert(SeasonRoster.InvalidProof.selector);
            roster.claim(id, ALICE, 0);
            emit log("Delegation marker did not execute");
            return;
        }

        assertEq(abi.decode(response, (address)), ALICE);
        vm.prank(ALICE);
        roster.claim(id, ALICE, 0);
        emit log("Delegated owner proof executed");
        vm.etch(ALICE, "");
        vm.prank(ALICE);
        vm.expectRevert(SeasonRoster.InvalidProof.selector);
        roster.claim(id, ALICE, 0);
        (uint256 entryId, uint8 kind, uint256 claimBlock) = roster.entryOf(ALICE);
        assertEq(entryId, id);
        assertEq(kind, 0);
        assertEq(claimBlock, block.number);
    }

    function testPauseBudgetSurvivesTransferAndExpiry() public {
        uint256 duration = 7 days - 1;
        vm.startPrank(OWNER);
        roster.pause(duration);
        roster.proposeOwner(BOB);
        vm.stopPrank();
        vm.prank(BOB);
        roster.acceptOwner();

        assertEq(roster.pauseBudgetUsed(), duration);
        vm.warp(roster.pausedUntil());
        assertEq(_register(ALICE), 1);
        vm.prank(BOB);
        roster.pause(1);
        assertEq(roster.pauseBudgetUsed(), 7 days);
        vm.prank(BOB);
        roster.unpause();
        vm.prank(BOB);
        vm.expectRevert(SeasonRoster.PauseBudgetExceeded.selector);
        roster.pause(1);
    }

    function testFuzzEndorsementListsAgreeAfterRemovals(bytes32 seed, uint8 steps) public {
        uint256 actionCount = bound(steps, 1, 24);
        address[4] memory wallets = [ALICE, BOB, address(0xa004), address(0xa005)];
        uint256[4][4] memory selected;
        uint256[4] memory counts;
        for (uint256 i; i < 4; ++i) {
            _register(wallets[i]);
            MockStock(stocks[0]).setBalance(wallets[i], 100);
            MockStock(stocks[1]).setBalance(wallets[i], 200);
        }

        for (uint256 step; step < actionCount; ++step) {
            uint256 choice = uint256(keccak256(abi.encode(seed, step)));
            uint256 walletIndex = choice % 4;
            uint256 entryIndex = (choice >> 2) % 4;
            uint256 tokenIndex = (choice >> 4) % 2;
            address wallet = wallets[walletIndex];
            uint256 id = entryIndex + 1;

            vm.prank(wallet);
            if (selected[walletIndex][entryIndex] != 0) {
                roster.unendorse(id);
                selected[walletIndex][entryIndex] = 0;
                --counts[walletIndex];
            } else if (counts[walletIndex] == 3) {
                vm.expectRevert(SeasonRoster.TooManyEndorsements.selector);
                roster.endorse(id, tokenIndex);
            } else {
                roster.endorse(id, tokenIndex);
                selected[walletIndex][entryIndex] = tokenIndex + 1;
                ++counts[walletIndex];
            }

            _checkWallet(wallet, selected[walletIndex], counts[walletIndex]);
            _checkEndorsers(id, wallets, selected);
        }

        for (uint256 i; i < 4; ++i) {
            _checkWallet(wallets[i], selected[i], counts[i]);
            _checkEndorsers(i + 1, wallets, selected);
        }
    }

    function _checkPackedStockList(uint256 count) private {
        bytes memory runtime = address(new PackingStock()).code;
        address[] memory tokens = new address[](count);
        bytes memory expectedCode = new bytes(1 + count * 20);
        for (uint256 i; i < count; ++i) {
            // Use an increasing prefix and varied suffix to expose shifts and lost bytes.
            uint256 suffix = uint256(keccak256(abi.encode(i))) & type(uint136).max;
            address token = address(uint160(((0x080000 + i) << 136) | suffix));
            vm.etch(token, runtime);
            tokens[i] = token;
            bytes20 packed = bytes20(token);
            for (uint256 j; j < 20; ++j) {
                expectedCode[1 + i * 20 + j] = packed[j];
            }
        }

        SeasonRoster packedRoster = new SeasonRoster(OWNER, tokens);
        address list = vm.computeCreateAddress(address(packedRoster), 1);
        assertEq(list.code, expectedCode);
        assertEq(packedRoster.stockTokens(), tokens);

        uint256 id = packedRoster.register("Builder", "repo", "demo", 0);
        for (uint256 i; i < count; ++i) {
            // Exactly one token has a positive balance, so the index must select it.
            PackingStock(tokens[i]).setBalance(address(this), 1);
            packedRoster.endorse(id, i);
            (, uint256[] memory tokenIndexes) = packedRoster.endorsementsOf(address(this));
            assertEq(tokenIndexes.length, 1);
            assertEq(tokenIndexes[0], i);
            packedRoster.unendorse(id);
            PackingStock(tokens[i]).setBalance(address(this), 0);
        }
    }

    function _checkWallet(address wallet, uint256[4] memory selected, uint256 count) private view {
        (uint256[] memory ids, uint256[] memory indexes) = roster.endorsementsOf(wallet);
        assertEq(ids.length, count);
        assertEq(indexes.length, count);
        bool[4] memory seen;
        for (uint256 i; i < count; ++i) {
            uint256 entryIndex = ids[i] - 1;
            assertFalse(seen[entryIndex]);
            seen[entryIndex] = true;
            assertEq(indexes[i] + 1, selected[entryIndex]);
        }
    }

    function _checkEndorsers(uint256 id, address[4] memory wallets, uint256[4][4] memory selected) private view {
        (address[] memory actual, uint256[] memory indexes) = roster.endorsersOf(id, 0, 200);
        assertEq(actual.length, indexes.length);
        for (uint256 i; i < wallets.length; ++i) {
            uint256 matches;
            for (uint256 j; j < actual.length; ++j) {
                if (wallets[i] == actual[j]) {
                    assertEq(indexes[j] + 1, selected[i][id - 1]);
                    ++matches;
                }
            }
            assertEq(matches, selected[i][id - 1] == 0 ? 0 : 1);
        }
        for (uint256 j; j < actual.length; ++j) {
            assertTrue(
                actual[j] == wallets[0] || actual[j] == wallets[1] || actual[j] == wallets[2] || actual[j] == wallets[3]
            );
        }
    }

    function _register(address admin) private returns (uint256) {
        vm.prank(admin);
        return roster.register("Builder", "repo", "demo", 0);
    }
}
