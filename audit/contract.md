# SeasonRoster contract audit

Reviewed `src/SeasonRoster.sol` at baseline `649eebe` against the six Contract specification bullets in `README.md:5–12` and the noncustodial design in `README.md:3`. References to contract lines are to that baseline. Evidence comes from source review, the existing Foundry suite, and `test/audit/SeasonRosterAudit.t.sol`. The two planned launchable changes were assessed from their descriptions.

**Findings** — 0 critical, 0 high, 0 medium, 0 low, 4 notes.

## Findings

### A1. Deployment trusts the launch list for issuer provenance — note

**Location** `src/SeasonRoster.sol:90–114`, `script/Deploy.s.sol:10–15`, `README.md:7,31`.

**Sequence** Supply a sorted list of intended launch tokens to the deployment constructor. Compare the returned `stockTokens()` to the input and to the launch's independently verified Coinbase Base list.

**Expected and actual** The published roster should contain only the intended issuer addresses. The constructor checks structure and the returned decimals word. The deploy script reads the supplied JSON and gates on chain ID, and the roster freezes the supplied list. Neither implementation has an issuer attestation. This is the documented deployment trust boundary. A mistaken input can permanently affect stock display and eligibility.

**Mend** Verify the exact sorted list and its chain against the Coinbase source before signing. Compare the deployed `stockTokens()` against that verified input.

### A2. Claim records can outlive control or delegation — note

**Location** `src/SeasonRoster.sol:162–195,267–286`, `README.md:9,16`.

**Sequence** Alice registers an entry and claims a target while its `owner()` returns Alice. The target's own ownership process later transfers control to Bob. Read `entryOf(target)`, try a refresh as Alice, then compare the record with a current proof. The delegated self-ownership test also reads the record after clearing the account's delegation.

**Expected and actual** The stored result is historical and should persist until an authorized removal or a fresh successful proof. That is what happens. Alice's refresh fails, the old kind and block remain, and a valid proof by Bob as an entry admin can replace the record. Transferring entry admin also leaves the existing target list intact. The proof certifies only the interface response at the time of the call. A role interface may grant the zero role to multiple accounts. EIP-7702 delegation can change the code answering the same address.

**Mend** Recheck the stored proof kind against the current entry admin at the same safe block as the roster data. Label the proof stale when the call or code check fails or the answer differs. Keep the claim block visible in the UI.

### A3. Loss of control can strand management rights — note

**Location** `src/SeasonRoster.sol:90–91,117–129,132–169,249–261`, `README.md:8,11`.

**Sequence** An admin registers and nominates a new admin. The nominee never accepts, and the current admin loses access to its signing account. Read the entry and try to edit it through the roster owner.

**Expected and actual** A nomination alone leaves authority with the current admin. Owner edits fail, and the entry remains readable and endorsable. Without the current account or a usable pending nominee, entry management cannot be recovered. The same loss of both owner and nominee access strands owner operations. An existing pause still expires on schedule and ordinary activity resumes.

**Mend** Use recoverable owner and admin accounts where available, and confirm control before a transfer. Document that the roster has no privileged recovery path.

### A4. Unsolicited assets can remain at the roster address — note

**Location** `src/SeasonRoster.sol:90–115,132–261`, `README.md:3`.

**Sequence** A user transfers an ERC-20 directly to the roster address using the token's ordinary `transfer`, then looks for a roster withdrawal path.

**Expected and actual** The roster offers no custody or withdrawal workflow. A standard ERC-20 records the transfer in its own ledger and the roster cannot recover it. The EVM also permits forced ETH credits despite the roster's nonpayable ABI. The contract never consults its asset balances, so such credits do not affect roster operations. [EIP-6780](https://eips.ethereum.org/EIPS/eip-6780)

**Mend** Tell users to keep assets in their wallets and that direct transfers to the roster are unrecoverable. Describe the design as having no custody workflow.

## Specification and security review

### Deployment and data reads

- `src/SeasonRoster.sol:90–114` rejects a zero owner, count outside 1–500, zero stock, duplicate, and descending address. Unsigned address ordering enforces both order and uniqueness. The baseline decimals check requires a successful static call returning at least one full word equal to 8. Reverts, short results, and values other than 8 fail. Trailing data after the first word is ignored. Baseline tests at `test/SeasonRoster.t.sol:27–71` cover rejection and initial views.
- `src/SeasonRoster.sol:4–10,80–81,93–112` builds exactly `1 + 20 * count` runtime bytes. The leading zero is `STOP`. The 12-byte allocation margin accommodates the last full-word store before the length is trimmed. Each subsequent store overwrites the preceding word's trailing padding. Runtime starts at `STOP` on every call, so packed bytes are inert. The roster stores an immutable pointer and count and has no setter or upgrade path.
- `src/SeasonRoster.sol:321–340` copies the whole packed range starting at offset 1 for the array view, and 20 bytes from `1 + 20 * index` for an indexed read. The leftmost 20 bytes are recovered by shifting right 96 bits. The batch allocation also leaves room for the last full-word read. The two paths agree for 1, 2 and 500 stocks, and the child bytecode matches all expected bytes at lengths 21, 41 and 10,001. In each test, only the token at the index being checked has a positive balance, so the endorsement succeeds only if the indexed read selects it. `test/audit/SeasonRosterAudit.t.sol:46–56,172–204`.
- The existing deployment measurement reports 2,415,017 gas with one mock and 7,597,308 with 500 mocks, including transaction intrinsic gas (`test/SeasonRoster.t.sol:439–474`). These are local mock estimates. Live token implementations can cost more to query.

### Entries, proof calls and claim indexes

- `src/SeasonRoster.sol:127–169,343–356` starts IDs at 1, registers the sender as admin, gates updates on the entry admin, and applies the same byte-length bounds to both writes. Names accept 1–64 bytes and each URL accepts 1–200 bytes. Tracks accept 0–2 with their meaning defined by the README. URL syntax and eligibility are outside the contract checks. The admin nomination rejects zero. Acceptance checks the current nominee, clears it, and removes the former admin's authority. Renomination supersedes a pending address. An acceptance mined before a superseding nomination is valid under the old state. `test/SeasonRoster.t.sol:73–166`.
- `src/SeasonRoster.sol:171–178,378–387` requires code and permits exactly kinds 0 and 1. Kind 0 compares the entire returned word with the zero-extended caller address. Kind 1 passes role zero and the caller, accepting only canonical true. In both paths the call must succeed with at least 32 bytes. There is no CREATE proof path. The current `owner()` of the roster itself can prove that interface for its own entry under the same rules as other targets.
- At the `STATICCALL` site the requested gas is 30,000. If `g` remains after the call's upfront charges, EIP-150 limits forwarded gas to `min(30_000, g - floor(g / 64))`. The low-gas caller cannot increase the cap, and there is no value stipend. Underfunding can produce `InvalidProof` or leave the outer frame with too little gas to complete. Neither path commits state. The same gas-window target rejects a claim given 18,000 gas at the roster frame and accepts with 150,000 (`test/audit/SeasonRosterAudit.t.sol:17–22,58–76`). [EIP-150](https://eips.ethereum.org/EIPS/eip-150)
- `STATICCALL` writes into a fixed 32-byte scratch area. `RETURNDATASIZE` checks the actual length with no subsequent `RETURNDATACOPY`. Oversized return or revert data cannot make the roster allocate a buffer of that size. The callee pays its own memory expansion within the forwarded gas. A valid 80,000-byte response is accepted on its first word. Short, reverting, and noncanonical responses and an over-cap gas check are covered in `test/SeasonRoster.t.sol:240–255` using `test/mocks/RosterMocks.sol:46–79`.
- `target.code.length` also accepts an EIP-7702 delegation marker as code on supporting runtimes. The static proof runs delegated code in the account's context and must still satisfy the gas and return checks. Delegation resolution can incur an additional access charge. The local Prague test installed a marker on a fixture account, observed the delegated self-owner response, claimed, removed the marker, and observed refresh rejection with the historical record intact. This used an already-installed marker simulated with `vm.etch` and did not verify signed authorization processing. The requested Cancun run resolved that same simulated marker in this harness, so it did not provide a pre-Prague comparison. See A2 and `test/audit/SeasonRosterAudit.t.sol:24–28,78–105`. [EIP-7702](https://eips.ethereum.org/EIPS/eip-7702)
- `src/SeasonRoster.sol:62–67,180–196,359–370` maintains one reverse record per target. The `uint8` index is in [0,19]. Refresh within the same entry reuses the index and updates kind and block, including at the cap. A takeover checks destination capacity first, then swap-and-pops the old slot, repairs the moved target's index, appends to the destination and stores the new record. The destination length is unaffected by removing from a different entry. A failed proof or full destination leaves old state intact. The prior admin cannot remove the moved association. Existing tests cover controller changes, refresh, takeover from a non-tail slot, later removal of the displaced tail, and full destinations (`test/SeasonRoster.t.sol:201–238,257–280`).

### Endorsements and liveness

- `src/SeasonRoster.sol:198–232` validates the entry and index, blocks a second endorsement of the same entry across all token choices, and caps the wallet's list at three. A successful current `balanceOf` with a positive first word is required to add an endorsement. Reducing the balance leaves the endorsement in place. The reverse lookup uses the wallet's address, so only that wallet can remove it. Removal succeeds during pauses and has no token call.
- The append updates both lists and the one-based index. Removal updates the moved wallet's one-based position if a swap is needed, clears the removed wallet's position, and swap-and-pops the wallet's list. Both lists change atomically. The bounded fuzz model checked consistency and token indices after up to 24 writes over four wallets, four entries and two stock choices (`test/audit/SeasonRosterAudit.t.sol:129–170,206–237`). The existing suite also checks positive-balance eligibility, later zero balance, both caps and more than a page of endorsers (`test/SeasonRoster.t.sol:282–361`).
- The per-entry endorsers list can grow without bound in storage. Appends and reverse-index removals do constant work on it. `_endorsementIndex` has no explicit loop bound, but it scans a per-wallet list of at most three and its callers already located the corresponding entry-side record. An invariant violation would panic on the out-of-bounds array access. No reachable path creating a mismatch was identified. A full `endorsersOf` page performs at most 200 lookups of at most three records each. Smaller pages remain available independently of total list length. `contractsOf` is bounded by 20, `stockTokens` by 500, and `endorsementsOf` by three. Entries are fetched by ID and there is no on-chain traversal over all entries. No list-growth path was found that permanently blocks a write or a view. `src/SeasonRoster.sol:198–232,267–340,372–376`.
- A failing, expensive, or unavailable listed token can prevent new endorsements in that token. The balance call requests `gasleft()`, so a gas-heavy call can also leave too little gas for the rest of that transaction. The token is selected by the caller, and the roster never loops over token calls after deployment. Existing endorsements can be removed and other tokens, entry writes and views remain independent. A failing proof target similarly affects its own claim attempts. An unreachable admin can strand management of that entry as described in A3. A wallet that loses control of its address similarly cannot remove endorsements from that address. No third-party action was found that permanently locks a reachable wallet out of the roster's other entries or prevents the roster from reopening. `src/SeasonRoster.sol:117–129,171–232,378–387`.
- The contract records the token index and membership. There is no on-chain weight, NAV or cross-token total. The README assigns weighting to the site using current balances. The tests verify the contract inputs for that calculation, including persistence after a balance falls to zero (`test/SeasonRoster.t.sol:282–323`).

### Pause, owner powers, events and views

- `src/SeasonRoster.sol:122–125,132–136,171,198,234–247` allows only the owner to start a pause while open, with duration 1–604,800. Both operands in the budget addition are bounded by 604,800 before summing, so arithmetic cannot overflow. The deadline adds no more than one week to a production block timestamp. The open check uses a strict less-than, so the deadline itself is open. Manual unpause only works during a pause, clears the deadline, and preserves budget. Time expiry and transfers leave the charged sum untouched. Only register, claim (including refresh or takeover), and endorse use the operational pause gate. Tests spend the entire budget, unpause early, check exact expiry and confirm no replenishment across owner transfer (`test/SeasonRoster.t.sol:363–430`, `test/audit/SeasonRosterAudit.t.sol:107–127`).
- `src/SeasonRoster.sol:117–129,143–196,234–261` separates owner and admin checks. Owner nomination is nonzero and replaceable. Only the current nominee can accept, and acceptance clears the pending address. The owner has no renunciation, admin override, claim removal, entry deletion, wallet editing or unbounded pause power. The owner may exercise ordinary entry-admin rights if independently authorized for an entry. An active pause does not stop ownership or admin changes. Tests cover both transfers and replacement nominees, revocation of the previous role, and owner denial on unrelated entry writes (`test/SeasonRoster.t.sol:109–199,363–396`).
- Every successful roster write emits the corresponding event. Construction emits `OwnerTransferred` from zero. Registration and update include fields, proposals and transfers include their actors, claims include kind and block, and removal events identify the former association. Claim takeover emits `Unclaimed` before `Claimed`. Endorsement changes include the retained token index. Pause start emits the deadline and used budget, and manual unpause emits `PauseEnded`. Expiry is derived from the timestamp and writes no state. No missing or misordered write event was found. `src/SeasonRoster.sol:36–49,90–115,132–261,359–370`.
- `src/SeasonRoster.sol:74–81,263–345` exposes the documented views, including `pendingOwner` and the entry's `pendingAdmin`. Entry-scoped reads reject unknown IDs. An unclaimed address returns zero ID, kind and block. `endorsersOf` bounds the limit at 200, accepts zero, and computes available length only after comparing offset with length. Even the maximum integer offset returns empty without overflow. Claim and endorsement lists may reorder after removals, so pagination across updates can see changed positions. `test/SeasonRoster.t.sol:109–121,201–238,326–361`.
- External proof, decimals and balance reads use static execution. A callee can call views, with the roster still in pre-write state. Storage writes, log emission and value transfers are prohibited throughout a static call tree. The one constructor `CREATE` initializes the fixed `StockList` runtime and makes no callback. There are no other external calls in the write paths, and no payable entry point, asset movement or withdrawal. No write reentrancy or event corruption path was found. `src/SeasonRoster.sol:4–10,90–115,171–232,378–387`.

## Planned launchable changes

- **Recheck decimals on endorsement** (`src/SeasonRoster.sol:198–211`). Requiring 8 immediately before checking the live balance prevents new endorsements in stock contracts whose current precision is incompatible with the intended UI units. It adds a static dependency to that write, and a reverting, short or changed decimals response makes the token unavailable for new endorsements. Existing endorsements and cleanup remain independent if the check is confined to `endorse`. The site still needs current metadata when evaluating historical endorsements. There is no point-in-time guarantee over later token upgrades.
- **Permit a code-free stock at construction** (`src/SeasonRoster.sol:90–112`). This deliberately changes the baseline rule in `README.md:7`. With the described endorsement recheck, an address without a functioning eight-decimal token cannot qualify until it has the required interface and a positive balance. The frozen address can remain unusable or acquire code later, so provenance and deployment timing matter more. Preserve zero, count and order checks, and check decimals for targets with code. `test/SeasonRoster.t.sol:65–70` currently asserts that an address with no code fails construction at line 68. That pre-existing assertion will conflict with the planned change if it lands unchanged. The new audit tests do not exercise either deliberate behavior change.

## Static analysis and verification limits

Slither was unavailable. No Slither reports were produced. Forge build and test suites succeeded, and Forge formatting passed. Forge lint emitted 13 warnings in `src/SeasonRoster.sol`.

| Forge lint | Lines | Assessment |
| --- | --- | --- |
| Missing access-control events | 149, 158 | False positives. Update emits `EntryUpdated` at 153 and nomination emits `AdminProposed` at 159. |
| Event reentrancy | 114, 190, 211, 369 | False positives. Read calls are static. The constructor's child creation runs fixed code without a callback. Takeover emits removal before the new claim. |
| Revert in loop | 99, 100, 102 | Real control flow, intentional validation. The loop is bounded at 500 and invalid input should abort the entire constructor. |
| Block timestamp | 123, 244 | Real timestamp dependency, required for expiry. Control of block timestamps within protocol rules can affect observed expiry timing, without giving a caller an authority or budget bypass. |
| Narrow casts | 186, 365 | False positives for truncation. Reachable indexes are 0–19. The cast at 365 repairs an index that was valid before removal. |

Local suites used no fork, RPC, FFI, environment reads or test-time file reads in the added tests. This review did not verify the launch token list, site, deployed bytecode, live calls on Base mainnet, or builder adoption. The audit verdict applies to the contract baseline and its documented trust boundaries.

verdict: ready
