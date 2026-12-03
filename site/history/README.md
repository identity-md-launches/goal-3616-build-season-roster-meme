# Claimed-contract stock Transfer history

Import `loadTransferHistory` from `./history/index.js` in the site's browser
module. Call it from the history button's handler with the current binding,
its original snapshot object, and the target selected from that snapshot's
`contractsOf` result. The caller owns claim selection and the surrounding page.
Importing the module and rendering entries do not fetch history.

```js
const controller = new AbortController();
// Wire the panel's Cancel button and cleanup to controller.abort().
const result = await loadTransferHistory(binding, snapshot, claimedContract, {
  signal: controller.signal,
  onProgress: updateHistoryProgress,
});
if (!controller.signal.aborted) {
  await binding.assertCanonical(snapshot);
  renderHistory(result);
}
```

A panel that keeps partial results on cancellation should run the same
canonical check before showing their rows. If the canonical check is
unavailable, the panel can still show an unavailable status and coverage gaps
with rows withheld. On `SNAPSHOT_DISCARDED` from either call, clear all data from
that snapshot and refresh. Old progress callbacks should be ignored after a
panel switches requests.

## Result and progress

The result is `{status, snapshot, target, startBlock, endBlock, tokens, rows,
gaps, totalCoverage, scannedCoverage, missingCoverage, attempts, rowCount,
groupLimit, groupRejections}`.
Progress callbacks receive the same snapshot, target, bounds and counters, with
no rows or gaps. The inclusive window is `max(0, H - 99999)` through `H`,
where `H` is the snapshot's safe height.

- `status` is `complete` for full coverage, `partial` for isolated provider
  failures, or `cancelled`, `outage`, or `retry-limit` when the scan stops early.
- `tokens` contains the frozen stock addresses in roster index order, read
  directly at the pinned snapshot. `rows` are sorted ascending by block,
  transaction index, and log index. Those three numeric fields are BigInts.
  Each row includes the lower-case token address, numeric roster token index,
  transaction and block hashes, sender and recipient, and a direction of
  `incoming`, `outgoing`, or `self`. Self-transfers from the two filters share
  one row by block hash and log index on the pinned chain.
- Label `amountRaw` as **raw Transfer units (8 decimals)**. It is a BigInt.
  `amount` is its decimal representation at scale `10^8` and `decimals`
  is 8. Show the token address or its roster label, direction, block number
  and transaction hash with every amount.
- Each gap has `tokenAddress`, `tokenIndex`, `direction`, inclusive BigInt
  `fromBlock` and `toBlock`, and `reason`. Display each gap as missing
  coverage with those details. Adjacent gaps of the same reason for a token
  and direction are merged. If token discovery was cancelled or unavailable,
  one gap uses null token fields and direction `both` to cover the entire
  window for all frozen stocks. In this case `tokens` and `totalCoverage`
  are null and coverage counters have not been measured.
- Coverage counters are BigInts measured in block × token × direction.
  `scannedCoverage` counts successful filters, including empty responses.
  `missingCoverage` counts gaps already recorded. At termination their sum
  equals `totalCoverage` whenever the token list is known. `attempts` counts
  calls to the binding's log API, including split ranges. Its RPC fallbacks
  and canonical checks are internal to each attempt.

## Request limits

The scanner starts with 1,000-block ranges and queries indexed sender and
recipient separately. It partitions the frozen stock list, in roster order,
into the fewest balanced contiguous address groups of at most `groupSize`
(default `HISTORY_GROUP_SIZE`, 50; option range 1–100, the binding's
`MAX_LOG_ADDRESSES`). `groupSize: 1` restores one singleton filter per stock.
Each returned log must come from the request's address set, carry the
requested indexed party and lie in the requested range; the binding also
checks topics, range and the pinned safe block on every attempt.
Each load has one binding operation in flight. A failed group is first split
into two address halves over the same range. When every part of a failed group
then succeeds, the provider is treated as rejecting that group size and later
groups use at most the half size (`groupLimit`, `groupRejections` in the
result); a failure explained by one stock does not shrink groups. A failed
singleton range is split into two inclusive block halves, and a failed
single-block singleton becomes a gap for that stock and direction. Sixteen
consecutive unsuccessful singleton attempts or 4,096 split attempts (address or
range) exhaust the scan's retry budget. Any unfinished coverage is reported per
stock and direction in the result. Cancel prevents scheduling another
operation and discards the active log response. The binding operation already
in flight can run through its own timeout and failover before the cancellation
result resolves.

The binding reuses the original safe height and hash across providers.
A provider that silently returns incomplete but valid-looking logs is outside
the scanner's coverage checks. Run the offline scripted fixtures with
`node --test site/history/history.test.mjs site/history/catalog.test.mjs`.

## Measured request counts

Measured by `catalog.test.mjs` on its deterministic offline fixture: 445
frozen stocks, safe height 30,000,000, the full 100,000-block window, two
vetted URLs, no provider failures, eight known transfers (six in the window,
including a self-transfer). Counts are requests the fixture received, not
estimates and not live latency. Each log attempt is four RPC requests
(`eth_chainId`, pinned block, `eth_getLogs`, pinned block); the totals add the
four-request `stockTokens` read.

| Scan | `eth_getLogs` | RPC requests |
| --- | ---: | ---: |
| Before: singleton filters (`groupSize: 1`) | 89,000 | 356,004 |
| After: groups of ≤50 (9 groups × 2 directions × 100 ranges) | 1,800 | 7,204 |

That is 49.4× fewer log calls, with identical rows and complete coverage. A
provider that rejects every address set costs 12 rejected group requests
(6 attempts × 2 URLs) before the scan falls back to singletons: 89,012 log
calls in total. The site acceptance fixture (3 stocks, one poisoned block)
went from 662 to 274 `eth_getLogs` requests including retries.
