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
gaps, totalCoverage, scannedCoverage, missingCoverage, attempts, rowCount}`.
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
recipient separately. It partitions the stock list into singleton filters
to fit the binding's strict address limit. Each load has one binding
operation in flight. A failed range is split into two inclusive halves and a
failed singleton becomes a gap. Sixteen consecutive unsuccessful log
attempts or 4,096 split attempts exhaust the scan's retry budget. Any unfinished
coverage is reported in the result. Cancel prevents scheduling another
operation and discards the active log response. The binding operation already
in flight can run through its own timeout and failover before the cancellation
result resolves.

The binding reuses the original safe height and hash across providers.
A provider that silently returns incomplete but valid-looking logs is outside
the scanner's coverage checks. Large rosters can require up to 100,000 initial
log calls, plus split requests. Run the offline scripted fixtures with
`node --test site/history/history.test.mjs`.
