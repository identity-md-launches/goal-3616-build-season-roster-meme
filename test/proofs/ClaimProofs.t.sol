// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, Vm} from "forge-std/Test.sol";
import {SeasonRoster} from "../../src/SeasonRoster.sol";
import {MockControl, MockGasLimit, MockReturn, MockStock} from "../mocks/RosterMocks.sol";
import {
    ProofBigReturn,
    ProofCallback,
    ProofExactCalldata,
    ProofGasBurner,
    ProofOtherRole,
    ProofWriter
} from "./ProofMocks.sol";

abstract contract ProofBase is Test {
    SeasonRoster internal roster;
    address internal constant OWNER = address(0xA11CE0);
    address internal constant ALICE = address(0xA1);
    address internal constant BOB = address(0xB0B);
    address internal constant CAROL = address(0xCA201);

    bytes32 internal constant CLAIMED_SIG = keccak256("Claimed(uint256,address,uint8,uint256)");
    bytes32 internal constant UNCLAIMED_SIG = keccak256("Unclaimed(uint256,address)");

    function setUp() public virtual {
        // One stock with code and 8 decimals: valid under both the current and the coming constructor.
        address[] memory stocks = new address[](1);
        stocks[0] = address(new MockStock(8));
        roster = new SeasonRoster(OWNER, stocks);
    }

    function _register(address admin) internal returns (uint256 id) {
        vm.prank(admin);
        id = roster.register("Builder", "https://repo", "https://x.com/demo", 0);
    }

    function _claim(address admin, uint256 id, address target, uint8 kind) internal {
        vm.prank(admin);
        roster.claim(id, target, kind);
    }

    function _expectClaimRevert(address admin, uint256 id, address target, uint8 kind, bytes4 err) internal {
        vm.prank(admin);
        vm.expectRevert(err);
        roster.claim(id, target, kind);
    }

    function _rejectProof(address admin, uint256 id, address target, uint8 kind) internal {
        _expectClaimRevert(admin, id, target, kind, SeasonRoster.InvalidProof.selector);
        (uint256 held,,) = roster.entryOf(target);
        assertEq(held, 0, "rejected proof must not be stored");
    }

    function _acceptProof(address admin, uint256 id, address target, uint8 kind) internal {
        vm.prank(admin);
        roster.claim(id, target, kind);
        _assertClaim(target, id, kind, block.number);
    }

    function _assertClaim(address target, uint256 id, uint8 kind, uint256 claimBlock) internal view {
        (uint256 actualId, uint8 actualKind, uint256 actualBlock) = roster.entryOf(target);
        assertEq(actualId, id, "entryOf id");
        assertEq(actualKind, kind, "entryOf kind");
        assertEq(actualBlock, claimBlock, "entryOf block");
    }

    function _countIn(uint256 id, address target) internal view returns (uint256 count, uint256 at) {
        (address[] memory targets,,) = roster.contractsOf(id);
        for (uint256 i; i < targets.length; ++i) {
            if (targets[i] == target) {
                ++count;
                at = i;
            }
        }
    }

    function _assertListed(uint256 id, address target, uint8 kind, uint256 claimBlock) internal view {
        (uint256 count, uint256 at) = _countIn(id, target);
        assertEq(count, 1, "listed exactly once");
        (, uint8[] memory kinds, uint256[] memory blocks) = roster.contractsOf(id);
        assertEq(kinds[at], kind, "contractsOf kind");
        assertEq(blocks[at], claimBlock, "contractsOf block");
    }

    /// Recorded logs emitted by the roster (expectEmit's own template log is excluded).
    function _rosterLogs() internal returns (Vm.Log[] memory out) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 n;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(roster)) ++n;
        }
        out = new Vm.Log[](n);
        n = 0;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(roster)) out[n++] = logs[i];
        }
    }

    function _word(address account) internal pure returns (uint256) {
        return uint256(uint160(account));
    }
}

contract ClaimKindZeroTest is ProofBase {
    uint256 private id;

    function setUp() public override {
        super.setUp();
        id = _register(ALICE);
    }

    function test_kind0_ownerIsCaller_passes() public {
        _acceptProof(ALICE, id, address(new MockControl(ALICE)), 0);
        _acceptProof(ALICE, id, address(new MockReturn(_word(ALICE), 32, false)), 0);
        _acceptProof(ALICE, id, address(new ProofExactCalldata(ALICE)), 0);
    }

    function test_kind0_ownerIsAnotherAddress_fails() public {
        _rejectProof(ALICE, id, address(new MockControl(BOB)), 0);
        _rejectProof(ALICE, id, address(new MockReturn(_word(BOB), 32, false)), 0);
        _rejectProof(ALICE, id, address(new MockReturn(0, 32, false)), 0);
        // The roster itself has an owner() that is not ALICE.
        _rejectProof(ALICE, id, address(roster), 0);
    }

    function testFuzz_kind0_otherOwner_fails(address other) public {
        vm.assume(other != ALICE);
        _rejectProof(ALICE, id, address(new MockReturn(_word(other), 32, false)), 0);
    }

    function test_kind0_dirtyUpperBits_fails() public {
        _rejectProof(ALICE, id, address(new MockReturn(_word(ALICE) | (uint256(1) << 160), 32, false)), 0);
        _rejectProof(ALICE, id, address(new MockReturn(_word(ALICE) | (uint256(1) << 255), 32, false)), 0);
        _rejectProof(ALICE, id, address(new MockReturn(_word(ALICE) | (type(uint256).max << 160), 32, false)), 0);
    }

    function testFuzz_kind0_dirtyUpperBits_fails(uint96 dirt) public {
        vm.assume(dirt != 0);
        _rejectProof(ALICE, id, address(new MockReturn(_word(ALICE) | (uint256(dirt) << 160), 32, false)), 0);
    }

    function test_kind0_revertCarryingCaller_fails() public {
        _rejectProof(ALICE, id, address(new MockReturn(_word(ALICE), 32, true)), 0);
        _rejectProof(ALICE, id, address(new MockReturn(_word(ALICE), 0, true)), 0);
    }

    function test_kind0_noCode_fails() public {
        _rejectProof(ALICE, id, CAROL, 0);
        _rejectProof(ALICE, id, ALICE, 0);
        _rejectProof(ALICE, id, address(0), 0);
        _rejectProof(ALICE, id, address(1), 0); // precompile: no code
    }

    function test_kind0_noOwnerFunction_fails() public {
        _rejectProof(ALICE, id, address(new MockStock(8)), 0);
    }

    function test_kind0_emptyReturn_fails() public {
        _rejectProof(ALICE, id, address(new MockReturn(_word(ALICE), 0, false)), 0);
    }

    function test_kind0_shortReturn31_fails() public {
        // 31 bytes whose bytes are the first 31 of the right word.
        _rejectProof(ALICE, id, address(new MockReturn(_word(ALICE), 31, false)), 0);
        _rejectProof(ALICE, id, address(new MockReturn(_word(ALICE), 1, false)), 0);
    }

    function test_kind0_longReturn64FirstWordRight_passes() public {
        _acceptProof(ALICE, id, address(new MockReturn(_word(ALICE), 64, false)), 0);
        _acceptProof(ALICE, id, address(new MockReturn(_word(ALICE), 33, false)), 0);
    }

    function test_kind0_longReturn64FirstWordWrong_fails() public {
        _rejectProof(ALICE, id, address(new MockReturn(_word(BOB), 64, false)), 0);
    }

    function test_kind0_ownerRole_notAcceptedAsKind1() public {
        // A target with owner() == caller but no role is not a kind 1 proof.
        _rejectProof(ALICE, id, address(new ProofOtherRole(ALICE)), 1);
    }
}

contract ClaimKindOneTest is ProofBase {
    uint256 private id;

    function setUp() public override {
        super.setUp();
        id = _register(ALICE);
    }

    function test_kind1_exactlyOne_passes() public {
        _acceptProof(ALICE, id, address(new MockControl(ALICE)), 1);
        _acceptProof(ALICE, id, address(new MockReturn(1, 32, false)), 1);
        _acceptProof(ALICE, id, address(new ProofExactCalldata(ALICE)), 1);
    }

    function test_kind1_zero_fails() public {
        _rejectProof(ALICE, id, address(new MockReturn(0, 32, false)), 1);
        _rejectProof(ALICE, id, address(new MockControl(BOB)), 1);
    }

    function test_kind1_two_fails() public {
        _rejectProof(ALICE, id, address(new MockReturn(2, 32, false)), 1);
    }

    function test_kind1_huge_fails() public {
        _rejectProof(ALICE, id, address(new MockReturn(type(uint256).max, 32, false)), 1);
        _rejectProof(ALICE, id, address(new MockReturn(1 | (uint256(1) << 255), 32, false)), 1);
        _rejectProof(ALICE, id, address(new MockReturn(1 << 8, 32, false)), 1);
    }

    function testFuzz_kind1_notOne_fails(uint256 word) public {
        vm.assume(word != 1);
        _rejectProof(ALICE, id, address(new MockReturn(word, 32, false)), 1);
    }

    function test_kind1_otherRole_fails() public {
        _rejectProof(ALICE, id, address(new ProofOtherRole(ALICE)), 1);
    }

    function test_kind1_calldataIsDefaultRoleAndCaller() public {
        // ProofExactCalldata answers 1 only for hasRole(bytes32(0), BOB) byte for byte.
        ProofExactCalldata target = new ProofExactCalldata(BOB);
        _rejectProof(ALICE, id, address(target), 1);
        uint256 bobId = _register(BOB);
        _acceptProof(BOB, bobId, address(target), 1);
    }

    function test_kind1_revert_short_empty_noCode_fail() public {
        _rejectProof(ALICE, id, address(new MockReturn(1, 32, true)), 1);
        _rejectProof(ALICE, id, address(new MockReturn(1, 31, false)), 1);
        _rejectProof(ALICE, id, address(new MockReturn(1, 0, false)), 1);
        _rejectProof(ALICE, id, CAROL, 1);
    }

    function test_kind1_longReturnFirstWordOne_passes() public {
        _acceptProof(ALICE, id, address(new MockReturn(1, 64, false)), 1);
    }

    function test_kindAboveOne_reverts() public {
        MockControl target = new MockControl(ALICE);
        for (uint256 k = 2; k <= 255; k += 51) {
            _expectClaimRevert(ALICE, id, address(target), uint8(k), SeasonRoster.InvalidProofKind.selector);
        }
        _expectClaimRevert(ALICE, id, address(target), 255, SeasonRoster.InvalidProofKind.selector);
        _expectClaimRevert(ALICE, id, CAROL, 2, SeasonRoster.InvalidProofKind.selector);
    }

    function testFuzz_kindAboveOne_reverts(uint8 kind) public {
        kind = uint8(bound(kind, 2, 255));
        MockControl target = new MockControl(ALICE);
        _expectClaimRevert(ALICE, id, address(target), kind, SeasonRoster.InvalidProofKind.selector);
    }
}

contract ClaimHostileTargetTest is ProofBase {
    uint256 private id;

    function setUp() public override {
        super.setUp();
        id = _register(ALICE);
    }

    function test_gas_burnOverCap_fails() public {
        _rejectProof(ALICE, id, address(new ProofGasBurner(_word(ALICE), 30_000)), 0);
        _rejectProof(ALICE, id, address(new ProofGasBurner(1, 30_000)), 1);
        _rejectProof(ALICE, id, address(new ProofGasBurner(_word(ALICE), 1_000_000)), 0);
    }

    function test_gas_burnJustUnderCap_passes() public {
        _acceptProof(ALICE, id, address(new ProofGasBurner(_word(ALICE), 29_800)), 0);
        _acceptProof(ALICE, id, address(new ProofGasBurner(1, 29_800)), 1);
    }

    function test_gas_capIsNotAbove30000() public {
        // MockGasLimit only answers when more than 30,000 gas reaches it.
        _rejectProof(ALICE, id, address(new MockGasLimit()), 1);
    }

    function test_gas_capHoldsWithHugeCallerGas() public {
        ProofGasBurner burner = new ProofGasBurner(_word(ALICE), 30_000);
        vm.prank(ALICE);
        (bool ok, bytes memory err) =
            address(roster).call{gas: 20_000_000}(abi.encodeCall(SeasonRoster.claim, (id, address(burner), 0)));
        assertFalse(ok);
        assertEq(bytes4(err), SeasonRoster.InvalidProof.selector);
    }

    function test_bigReturn_judgedOnFirstWord_noCopyCost() public {
        // 80,000 bytes is close to the largest return a target can make inside 30,000 gas.
        ProofBigReturn small = new ProofBigReturn(_word(ALICE), 32);
        ProofBigReturn big = new ProofBigReturn(_word(ALICE), 80_000);
        ProofBigReturn bigWrong = new ProofBigReturn(_word(BOB), 80_000);
        uint256 other = _register(ALICE);

        vm.prank(ALICE);
        uint256 g0 = gasleft();
        roster.claim(id, address(small), 0);
        uint256 smallGas = g0 - gasleft();

        vm.prank(ALICE);
        g0 = gasleft();
        roster.claim(other, address(big), 0);
        uint256 bigGas = g0 - gasleft();

        _assertClaim(address(big), other, 0, block.number);
        // The target's own memory for 80,000 bytes costs about 19,700 gas inside the 30,000 cap.
        // Copying it into the roster would cost the caller at least another 7,500 + 19,700 gas.
        assertLt(bigGas, smallGas + 21_000, "caller paid for the returndata copy");
        _rejectProof(ALICE, id, address(bigWrong), 0);
    }

    function test_megabyteReturn_boundedCallerCost() public {
        // A megabyte of return data needs ~2.2M gas of target memory, far over the 30,000 cap,
        // so the proof fails; the caller's cost stays bounded by the cap.
        ProofBigReturn mega = new ProofBigReturn(_word(ALICE), 1 << 20);
        vm.prank(ALICE);
        (bool ok, bytes memory err) =
            address(roster).call{gas: 150_000}(abi.encodeCall(SeasonRoster.claim, (id, address(mega), 0)));
        assertFalse(ok);
        assertEq(bytes4(err), SeasonRoster.InvalidProof.selector);
        // The same target answers when given the gas, proving the first word is right.
        (bool direct, bytes memory data) = address(mega).call{gas: 10_000_000}("");
        assertTrue(direct);
        assertEq(data.length, 1 << 20);
        assertEq(abi.decode(data, (uint256)), _word(ALICE));
    }

    function test_targetThatWrites_fails() public {
        ProofWriter writer = new ProofWriter(ALICE);
        _rejectProof(ALICE, id, address(writer), 0);
        _rejectProof(ALICE, id, address(writer), 1);
        assertEq(writer.writes(), 0);
    }

    function test_targetCallingRosterRegister_fails() public {
        _rejectProof(ALICE, id, address(new ProofCallback(roster, ALICE, false, 0)), 0);
        assertEq(roster.entryCount(), 1);
    }

    function test_targetCallingRosterRegister_swallowed_writesNothing() public {
        // The callback's write is refused by the static frame; the answer itself is valid.
        ProofCallback target = new ProofCallback(roster, ALICE, true, 0);
        _acceptProof(ALICE, id, address(target), 0);
        assertEq(roster.entryCount(), 1, "callback must not register");
        _assertListed(id, address(target), 0, block.number);
    }

    function test_targetCallingRosterUnclaim_cannotRemove() public {
        ProofCallback target = new ProofCallback(roster, ALICE, true, 1);
        _acceptProof(ALICE, id, address(target), 0);
        // Reclaim: the target tries to unclaim itself during the proof, which cannot write.
        vm.roll(block.number + 1);
        _acceptProof(ALICE, id, address(target), 0);
        _assertListed(id, address(target), 0, block.number);
        _rejectProof(ALICE, id, address(new ProofCallback(roster, ALICE, false, 1)), 0);
    }

    function test_targetReadingRoster_passes() public {
        _acceptProof(ALICE, id, address(new ProofCallback(roster, ALICE, false, 2)), 0);
    }
}

contract ClaimCallerTest is ProofBase {
    uint256 private id;
    uint256 private bobId;
    MockControl private target;

    function setUp() public override {
        super.setUp();
        id = _register(ALICE);
        bobId = _register(BOB);
        target = new MockControl(ALICE);
    }

    function test_notAdmin_cannotClaim() public {
        target.setController(CAROL);
        _expectClaimRevert(CAROL, id, address(target), 0, SeasonRoster.Unauthorized.selector);
        _expectClaimRevert(CAROL, id, address(target), 1, SeasonRoster.Unauthorized.selector);
        _expectClaimRevert(OWNER, id, address(target), 0, SeasonRoster.Unauthorized.selector);
    }

    function test_pendingAdmin_cannotClaimUntilAccepted() public {
        vm.prank(ALICE);
        roster.proposeAdmin(id, CAROL);
        target.setController(CAROL);
        _expectClaimRevert(CAROL, id, address(target), 0, SeasonRoster.Unauthorized.selector);
        vm.prank(CAROL);
        roster.acceptAdmin(id);
        _acceptProof(CAROL, id, address(target), 0);
        // The former admin lost the right.
        target.setController(ALICE);
        _expectClaimRevert(ALICE, id, address(new MockControl(ALICE)), 0, SeasonRoster.Unauthorized.selector);
    }

    function test_adminOfAnotherEntry_cannotClaim() public {
        target.setController(BOB);
        _expectClaimRevert(BOB, id, address(target), 0, SeasonRoster.Unauthorized.selector);
        _acceptProof(BOB, bobId, address(target), 0);
    }

    function test_adminWhoDoesNotControlTarget_fails() public {
        // BOB is an admin, but the target answers for ALICE.
        _rejectProof(BOB, bobId, address(target), 0);
        _rejectProof(BOB, bobId, address(target), 1);
    }

    function test_unknownEntry_reverts() public {
        _expectClaimRevert(ALICE, 0, address(target), 0, SeasonRoster.InvalidEntry.selector);
        _expectClaimRevert(ALICE, 3, address(target), 0, SeasonRoster.InvalidEntry.selector);
    }

    function test_pausedBlocksClaimNotUnclaim() public {
        _acceptProof(ALICE, id, address(target), 0);
        vm.prank(OWNER);
        roster.pause(1 days);
        _expectClaimRevert(ALICE, id, address(new MockControl(ALICE)), 0, SeasonRoster.Paused.selector);
        vm.prank(ALICE);
        roster.unclaim(id, address(target));
        _assertClaim(address(target), 0, 0, 0);
        vm.warp(block.timestamp + 1 days);
        _acceptProof(ALICE, id, address(target), 1);
    }

    function test_unclaim_notAdmin_reverts() public {
        _acceptProof(ALICE, id, address(target), 0);
        vm.prank(BOB);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.unclaim(id, address(target));
        vm.prank(CAROL);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.unclaim(id, address(target));
        vm.prank(ALICE);
        roster.proposeAdmin(id, CAROL);
        vm.prank(CAROL);
        vm.expectRevert(SeasonRoster.Unauthorized.selector);
        roster.unclaim(id, address(target));
        // BOB is admin of bobId, but the target is held by id.
        vm.prank(BOB);
        vm.expectRevert(SeasonRoster.NotClaimed.selector);
        roster.unclaim(bobId, address(target));
        _assertClaim(address(target), id, 0, block.number);
    }

    function test_unclaim_targetNotHeld_reverts() public {
        vm.prank(ALICE);
        vm.expectRevert(SeasonRoster.NotClaimed.selector);
        roster.unclaim(id, address(target));
        vm.prank(ALICE);
        vm.expectRevert(SeasonRoster.NotClaimed.selector);
        roster.unclaim(id, CAROL);
        _acceptProof(ALICE, id, address(target), 0);
        vm.prank(ALICE);
        roster.unclaim(id, address(target));
        vm.prank(ALICE);
        vm.expectRevert(SeasonRoster.NotClaimed.selector);
        roster.unclaim(id, address(target));
        vm.prank(ALICE);
        vm.expectRevert(SeasonRoster.InvalidEntry.selector);
        roster.unclaim(9, address(target));
    }
}

contract ClaimListTest is ProofBase {
    uint256 private id;
    uint256 private bobId;

    function setUp() public override {
        super.setUp();
        id = _register(ALICE);
        bobId = _register(BOB);
    }

    function _fill(address admin, uint256 entryId, uint256 count) private returns (address[] memory targets) {
        targets = new address[](count);
        for (uint256 i; i < count; ++i) {
            targets[i] = address(new MockControl(admin));
            vm.roll(block.number + 1);
            _acceptProof(admin, entryId, targets[i], uint8(i % 2));
        }
    }

    function test_twentyFirstTarget_refused() public {
        address[] memory targets = _fill(ALICE, id, 20);
        (address[] memory listed,,) = roster.contractsOf(id);
        assertEq(listed.length, 20);
        MockControl extra = new MockControl(ALICE);
        _expectClaimRevert(ALICE, id, address(extra), 0, SeasonRoster.TooManyTargets.selector);
        _assertClaim(address(extra), 0, 0, 0);
        // Refreshing a held target at the cap is still allowed.
        vm.roll(block.number + 5);
        _acceptProof(ALICE, id, targets[7], 1);
        // After a removal there is room again.
        vm.prank(ALICE);
        roster.unclaim(id, targets[0]);
        _acceptProof(ALICE, id, address(extra), 0);
        (listed,,) = roster.contractsOf(id);
        assertEq(listed.length, 20);
    }

    function test_takeoverIntoFullEntry_refused_oldClaimKept() public {
        _fill(BOB, bobId, 20);
        MockControl moving = new MockControl(ALICE);
        _acceptProof(ALICE, id, address(moving), 0);
        uint256 claimedAt = block.number;
        moving.setController(BOB);
        vm.roll(block.number + 1);
        _expectClaimRevert(BOB, bobId, address(moving), 0, SeasonRoster.TooManyTargets.selector);
        _assertClaim(address(moving), id, 0, claimedAt);
        _assertListed(id, address(moving), 0, claimedAt);
    }

    function test_sameTargetReclaimed_oneSlot_refreshesKindAndBlock() public {
        MockControl target = new MockControl(ALICE);
        _fill(ALICE, id, 3);
        vm.roll(100);
        _acceptProof(ALICE, id, address(target), 0);
        _assertListed(id, address(target), 0, 100);
        vm.roll(250);
        _acceptProof(ALICE, id, address(target), 1);
        _assertListed(id, address(target), 1, 250);
        vm.roll(251);
        _acceptProof(ALICE, id, address(target), 0);
        _assertListed(id, address(target), 0, 251);
        (address[] memory listed,,) = roster.contractsOf(id);
        assertEq(listed.length, 4);
    }

    function test_failedReproof_keepsOldProof() public {
        MockControl target = new MockControl(ALICE);
        vm.roll(10);
        _acceptProof(ALICE, id, address(target), 1);
        target.setController(BOB);
        vm.roll(11);
        _expectClaimRevert(ALICE, id, address(target), 0, SeasonRoster.InvalidProof.selector);
        // The stored proof is now stale but kept; the site labels it by rechecking live.
        _assertClaim(address(target), id, 1, 10);
    }

    function test_takeoverByAnotherEntry_movesTarget() public {
        MockControl target = new MockControl(ALICE);
        address[] memory aliceTargets = _fill(ALICE, id, 3);
        vm.roll(50);
        _acceptProof(ALICE, id, address(target), 0);
        target.setController(BOB);
        vm.roll(60);
        vm.recordLogs();
        _acceptProof(BOB, bobId, address(target), 1);
        Vm.Log[] memory logs = _rosterLogs();
        assertEq(logs.length, 2);
        assertEq(logs[0].topics[0], UNCLAIMED_SIG);
        assertEq(uint256(logs[0].topics[1]), id);
        assertEq(logs[1].topics[0], CLAIMED_SIG);
        assertEq(uint256(logs[1].topics[1]), bobId);
        (uint256 count,) = _countIn(id, address(target));
        assertEq(count, 0);
        _assertListed(bobId, address(target), 1, 60);
        for (uint256 i; i < aliceTargets.length; ++i) {
            (count,) = _countIn(id, aliceTargets[i]);
            assertEq(count, 1);
        }
    }

    function test_views_returnStoredKindAndBlock() public {
        MockControl a = new MockControl(ALICE);
        MockControl b = new MockControl(ALICE);
        vm.roll(1000);
        _acceptProof(ALICE, id, address(a), 1);
        vm.roll(2000);
        _acceptProof(ALICE, id, address(b), 0);
        (address[] memory targets, uint8[] memory kinds, uint256[] memory blocks) = roster.contractsOf(id);
        assertEq(targets.length, 2);
        assertEq(targets[0], address(a));
        assertEq(kinds[0], 1);
        assertEq(blocks[0], 1000);
        assertEq(targets[1], address(b));
        assertEq(kinds[1], 0);
        assertEq(blocks[1], 2000);
        _assertClaim(address(a), id, 1, 1000);
        _assertClaim(address(b), id, 0, 2000);
        _assertClaim(CAROL, 0, 0, 0);
        // Losing control later does not change the stored proof.
        a.setController(BOB);
        _assertClaim(address(a), id, 1, 1000);
    }

    function testFuzz_removalOrder(uint256 count, uint256 seed) public {
        count = bound(count, 1, 20);
        address[] memory targets = new address[](count);
        uint8[] memory kinds = new uint8[](count);
        uint256[] memory blocks = new uint256[](count);
        for (uint256 i; i < count; ++i) {
            targets[i] = address(new MockControl(ALICE));
            kinds[i] = uint8(uint256(keccak256(abi.encode(seed, "k", i))) % 2);
            vm.roll(block.number + 1 + (uint256(keccak256(abi.encode(seed, "b", i))) % 7));
            blocks[i] = block.number;
            _acceptProof(ALICE, id, targets[i], kinds[i]);
        }
        bool[] memory removed = new bool[](count);
        for (uint256 step; step < count; ++step) {
            // Pick the n-th remaining target.
            uint256 n = uint256(keccak256(abi.encode(seed, "o", step))) % (count - step);
            uint256 pick;
            for (uint256 j; j < count; ++j) {
                if (removed[j]) continue;
                if (n == 0) {
                    pick = j;
                    break;
                }
                --n;
            }
            vm.expectEmit(address(roster));
            emit SeasonRoster.Unclaimed(id, targets[pick]);
            vm.prank(ALICE);
            roster.unclaim(id, targets[pick]);
            removed[pick] = true;

            (address[] memory listed,,) = roster.contractsOf(id);
            assertEq(listed.length, count - step - 1);
            for (uint256 j; j < count; ++j) {
                if (removed[j]) {
                    _assertClaim(targets[j], 0, 0, 0);
                    (uint256 c,) = _countIn(id, targets[j]);
                    assertEq(c, 0);
                } else {
                    _assertClaim(targets[j], id, kinds[j], blocks[j]);
                    _assertListed(id, targets[j], kinds[j], blocks[j]);
                }
            }
        }
        // Slots are reusable after everything was removed.
        _fill(ALICE, id, 20);
    }
}

contract ClaimEventTest is ProofBase {
    uint256 private id;
    uint256 private bobId;

    function setUp() public override {
        super.setUp();
        id = _register(ALICE);
        bobId = _register(BOB);
    }

    function test_claim_emitsClaimedOnly() public {
        MockControl target = new MockControl(ALICE);
        vm.roll(77);
        vm.recordLogs();
        vm.expectEmit(true, true, true, true, address(roster));
        emit SeasonRoster.Claimed(id, address(target), 1, 77);
        _claim(ALICE, id, address(target), 1);
        Vm.Log[] memory logs = _rosterLogs();
        assertEq(logs.length, 1);
        assertEq(logs[0].topics[0], CLAIMED_SIG);
    }

    function test_reclaimSameEntry_emitsClaimedOnly() public {
        MockControl target = new MockControl(ALICE);
        _claim(ALICE, id, address(target), 1);
        vm.roll(block.number + 3);
        vm.recordLogs();
        vm.expectEmit(true, true, true, true, address(roster));
        emit SeasonRoster.Claimed(id, address(target), 0, block.number);
        _claim(ALICE, id, address(target), 0);
        Vm.Log[] memory logs = _rosterLogs();
        assertEq(logs.length, 1);
        assertEq(logs[0].topics[0], CLAIMED_SIG);
    }

    function test_takeover_emitsUnclaimedThenClaimed() public {
        MockControl target = new MockControl(ALICE);
        _claim(ALICE, id, address(target), 0);
        target.setController(BOB);
        vm.expectEmit(true, true, true, true, address(roster));
        emit SeasonRoster.Unclaimed(id, address(target));
        vm.expectEmit(true, true, true, true, address(roster));
        emit SeasonRoster.Claimed(bobId, address(target), 0, block.number);
        _claim(BOB, bobId, address(target), 0);
    }

    function test_unclaim_emitsUnclaimed() public {
        MockControl target = new MockControl(ALICE);
        _claim(ALICE, id, address(target), 0);
        vm.recordLogs();
        vm.expectEmit(true, true, true, true, address(roster));
        emit SeasonRoster.Unclaimed(id, address(target));
        vm.prank(ALICE);
        roster.unclaim(id, address(target));
        Vm.Log[] memory logs = _rosterLogs();
        assertEq(logs.length, 1);
        assertEq(logs[0].topics[0], UNCLAIMED_SIG);
    }

    function test_rejectedClaim_emitsNothing() public {
        MockReturn wrong = new MockReturn(_word(BOB), 32, false);
        vm.recordLogs();
        vm.prank(ALICE);
        try roster.claim(id, address(wrong), 0) {
            fail();
        } catch {}
        assertEq(_rosterLogs().length, 0);
    }
}
