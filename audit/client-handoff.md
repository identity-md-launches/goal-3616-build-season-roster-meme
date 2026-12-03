# Season Roster client handoff review

Reviewed trunk revision `0651a64b50336656ea87e640939648d12e417b9d`. The
roster-client-repairs board showed `wallet-canonicality` landed at
`7b9047418ffa69c6388801c14e9489a1e4eff011`, `history-coverage` at
`3218b50c3822ec31b6002ab465fc1428dd9ddae5` and `browser-layout` at
`0651a64b50336656ea87e640939648d12e417b9d`, all three checked. This review
changed only this file. No release, deployment, signature or real
transaction was part of it. All wallet and RPC traffic came from local
fixtures.

**Re-review at trunk `cc96d832661d643738da2d707cc5ac8903ef2db3`.** That
commit adds only this file on top of `0651a64`. `git diff 0651a64 cc96d83`
touches nothing else, so every source finding below applies unchanged. All
checks were run again at `cc96d83` (see
[Re-run at cc96d83](#re-run-at-cc96d83)), and they reproduced every count
and measurement in this document. The earlier rerun of this target exited
127 because `forge` was missing on that holder's machine (`forge: command
not found`). That was a toolchain gap, not a defect in this repository: its
Node part passed 49/49 there. Any machine that runs the target check needs
Foundry installed.

## Verdict

**Client source: ready for handoff as a release candidate, with two open
usability defects to fix or accept before publication. Production release:
still held** on IMD launch admission, deployment, explorer verification and
publication, none of which this review performed.

Reasons:

- All four findings in [audit/site.md](site.md) are resolved or reduced.
  The High receipt finding and the Medium review-invalidation finding are
  fixed in source. Each is covered by Node tests on the exported entry and
  by real Chromium cases. Both passed here.
- Layout overflow was not observed at 320, 390 or 1440 CSS px in a strict
  Chromium run of this revision (15 passed, 0 failed, 0 skipped).
- History requests for the full 445-stock catalog dropped from 89,000 to
  1,800 `eth_getLogs` calls per target on the offline success path. Live
  provider limits and latency are still unmeasured.
- The complete offline Node suite (204/204), Forge suite (126/126) and
  `forge fmt --check` pass. The Solidity source digest matches the release
  audit.
- Two reproducible defects remain (R1, R2 below). Neither can send an
  unreviewed transaction or report a false confirmation. Both affect
  usability after a send.

## Solidity source digest

`sha256sum src/SeasonRoster.sol` gives
`ceb6395516601b42fbb01735fd54ab9f58ba35782596e2058114f46f435fd84b`. This
matches the "Reviewed file SHA-256" table in [audit/release.md](release.md)
and the digest quoted in [audit/site.md](site.md).

Rechecking every digest in that table against this revision:

- `src/Stocks8453.sol`, `data/stocks.json`, `foundry.toml`,
  `remappings.txt`, `script/Deploy.s.sol`, all Forge test sources and
  `site/test/*` match.
- Only `site/lib/logs.js` differs. That change is expected: the landed
  `history-coverage` target added `partitionGroups`.
- `site/acceptance/export.test.mjs:18` asserts the same contract digest
  byte for byte, and it passed.

The contract is therefore unchanged since the release review. Its
findings, gas and size figures and Base rehearsal still apply as written
there.

## Dispositions of the four audit/site.md findings

| # | Original finding | Disposition | Evidence at this revision |
| --- | --- | --- | --- |
| 1 | High: success reported from a cached receipt without canonical inclusion (`site/wallet/session.js`) | **Resolved.** One residual (R1, below). | See [Finding 1](#finding-1-transaction-confirmation) |
| 2 | Medium: no snapshot recheck immediately before the wallet send | **Resolved.** One inherent residual: the wallet prompt window. | See [Finding 2](#finding-2-review-invalidation) |
| 3 | Medium: long safe hash overflows narrow layouts | **Resolved on tested Chromium 158.** One unobserved source-level risk (`p.error` text). | See [Finding 3](#finding-3-width) |
| 4 | Medium operational: 89,000 directed filters and at least 356,000 requests per full-catalog scan | **Reduced, still open as an operational risk.** The success path is now 1,800 filters and 7,204 requests per target. Live provider behaviour is unmeasured. | See [Finding 4](#finding-4-full-catalog-log-coverage-and-request-counts) |

### Finding 1: transaction confirmation

`checkReceipt` is at `site/wallet/session.js:159–210`. It finalizes only
after these steps:

1. It fetches the receipt and validates its shape. The status must be
   `0x0` or `0x1` (lines 165–179).
2. It refreshes the safe view (line 182) and requires a new snapshot at or
   above the receipt block (line 186).
3. It fetches the receipt again and requires the same block number, block
   hash and status (lines 189–192).
4. It reads the canonical block at the receipt height, pinned in that new
   safe view, via `binding.canonicalBlock` (line 194).
5. It requires that block's hash to equal the receipt's block hash, with
   the snapshot and destination unchanged (line 196).

How other cases are handled:

- A missing, moved or non-canonical receipt throws and stays `pending`
  (line 204).
- A reverted receipt becomes `failed` only after the same checks
  (line 201).
- `confirmed` is set only at line 202.
- The orphan scenario from `audit/site.md` now stays pending.

Tests that passed here:

- Node, exported entry:
  - `site/acceptance/entry.test.mjs` "exported wallet keeps an orphaned
    receipt pending": two receipt lookups, and the snapshot remains the
    original hash.
  - "exported wallet waits for safe inclusion and refreshes the roster":
    three lookups, confirmed at the receipt block.
- Strict Chromium: "receipt waits for safe inclusion and then refreshes"
  and "orphaned receipt stays pending".

Residual wording issue (Low): line 181 shows "Receipt confirmed. Waiting
for a new safe read" while the phase is still `refreshing`, before the
canonical checks. The text overstates the state, although no `confirmed`
phase is reported.

### Finding 2: review invalidation

`send()` is at `site/wallet/session.js:262–310`. It checks in this order:

1. The snapshot and destination before any await (line 267).
2. After `eth_chainId` and `eth_accounts`, the chain, wallet identity,
   provider, connecting state, account and snapshot (lines 279–284).
3. `await binding.assertCanonical(snap)` (line 286). This re-reads the
   block at the reviewed height and discards the snapshot if its hash,
   number or timestamp changed (`site/binding/index.js:237–243`).
4. One synchronous guard over the review, snapshot, destination, wallet
   revision, provider, connecting flag, account and chain (lines 288–289).
5. Only then does it clear the review and call `eth_sendTransaction`, with
   `from`, `to`, `value: 0x0` and `chainId: 0x2105` pinned
   (lines 292–296).

Any mismatch throws. The catch at lines 305–309 drops the review and asks
the user to review again. Wallet account, chain or disconnect events and
safe-view changes also cancel a staged review.

Tests that passed here:

- `site/acceptance/entry.test.mjs` "wallet rejects a reviewed action after
  its safe block changes": zero sends, and public RPC traffic occurred
  after the click.
- Strict Chromium "changed reviewed safe block prevents wallet submission".

Inherent residual: no client check can run while the wallet's own
confirmation prompt is open. A reorg or refresh during that prompt still
sends the reviewed calldata. The contract enforces permissions and pause at
execution.

### Finding 3: width

What changed in source:

- The status facts grid uses `minmax(0,1fr)` tracks, and its `dd` cells
  wrap anywhere (`site/app/style.css:22–25`). The safe hash and release
  commit sit in those cells (`site/app/app.js:206,213`).
- The wallet panel and history gap lists wrap anywhere (`style.css:37`).
- Wide tables scroll inside focusable regions.

My strict run reproduced the `audit/browser-layout.md` measurements
exactly. Values are viewport/document/body scroll width in CSS px:

| View | 320 px | 390 px | 1440 px |
| --- | --- | --- | --- |
| Clean, awaiting deployment | 320/320/320 | 390/390/390 | 1440/1440/1120 |
| Fixture, entries and safe hash | 320/320/320 | 390/390/390 | 1440/1440/1120 |
| Fixture, expanded balances and weights | 320/320/320 | 390/390/390 | 1440/1440/1120 |
| Fixture, expanded Transfer history | 320/320/320 | 390/390/390 | 1440/1440/1120 |

The clean view at 320 px after wallet connection also measured
320/320/320. Body client width equalled body scroll width in every case.

Unobserved source-level risk (Low): `.error` paragraphs (`app.js:195,299,444`)
have no wrap rule. `describe()` caps messages at 300 characters, but an
unbroken provider error string, such as long hex data, could overflow at
320 px. No fixture produces one, so this was not observed.

### Finding 4: full-catalog log coverage and request counts

How the scan works now:

- The history scan splits the stocks into balanced, contiguous address
  groups. The default limit is 50 (`site/history/index.js:12`), split by
  `partitionGroups` in `site/lib/logs.js:17–24`. The binding accepts 1–100
  unique addresses per filter.
- It runs one outgoing and one incoming filter per group, for each of 100
  1,000-block ranges.
- A failed group is halved by address over the same range. A failing
  single stock then halves its block range down to one block, and a failed
  single block becomes a reported gap.
- Each attempt is four sequential requests (`site/binding/index.js:153–170`):
  `eth_chainId`, the pinned block, `eth_getLogs`, then the pinned block
  again.

Request counts, measured offline by `site/history/catalog.test.mjs` with 445
stocks and 100,000 blocks (it passed here):

| Path | `eth_getLogs` | RPC requests |
| --- | ---: | ---: |
| Singleton baseline (`groupSize: 1`, old behaviour) | 89,000 | 356,004 |
| Grouped default: 9 groups (8 × 50 + 45) × 2 directions × 100 ranges | 1,800 | 7,204 |
| Provider that rejects every multi-address filter | 89,012 | not reported |

The grouped scan returned history identical to the singleton baseline, with
complete coverage. Gap reporting by stock, direction and range was covered
by the same file.

The exported three-stock fixture made 274 `eth_getLogs` requests including
retries, in both the Node entry test and each Chromium history case. It
reported 599,998 of 600,000 block × stock × direction units scanned, with two
single-block gaps, and one self-transfer of 2.5 raw units. This matches the
browser-layout audit. It is down from 662 requests in `audit/site.md`.

Still open: a provider that refuses address arrays falls back to roughly
the old cost. Latency, rate limits and response-size limits of the real
Base endpoints were not measured. The UI shows progress, partial coverage
and cancellation.

## Clean export and awaiting-deployment write gate

### Clean export

`site/app/export.mjs` builds the clean export from:

- `index.html` and `app/style.css`;
- every module reachable from `app/main.js` by static or dynamic relative
  import;
- vendor license and notice files.

Tests that passed here:

- `site/acceptance/export.test.mjs:24`. Its assertions:
  - `release` is null;
  - no exported path matches fixture, acceptance, handoff, test or server
    names;
  - no file contains fixture markers.
- `site/app/browser.test.mjs:360–401`. Its assertions:
  - the inventory matches the files on disk;
  - test, fixture, `package.json` and `imd-deployment.json` files are
    absent;
  - the page reports "Awaiting deployment".

No runtime module imports a fixture.

Note for publication: `exportSite` copies `site/imd-deployment.json`
automatically when it exists, even without `--handoff`
(`export.mjs:64–65`). That is the intended release path. It also means a
stray handoff left in `site/` would ship, so publish from a clean checkout.

### Write gate

With a 404 handoff, the binding enters `awaiting-deployment`. With an
invalid handoff, it enters `error`. In both cases it exposes no snapshot or
address. Writes are blocked at every layer:

- The session's `destination()` is null without a matching snapshot.
- Every fieldset is disabled without a destination
  (`site/wallet/index.js:148–149`).
- The submit handler returns early for a disabled fieldset (line 91), so
  pressing Enter cannot submit.
- A programmatic `prepare()` fails on the missing destination
  (`session.js:225–226`).
- `send()` requires a review that only `prepare()` creates.

Tests that passed here:

- Node: "the clean export stays empty and disables all twelve forms after
  wallet connection". It showed 12 of 12 fieldsets disabled, zero public
  RPC requests and zero sends.
- Strict Chromium: the 320 px clean case after connection.

No write path was found without a deployment.

## Remaining reproducible defects

Both were reproduced on the exported production entry with the repository's
fixture chain and an injected wallet. The test was a scratch copy of the
`entry.test.mjs` harness, which is not committed. Each passed as a
reproduction.

### R1 (Medium, usability; not a safety issue): a dropped or replaced transaction locks every write form until reload

Cause:

- `busy` is cleared only on `confirmed` or `failed`
  (`site/wallet/session.js:199–202`).
- A null receipt returns `pending` and polls forever, with no timeout or
  dismiss action.
- `publicReceipt` returns null as soon as the first Base URL reports none,
  without asking the second (line 30).
- The non-terminal error "Roster destination changed after submission"
  (line 187) has the same effect.

Reproduction: send `register`. Keep the receipt null through five checks.
Then switch the account away and back.

Observed: phase `pending` and `busy: true` throughout, with all 12
fieldsets disabled.

When it occurs: wallet speed-up or cancel, which replaces the hash, or a
dropped transaction. Reloading recovers. Fix: offer a "stop tracking"
action, or a bounded wait that releases the forms while keeping the hash
visible.

### R2 (Low): receipt polls below safe height reload the page and discard loaded history

Cause: each check that finds a receipt calls `refreshSafe`. That runs
`load()`, which calls `cancelHistories()` and re-renders the detail
(`site/app/app.js:76,80–97`). The check repeats every 4 s until the safe
head reaches the receipt.

Reproduction: send. Set a receipt two blocks above safe. Open #1 and load
Transfer history (274 `eth_getLogs`). Press "Check transaction".

Observed: the safe block is unchanged at 200000 (two safe reads). The
history panel is back to "Not loaded automatically".

With a live 7,204-request scan, any scan the user starts while a receipt
waits for safe inclusion would be cancelled or discarded every poll. Fix:
skip the reload when the safe hash is unchanged, or keep history results
pinned to an unchanged snapshot.

## Checks run

The environment was Node v24.21.0 and Forge 1.9.0. `TMPDIR` pointed into
`test/scratch/` because the default temporary path is not writable here.
Log files are in scratch and are not committed.

| Command | Result |
| --- | --- |
| `test -s audit/client-handoff.md && node --test site/acceptance/entry.test.mjs site/acceptance/export.test.mjs site/test/ && forge fmt --check` | Before this file existed: exit 1, from `test -s` only. After: exit 0, 49 tests passed, 0 failed, 0 skipped. |
| `node --test site/acceptance/entry.test.mjs site/acceptance/export.test.mjs site/test/ site/app/browser.test.mjs site/binding/*.test.mjs site/entries/*.test.mjs site/history/*.test.mjs site/wallet/*.test.mjs` | Exit 0: 204 tests, 204 passed, 0 failed, 0 skipped, 0 cancelled. |
| `node --test site/acceptance/browser.test.mjs` (no tools provisioned, non-strict) | Exit 0: 15 skipped for missing Playwright and Chromium (ENOENT). This is not evidence. |
| `ROSTER_BROWSER_STRICT=1 ROSTER_PLAYWRIGHT_MODULE=… ROSTER_CHROMIUM_EXECUTABLE=… node --test site/acceptance/browser.test.mjs` | Exit 0: 15 passed, 0 failed, 0 skipped, 34.1 s. Engine: Playwright Core 1.65.2 driving Chromium 158.0.8127.0 (`@sparticuz/chromium@158.0.0`, extracted to scratch). The only console error was the expected clean-export 404 for `imd-deployment.json`. There were no other console warnings or errors, resource failures or CSP violations. |
| `node --test test/scratch/repro/repro.test.mjs` | R1 and R2 reproduced, as above. |
| `forge fmt --check` | Exit 0. |
| `forge build --offline` | Exit 0. Existing lint notes, unchanged: `block-timestamp` ×2, `divide-before-multiply` ×1 (triaged in release.md), `reentrancy-events` ×4, `unsafe-typecast` ×3, `missing-events-access-control` ×2, plus test-only notes. |
| `forge test --offline` | Exit 0: 18 suites, 126 passed, 0 failed, 0 skipped. Includes the proof, takeover, pause, endorsement-weight, launch and release-catalog suites. |

### Re-run at cc96d83

The environment was Node v24.22.1 and Forge 1.9.0, with `TMPDIR` in
`test/scratch/`. Playwright Core 1.65.2 and `@sparticuz/chromium@158.0.0`
were installed only in `test/scratch/`.

| Command | Result |
| --- | --- |
| Target check (`test -s … && node --test site/acceptance/entry.test.mjs site/acceptance/export.test.mjs site/test/ && forge fmt --check`) | Exit 0: 49 tests, 49 passed, 0 failed, 0 skipped, 0 cancelled. `forge fmt --check` was clean. |
| Complete offline Node suite (same file list as above) | Exit 0: 204 tests, 204 passed, 0 failed, 0 skipped, 0 cancelled. |
| `forge test --offline` | Exit 0: 18 suites, 126 passed, 0 failed, 0 skipped. |
| `sha256sum src/SeasonRoster.sol` | `ceb63955…f435fd84b`. Equal to `audit/release.md:67`. |
| `ROSTER_BROWSER_STRICT=1 … node --test site/acceptance/browser.test.mjs` | Exit 0: 15 tests, 15 passed, 0 failed, 0 skipped, 67.4 s. |

Strict browser results:

- Width figures were identical to the Finding 3 table:
  - 320/320/320 and 390/390/390 in every view.
  - 1440/1440/1120 at 1440 px.
  - Clean after wallet connection: 320/320/320.
- The history trace showed 274 `eth_getLogs` requests in each of the three
  history cases.
- Diagnostics showed only the expected clean-export 404 for
  `imd-deployment.json`. The fixture views had no console warnings or
  errors, resource failures or CSP violations.

R1 and R2 were not re-executed in this pass. Their cited source lines are
unchanged: `site/wallet/session.js:30,187,199–202` and
`site/app/app.js:76,80–97`. They remain open.

### Paths the strict browser cases exercised

- Clean and fixture nested `/ipfs/` exports at 320, 390 and 1440 px.
- Proof states, balances and weights.
- On-demand history with window, chunking, deduplication and gaps.
- All twelve forms, checked against independently encoded selector,
  calldata and destination.
- Role, pause, network and missing-handoff restrictions.
- Read failover, followed by snapshot replacement.
- Receipt safe inclusion and orphaning.
- Invalidation of a stale review.

### What the browser run does not establish

- Other engines, such as Firefox and WebKit/Safari.
- Physical mobile devices.
- Real wallet extensions and the Coinbase wallet popup.
- Real Base RPC transport, CORS and provider limits.
- The R1 and R2 flows in a real browser. Those were reproduced only on the
  Node DOM.

## Release stages

| Stage | Status |
| --- | --- |
| Source readiness | Contract unchanged and previously reviewed. Client repairs landed and tested as above. R1 and R2 are open. |
| IMD launch admission | Not performed. The real IMD owner and an accepted payload for the dynamic `constructor(address,address[])` with the frozen 445-address catalog are still required. See release.md finding 2. |
| Deployment on Base 8453 | None. No address and no creation receipt exist. |
| Explorer verification | None. Verified source, settings and runtime match require a deployment. |
| Publication | None. The static export with a real `imd-deployment.json` must be published at its URL or CID, then tested there against the canonical deployment with real browser transport and a real wallet. |
| Independent use | Verified independent, self-funded builder claims: **0**. The target is 1 by 2026-12-12 23:59 UTC. All activity in this review was synthetic. |
