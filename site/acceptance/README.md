# Season Roster acceptance

From the repository root, run `node --test site/acceptance/*.test.mjs`.
The Node cases use the production exporter and load its actual `app/main.js`
with the repository's minimal DOM. The fixture supplies JSON-RPC and the
injected wallet. These tests run offline with Node and the checked-in assets.
The two tests named “known defect” reproduce the current behavior. Invert their
expectations when the production fixes land.

The optional Chromium cases navigate to the exported production HTML under an
IPFS-style path on an ephemeral loopback file server. They use Playwright route
interception for the two Base RPC origins and inject only an EIP-1193 provider.
No browser request is forwarded to either Base provider. External page requests
outside the fixture are rejected. The tests run without the internet after
installing these Linux x64 prerequisites under scratch.

```sh
npm install --prefix test/scratch/roster-audit --cache ./test/scratch/roster-audit/npm-cache --no-audit --no-fund playwright-core@1.65.2
curl -fsSLo test/scratch/roster-audit/chrome.zip https://storage.googleapis.com/chrome-for-testing-public/158.0.8127.107/linux64/chrome-headless-shell-linux64.zip
python3 -m zipfile -e test/scratch/roster-audit/chrome.zip test/scratch/roster-audit
chmod +x test/scratch/roster-audit/chrome-headless-shell-linux64/chrome-headless-shell
node --test site/acceptance/browser.test.mjs
```

Check for nine executed cases and zero skipped cases to confirm a Chromium run.
The combined suite reports skips if the local browser dependencies are absent.
The viewport assertions check horizontal document and body overflow, including
with the detail tables expanded. Tables may scroll within their containers.

The acceptance export puts the fixture handoff and matching ABI only in its
scratch copy. Keep that copy local. The clean export test inventories the runtime
files and checks that fixture data and acceptance code are excluded.
