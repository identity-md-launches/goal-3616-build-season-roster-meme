# Season Roster acceptance

From the repository root, run the offline Node checks with
`node --test site/app/browser.test.mjs site/acceptance/entry.test.mjs site/acceptance/export.test.mjs`.
The Node cases exercise the production modules and exporter with a minimal DOM,
fixture JSON-RPC and an injected wallet. Run Chromium to verify layout.

## Chromium

Use the IMD-provided Playwright module and Chromium executable when available.
Pass the module entry point and executable as absolute or repository-relative
filesystem paths.

```sh
ROSTER_BROWSER_STRICT=1 \
ROSTER_PLAYWRIGHT_MODULE=/path/to/playwright-core/index.mjs \
ROSTER_CHROMIUM_EXECUTABLE=/path/to/chromium \
node --test site/acceptance/browser.test.mjs
```

With either override omitted, the suite looks for that dependency under
`test/scratch/roster-audit/`. A standard Linux x64 setup with the required
Chromium shared libraries can provision both defaults as follows.

```sh
npm install --prefix test/scratch/roster-audit --cache ./test/scratch/roster-audit/npm-cache --no-audit --no-fund playwright-core@1.65.2
curl -fsSLo test/scratch/roster-audit/chrome.zip https://storage.googleapis.com/chrome-for-testing-public/158.0.8127.107/linux64/chrome-headless-shell-linux64.zip
python3 -m zipfile -e test/scratch/roster-audit/chrome.zip test/scratch/roster-audit
chmod +x test/scratch/roster-audit/chrome-headless-shell-linux64/chrome-headless-shell
ROSTER_BROWSER_STRICT=1 node --test site/acceptance/browser.test.mjs
```

For acceptance evidence, use strict mode and require 15 passed, zero failed and
zero skipped. Strict mode fails on missing browser prerequisites. An explicit
tool path also enables strict mode. With neither, a missing default tool causes
the browser tests to skip. Once tools are found, import and launch errors fail
the suite.

The browser navigates to clean and fixture production exports under nested
`/ipfs/` paths on a loopback server. Playwright intercepts both Base RPC origins
and injects a fixture EIP-1193 provider. The suite rejects unexpected outbound
requests and reports console, resource and content security policy errors. The
clean export expects the deployment handoff request to return 404.

The suite checks viewport, document and body widths at 320, 390 and 1440 CSS px,
including expanded balances, endorsement weights and Transfer history. A wide
table can scroll within its keyboard-focusable region. The suite also checks all
four disclosures and all twelve wallet actions. The acceptance handoff and ABI
live in a scratch export. The offline export inventory verifies that browser
tooling and fixture data are absent from the clean runtime.
