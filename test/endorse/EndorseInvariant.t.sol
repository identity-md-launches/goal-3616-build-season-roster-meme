// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {EndorseFixture} from "./EndorseFixture.sol";
import {SeasonRoster} from "../../src/SeasonRoster.sol";

contract EndorseHandler is Test {
    SeasonRoster private immutable roster;
    uint256 private immutable walletCount;
    uint256 private immutable entryCount;
    uint256 private immutable stockCount;
    address private immutable firstWallet;

    // Zero means absent. Positive values are the input token index plus one.
    mapping(address => mapping(uint256 => uint256)) public encodedToken;
    mapping(address => uint256) public endorsementCount;

    constructor(SeasonRoster target, address baseWallet, uint256 wallets, uint256 entries, uint256 stocks) {
        roster = target;
        firstWallet = baseWallet;
        walletCount = wallets;
        entryCount = entries;
        stockCount = stocks;
    }

    function endorse(uint256 walletSeed, uint256 entrySeed, uint256 tokenSeed) external {
        address wallet = address(uint160(firstWallet) + uint160(bound(walletSeed, 0, walletCount - 1)));
        uint256 id = bound(entrySeed, 1, entryCount);
        uint256 tokenIndex = bound(tokenSeed, 0, stockCount - 1);
        uint256 count = endorsementCount[wallet];

        if (encodedToken[wallet][id] != 0) {
            vm.expectRevert(SeasonRoster.AlreadyEndorsed.selector);
        } else if (count == 3) {
            vm.expectRevert(SeasonRoster.TooManyEndorsements.selector);
        } else {
            encodedToken[wallet][id] = tokenIndex + 1;
            endorsementCount[wallet] = count + 1;
        }
        vm.prank(wallet);
        roster.endorse(id, tokenIndex);
    }

    function unendorse(uint256 walletSeed, uint256 entrySeed) external {
        address wallet = address(uint160(firstWallet) + uint160(bound(walletSeed, 0, walletCount - 1)));
        uint256 id = bound(entrySeed, 1, entryCount);

        if (encodedToken[wallet][id] == 0) {
            vm.expectRevert(SeasonRoster.NotEndorsed.selector);
        } else {
            delete encodedToken[wallet][id];
            --endorsementCount[wallet];
        }
        vm.prank(wallet);
        roster.unendorse(id);
    }
}

contract EndorseInvariantTest is EndorseFixture {
    uint256 private constant WALLET_COUNT = 16;
    uint256 private constant ENTRY_COUNT = 6;
    EndorseHandler private handler;

    function setUp() public override {
        super.setUp();
        for (uint256 i; i < ENTRY_COUNT; ++i) {
            _register(_wallet(i));
        }
        for (uint256 i; i < WALLET_COUNT; ++i) {
            for (uint256 tokenIndex; tokenIndex < STOCK_COUNT; ++tokenIndex) {
                stocks[tokenIndex].setBalance(_wallet(i), 1);
            }
        }

        handler = new EndorseHandler(roster, _wallet(0), WALLET_COUNT, ENTRY_COUNT, STOCK_COUNT);
        bytes4[] memory selectors = new bytes4[](2);
        selectors[0] = EndorseHandler.endorse.selector;
        selectors[1] = EndorseHandler.unendorse.selector;
        targetContract(address(handler));
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    /// forge-config: default.invariant.fail-on-revert = true
    function invariant_ViewsAgreeWithEveryWalletAndTokenInTheModel() public view {
        uint256[ENTRY_COUNT + 1] memory walletTotals;
        for (uint256 i; i < WALLET_COUNT; ++i) {
            address wallet = _wallet(i);
            (uint256[] memory ids, uint256[] memory tokens) = roster.endorsementsOf(wallet);
            assertLe(ids.length, 3);
            assertEq(ids.length, handler.endorsementCount(wallet));
            assertEq(ids.length, tokens.length);

            bool[ENTRY_COUNT + 1] memory seenEntries;
            for (uint256 j; j < ids.length; ++j) {
                uint256 id = ids[j];
                assertGe(id, 1);
                assertLe(id, ENTRY_COUNT);
                assertFalse(seenEntries[id], "duplicate entry for wallet");
                seenEntries[id] = true;
                ++walletTotals[id];
                assertLt(tokens[j], STOCK_COUNT);
                assertEq(tokens[j] + 1, handler.encodedToken(wallet, id));
            }
        }

        for (uint256 id = 1; id <= ENTRY_COUNT; ++id) {
            (address[] memory wallets, uint256[] memory tokens) = roster.endorsersOf(id, 0, 200);
            assertEq(wallets.length, walletTotals[id], "entry count differs from wallet count");
            assertEq(wallets.length, tokens.length);

            bool[WALLET_COUNT] memory seenWallets;
            for (uint256 i; i < wallets.length; ++i) {
                assertGe(uint160(wallets[i]), uint160(_wallet(0)));
                uint256 index = uint160(wallets[i]) - uint160(_wallet(0));
                assertLt(index, WALLET_COUNT);
                assertFalse(seenWallets[index], "duplicate wallet for entry");
                seenWallets[index] = true;
                assertLt(tokens[i], STOCK_COUNT);
                assertEq(tokens[i] + 1, handler.encodedToken(wallets[i], id));
            }
        }
    }
}
