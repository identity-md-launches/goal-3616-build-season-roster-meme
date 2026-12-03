// Offline integration tests for the production page (site/index.html ->
// app/main.js -> binding/entries/history/wallet). Only globalThis.fetch (local
// assets + JSON-RPC), the document and the injected EIP-1193 wallet are
// simulated; every site module runs unmodified on its production path.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile, mkdtemp, mkdir, writeFile, readdir, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDocument, find, findAll } from './test-dom.mjs';
import { safeHref } from './dom.js';
import { exportSite, runtimeFiles } from './export.mjs';

const SITE = join(dirname(fileURLToPath(import.meta.url)), '..');

// Route every fetch through the active fixture before any site module loads.
let active = null;
globalThis.fetch = (url, init) => {
  if (!active) throw new Error(`Unexpected fetch ${url}`);
  return active.fetch(String(url), init);
};

const { ROSTER_ABI, rosterCodec, stockCodec, proofCodec, abiHash, RPC_URLS } = await import('../binding/index.js');
const { createCodec } = await import('../binding/index.js');
const { id: keccakId } = await import('../binding/vendor/ethers.js');
const uiCodec = createCodec(['function balanceOfUI(address) view returns (uint256)']);

const addr = n => '0x' + n.toString(16).padStart(40, '0');
const q = v => '0x' + BigInt(v).toString(16);
const pad = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const blockHash = n => '0x' + BigInt(n).toString(16).padStart(64, 'b');
const ROSTER = addr(0xabc0), ADMIN = addr(0xa1), T1 = addr(0x71), T2 = addr(0x72);
const W1 = addr(0xe1), W2 = addr(0xe2);
const STOCKS = [addr(0x5000), addr(0x5001), addr(0x5002)];
const TX = '0x' + '12'.repeat(32);
const INVALID_PROOF = keccakId('InvalidProof()').slice(0, 10);

class FakeWallet extends EventEmitter {
  account = ADMIN; chain = '0x2105'; sends = [];
  async request({ method, params }) {
    switch (method) {
      case 'eth_requestAccounts': case 'eth_accounts': return [this.account];
      case 'eth_chainId': return this.chain;
      case 'eth_sendTransaction': this.sends.push(params[0]); return TX;
      default: throw new Error('Unexpected wallet method ' + method);
    }
  }
}

function makeChain({ handoff = true, entries = true, paused = false, failUI = null } = {}) {
  const chain = {
    number: 100n, timestamp: 1_700_000_000n, receipt: null, calls: [], logCalls: [], logGate: null,
    entries: entries ? [
      { name: 'Alpha <b>bold</b>', repoURL: 'https://github.com/example/alpha', demoXURL: 'https://x.com/example/status/1', track: 0n, admin: ADMIN, pendingAdmin: addr(0) },
      { name: '<img src=x onerror=alert(1)>' + 'L'.repeat(60), repoURL: 'javascript:alert(1)', demoXURL: 'https://demo.example/' + 'p'.repeat(170), track: 2n, admin: W2, pendingAdmin: W1 },
    ] : [],
  };
  const claims = { 1: [[T1, T2], [0n, 1n], [40n, 41n]], 2: [[], [], []] };
  const endorsers = { 1: [[W1, W2], [0n, 1n]], 2: [[], []] };
  const endorsements = { [W1]: [[1n, 2n], [0n, 0n]], [W2]: [[1n], [1n]] };
  const balances = { [`${T1}:0:raw`]: 150000000n, [`${T1}:0:ui`]: 300000000n, [`${W1}:0:ui`]: 100000001n, [`${W2}:1:ui`]: 700000000n, [`${ADMIN}:0:raw`]: 1n };
  const views = {
    owner: () => [ADMIN], pendingOwner: () => [addr(0)],
    entryCount: () => [BigInt(chain.entries.filter(e => (e.visibleFrom ?? 0n) <= chain.number).length)],
    entry: ([i]) => { const { visibleFrom, ...e } = chain.entries[Number(i) - 1]; return [Object.values(e)]; },
    contractsOf: ([i]) => claims[i] ?? [[], [], []], entryOf: () => [0n, 0n, 0n],
    endorsementsOf: ([w]) => endorsements[w.toLowerCase()] ?? [[], []],
    endorsersOf: ([i, off, lim]) => (endorsers[i] ?? [[], []]).map(a => a.slice(Number(off), Number(off + lim))),
    stockTokens: () => [STOCKS], pausedUntil: () => [paused ? chain.timestamp + chain.number + 600n : 0n], pauseBudgetUsed: () => [3600n],
  };
  const revert = data => Object.assign({ code: 3, message: 'execution reverted', data });
  function rpc(method, params) {
    switch (method) {
      case 'eth_chainId': return '0x2105';
      case 'eth_getBlockByNumber': {
        const n = params[0] === 'safe' ? chain.number : BigInt(params[0]);
        if (n > chain.number) return null;
        return { number: q(n), hash: blockHash(n), timestamp: q(chain.timestamp + n) };
      }
      case 'eth_getCode': return '0x6080';
      case 'eth_call': {
        const [tx, block] = params;
        assert.equal(block, q(chain.number), 'every read is pinned to the safe block');
        const to = tx.to.toLowerCase();
        chain.calls.push(tx);
        if (to === ROSTER) {
          const call = rosterCodec.parseTransaction(tx);
          if (views[call.name]) return rosterCodec.encodeFunctionResult(call.name, views[call.name]([...call.args]));
          if (call.name === 'claim' && call.args[1].toLowerCase() === T2) return { error: revert(INVALID_PROOF) };
          return '0x';
        }
        const ti = STOCKS.indexOf(to);
        if (ti >= 0) {
          const ui = tx.data.startsWith(uiCodec.selector('balanceOfUI'));
          const [who] = (ui ? uiCodec : stockCodec).decodeFunctionData(ui ? 'balanceOfUI' : 'balanceOf', tx.data);
          if (ui && failUI && who.toLowerCase() === failUI) return { error: { code: -32000, message: 'upstream failure' } };
          const value = balances[`${who.toLowerCase()}:${ti}:${ui ? 'ui' : 'raw'}`] ?? 0n;
          return (ui ? uiCodec : stockCodec).encodeFunctionResult(ui ? 'balanceOfUI' : 'balanceOf', [value]);
        }
        if (to === T1) return proofCodec.encodeFunctionResult('owner', [ADMIN]);
        if (to === T2) return proofCodec.encodeFunctionResult('hasRole', [false]);
        return { error: revert('0x') };
      }
      case 'eth_getLogs': {
        const [f] = params;
        chain.logCalls.push(f);
        const from = BigInt(f.fromBlock), to = BigInt(f.toBlock);
        // A filter names one stock or an address group of stocks.
        const group = (Array.isArray(f.address) ? f.address : [f.address]).map(a => String(a).toLowerCase());
        // Stock #2 fails ranges wider than 51 blocks so the scanner must halve.
        if (group.includes(STOCKS[2]) && to - from + 1n > 51n) return { error: { code: -32005, message: 'range too large' } };
        if (group.includes(STOCKS[0]) && f.topics[2] === pad(T1) && from <= 95n && 95n <= to) {
          return [{ address: STOCKS[0], topics: [stockCodec.encodeFilterTopics('Transfer', [])[0], pad(W1), pad(T1)],
            data: '0x' + (250000000n).toString(16).padStart(64, '0'), blockNumber: q(95), blockHash: blockHash(95),
            transactionHash: '0x' + '9a'.repeat(32), transactionIndex: '0x1', logIndex: '0x2', removed: false }];
        }
        return [];
      }
      case 'eth_getTransactionReceipt':
        return chain.receipt;
      default: throw new Error('Unexpected RPC ' + method);
    }
  }
  const handoffJSON = {
    version: 1, chainId: 8453, launchId: 'b7b649e0-f786-4a61-a46f-a2f291d8ff6b',
    sourceCommit: 'ab'.repeat(20), attestationHash: '56'.repeat(32),
    contracts: [{ name: 'SeasonRoster', address: ROSTER, abiPath: 'roster-abi.json', abiHash: abiHash(ROSTER_ABI) }],
  };
  chain.assetRequests = [];
  chain.fetch = async (url, init = {}) => {
    if (RPC_URLS.includes(url)) {
      const body = JSON.parse(init.body);
      if (body.method === 'eth_getLogs' && chain.logGate) await chain.logGate;
      let result;
      try { result = rpc(body.method, body.params); } catch (e) { result = { error: { code: -32603, message: e.message } }; }
      const envelope = result && typeof result === 'object' && 'error' in result && !Array.isArray(result)
        ? { jsonrpc: '2.0', id: body.id, error: result.error } : { jsonrpc: '2.0', id: body.id, result };
      return { ok: true, status: 200, json: async () => envelope };
    }
    chain.assetRequests.push(url);
    if (url.endsWith('/imd-deployment.json')) {
      if (!handoff) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => handoffJSON };
    }
    if (url.endsWith('/roster-abi.json')) return { ok: true, status: 200, json: async () => ROSTER_ABI };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return chain;
}

let cases = 0;
const started = [];
test.afterEach(() => { while (started.length) started.pop().destroy(); });
async function boot(options = {}, mainURL = new URL('./main.js', import.meta.url).href) {
  const chain = makeChain(options);
  active = chain;
  const wallet = new FakeWallet();
  const doc = createDocument({ ethereum: wallet });
  globalThis.document = doc;
  const { app } = await import(`${mainURL}?case=${++cases}`);
  started.push(app);
  await app.ready;
  const root = doc.getElementById('app');
  return { chain, wallet, doc, app, root, text: () => root.visibleText.replace(/\s+/g, ' ') };
}
async function until(predicate, what = 'condition') {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    await new Promise(r => setTimeout(r, 1));
  }
  assert.fail(`Timed out waiting for ${what}`);
}
const byText = (root, tag, text) => find(root, n => n.tagName === tag && n.textContent === text);
const click = node => { assert.ok(node, 'control exists'); node.dispatchEvent(new Event('click')); };

test('production page is static, local and carries the disclosures', async () => {
  const html = await readFile(join(SITE, 'index.html'), 'utf8');
  assert.match(html, /<main id="app"/);
  assert.match(html, /<script type="module" src="\.\/app\/main\.js"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="\.\/app\/style\.css">/);
  assert.match(html, /name="viewport"/);
  for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) assert.match(m[1], /^\.\//, `local relative asset ${m[1]}`);
  for (const phrase of ['Unofficial', 'Sybil', 'pause transfers or seize', 'Eligibility unverified', 'pay the ETH gas']) {
    assert.ok(html.includes(phrase), phrase);
  }
  for (const file of await runtimeFiles()) {
    if (!file.endsWith('.js') || file.includes('/vendor/')) continue;
    const src = await readFile(join(SITE, file), 'utf8');
    assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/, file);
  }
  const app = await readFile(join(SITE, 'app/app.js'), 'utf8');
  assert.doesNotMatch(app, /demo entries|fixture/i, 'no demo roster in production code');
});

test('only http(s) URLs become links', () => {
  assert.equal(safeHref('https://github.com/a/b'), 'https://github.com/a/b');
  assert.equal(safeHref('http://example.org/x?y=1'), 'http://example.org/x?y=1');
  for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', ' javascript:alert(1)', 'data:text/html,x', 'ipfs://cid', '/relative',
    'https://user:pw@example.org/', 'https://exa mple.org', 'https://example.org/‮', 'vbscript:x', '']) {
    assert.equal(safeHref(bad), null, bad);
  }
});

test('missing handoff shows awaiting deployment and disables every send', async () => {
  const h = await boot({ handoff: false });
  assert.match(h.text(), /Awaiting deployment/);
  assert.match(h.text(), /No entries are shown and every transaction button is disabled/);
  assert.equal(findAll(h.root, n => n.tagName === 'li' && n.className === 'entry').length, 0);
  const fieldsets = findAll(h.root, n => n.tagName === 'fieldset');
  assert.equal(fieldsets.length, 12);
  assert.ok(fieldsets.every(f => f.disabled), 'all wallet forms disabled');
  click(byText(h.root, 'button', 'Connect wallet'));
  await until(() => h.app.wallet.getState().account, 'wallet connect');
  assert.ok(findAll(h.root, n => n.tagName === 'fieldset').every(f => f.disabled), 'still disabled with a wallet');
  assert.equal(h.wallet.sends.length, 0);
  h.app.destroy();
});

test('entries list renders submitted text safely with http(s)-only links', async () => {
  const h = await boot();
  const t = h.text();
  assert.match(t, /Base mainnet \(chain 8453\)/);
  assert.match(t, /Safe block 100 /);
  assert.ok(t.includes(ROSTER));
  const cards = findAll(h.root, n => n.tagName === 'li' && n.className === 'entry');
  assert.equal(cards.length, 2);
  assert.ok(cards[0].textContent.includes('Alpha <b>bold</b>'), 'markup shown as text');
  assert.ok(cards[0].textContent.includes('Community'));
  assert.ok(cards[1].textContent.includes('<img src=x onerror=alert(1)>'));
  assert.ok(cards[1].textContent.includes('Programmable'));
  assert.equal(findAll(h.root, n => n.tagName === 'img').length, 0);
  const links = findAll(h.root, n => n.tagName === 'a' && n.href);
  const external = links.filter(a => !a.href.startsWith('#'));
  assert.equal(external.length, 3, 'two links for entry 1, demo only for entry 2');
  for (const a of external) {
    assert.match(a.href, /^https?:\/\//);
    assert.equal(a.rel, 'noopener noreferrer nofollow ugc');
  }
  assert.match(cards[1].textContent, /javascript:alert\(1\) \(not an http\(s\) link/);
  assert.ok(byText(h.root, 'button', 'Details for #1'));
  assert.equal(h.chain.logCalls.length, 0, 'no history before it is requested');
  h.app.destroy();
});

test('empty roster shows an empty state', async () => {
  const h = await boot({ entries: false });
  assert.match(h.text(), /No entries are registered at safe block 100/);
  h.app.destroy();
});

test('detail shows proofs, balances, per-token weights and on-demand history with progress', async () => {
  const h = await boot();
  click(byText(h.root, 'button', 'Details for #1'));
  await until(() => h.app.view.detail?.status === 'ready', 'detail');
  const detail = h.doc.getElementById('detail');
  assert.equal(detail.hidden, false);
  const claims = findAll(detail, n => n.tagName === 'article' && n.className === 'claim');
  assert.equal(claims.length, 2);
  assert.equal(claims[0].getAttribute('data-proof'), 'current');
  assert.match(claims[0].textContent, /owner\(\) returns the entry admin/);
  assert.match(claims[0].textContent, /Claim block40/);
  assert.equal(claims[1].getAttribute('data-proof'), 'stale');
  assert.match(claims[1].textContent, /hasRole/);
  assert.match(claims[1].textContent, /Stale: the stored proof no longer holds/);
  // Balances: raw / 10^8 and balanceOfUI shown separately, zero rows hidden.
  assert.match(claims[0].textContent, /#0 0x0+5000\s*1\.5\s*3/);
  assert.match(claims[0].textContent, /2 listed stocks with a zero balance are hidden/);
  click(find(claims[0], n => n.tagName === 'button' && n.textContent === 'Show all listed stocks'));
  assert.match(claims[0].textContent, /#2 0x0+5002/);
  // Weights: W1 holds 1.00000001 split over 2 same-stock endorsements -> 0.5 with dust; W2 holds 7 of stock #1.
  const weights = find(detail, n => n.className === 'weights');
  const totals = findAll(weights, n => n.tagName === 'li');
  assert.equal(totals.length, 2);
  assert.match(totals[0].textContent, /Stock #0 0x0+5000: 0\.5 balanceOfUI units from 1 endorsement$/);
  assert.match(totals[1].textContent, /Stock #1 0x0+5001: 7 balanceOfUI units/);
  assert.ok(totals.every(li => li.getAttribute('data-complete') === 'true'));
  assert.match(weights.textContent, /0\.00000001/, 'dust shown');
  assert.match(weights.textContent, /never added/);
  // History only on request; progress and halving.
  assert.equal(h.chain.logCalls.length, 0);
  const load = find(claims[0], n => n.tagName === 'button' && n.textContent === 'Load Transfer history');
  click(load);
  assert.equal(load.disabled, true);
  const progress = find(claims[0], n => n.tagName === 'progress');
  assert.equal(progress.hidden, false);
  await until(() => find(claims[0], n => n.className?.startsWith('history-status')), 'history result');
  const panel = find(claims[0], n => n.className === 'history');
  assert.match(panel.textContent, /Complete: every chunk/);
  assert.match(panel.textContent, /blocks 0–100/);
  assert.match(panel.textContent, /2\.5/);
  assert.match(panel.textContent, /incoming/);
  assert.match(panel.textContent, /raw Transfer units \(8 decimals\)/);
  assert.equal(progress.value, progress.max, 'progress reached the full coverage');
  assert.ok(h.chain.logCalls.some(f => BigInt(f.toBlock) - BigInt(f.fromBlock) < 51n), 'failed ranges were halved');
  assert.ok(h.chain.logCalls.every(f => BigInt(f.toBlock) - BigInt(f.fromBlock) < 1000n));
  h.app.destroy();
});

test('history cancel reports missing coverage', async () => {
  const h = await boot();
  await h.app.openDetail(1);
  const detail = h.doc.getElementById('detail');
  const claim = find(detail, n => n.className === 'claim');
  let release;
  h.chain.logGate = new Promise(r => { release = r; });
  click(find(claim, n => n.tagName === 'button' && n.textContent === 'Load Transfer history'));
  const cancel = find(claim, n => n.tagName === 'button' && n.textContent === 'Cancel history');
  await until(() => !cancel.hidden && h.chain.logCalls.length === 0, 'scan started');
  click(cancel);
  release();
  await until(() => find(claim, n => n.className?.startsWith('history-status')), 'cancel result');
  assert.match(claim.textContent, /Cancelled: the scan stopped early/);
  assert.match(claim.textContent, /Missing coverage \(\d+\)/);
  assert.equal(cancel.hidden, true);
  h.app.destroy();
});

test('register write: review, wallet send, pending safe inclusion, then confirmed refresh', async () => {
  const h = await boot();
  const actions = h.doc.getElementById('actions');
  click(byText(actions, 'button', 'Connect wallet'));
  const details = find(actions, n => n.tagName === 'details' && n.children[0]?.textContent === 'Register entry');
  const form = details.children[1];
  const fieldset = form.children[0];
  await until(() => !fieldset.disabled, 'forms enabled on Base');
  const set = (name, value) => { find(form, n => n.name === name).value = value; };
  set('name', 'Gamma'); set('repoURL', 'https://github.com/example/gamma'); set('demoXURL', 'https://x.com/example/status/3'); set('track', '1');
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  await until(() => h.app.wallet.getState().phase === 'review' && !h.app.wallet.getState().busy, 'review');
  assert.match(actions.textContent, /You pay ETH gas/);
  assert.equal(h.wallet.sends.length, 0, 'nothing sent before explicit submit');
  click(byText(actions, 'button', 'Submit in wallet'));
  await until(() => h.app.wallet.getState().phase === 'pending', 'pending');
  assert.equal(h.wallet.sends.length, 1);
  const sent = h.wallet.sends[0];
  assert.equal(sent.to.toLowerCase(), ROSTER);
  assert.ok(!sent.value || BigInt(sent.value) === 0n, 'zero value');
  assert.deepEqual([...rosterCodec.decodeFunctionData('register', sent.data)].map(String),
    ['Gamma', 'https://github.com/example/gamma', 'https://x.com/example/status/3', '1']);
  // Receipt mined at block 102 while the safe head is still 100: pending safe inclusion.
  h.chain.receipt = { status: '0x1', transactionHash: TX, blockNumber: q(102), blockHash: blockHash(102) };
  h.chain.entries.push({ name: 'Gamma', repoURL: 'https://github.com/example/gamma', demoXURL: 'https://x.com/example/status/3', track: 1n, admin: ADMIN, pendingAdmin: addr(0), visibleFrom: 102n });
  click(byText(actions, 'button', 'Check transaction'));
  await until(() => h.app.wallet.getState().phase === 'refreshing' && !h.app.wallet.getState().checking, 'pending safe inclusion');
  assert.match(actions.textContent, /Waiting for a new safe read/);
  assert.equal(findAll(h.root, n => n.tagName === 'li' && n.className === 'entry').length, 2, 'unsafe data is not shown yet');
  // Safe head reaches the receipt block: confirmed and the list refreshes.
  h.chain.number = 102n;
  click(byText(actions, 'button', 'Check transaction'));
  await until(() => h.app.wallet.getState().phase === 'confirmed', 'confirmed');
  assert.match(actions.textContent, /Confirmed and refreshed at safe block 102/);
  assert.match(h.text(), /Safe block 102 /);
  const cards = findAll(h.root, n => n.tagName === 'li' && n.className === 'entry');
  assert.equal(cards.length, 3);
  assert.ok(cards[2].textContent.includes('Gamma'));
  h.app.destroy();
});

test('static export contains only runtime assets and works at an IPFS-style path', async () => {
  const scratch = new URL('../../test/scratch/', import.meta.url);
  await mkdir(scratch, { recursive: true });
  const base = await mkdtemp(fileURLToPath(new URL('roster-export-', scratch)));
  try {
    const out = join(base, 'ipfs', 'bafybeigdyrztestcid');
    const { files, release } = await exportSite(out);
    assert.equal(release, null);
    const listed = [];
    const walk = async (dir, prefix = '') => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        if (e.isDirectory()) await walk(join(dir, e.name), prefix + e.name + '/');
        else listed.push(prefix + e.name);
      }
    };
    await walk(out);
    assert.deepEqual(listed.sort(), files);
    for (const f of files) {
      assert.doesNotMatch(f, /test|fixture|package\.json|imd-deployment/, f);
      if (f.endsWith('README.md')) assert.match(f, /\/vendor\/README\.md$/);
    }
    for (const needed of ['index.html', 'app/main.js', 'app/app.js', 'app/style.css', 'binding/index.js', 'entries/index.js', 'history/index.js', 'wallet/index.js', 'wallet/vendor/coinbase.js']) {
      assert.ok(files.includes(needed), needed);
    }
    // The exported copy loads and requests the handoff beside its own index.html.
    const h = await boot({ handoff: false }, pathToFileURL(join(out, 'app', 'main.js')).href);
    assert.match(h.text(), /Awaiting deployment/);
    assert.equal(h.chain.assetRequests[0], pathToFileURL(join(out, 'imd-deployment.json')).href);
    h.app.destroy();
    // A release handoff is copied with its ABI file when supplied.
    const rel = join(base, 'release');
    await mkdir(rel);
    await writeFile(join(rel, 'imd-deployment.json'), JSON.stringify({ contracts: [{ abiPath: 'abi/SeasonRoster.json' }] }));
    await mkdir(join(rel, 'abi'));
    await writeFile(join(rel, 'abi', 'SeasonRoster.json'), '[]');
    const second = await exportSite(join(base, 'out2'), { handoff: join(rel, 'imd-deployment.json') });
    assert.deepEqual(second.release, ['imd-deployment.json', 'abi/SeasonRoster.json']);
    await assert.rejects(exportSite(join(base, 'out2')), /not empty/);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('paused roster and failed endorser reads are labelled unavailable and partial, never zero', async () => {
  const h = await boot({ paused: true, failUI: W2 });
  assert.match(h.text(), /Paused until .*register, claim and endorse are blocked/);
  assert.match(h.text(), /Pause budget used 3600 of 604800 seconds/);
  await h.app.openDetail(1);
  const detail = h.doc.getElementById('detail');
  const claims = findAll(detail, n => n.tagName === 'article' && n.className === 'claim');
  assert.ok(claims.every(c => c.getAttribute('data-proof') === 'unavailable'), 'paused: exact recheck unavailable, not stale');
  assert.match(claims[0].textContent, /the roster is paused/);
  const weights = find(detail, n => n.className === 'weights');
  const totals = findAll(weights, n => n.tagName === 'li');
  assert.equal(totals[0].getAttribute('data-complete'), 'true');
  assert.equal(totals[1].getAttribute('data-complete'), 'false');
  assert.match(totals[1].textContent, /0 balanceOfUI units from 1 endorsement · partial: 1 unreadable endorsement not counted/);
  assert.match(weights.textContent, /unavailable \(RPC_UNAVAILABLE\); not counted/);
});
