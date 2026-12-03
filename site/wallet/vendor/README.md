# Coinbase Smart Wallet browser bundle

`coinbase.js` is a local browser ESM bundle exporting `createCoinbaseWalletSDK`
from `@coinbase/wallet-sdk` 4.3.7. It is used with the SDK's
`smartWalletOnly` preference. The smart wallet uses its normal Coinbase-hosted
signing popup. The site serves the bundle locally and uses no Coinbase API key,
dapp relay, or paymaster endpoint.

Bundle SHA-256
`2e26442bb2ccf1dd71723bd1024b093fe1f0c0a61a096adaf9ae701522bcbd39`.

The bundle was made with esbuild 0.25.12 using a single entry:

```js
export { createCoinbaseWalletSDK } from '@coinbase/wallet-sdk/dist/createCoinbaseWalletSDK.js';
```

Build with `--bundle --format=esm --platform=browser --target=es2022 --minify
--legal-comments=inline`. The included package sources were
`@coinbase/wallet-sdk@4.3.7`, `@noble/hashes@1.8.0`, `clsx@1.2.1`,
`eventemitter3@5.0.4`, `preact@10.29.8`, and `viem@2.58.8`.
Coinbase's package includes the `eth-eip712-util` source in its own
`dist/vendor-js` directory. License files accompany the bundle.
