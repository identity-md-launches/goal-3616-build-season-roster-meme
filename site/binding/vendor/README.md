# Local codec dependency

`ethers.js` is the unmodified, self-contained browser ES-module distribution of
ethers **6.15.0**, `dist/ethers.min.js`, obtained from:

`https://cdn.jsdelivr.net/npm/ethers@6.15.0/dist/ethers.min.js`

SHA-256:
`66580dbb32353addbbfd2c1880a29693436c2d41ebdd4bf4a4516b9ad6f5f5ea`

It is delivered as an ordinary local file. The app imports it locally and only
uses its ABI Interface and Keccak/UTF-8 utilities. It does not instantiate ethers
providers, wallets or signers. No browser request to jsDelivr, npm, Etherscan,
ENS, or any runtime CDN is needed by this binding. No source map is referenced.
The full upstream bundle is retained to avoid a non-reproducible custom build.

Upstream ethers is MIT licensed; see `LICENSE-ethers.md` (upstream
`https://cdn.jsdelivr.net/npm/ethers@6.15.0/LICENSE.md`). License notices for its
bundled browser dependencies are retained alongside it:

- `@noble/curves` 1.2.0: `LICENSE-noble-curves.txt` (MIT).
- `@noble/hashes` 1.3.2: `LICENSE-noble-hashes.txt` (MIT).
- `@adraffy/ens-normalize` 1.10.1: `LICENSE-ens-normalize.txt` (MIT).
- `aes-js` 4.0.0-beta.5: `LICENSE-aes-js.txt` (MIT).
- `tslib` 2.7.0: `LICENSE-tslib.txt` and `NOTICE-tslib.txt` (0BSD).

License files are from the corresponding exact npm package versions via
jsDelivr. Node-only dependencies (`ws` and Node type declarations) are not
imported by this self-contained browser bundle.
