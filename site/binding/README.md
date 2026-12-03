# SeasonRoster deployment and RPC binding

Reviewed starting revision: `be1079b332413671aca935d4284391ecdf51f65e`.
This directory is an ES module package for browsers and Node 22+. Import
`./binding/index.js` from the site's root. No build, npm install, server, CDN,
wallet connection or network access is needed to run the tests.

## Deployment gate

`createBinding().refresh()` loads `../imd-deployment.json` **relative to this
module**, i.e. `site/imd-deployment.json` in the source layout or
`imd-deployment.json` at the published export root. It then loads the JSON ABI
array at the handoff's `contracts[0].abiPath`, relative to the same export root.
Both requests bypass the HTTP cache and reject redirects. The ABI path must be
a plain relative local asset path, without traversal, escapes, query or fragment.
Keep this directory under `binding/` when publishing.

No handoff is shipped here. Only a handoff HTTP **404** returns
`{status: 'awaiting-deployment'}` normally. Malformed JSON, JSON `null`, missing
ABI assets, failed fetches and invalid handoffs fail closed, reject `refresh()`
and set `binding.state.status` to `error`. A handoff must have:

- `version: 1` and numeric `chainId: 8453`;
- `launchId` (UUID), `sourceCommit` (40 lower-case hex characters), and
  `attestationHash` (64 lower-case hex characters, without `0x`);
- exactly one `contracts` item, named `SeasonRoster`, with a nonzero EVM
  `address`, local `abiPath`, and bare lower-case 64-character `abiHash`.

The loaded ABI must match its attested hash and the compiled SeasonRoster
function signatures, output types/names and mutability. Nonempty deployed code
must exist at the selected safe block before the binding exposes a usable
snapshot/address or returns `ready`. A supplied `address`, `rpcURL`, URL query or
wallet network cannot override the handoff. The bundled `ROSTER_ABI` describes
this revision; it never substitutes for a missing or mismatched deployment ABI.
Additional v1 metadata such as `assets` is allowed and ignored by this loader.

Hash calculation is **Keccak-256 of the UTF-8 canonical JSON ABI**, not SHA-256,
NIST SHA3-256, ABI-encoded bytes, or the ABI file's raw bytes. Recursively sort
object keys lexicographically, preserve array order and all ABI fields
(including `internalType`), then `JSON.stringify` without whitespace.
`abiHash(abi)` returns the bare lower-case hex string used by published v1.
The independent Foundry hash for this revision is in
[`fixtures/roundtrips.json`](./fixtures/roundtrips.json).

The format/hash convention was checked against the public v1 workflow
`54934f3a-f063-4716-a1ad-24769bb0e815` at
`https://api.imd.fun/workflows/54934f3a-f063-4716-a1ad-24769bb0e815` and its
published `https://lock.site.identitymd.eth.limo/imd-deployment.json`.
Those sources are format references only; no address/configuration from them is
shipped or fetched by this binding.

## Snapshot and RPC guarantees

The only production RPCs, in initial priority order, are
`https://base-rpc.publicnode.com` and `https://mainnet.base.org`.
`eth_chainId` must report Base 8453. Each refresh resolves `safe` once
successfully, then uses that **explicit block number** for every roster read,
code query and call. No downgrade to `latest` or heuristic confirmation count
occurs if a provider lacks `safe`.

A snapshot is a frozen object:

```js
{ chainId: 8453, number: /* bigint */, hash: /* 0x bytes32 */, timestamp: /* bigint */ }
```

Treat it as an opaque identity: copied, previous-refresh or invalidated snapshots
are rejected. On every read attempt the binding checks chain ID and re-fetches
the numbered block **before and after** the operation, comparing number, hash
and timestamp. Fallback RPCs must have the identical chosen block; they cannot
select a newer safe head. A replaced/disappeared block discards the whole
snapshot, clears the usable address and rejects with `SNAPSHOT_DISCARDED`.
In-flight results from superseded refreshes are also rejected.

Always build a view into temporary data, `await binding.assertCanonical(snap)`
just before committing that view, then publish it. If any operation reports
`SNAPSHOT_DISCARDED`, clear **all** data from that snapshot, including earlier
successful requests, and start a fresh refresh. Do not treat that error as a
log-range failure or continue rendering partial results. A later refresh also
discards the old snapshot immediately, even if the new handoff is absent.

This is RPC consistency checking, not a cryptographic state proof. The local
published handoff is the deployment trust root: this code compares its attested
ABI hash but does not verify an attestation signature, contact the IMD API,
prove runtime bytecode identity, or verify historical log completeness. A
provider returning an empty log array cannot be distinguished from no activity.
No live SeasonRoster was available in this checkout for integration testing.

## Public API

`createBinding({fetch?, transport?, baseURL?, timeoutMs?})` creates an independent
binding. Defaults are browser `fetch`, the HTTP transport, the static export
root inferred from `import.meta.url`, and a 15-second per-request timeout.
`baseURL` identifies the static export root (a trailing-slash URL), principally
for tests/alternate static hosting layouts; it is not an address or RPC option.
`transport(url, method, params)` is an injectable async function returning the
**unwrapped JSON-RPC result**, or rejecting. The URL is still allowlisted.
`fetch` handles local assets; with no injected transport it handles RPC too.

| Binding member | Behavior |
| --- | --- |
| `refresh()` | Resolves `{status:'ready', deployment, snapshot, codec}` or `{status:'awaiting-deployment'}`; rejects errors. `deployment` is frozen normalized provenance/address/ABI metadata. |
| `state` | Frozen state: `awaiting-deployment`, `loading`, `ready`, `error` (code/message), or `snapshot-discarded` (reason). |
| `snapshot`, `address` | Usable snapshot/address only in `ready`; otherwise `null`. |
| `read(snap, name, args=[], {from}={})` | Pinned exact roster **view** call; returns the decoded result array. Default caller is the roster address itself; all its views are caller independent. |
| `readContract(snap, {address, codec, functionName, args=[], from, gas?})` | Pinned stock/proof or other ABI call; explicit nonzero `from` required. Returns decoded result array. |
| `ethCall(snap, {to, from, data, gas?})` | Pinned `eth_call`, explicit nonzero caller required; returns raw hex bytes. Optional gas is a nonnegative BigInt/safe integer, encoded as an RPC quantity. No value/state overrides. |
| `getCode(snap, address)` | Pinned code bytes (`0x` means no code). |
| `getLogs(snap, {address, fromBlock, toBlock, topics=[]})` | `address` is one nonzero address (sent as a string, as before) or an array of 1–`MAX_LOG_ADDRESSES` (100) unique nonzero addresses sent as an address set; every returned log must come from a requested address. Address-filtered inclusive range: 1–1000 blocks, within `max(0,snap.number-99999)` through `snap.number`. Bounds must be nonnegative BigInts/safe integers. Topics support null wildcards and nonempty OR arrays. Returns standard RPC log records (hex quantities), individually frozen with frozen topic arrays. |
| `assertCanonical(snap)` | Rechecks chain/canonical block and returns `snap`; call before committing a group of results or handing data to a wallet flow. |
| `canonicalBlock(snap, height)` | Reads a block at or below the active safe snapshot, checking Base and the snapshot before and after the read. |
| `encodeWrite(snap, name, args=[])` | Exact roster write only; returns frozen unsigned `{to, data, value:'0x0'}`. Sends nothing and does not estimate gas. ABI type validation applies; field lengths/permissions/pause state must be validated by the UI/contract. |
| `invalidate()` | Clears snapshot/address; invalidates in-flight requests. |

The twelve writes are `register(string,string,string,uint8)`,
`update(uint256,string,string,string,uint8)`, `proposeAdmin(uint256,address)`,
`acceptAdmin(uint256)`, `claim(uint256,address,uint8)`,
`unclaim(uint256,address)`, `endorse(uint256,uint256)`, `unendorse(uint256)`,
`pause(uint256)`, `unpause()`, `proposeOwner(address)`, and `acceptOwner()`.
The eleven views are `owner`, `pendingOwner`, `entryCount`, `entry`,
`contractsOf`, `entryOf`, `endorsementsOf`, `endorsersOf`, `stockTokens`,
`pausedUntil`, and `pauseBudgetUsed`. Use these exact bare names with `read` and
`encodeWrite`; they are also exported as `ROSTER_READS` / `ROSTER_WRITES`.

`createCodec(abi)` accepts an ABI array (JSON fragments or ethers human-readable
fragments). `rosterCodec` uses the locally compiled ABI; each ready state's
`codec` uses its hash-checked deployment ABI. `stockCodec` supports `balanceOf`,
`decimals`, `name`, `symbol`, and the `Transfer` event. `proofCodec` supports
`owner()` and `hasRole(bytes32,address)`. All codecs expose:

| Codec method | Result |
| --- | --- |
| `encodeFunctionData(name,args=[])` | Selector plus ABI-encoded arguments. |
| `decodeFunctionData(name,data)` | Decoded arguments. |
| `encodeFunctionResult(name,values=[])` | ABI-encoded return values (also useful in offline fixtures). |
| `decodeFunctionResult(name,data)` | Decoded return values. |
| `parseTransaction({data,value?})` | ethers transaction description, or `null` for an unknown selector. |
| `parseLog({topics,data})` | ethers event description, or `null` for an unknown topic. |
| `parseError(data)` | ethers error description, or `null` for an unknown selector. |
| `encodeFilterTopics(event,values=[])` | Indexed topic filter including topic0. |
| `signature(name)`, `selector(name)` | Canonical function signature / four-byte selector. |
| `function(name)` | ethers FunctionFragment for ABI inspection. |

Decoded values are ethers `Result` arrays with named fields; **every integer,
including uint8, is BigInt**. An Entry is a single dynamic tuple: use
`(await read(snap,'entry',[id]))[0].name`. Multiple return arrays stay parallel:
`contractsOf` returns `targets`, `kinds`, `blocks`; `entryOf` returns `id`,
`kind`, `claimBlock`; `endorsementsOf` returns `ids`, `tokenIndexes`;
`endorsersOf` returns `wallets`, `tokenIndexes`. Addresses may be checksummed;
normalize for map keys. Avoid lossy conversion of balances or IDs to Number.

For live control rechecks use raw `ethCall` with `gas:30000n`, the entry admin as
`from`, and inspect the first 32-byte word exactly as the contract does (owner
must equal the zero-padded admin; role must equal **1**, not any nonzero value).
Generic ABI boolean decoding is insufficient for adversarial proofs. Keep
reverts/stale results distinct from transport failures/unknown results. This
module leaves proof classification to the entry target.

Other exports: `CHAIN_ID` (8453), frozen `RPC_URLS`, `MAX_LOG_BLOCKS` (1000n),
`HISTORY_BLOCKS` (100000n), `TRANSFER_TOPIC`, `ZERO_ROLE` (zero bytes32), frozen
`ROSTER_ABI`, `STOCK_ABI`, `PROOF_ABI`, `canonicalJSON`, `abiHash`, and
`toQuantity(bigintOrSafeNumber)`.

`BindingError` has a stable string `.code`. `RPCError` extends it with
`code:'RPC_ERROR'`, `.rpcCode` and `.data`. Exhausted read fallbacks throw
`RPC_UNAVAILABLE` with `.errors` and `.cause`, preserving RPC revert/range-limit
details. When all providers report another chain, the error is `WRONG_CHAIN`.
Other gate/validation codes include `INVALID_HANDOFF`, `INVALID_ADDRESS`,
`ABI_MISMATCH`, `NO_CODE`, `INVALID_ARGUMENT`, `INVALID_LOG_RANGE`,
`INVALID_RPC_RESULT`, `ASSET_UNAVAILABLE`, `RPC_HTTP`, and `SNAPSHOT_DISCARDED`.
Transport failures do not silently become zeros, no-code or empty logs.
`createHTTPTransport({fetch?,timeoutMs?})` exports the default JSON-RPC transport
factory; it validates response IDs/envelopes and aborts timed-out requests.

## Short integration example

```js
import {createBinding, stockCodec, proofCodec, ZERO_ROLE} from './binding/index.js';

const binding = createBinding();
const state = await binding.refresh(); // catch errors and render an unavailable state
if (state.status === 'ready') {
  const snap = state.snapshot;
  const [count] = await binding.read(snap, 'entryCount');
  const [tokens] = await binding.read(snap, 'stockTokens');
  if (count > 0n) {
    const [entry] = await binding.read(snap, 'entry', [1n]);
    const [targets] = await binding.read(snap, 'contractsOf', [1n]);
    if (targets.length) {
      const [rawBalance] = await binding.readContract(snap, {
        address: tokens[0], codec: stockCodec, functionName: 'balanceOf',
        args: [targets[0]], from: entry.admin,
      });
      // Divide by 10^8 for UI units; split endorsement weights per wallet/token.
      // Do not add values across different stocks.
      const proofBytes = await binding.ethCall(snap, {
        to: targets[0], from: entry.admin, gas: 30000n,
        data: proofCodec.encodeFunctionData('hasRole', [ZERO_ROLE, entry.admin]),
      }); // choose owner()/hasRole() using the stored proof kind, then classify raw word
      const fromBlock = snap.number > 999n ? snap.number - 999n : 0n;
      const incoming = await binding.getLogs(snap, {
        address: tokens[0], fromBlock, toBlock: snap.number,
        topics: stockCodec.encodeFilterTopics('Transfer', [null, targets[0]]),
      }); // history target also scans outgoing logs and deduplicates
      await binding.assertCanonical(snap);
      // Commit the assembled view here, retaining its snapshot identity.
    }
  }
  await binding.assertCanonical(snap);
  const unsigned = binding.encodeWrite(snap, 'register', [
    'My entry', 'https://example.org/repo', 'https://example.org/demo', 0,
  ]);
  // Pass unsigned to the separate wallet form/provider adapter after its checks.
}
// awaiting-deployment is a normal display state; do not invent a deployment.
```

The history target owns request-on-demand scanning, 1000-block chunk scheduling,
halving on provider errors, deduplication, gaps and progress for the full latest
100000-block window. Halve only ordinary RPC failures; propagate snapshot
invalidation. Wallet switching, transaction simulation, sends and receipts belong
to the wallet target. No approvals, swaps or wallet sends are implemented here.

## Offline checks and source inventory

Run from the repository root:

```sh
node --test site/binding/binding.test.mjs
```

The suite uses injectable local asset fetches and RPC transports. Fixtures were
independently generated with Foundry `cast calldata`, `cast abi-encode` and
`cast keccak` against the real compiled contract ABI. It covers all writes,
stock/proof calls, dynamic Entry tuples, parallel arrays, nested dynamic tuples,
large integers, events/errors, missing/wrong handoffs, ABI mismatch, no code,
wrong chains, hash-preserving fallback, replaced blocks, invalid logs and
refresh races. Optional regeneration (Foundry required, no network):

```sh
node site/binding/fixtures/generate.mjs
```

Delivered source: `index.js` (deployment/RPC/session API), `codec.js` (ABI API),
`roster-abi.js` (compiled contract ABI), `package.json` (local ESM boundary),
`binding.test.mjs`, `fixtures/generate.mjs`, `fixtures/roundtrips.json`, this
README, and the local vendored codec bundle/licenses in `vendor/`.
The vendor bundle is ordinary pinned source, not a runtime dependency install;
see [`vendor/README.md`](./vendor/README.md) for provenance and license details.
