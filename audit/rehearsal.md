# SeasonRoster Base mainnet rehearsal

This is a read-only simulation of the current `src/SeasonRoster.sol`, not a deployment or verification of a live roster. No transaction was sent or signed.

- Chain: Base mainnet, chain ID 8453. Block **65,481,686** (`0x3e72bd6`), hash `0x2baccceb3b32bbec2092de6dea73a16ada90a516e538c23221e719795d036da9`. Both simulation requests used this same explicit block.
- Stock list: all **5** pages from [Coinbase tokenized stocks](https://api.coinbase.com/v1/tokenized-stocks), following `next_page_token` as `page_token`. There were **445** valid, unique addresses, sorted by numeric address ascending. This snapshot may change; fetch again at launch.
- Constructor input: a throwaway nonzero owner `0x1111111111111111111111111111111111111111` and the ordered list. This address is solely an arbitrary simulation input, not a proposed launch owner or a signer. The ABI arguments were encoded and decoded back against the input list. Creation bytecode from the local build was **10,875 bytes**; complete initcode was **25,211 bytes**, **23,941 bytes below** the 49,152-byte limit.
- `eth_call` with creation data and 16,777,216 gas **succeeded**, returning 9,463 bytes of runtime code. `eth_estimateGas` at the same block returned **6,587,375 gas**, **10,189,841 below** the stated 16,777,216 transaction cap. Both used the same creation data and sender. The source endpoint for Base RPC is https://mainnet.base.org. Estimates and simulations are block-specific and are not a guarantee of later deployment.

## Fork checks

Installed Foundry reports **1.8.3**, below the specified 1.8.4 minimum for Base's native `0xef` stock tokens. Consequently no fork test was written or run, and there is no fork-test source to quote. The following checks are **not run**:

1. Deploy on the fork with the real list and compare `stockTokens()` with the input.
2. Register and endorse using a recent Transfer receiver holding the selected token.
3. Reject an endorsement from a wallet with zero selected-token balance.
4. Find a stock's `hasRole(bytes32(0), account)` holder and claim the token with kind 1. No role holder was established.

The successful creation simulation checks the actual constructor against the list at the specified block; it does not establish any of these post-deployment behaviors. Run the requested fork test with Foundry 1.8.4 or later and `--hardfork base:Denim` before relying on those checks.

## Local checks and limitations

- `forge --version`: 1.8.3.
- `forge build`: exit 0; Solidity 0.8.26 compilation successful. Build is not a test command. Forge emitted lint warnings at `src/SeasonRoster.sol:99`, `:100`, `:102` (revert in loop); `:114`, `:190`, `:211`, `:369` (events after external calls); `:123`, `:244` (timestamp comparisons); `:149`, `:158` (access-control event lint); and `:186`, `:365` (potentially truncating casts). These are lint warnings, not established defects. In this implementation the proof and balance queries are static calls, target counts are capped at 20, and the constructor creates its own data contract; review the warnings independently.
- `forge test`: exit 0; **19 passed, 0 failed, 0 skipped**, one suite. This includes mock-based proof, takeover, pause, endorsement and deployment-gas tests. It does not replace the unrun real-token fork checks or establish site-side weights.
- `forge fmt --check`: exit 0; no formatting differences. Build and format have no test counts.
- Coinbase pagination and ABI construction used `python3 test/scratch/rehearse.py`, invoking `curl` for each API page and read-only JSON-RPC requests. The initial fetch attempt failed with curl 18 (partial response); a subsequent `curl -sS -A 'Mozilla/5.0' --max-time 60 --retry 3 --retry-all-errors` completed the first page, and the script fetched the remaining pages. The initial attempt to save a page before creating the scratch directory failed with curl 23; it was retried successfully. The script's final run exited 0. Block, chain ID and block hash were independently checked with read-only `eth_blockNumber`, `eth_chainId`, and `eth_getBlockByNumber` calls. No tests are counted for these commands.

No contract defect was established by this rehearsal. The live role-holder, endorsement, returned token-list and site weight checks remain unverified; no results were fabricated. The launch owner and final token snapshot must come from the launch process.

Files delivered: `audit/rehearsal.md` and `artifacts/goal/batches/roster-launchable/items/rehearsal/result.md`. Temporary scripts and data under `test/scratch/` are not delivered.
