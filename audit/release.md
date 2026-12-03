# SeasonRoster release review

Reviewed revision `42b0af27af8adc1c34a520f37f08c79dd2fa210f`. The batch board showed both dependencies landed, with contract at the reviewed revision and site runner at `48b060d8bf4d2a8bf7a4c6fc3ed7730256a1d105`. This review adds three independent catalog regressions. Production code, configuration and vendored dependencies are identified by the reviewed revision.

## Findings by severity

1. **High release blocker | Browser entry point absent.** At the reviewed revision, `git ls-files site` lists four helpers and two test files, and `git ls-files '*.html'` is empty. The proof, weights and log helpers take data or functions supplied by callers. There is no browser entry point wiring safe-block RPC, wallet writes, contract balances, log requests or the required disclosures to a roster address. `node --test site/test/` exercises helpers. Browser integration, including use of one safe block for the full read, could not be exercised.
2. **Launch gate | Platform support unverified.** `forge inspect --offline SeasonRoster abi --json` exposes one nonpayable constructor with inputs `address initialOwner` and `address[] stocks`. `script/Deploy.s.sol:11–17` gates on 8453 and passes both arguments directly. The reviewed materials provide no platform launch dry run or accepted payload demonstrating that the launcher can pass the actual IMD owner plus this dynamic array. A launcher limited to zero arguments or an owner alone is incompatible with the required ABI. EVM simulation and byte-size headroom establish feasibility at the tested block. The specification still requires the dynamic constructor.
3. **Medium scanner result | Intentional storage-word rounding.** Slither `divide-before-multiply` flags `src/SeasonRoster.sol:316–333`, specifically lines 319–320. Let `B = 20 * count` and `W = floor((B + 31) / 32)`. `32 * W >= B`, so the last 32-byte load at offset `B - 20` ends at exclusive offset `B + 12`, within the allocated `32 * W + 12` bytes. Each copied word likewise fits. The matching constructor writes at most `B + 12` bytes, and `20 * 500` takes 313 storage words. Reproduce with the unfiltered Slither command below and `forge test --offline --match-contract ReleaseCatalogTest`. Full-array equality and indexed reads pass at each tested size. Disposition is false positive.
4. **Informational | Issuer and historical proof trust boundaries.** The constructor validates supplied contracts and their first decimals word (`src/SeasonRoster.sol:82–108,408–423`). Snapshot provenance comes from launch input. At a fixed block the constructor accepts a coded token whose `decimals()` returns 8, including the independent local mocks. Likewise, after a target changes controller, `entryOf` retains the historical proof until valid replacement or admin removal (`src/SeasonRoster.sol:175–190,278–281`). The existing takeover and failed-reproof tests reproduce that retention. The site helper can label stale or unknown proof responses when supplied a current safe-block result.

## Contract conformance

- **Construction and storage.** The ABI requires both constructor inputs. Zero owner, zero stocks, count outside 1–500, duplicates, codeless stocks, and failed, short or incorrect decimals responses revert. The bottom-up merge sort validates uniqueness on a memory copy, preserving input order (`src/SeasonRoster.sol:344–370`). `_packedStocks` is written only in the constructor, count is immutable, and there is no setter, upgrade path or child creation. `ReleaseCatalog.t.sol` covers a singleton, a permuted 445-address snapshot and 500 deterministic full-width addresses. Each case checks every `stockTokens()` element and every endorsement index with all balances zero before funding only its expected stock, plus both one-past-end and maximum integer rejection. The array and roster creation nonce are rechecked after ownership transfer, pause and writes.
- **Entries, authority and proofs.** `src/SeasonRoster.sol:127–191,373–400` enforces identical register/update byte bounds and tracks, sender administration and nominee-only acceptance. Claim kinds 0 and 1 require code and the caller's owner word or canonical true for default admin. The proof `STATICCALL` requests 30,000 gas and copies at most 32 bytes, requiring at least a word returned. The moved target's index and any swap-and-pop index are updated, with the destination cap of 20 checked before removing the old association. Existing proof suites exercise gas, return data, event order and malformed replies. Takeover suites cover transfers, cap, pause and preservation on failure.
- **Endorsement and weighting.** `src/SeasonRoster.sol:193–227,283–313` checks current positive balance and valid stock index, caps each wallet at three entries and permits one endorsement per wallet per entry. Removal has no token dependency. The two list directions and pagination cap of 200 are covered by the endorsement suites and invariant. Site tests cover zero balance, per-wallet/per-token division with integer floor at base-unit precision, and separate totals by token. The weight helper has no NAV input or cross-token total.
- **Pause and owner.** `src/SeasonRoster.sol:112–125,229–256` limits pause duration and total lifetime usage to 604,800 seconds, without replenishment through expiry, manual unpause or owner transfer. Operational gates cover register, claim and endorse. Owner transfer requires a nonzero nominee and acceptance. Owner entry edits require entry admin authority. Existing pause and takeover suites exercise expiry, transfer, authorized writes and event behavior. Views and write events are present. The ABI is nonpayable and the roster has no asset movement or withdrawal code.

## Catalog, byte size and gas

The snapshot contains exactly 445 distinct nonzero lowercase Base addresses, in increasing order. Independently hashing `addresses.join("\n")` with SHA-256, with no trailing newline, gives `2b916cf8fe9c882b772be3ce17f2afa9bcadbdf848c95cc34787dfa153fab009`, matching the required and embedded digest. Running `node test/scratch/regen/tools/gen-stocks.mjs` on a scratch copy of the generator and JSON regenerated `Stocks8453.sol` byte for byte. The launch script reads the JSON array directly. This checks the pinned snapshot, without a fresh Coinbase catalog comparison.

`forge test --offline --match-test testDeploymentGas -vv` exited 0 with 3 passed, 0 failed and 0 skipped. The logged sizes and gas from `test/SeasonRoster.t.sol:458–512` were:

| Stocks | ABI args bytes | Total initcode bytes | Runtime bytes | Mock deployment gas estimate |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 128 | 11,881 | 9,703 | 2,478,829 |
| 445 | 14,336 | 26,089 | 9,703 | 13,904,116 |
| 500 | 16,096 | 27,849 | 9,703 | 15,324,353 |

The creation object is 11,753 bytes. Canonical encoding adds 96 bytes for the owner word, array offset and array length, plus 32 bytes per stock. The maximum measured initcode is 21,303 bytes below the 49,152-byte EIP-3860 ceiling. Runtime is 14,873 bytes below the 24,576-byte EIP-170 ceiling.

The gas test samples `gasleft()` around an internal `CREATE` with cold mock addresses and cold decimals slots. It uses bit-reversed address ranks to interleave sorted runs and dense address bytes to exercise calldata cost. The delta includes the creation charge, initcode metering and code deposit. It adds 21,000 plus 4/16 gas for each zero/nonzero byte as a transaction intrinsic approximation, retaining the internal CREATE charge and measurement overhead. These are estimates from specific fixtures. The 500 case is 675,647 gas below the test's 16,000,000 ceiling and 1,452,863 below the 16,777,216 rehearsal comparison cap. Neither figure bounds the cost of arbitrary real token decimals calls. A supplemental Anvil receipt attempt was blocked by the local RPC restriction, so the numbers above come from Forge and the Base numbers below come from public RPC.

### Base 8453 read-only creation rehearsal

Using `https://mainnet.base.org`, `eth_chainId` returned `0x2105`. The resolved safe block was 65,506,378, hash `0x34a920a3dab546fa8b613ee337067c388a5182946258a412fbd7268039dcd436`, with a 40,000,000 block gas limit. Both requests used that explicit block number and the hash was rechecked after both calls. To reproduce, append `cast abi-encode 'constructor(address,address[])' <owner> <catalog-array>` without its `0x` prefix to `forge inspect --offline SeasonRoster bytecode`. For this read-only simulation the first catalog address served solely as the nonzero constructor operand. The actual launch owner must come from IMD. Pass the concatenated data with `gas: 0x1000000` and omit `to` and `from` in the RPC transaction object. Complete initcode was 26,089 bytes, SHA-256 `36ca2555830f89d4989a564e46bc0384b0455a80a27f5351f9971334b1c615cc`.

- `eth_call` returned 9,703 runtime bytes, SHA-256 `c43dc2f14f517797ffa380138376a5dc5e0953263d256c2e9fa9c1febe1fa87c`. This exercised the reviewed constructor against the actual 445 stock addresses at that block.
- `eth_estimateGas` returned 13,300,707 gas, 3,476,509 below the supplied gas cap. This is block-specific execution gas, without a signed platform payload, fee quote or transaction receipt.

## Static analysis

Slither 0.11.6 was run for each production source using `slither src/<file>.sol --solc <solc-0.8.26> --solc-args '--optimize --optimize-runs 200 --evm-version cancun --metadata-hash none' --json <report>`. Crytic Compile selected Foundry, which compiled with the checked-in Solidity 0.8.26, optimizer runs 200, Cancun and metadata hash settings. A second pair of runs added `--compile-force-framework solc` and reproduced the detector counts. Both pairs returned successful analysis in JSON and CLI exit 255 with findings. No detector or severity filters were applied.

| File | Contracts | Detectors | High | Medium | Low | Informational |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `src/SeasonRoster.sol` | 1 | 102 | 0 | 1 | 1 | 3 |
| `src/Stocks8453.sol` | 1 | 102 | 0 | 0 | 0 | 2 |

The sole Medium result is triaged above. The Slither Low timestamp result flags the pause expiry check at line 239. Informational items flag assembly in packing, unpacking and the static call helper, and assembly plus the packed literal in `Stocks8453.sol`. Manual review checked the storage byte windows and the fixed static-call buffer because detector coverage of assembly is limited.

## Reviewed file SHA-256

```text
1fd528486fafcb7e4818a4c47b322779a181e940b7c470703db8d7aaab7f0378  data/stocks.json
9c67be80bf25dae1891b3ca2562932d19e73ec88398dc5658805340389ebfeea  foundry.toml
7f95b52f5262871ee263be073b5b2fdbbd8de9c4708c177923b901017e6adb69  package.json
ea084d6e5d1943cf7da06c5e6bcc80538762f5b35d368d942306c3a338222c6c  remappings.txt
1c4ed0e98d58cb10d10e372bc5be291ce51ba701982801a54c184847ae4212ac  script/Deploy.s.sol
0badbfa328d1e205b151e01be4872f8f7be560b3e8ee6cd042b41defb6930040  site/lib/format.js
4577b6db5bd8a4ca7af63be9b963e7c71f219c3405107d40b3564ea8c6254cc6  site/lib/logs.js
df0852f35328ac45b80ad6c9d1d2496dd02d9eb6ac15c7af09899077d8077ecd  site/lib/proof.js
4c7f0f73e65f09044bd4607c7d18eaf58289842628843d60c10a25ca7b8b5310  site/lib/weights.js
4f2010a2560df4bf57d56f82b76a9955f68d8529fd6a009a5ba7b4586a12b612  site/test/index.js
03a52afdf3f5d4bd3318b018ff98507e63f880d3e7ce81c63e379f80e925019d  site/test/site.test.js
ceb6395516601b42fbb01735fd54ab9f58ba35782596e2058114f46f435fd84b  src/SeasonRoster.sol
45b3904dc6813350790ef21d8119537dddd82768700418c3df3a2ece92f23452  src/Stocks8453.sol
4d9a7d1c8bf662c3f7597dbb459388374fd80e9dd65631b6a06919f14a4f7307  test/SeasonRoster.t.sol
7ba5cd9843bb97a3d7db342afa58fd2b2164c39ed5dbb88db606b148afc7fe18  test/audit/SeasonRosterAudit.t.sol
3f5ffd90152a2414f4f04500481332dde05479000dc69730e9edd7a2454fd76e  test/endorse/Endorse.t.sol
8c9beaefc2d80a4ca7b6a2d569382c755a318faa9e4c909172129951a1614a2f  test/endorse/EndorseFixture.sol
a84cf8d93b38fd9646ea43ce967e7a1dcbfa50916932abe155aa8bcde33001f9  test/endorse/EndorseGas.t.sol
1e9d899941f64877c6346760032e7f9897fcefddf5d22509049a810dbf25f028  test/endorse/EndorseInvariant.t.sol
31a367209b80ecf845764ec2490ebb720dd524464b2f10dbde8a15a010c559fe  test/launch/SeasonRosterLaunch.t.sol
49197d0ae78f02bc30da031cef923665877665e96987f3ce1f0f398b3c42d53c  test/mocks/RosterMocks.sol
cf7214c262edf7cc860d4f9b28f5ea977f10febd9178c429b03b1c07acef6201  test/pause/SeasonRosterPause.t.sol
fae623d7219856f2c06dc78ea56391ac30bc1675a10274c34bd7914178ed6455  test/pause/SeasonRosterPauseInvariant.t.sol
874ec813ab703da1df5ea5c0bef0a640f2e84995cb3076f3bfe07407bdad5eb5  test/proofs/ClaimInvariant.t.sol
a1fd57e0bb20f4d72e39fba3d3268945d2a5a063b1009aa6cfc5077189987f5d  test/proofs/ClaimProofs.t.sol
4d6436ae4cdbf13437dbc564d078e83f66f73eeee0616a51ed89d8a3b71dcf42  test/proofs/ProofMocks.sol
d2c1ed6145815b702c01298d393855945d29aa636084207d1e490e60811aab8c  test/takeover/Takeover.t.sol
a86b1866a66495f93f4efe2bad621b0893ba7df5961dfa28c7b6233f1462c023  tools/fetch-stocks.mjs
ffe2afe730e94a8fd28019ff306416312c1ed3cafddd2891cf47c281ff774772  tools/gen-stocks.mjs
c68be56720eb1c3b4f4926ab4b00009d52b54e0ce4efd13b98716bfa35e945cb  test/release-audit/ReleaseCatalog.t.sol
```

## Local check results

Foundry 1.9.0, Solidity 0.8.26 and Node.js 24.21.0.

- `forge build --offline` exited 0 after compiling 39 files. Lints include access-control events at `src/SeasonRoster.sol:144,153`, event ordering after external reads at `:109,185,206,399`, fail-fast constructor validation at `:93,369,409,411`, timestamps at `:118,239`, rounding at `:320`, narrowing casts at `:181,341,395`, and the default-zero loop local at `:353`. Existing proof tests also emit block-number mutation lints at `test/proofs/ClaimProofs.t.sol:58,354,479,596,597,662`. Source review confirmed that claim indexes are bounded, the address cast extracts 160 bits, external reads use static execution, and update and nomination emit their respective write events.
- The exact gate `forge test --offline && node --test site/test/ && forge fmt --check` exited 0. Foundry reported 126 passed across 18 suites, 0 failed and 0 skipped. The endorsement invariant exercised 128,000 calls with zero reverts. The directory Node runner reported 40 passed, 0 failed and 0 skipped. Format checking produced no output.
- `npm run test:site` exited 0 with 40 passed, 0 failed and 0 skipped. Node reported `MODULE_TYPELESS_PACKAGE_JSON` at `site/test/index.js` and loaded the runner as an ES module.
- `forge fmt --check` exited 0 with no formatting output.

## Release conclusions

- **Contract conformance.** Reviewed source, ABI, catalog and boundary checks support the specified contract behavior. The full product still requires a browser site.
- **Tests.** Local coverage includes the repaired constructor, packed indexing, contract behavior and site helpers. Local tests establish no live deployment, live site, source verification or adoption. The number of independent self-funded builder claims verified in this review is zero. Live post-deployment checks were outside this review.
- **Static analysis.** Completed on both production Solidity files. Zero High results and one Medium result, resolved as intentional rounding with bounded storage and memory access.
- **Platform launchability.** The current initcode passed read-only Base simulation within the supplied gas cap. Platform acceptance of the dynamic constructor and launch-supplied owner remains unverified. No live roster address, site URL or source verification was established.

verdict: not ready
