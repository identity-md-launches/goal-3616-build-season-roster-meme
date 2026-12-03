# Roster read model

Import `createEntries(binding, snapshot, {concurrency})` from `./index.js`. Use
only a ready binding and its current opaque snapshot. The methods `overview()`,
`page({offset, limit})`, `detail(id)`, and `weights(id, {offset, limit})` return
snapshot-tagged objects. The export's JSDoc specifies their shapes and statuses.
IDs, indices, balances, weights, dust, block numbers and timestamps are BigInts;
convert them explicitly before serializing to JSON. Methods reject on a failed
required roster read and on snapshot invalidation; discard all previously rendered
snapshot data and refresh on `SNAPSHOT_DISCARDED`.

Pages use zero-based offsets and one-based entry IDs. Claim balances cover the
frozen token list in on-chain order and expose both `balanceOf` raw units and
`balanceOfUI` share-equivalent units independently. Display strings have eight
decimals; unavailable reads contain null units and are never zero. The model
makes no fallback assumption when `balanceOfUI` fails. Concurrent balance calls
are bounded (default 8; maximum 50).

Proof observation calls the target from the roster address; this observes the
interface but cannot reproduce the roster's internal staticcall gas cap. The
exact simulation calls the roster's claim from the current admin and therefore
exercises its 30,000-gas and first-word logic. It is unavailable while paused;
only confirmed `InvalidProof` on every provider is classified stale. Other
reverts or transport failures are unavailable. The stored claim block is never
replaced with the recheck block. All checks are at the supplied safe snapshot;
refresh the binding for a newer view.

Weight rows use `balanceOfUI` and complete `endorsementsOf` lists, even when the
other entries are off-page. Each per-token weight is floored in 8-decimal units;
`dust` is the unallocated remainder for that wallet and token, not an amount to
sum again on every page. Totals are page subtotals and `complete` is false if
there may be another page or a relevant read failed. A full page always has a
next offset, even when the next page is empty. There is no cross-token sum or
NAV calculation. This model does not fetch transfer history or perform writes;
those belong to the history and wallet targets.

This is an unofficial roster. Endorsements can be Sybil-influenced; issuers may
pause or seize tokens, and eligibility is unverified. The caller should display
these disclosures and distinguish unavailable from stale or zero.

Run offline: `node --test site/entries/entries.test.mjs`.
