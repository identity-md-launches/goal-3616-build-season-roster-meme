# Season Roster static site

A static browser for the SeasonRoster contract on Base mainnet (8453). There is no
application server, build step, CDN or package install. Every runtime asset is a
local file loaded by relative path, so the site works from any directory,
including an IPFS gateway path such as `/ipfs/<cid>/`.

## Layout

| Path | Role |
| --- | --- |
| `index.html` | Production entry page: disclosures, `<main id="app">`, `./app/style.css`, `./app/main.js`. |
| `app/main.js` | Production boot: `startApp({document})`. No injected data. |
| `app/app.js` | `startApp(options)`: deployment status, entries, details, history, weights, wallet wiring. |
| `app/dom.js` | Element helper, `safeHref` (http/https only), isolated user text, external links. |
| `app/style.css` | Mobile-first layout, keyboard focus styles, long-value wrapping, dark mode. |
| `app/export.mjs` | Offline static export (see below). |
| `app/browser.test.mjs`, `app/test-dom.mjs` | Offline integration tests and their minimal DOM. Never exported. |
| `binding/`, `entries/`, `history/`, `wallet/`, `lib/` | Modules landed by the other targets; see each README. |

## What the page does

- Loads `imd-deployment.json` next to `index.html` (the release handoff) and the
  ABI file it names, checks them, then pins one `safe` Base block for every read.
  The status panel shows the contract, Base (8453), the safe block number, time and
  hash, owner, pause state, pause budget used and the release provenance.
- **No handoff (HTTP 404):** a truthful "Awaiting deployment" screen. No entries are
  shown and every wallet form stays disabled. There are no demo or sample entries in
  the shipped code. Any other handoff, ABI or RPC failure shows "Roster unavailable"
  with Retry, and sends stay disabled.
- **Entries:** pages of 20 with name, `#id`, track, admin, repository and demo links
  and the claim count. Submitted text is only ever inserted as text (`textContent`,
  inside `<bdi>`). Only `http:`/`https:` URLs without credentials or control/bidi
  characters become links (`rel="noopener noreferrer nofollow ugc"`, new tab).
  Anything else is shown as inert text.
- **Details:** for each claimed contract, the proof kind (0 `owner()`, 1
  `hasRole(0x00…, admin)`), the stored claim block, and the live control status at
  the safe block: *current*, *stale* (exact roster claim simulation reverts
  `InvalidProof`) or *unavailable* (paused roster, RPC failure, ambiguous revert;
  never shown as stale). "Recheck control at a new safe block" refreshes.
  Listed-stock balances show `balanceOf` (raw ÷ 10^8) and `balanceOfUI` side by
  side. Zero rows are hidden behind "Show all listed stocks", and failed reads show
  "unavailable", not 0.
- **Transfer history** is never loaded automatically. "Load Transfer history" scans
  the latest 100,000 blocks in 1,000-block chunks per listed stock and direction,
  halving failed chunks. A progress bar and counts track the scan and Cancel stops
  it. The result shows status (complete, partial, cancelled, outage or retry-limit),
  every missing-coverage gap, and rows labelled in raw Transfer units (8 decimals).
- **Endorsements:** each weight is the endorser's `balanceOfUI` for the chosen stock,
  divided equally among that wallet's endorsements of the same stock and floored to
  8 decimals. Dust (the remainder) is shown and not counted. Totals are per stock
  only and are never added across stocks or priced. A total is marked *partial*
  when an endorser read failed or more endorsers remain ("Load more endorsers",
  200 per page).
- **Wallet actions:** all twelve writes come from `wallet/`. Each one shows a review,
  needs an explicit "Submit in wallet", sends zero value and shows the
  pending, receipt and refreshing state. The app supplies `refreshSafe`, so a
  transaction is shown as confirmed only when a new safe block at or above its
  receipt block has been read. Until then it shows "Waiting for a new safe read".
  The page requests no approvals and no swaps.
- Disclosures in `index.html` cover: unofficial, Sybil risk, issuer pause and
  seizure, unverified eligibility, and caller-paid gas.

## Serving locally

Any static file server works, from `site/` or from an export directory:

```sh
python3 -m http.server -d site 8080     # then open http://localhost:8080/
```

ES modules do not load from `file://`. Serve over HTTP(S). The page talks only to
its own files, `https://base-rpc.publicnode.com`, `https://mainnet.base.org` and,
for Coinbase Smart Wallet, Coinbase's popup. If the host sets
`Cross-Origin-Opener-Policy`, use `same-origin-allow-popups`.

## Static export (offline)

```sh
node site/app/export.mjs <outDir>                                   # runtime assets only
node site/app/export.mjs <outDir> --handoff path/to/imd-deployment.json   # plus release handoff + its ABI
```

The export starts from `app/main.js` and copies `index.html`, `app/style.css`,
every module reachable through static imports, and the LICENSE/NOTICE/README files
of the vendored bundles it ships. It excludes tests, fixtures, package files and
other READMEs. It refuses a non-empty or in-`site/` output directory. The release
supplies the real `imd-deployment.json` and ABI. With `--handoff`, or when
`site/imd-deployment.json` exists, both are copied to the export root, after
checking that `abiPath` is a plain relative path. The export does not create a
handoff. Without one, the exported site shows "Awaiting deployment". Publish the
output directory as is (for example add it to IPFS). All paths are relative.

## Checks

```sh
test -s site/index.html && node --test site/app/browser.test.mjs
```

The fixture tests run fully offline. They load the real `app/main.js` (and,
separately, an exported copy under an `ipfs/<cid>/` directory). Only `fetch`
(local assets and JSON-RPC), the document and an EIP-1193 wallet are simulated.
They cover the missing handoff, entry rendering with hostile text and URLs, the
empty roster, details (current and stale proofs, balances, weights, dust), on-demand
history with halving and progress, cancellation with missing coverage, a confirmed
register write including the pending-safe-inclusion step, pause and partial reads,
and export contents.

**Fixture tests are not publication evidence.** They do not run a real browser,
wallet extension, Coinbase popup, live Base RPC or deployed SeasonRoster. Record the
live deployment and publication status separately, once the release handoff exists.
