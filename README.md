# Season Roster

Season Roster is an unofficial registry for the Meme and Community Economies season on Base mainnet (chain ID 8453). Builders register Stocks Maxxing entries, prove control of claimed contracts, and receive endorsements weighted by current listed-stock balances in the site. The roster has no proxy, token, fees, payable entry points, custody, trading, oracle, hook, server, or keeper. Callers pay their transaction gas in ETH.

## Contract specification

- **Deployment.** The launch deploys `SeasonRoster8453` with a single constructor argument, the nonzero `initialOwner`. The contract embeds the Coinbase Base stock-token snapshot. The base constructor accepts 1–500 strictly ascending stock addresses and rejects zero addresses and duplicates. At construction, every listed address with code must return 8 from `decimals()`. Addresses without code are allowed at construction. The roster freezes the ordered list in the runtime code of a single data contract, with its address and count immutable. Indices are zero-based.
- **Entries.** IDs start at 1. `register(name, repoURL, demoXURL, track)` makes its caller the entry admin. Names are 1–64 bytes, both URLs are 1–200 bytes, and tracks 0, 1 and 2 mean Community, Agentic and Programmable. Registration and admin-only `update` apply the same bounds. Each admin may `proposeAdmin` with a nonzero nominee, who may `acceptAdmin`.
- **Claims.** The entry admin calls `claim(id, target, kind)` on a target with code. Kind 0 requires `owner()` to return the caller. Kind 1 requires `hasRole(bytes32(0), caller)` to return true. Each proof uses a static call capped at 30,000 gas and copies at most 32 return bytes. Short returns, reverts and noncanonical values fail. Each entry may claim up to 20 targets, and each target may belong to one entry. A valid new proof replaces the old proof and moves the target when its entry changes. The roster records the proof kind and claim block. The entry admin can `unclaim`. Claims represent a point-in-time interface response, and the site rechecks current control. There is no CREATE proof.
- **Endorsements.** `endorse(id, tokenIndex)` requires the selected token to return 8 from `decimals()` on every new endorsement and checks that the caller has a positive `balanceOf` for that token. Each wallet may endorse an entry once and may endorse up to three entries. Only that wallet can remove its endorsement with `unendorse(id)`. An endorsement persists until removed. The contract records the token index, and the site obtains the current balance when calculating weight.
- **Ownership and pauses.** The owner may propose a nonzero nominee, who may accept ownership. The owner has no entry editing or renunciation power. The owner can pause for 1–604,800 seconds when unpaused. The sum of requested durations over the roster’s entire lifetime is capped at 604,800 seconds. Unpausing early leaves the charged duration in the budget. Only `register`, `claim`, and `endorse` are blocked while paused. A pause expires at `pausedUntil`. Manual unpause requires an active pause and clears `pausedUntil`.
- **Views and events.** Views expose `owner`, `pendingOwner`, `entryCount`, `entry`, `contractsOf`, `entryOf`, `endorsementsOf`, `endorsersOf`, `stockTokens`, `pausedUntil`, and `pauseBudgetUsed`. Unknown entry IDs revert on entry-specific reads. Unclaimed targets return zeros. Pagination uses a zero-based offset and a limit of at most 200. A zero limit or an offset past the end returns an empty page. Removals can reorder lists. Every successful write emits an event, including removal of the prior association during a claim takeover. Automatic pause expiry follows the timestamp and requires no write.

## Site and launch requirements

The static site reads through browser RPC at one safe block and provides wallet flows for every roster write. It lists entries, rechecks control and labels stale proofs. Each claimed target shows listed-stock balances and, on request, Transfer logs for the latest 100,000 blocks ending at the selected block. Queries start with 1,000-block chunks and halve the chunk size on error.

For each endorsement, the site divides the wallet's current balance in UI units by its count of endorsements using that same token. Totals are shown per token. The site never combines different stocks, applies NAV, requests approvals, or performs swaps. It discloses the unofficial status, Sybil risk, issuer pause and seizure powers, and unverified eligibility.

The broader launch includes an audit and deployment verification on Base mainnet. The adoption target is one independent, self-funded builder claim by 2026-12-12 23:59 UTC. Paid or faked use does not count. Report zero if there are no qualifying claims.

## Build and deployment

This project pins Solidity 0.8.26, targets Cancun, enables the optimizer with 200 runs, sets `bytecode_hash = "none"`, and grants Foundry read permission for `./data`. The bundled forge-std v1.9.7 source and licenses are plain files. The private npm package has no dependencies and exposes `npm run test:site` for the separate site tests.

```sh
forge build
forge test
```

The launch factory deploys `src/SeasonRoster8453.sol:SeasonRoster8453` on Base mainnet with one ABI-encoded address word for `initialOwner`. The stock list is generated ahead of compilation. The signer and owner can be distinct.

The checked-in snapshot lives in `data/stocks.json`. Its digest is SHA-256 over lowercase addresses joined by a newline, with no trailing newline. To compare it with a fresh Coinbase fetch and regenerate the Solidity source:

```sh
node tools/fetch-stocks.mjs --check
node tools/gen-stocks.mjs
```

Running the fetcher without `--check` replaces the snapshot. Check the resulting launch contract on chain 8453 against the build and approved snapshot.
