import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { exportSite } from '../app/export.mjs';
import { ROSTER_ABI, RPC_URLS } from '../binding/index.js';
import { Interface, id } from '../binding/vendor/ethers.js';
import { admin, firstBlock, handoff, hash, hostile, initialBlock, makeChain,
  outsider, q, roster, stocks, txHash } from './fixture.mjs';
import { writes } from './write-cases.mjs';
import { serve } from './serve.mjs';

const scratch = new URL('../../test/scratch/roster-audit/', import.meta.url);
const automation = new URL('node_modules/playwright-core/index.mjs', scratch);
const binary = new URL('chrome-headless-shell-linux64/chrome-headless-shell', scratch);
const hasBrowser = await Promise.all([access(automation), access(binary)]).then(() => true, () => false);
const browserTest = (name, fn) => test(name, {
  skip: hasBrowser ? false : 'Chromium dependencies absent; see site/acceptance/README.md',
  timeout: 120000,
}, fn);

let browser, server, origin, folder;
test.before(async () => {
  if (!hasBrowser) return;
  await mkdir(scratch, { recursive: true });
  folder = await mkdtemp(fileURLToPath(new URL('browser-', scratch)));
  const input = join(folder, 'input');
  await mkdir(input);
  const deployment = join(input, 'imd-deployment.json');
  await writeFile(deployment, JSON.stringify(handoff));
  await writeFile(join(input, 'abi.json'), JSON.stringify(ROSTER_ABI));
  const root = join(folder, 'static');
  await exportSite(join(root, 'ipfs', 'fixture'), { handoff: deployment });
  await exportSite(join(root, 'ipfs', 'clean'));
  server = await serve(root);
  origin = server.origin;
  const executablePath = fileURLToPath(binary);
  const tempDirectory = os.tmpdir;
  // Playwright creates its browser profile and artifacts before starting Chromium.
  os.tmpdir = () => folder;
  try {
    const { chromium } = await import(automation.href);
    browser = await chromium.launch({ executablePath, headless: true,
      env: { TMPDIR: folder },
      args: ['--disable-gpu', '--disable-dev-shm-usage', '--no-zygote',
        '--disable-background-networking', '--enable-logging=stderr'],
    });
  } finally { os.tmpdir = tempDirectory; }
  console.log('Acceptance browser: Chromium ' + browser.version());
});

test.after(async () => {
  try {
    await browser?.close();
    await server?.close();
  } finally { if (folder) await rm(folder, { recursive: true, force: true }); }
});

async function boot(t, width = 1440, { clean = false, ...overrides } = {}) {
  const chain = Object.assign(makeChain(), overrides);
  const requests = [];
  const wallet = { account: admin, chainId: '0x2105', reject: false };
  const faults = [];
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
  ctx.setDefaultTimeout(15000);
  t.after(async () => { await ctx.close(); assert.deepEqual(faults, []); });
  await ctx.exposeBinding('fixtureWalletRequest', (_source, method, params) => {
    requests.push({ method, params });
    switch (method) {
      case 'eth_accounts': case 'eth_requestAccounts': return [wallet.account];
      case 'eth_chainId': return wallet.chainId;
      case 'wallet_switchEthereumChain':
        assert.deepEqual(params, [{ chainId: '0x2105' }]);
        wallet.chainId = '0x2105';
        return null;
      case 'eth_sendTransaction': return wallet.reject ? null : txHash;
      default: faults.push('Unexpected wallet method ' + method); return null;
    }
  });
  await ctx.addInitScript(() => {
    const events = new Map();
    window.ethereum = {
      on: (name, fn) => events.set(name, fn),
      removeListener: (name, fn) => { if (events.get(name) === fn) events.delete(name); },
      request: async ({ method, params }) => {
        const result = await window.fixtureWalletRequest(method, params ?? []);
        if (method === 'eth_sendTransaction' && result === null) {
          throw Object.assign(new Error('rejected'), { code: 4001 });
        }
        return result;
      },
    };
    window.fixtureEmit = (name, value) => events.get(name)?.(value);
  });
  await ctx.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === origin) return route.continue();
    if (!RPC_URLS.includes(url.origin) || url.pathname !== '/') {
      faults.push('Unexpected outbound request ' + url);
      return route.abort();
    }
    const headers = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'content-type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    try {
      assert.equal(req.method(), 'POST');
      const { id, method, params } = req.postDataJSON();
      const result = chain.rpc(url.origin, method, params);
      await route.fulfill({ headers, json: { jsonrpc: '2.0', id, ...(result?.error ? result : { result }) } });
    } catch (error) {
      faults.push(error.message);
      await route.abort();
    }
  });
  const page = await ctx.newPage();
  page.on('pageerror', err => faults.push(err.message));
  page.on('dialog', async dialog => { faults.push('Unexpected dialog'); await dialog.dismiss(); });
  await page.goto(origin + '/ipfs/' + (clean ? 'clean' : 'fixture') + '/');
  await shown(page.getByText(clean ? /Awaiting deployment/ : new RegExp(hash(initialBlock))).first());
  return {
    page, wallet, chain, connect: () => button(page, 'Connect wallet').click(),
    sends: () => requests.filter(item => item.method === 'eth_sendTransaction').map(item => item.params[0]),
  };
}

const button = (where, name) => where.getByRole('button', { name, exact: true });
const shown = selector => selector.waitFor({ state: 'visible' });
const state = (page, phase) => shown(page.locator('[data-phase="' + phase + '"]'));
const text = selector => selector.innerText();
async function fits(page, width) {
  const metrics = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth, document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  assert.deepEqual(metrics, { viewport: width, document: width, body: width });
}

async function prepare(page, [title, , fields]) {
  const summary = page.getByText(title, { exact: true }).and(page.locator('summary'));
  if (!await summary.evaluate(el => el.parentElement.open)) await summary.click();
  const form = summary.locator('..').locator('form');
  for (const [name, value] of Object.entries(fields)) {
    const input = form.locator('[name="' + name + '"]');
    if (await input.evaluate(el => el.tagName === 'SELECT')) await input.selectOption(value);
    else await input.fill(value);
  }
  await button(form, 'Review · ' + title).click();
}

function checkPin(trace, number, expectedHash) {
  const reads = trace.filter(r => ['eth_getCode', 'eth_call', 'eth_getLogs'].includes(r.method));
  assert.ok(reads.length);
  for (const read of reads) {
    if (read.method !== 'eth_getLogs') assert.equal(read.params[1], q(number));
    const checks = trace.filter(row => row.url === read.url && row.params[0] === q(number) && row.block);
    assert.ok(checks.length >= 2, 'block hash checked on the read endpoint');
    assert.ok(checks.every(row => row.block.hash === expectedHash));
  }
  assert.equal(trace.filter(r => r.params[0] === 'safe').length, 1);
}

for (const width of [320, 390, 1440]) {
  browserTest('production entry, proof states, balances and weights at ' + width + ' px', async t => {
    const { page, chain } = await boot(t, width);
    assert.equal(await page.locator('.entry').count(), 20);
    const first = page.locator('.entry').first();
    assert.ok((await text(first)).includes(hostile));
    assert.equal(await first.locator('img').count(), 0);
    assert.equal(await first.locator('a[href^="javascript:"]').count(), 0);
    assert.match(await text(first), /javascript:alert/);
    const disclosure = await text(page.locator('.disclosures'));
    for (const phrase of [/Unofficial/, /Sybil risk/, /pause transfers or seize/, /Eligibility unverified/]) {
      assert.match(disclosure, phrase);
    }
    await button(page, 'Details for #1').click();
    await shown(page.locator('.weights'));
    assert.equal(await page.locator('.entry').count(), 20);
    assert.ok(!(await text(page.locator('#app'))).includes('Details for #21'));
    assert.deepEqual(await page.locator('.claim').evaluateAll(cards => cards.map(c => c.dataset.proof)),
      ['current', 'stale', 'unavailable']);
    const claims = page.locator('.claim');
    for (const card of await claims.all()) {
      await button(card, 'Show all listed stocks').click();
      assert.equal(await card.locator('.balances tbody tr').count(), stocks.length);
    }
    assert.deepEqual(await claims.first().locator('.balances tbody tr').first().locator('td').allTextContents().then(cells => cells.map(c => c.toLowerCase())),
      ['#0 ' + stocks[0], '1.5', '3']);
    assert.match(await text(claims.first().locator('.balances')), /unavailable/);
    const totals = await page.locator('.weights li[data-complete]').allTextContents();
    assert.equal(totals.length, 3);
    assert.match(totals[0], /0\.5 balanceOfUI units from 1 endorsement/);
    assert.match(totals[1], /7 balanceOfUI units from 1 endorsement/);
    assert.match(totals[2], /partial: 1 unreadable endorsement not counted/);
    assert.match(await text(page.locator('.weights')), /0\.00000001/);
    assert.equal(chain.trace.filter(r => r.method === 'eth_getLogs').length, 0);
    checkPin(chain.trace, initialBlock, hash(initialBlock));
    await fits(page, width);
  });
}

browserTest('on-demand history preserves window, chunks, deduplication and gaps', async t => {
  const { page, chain } = await boot(t, 320);
  await button(page, 'Details for #1').click();
  const history = page.locator('.claim').first().locator('.history');
  await button(history, 'Load Transfer history').click();
  await shown(history.locator('.history-partial'));
  assert.match(await text(history), /Window 100001–200000: scanned 599998 of 600000/);
  assert.match(await text(history), /Missing coverage \(2\)/);
  assert.equal(await history.locator('tbody tr').count(), 1);
  assert.deepEqual(await history.locator('tbody tr td').allTextContents().then(c => [c[0], c[2], c[4]]),
    ['100050', 'self', '2.5']);
  const logs = chain.trace.filter(r => r.method === 'eth_getLogs').map(r => r.params[0]);
  const widths = logs.map(r => BigInt(r.toBlock) - BigInt(r.fromBlock) + 1n);
  assert.ok(widths.includes(1000n) && widths.includes(500n) && widths.includes(1n));
  assert.ok(logs.every(r => BigInt(r.fromBlock) >= firstBlock && BigInt(r.toBlock) <= initialBlock));
  assert.equal(BigInt(logs[0].fromBlock), firstBlock);
  assert.ok(logs.some(r => BigInt(r.toBlock) === initialBlock));
  assert.ok(widths.every(n => n >= 1n && n <= 1000n));
  checkPin(chain.trace, initialBlock, hash(initialBlock));
  await fits(page, 320);
  console.log('History RPC trace: ' + logs.length + ' eth_getLogs requests including retries');
});

browserTest('all twelve real forms encode their independent selector, calldata and destination', async t => {
  const { page, wallet, chain, connect, sends } = await boot(t);
  await connect();
  for (const spec of writes) {
    const [title, signature, , args, sender = admin, paused = false] = spec;
    wallet.account = sender;
    chain.paused = paused;
    await page.evaluate(account => window.fixtureEmit('accountsChanged', [account]), sender);
    const before = sends().length;
    await prepare(page, spec);
    await state(page, 'review');
    assert.equal(sends().length, before, title);
    wallet.reject = true; // Exercise the real send request without creating 12 fake pending receipts.
    await button(page, 'Submit in wallet').click();
    await shown(page.getByText('Request rejected in the wallet.', { exact: true }));
    assert.equal(sends().length, before + 1);
    const fragment = new Interface(['function ' + signature]);
    assert.deepEqual(sends().at(-1), {
      from: sender, to: roster, value: '0x0', chainId: '0x2105',
      data: fragment.encodeFunctionData(signature, args),
    });
    assert.equal(sends().at(-1).data.slice(0, 10), id(signature).slice(0, 10));
  }
  checkPin(chain.trace, initialBlock, hash(initialBlock));
});

browserTest('role, pause, network and missing-handoff restrictions block sends', async t => {
  const live = await boot(t, 390);
  await live.connect();
  live.wallet.account = outsider;
  await live.page.evaluate(account => window.fixtureEmit('accountsChanged', [account]), outsider);
  for (const [i, message] of [[1, /Only the entry admin/], [3, /Only the nominated entry admin/],
    [8, /Only the roster owner/], [11, /Only the nominated roster owner/]]) {
    await prepare(live.page, writes[i]);
    await shown(live.page.getByText(message));
  }
  live.wallet.account = admin;
  await live.page.evaluate(account => window.fixtureEmit('accountsChanged', [account]), admin);
  live.chain.paused = true;
  for (const i of [0, 4, 6]) {
    await prepare(live.page, writes[i]);
    await shown(live.page.getByText('The roster is paused.', { exact: true }));
  }
  await prepare(live.page, writes[1]);
  await state(live.page, 'review');
  await button(live.page, 'Cancel review').click();
  await live.page.evaluate(() => window.fixtureEmit('chainChanged', '0x1'));
  assert.equal(await live.page.locator('fieldset:disabled').count(), 12);
  assert.deepEqual(live.sends(), []);
  const clean = await boot(t, 320, { clean: true });
  await clean.connect();
  await shown(button(clean.page, 'Reconnect wallet'));
  assert.equal(await clean.page.locator('fieldset:disabled').count(), 12);
  assert.equal(await clean.page.locator('.entry').count(), 0);
  assert.equal(clean.chain.trace.length, 0);
  assert.deepEqual(clean.sends(), []);
  await fits(clean.page, 320);
});

browserTest('read failover holds the snapshot, then a changed hash replaces it', async t => {
  const { page, chain } = await boot(t, 390, { primaryDown: true });
  assert.ok(chain.trace.some(r => r.method === 'eth_call' && r.url === RPC_URLS[0]));
  assert.ok(chain.trace.some(r => r.method === 'eth_call' && r.url === RPC_URLS[1]));
  checkPin(chain.trace, initialBlock, hash(initialBlock));
  chain.fork = true;
  await button(page, 'Details for #1').click();
  await shown(page.getByText(new RegExp(hash(initialBlock + 1000000n))));
  await shown(page.locator('.weights'));
  assert.equal(chain.trace.filter(r => r.params[0] === 'safe').length, 2);
});

for (const fork of [false, true]) {
  browserTest(fork ? 'orphaned receipt stays pending' :
    'receipt waits for safe inclusion and then refreshes', async t => {
    const { page, chain, connect, sends } = await boot(t);
    await connect();
    await prepare(page, writes[0]);
    await state(page, 'review');
    await button(page, 'Submit in wallet').click();
    await state(page, 'pending');
    assert.equal(sends().length, 1);
    const receiptBlock = initialBlock + 2n;
    chain.receipt = { status: '0x1', transactionHash: txHash, blockNumber: q(receiptBlock), blockHash: hash(receiptBlock) };
    await button(page, 'Check transaction').click();
    await shown(page.getByText(/Waiting for a new safe read/));
    const check = button(page, 'Check transaction');
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some(
      item => item.textContent === 'Check transaction' && !item.disabled));
    assert.equal(await page.locator('[data-phase="confirmed"]').count(), 0);
    if (fork) {
      chain.fork = true;
      chain.receipt = null; // The public RPC would now report the transaction missing.
    }
    chain.number = receiptBlock;
    await check.click();
    if (fork) await state(page, 'pending');
    else await shown(page.getByText(/Confirmed and refreshed at safe block 200002/));
    const actualHash = hash(fork ? initialBlock : receiptBlock);
    await shown(page.getByText(new RegExp(actualHash)));
    if (fork) {
      assert.notEqual(actualHash, hash(receiptBlock + 1000000n));
      assert.equal(chain.trace.filter(r => r.method === 'eth_getTransactionReceipt').length, 2);
      assert.equal(sends().length, 1);
    }
  });
}

browserTest('changed reviewed safe block prevents wallet submission', async t => {
  const { page, chain, connect, sends } = await boot(t);
  await connect();
  await prepare(page, writes[1]);
  await state(page, 'review');
  chain.fork = true;
  await button(page, 'Submit in wallet').click();
  await state(page, 'error');
  assert.equal(sends().length, 0);
});
