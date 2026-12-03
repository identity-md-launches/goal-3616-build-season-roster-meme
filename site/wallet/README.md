# Season Roster wallet controls

Import `mountWallet` from `site/wallet/index.js`. It mounts all twelve write
forms, a wallet selector, and one connect/switch button. Each form first opens
a review of the entered arguments, the sender, the verified roster destination
and ETH gas responsibility. **Submit in wallet** then invokes the selected
provider for an explicit zero-value transaction. The review can be canceled.
Immediately before sending, the reviewed snapshot is checked again for Base
canonicality; a changed or unavailable view requires a new review and sends
nothing. Wallet events, the active review and roster are checked after the
asynchronous reads.

## App integration

```js
const controls = mountWallet(walletRoot, {
  binding,
  onWalletChange({ account, chainId, onBase }) {
    // Update account-dependent presentation. account becomes null on disconnect.
  },
  async refreshSafe({ minimumBlock, hash, action, account }) {
    // Use the normal app refresh path and its shared binding. Rebuild the view
    // from a fresh safe snapshot and call controls.update after publishing it.
    // The wallet controller retries if the safe head is below minimumBlock.
    await refreshRosterView();
  },
});

// Publish this after the app's read completes and assertCanonical succeeds.
controls.update({ snapshot, stockTokens });

// Clear the wallet view when the app discards its snapshot or has no handoff.
controls.update();

// On app teardown.
controls.destroy();
```

- Pass the same `createBinding()` instance used for the rest of the app.
  `snapshot` must be that instance's current snapshot object.
  `stockTokens` is the ordered array of stock-token addresses from that exact
  snapshot. The displayed options keep the contract's original indices.
  Do not pass the deployment address as app input.
- The controls read the action's current roles, entry, pause and endorsement
  state directly from the shared binding at the supplied safe block. The
  selected wallet's positive raw `balanceOf` is checked at that block for
  endorsement. The contract checks the transaction again at execution.
- Call `update()` at the beginning of a refresh that invalidates the current
  view. Call `update({ snapshot, stockTokens })` once the next view is ready.
  A replacement snapshot cancels a staged review. In-flight sends and receipt
  checks survive these updates and wallet connection changes.
- `refreshSafe` is required. It can publish a view below `minimumBlock`
  while the safe head catches up. The wallet finishes after the callback
  publishes a fresh view at or above that block for the same roster.
  Coalesce this callback with any other app refreshes. The form tracks one
  pending transaction per mount and checks its Base receipt every four
  seconds, with a manual check also available. Success and revert both require
  a fresh safe view, a second matching receipt lookup, and a canonical block
  hash at the receipt height. Missing, changed, malformed or unverifiable
  receipts remain pending and can later be included. Receipt lookup uses the binding's allowed public Base endpoints
  even if the user switches wallet networks.
- `onWalletChange` is optional. It receives the selected provider's first
  account in lowercase, the provider's EIP-1193 chain ID string or `null`,
  and a Base flag. `controls.getState()` exposes the rendered session state.
  `destroy()` clears listeners, polling and mounted markup.

EIP-6963 announcements and legacy `window.ethereum` injection support
extension and mobile in-wallet browsers. Coinbase Smart Wallet uses the local
SDK bundle and its signing popup. Deploy static HTML with an opener policy
that permits communication with that popup. If hosting uses
`Cross-Origin-Opener-Policy`, use `same-origin-allow-popups` for this page.
An unsupported or blocked popup may require the user to enable popups for
the site.

## Offline check

```sh
node --test site/wallet/canonicality.test.mjs site/wallet/wallet.test.mjs
```

Fixtures use the real binding, independent compiled-ABI calldata, an offline
provider, and a minimal DOM fixture. The SDK popup and a live Base deployment
require separate browser verification. Tracking is mount-local. After a page
reload or wallet replacement/cancellation of a pending transaction, use the
wallet's activity view to resolve the original hash. For isolated UI tests,
`mountWallet` accepts optional `walletWindow`, `createSmartWallet`,
`getReceipt` and `pollInterval` overrides. The exported
`createWalletSession` is the DOM-free controller with `chooseProvider`,
`connect`, `setSnapshot`, `prepare`, `send`, `cancelReview`,
`checkReceipt`, `getState` and `destroy`.
