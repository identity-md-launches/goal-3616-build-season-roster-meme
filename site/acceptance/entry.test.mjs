import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { exportSite } from '../app/export.mjs';
import { createDocument, find, findAll } from '../app/test-dom.mjs';
import { ROSTER_ABI, RPC_URLS } from '../binding/index.js';
import { Interface } from '../binding/vendor/ethers.js';
import { admin, firstBlock, handoff, hash, hostile, initialBlock, makeChain, outsider, q, roster, stocks, txHash } from './fixture.mjs';
import { writes } from './write-cases.mjs';

const scratch = new URL('../../test/scratch/roster-audit/', import.meta.url);

async function boot(t, { clean = false, ...overrides } = {}) {
  const dir = await mkdir(scratch, { recursive: true }).then(() => mkdtemp(fileURLToPath(new URL('dom-', scratch))));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const out = join(dir, 'ipfs', 'test');
  const deployment = join(dir, 'imd-deployment.json');
  if (!clean) {
    await writeFile(deployment, JSON.stringify(handoff));
    await writeFile(join(dir, 'abi.json'), JSON.stringify(ROSTER_ABI));
  }
  await exportSite(out, clean ? {} : { handoff: deployment });
  const chain = Object.assign(makeChain(), overrides);
  const errors = [];
  const wallet = Object.assign(new EventEmitter(), {
    account: admin, reject: false, sends: [],
    async request({ method, params }) {
      if (['eth_requestAccounts', 'eth_accounts'].includes(method)) return [this.account];
      if (method === 'eth_chainId') return '0x2105';
      assert.equal(method, 'eth_sendTransaction');
      this.sends.push(params[0]);
      if (this.reject) throw Object.assign(new Error('rejected'), { code: 4001 });
      return txHash;
    },
  });
  const document = createDocument({ ethereum: wallet });
  const previous = { fetch: globalThis.fetch, document: globalThis.document };
  globalThis.document = document;
  globalThis.fetch = async (input, options) => {
    const url = new URL(input);
    if (url.protocol === 'file:' && fileURLToPath(url).startsWith(out + '/')) {
      try { return Response.json(JSON.parse(await readFile(url, 'utf8'))); }
      catch (err) {
        if (err.code === 'ENOENT') return new Response(null, { status: 404 });
        throw err;
      }
    }
    try {
      assert.ok(RPC_URLS.includes(url.origin) && url.pathname === '/');
      assert.equal(options.method, 'POST');
      const { id, method, params } = JSON.parse(options.body);
      const result = chain.rpc(url.origin, method, params);
      return Response.json({ jsonrpc: '2.0', id, ...(result?.error ? result : { result }) });
    } catch (error) {
      errors.push(error.message);
      throw error;
    }
  };
  t.after(() => { Object.assign(globalThis, previous); assert.deepEqual(errors, []); });
  const { app } = await import(pathToFileURL(join(out, 'app', 'main.js')));
  t.after(() => app.destroy());
  await app.ready;
  assert.equal(app.view.status, clean ? 'awaiting' : 'ready', document.getElementById('app').visibleText);
  return { app, chain, wallet, root: document.getElementById('app') };
}

async function until(fn, label) {
  const stop = performance.now() + 5000;
  while (performance.now() < stop) {
    if (fn()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail('Timed out waiting for ' + label);
}
const button = (root, label) => find(root, n => n.tagName === 'button' && n.textContent === label);
function click(root, label) {
  const item = button(root, label);
  assert.ok(item, label);
  item.click();
}
const walletState = (h, phase) => until(() => {
  const current = h.app.wallet.getState();
  return current.phase === phase && !current.checking && (phase === 'pending' || !current.busy || phase === 'refreshing');
}, phase);
async function connect(h) {
  click(h.root, 'Connect wallet');
  await until(() => h.app.wallet.getState().account === h.wallet.account, 'wallet connection');
}
function prepare(h, [title, , fields]) {
  const summary = find(h.root, n => n.tagName === 'summary' && n.textContent === title);
  const form = find(summary.parentNode, n => n.tagName === 'form');
  assert.equal(form.children[0].disabled, false);
  for (const [name, value] of Object.entries(fields)) find(form, n => n.name === name).value = value;
  form.dispatchEvent(new Event('submit', { cancelable: true }));
}

test('all twelve exported forms review and send expected calldata and handle rejection', async t => {
  const h = await boot(t);
  await connect(h);
  for (const spec of writes) {
    const [title, signature, , args, sender = admin, paused = false] = spec;
    h.chain.paused = paused;
    h.wallet.account = sender;
    h.wallet.emit('accountsChanged', [sender]);
    const before = h.wallet.sends.length;
    prepare(h, spec);
    await walletState(h, 'review');
    assert.equal(h.wallet.sends.length, before, title);
    h.wallet.reject = true;
    click(h.root, 'Submit in wallet');
    await walletState(h, 'error');
    assert.match(h.app.wallet.getState().message, /Request rejected in the wallet/);
    assert.equal(h.wallet.sends.length, before + 1);
    const abi = new Interface(['function ' + signature]);
    assert.deepEqual(h.wallet.sends.at(-1), {
      from: sender, to: roster, value: '0x0', chainId: '0x2105', data: abi.encodeFunctionData(signature, args),
    });
  }
});

test('exported forms gate roles and pause at review', async t => {
  const h = await boot(t, { paused: true });
  await connect(h);
  for (const i of [0, 4, 6]) {
    prepare(h, writes[i]);
    await walletState(h, 'error');
    assert.match(h.app.wallet.getState().message, /roster is paused/);
  }
  h.wallet.account = outsider;
  h.wallet.emit('accountsChanged', [outsider]);
  for (const [i, reason] of [[1, /entry admin/], [3, /nominated entry admin/], [9, /roster owner/], [11, /nominated roster owner/]]) {
    prepare(h, writes[i]);
    await walletState(h, 'error');
    assert.match(h.app.wallet.getState().message, reason);
  }
  assert.deepEqual(h.wallet.sends, []);
});

test('the clean export stays empty and disables all twelve forms after wallet connection', async t => {
  const h = await boot(t, { clean: true });
  await connect(h);
  assert.match(h.root.visibleText, /Awaiting deployment/);
  const fieldsets = findAll(h.root, n => n.tagName === 'fieldset');
  assert.equal(fieldsets.length, 12);
  assert.ok(fieldsets.every(f => f.disabled));
  assert.equal(findAll(h.root, n => n.className === 'entry').length, 0);
  assert.deepEqual(h.chain.trace, []);
  assert.deepEqual(h.wallet.sends, []);
});

test('exported detail and history use one safe block with failover, weights and gaps', async t => {
  const { app, root, chain } = await boot(t, { primaryDown: true });
  const entries = findAll(root, n => n.className === 'entry');
  assert.equal(entries.length, 20);
  assert.ok(entries[0].visibleText.includes(hostile));
  assert.equal(findAll(entries[0], n => n.tagName === 'img' || n.href?.startsWith('javascript:')).length, 0);
  assert.equal(chain.trace.filter(request => request.method === 'eth_getLogs').length, 0);
  click(root, 'Details for #1');
  await until(() => app.view.detail?.status === 'ready', 'detail');
  const claims = findAll(root, n => n.className === 'claim');
  assert.deepEqual(claims.map(c => c.getAttribute('data-proof')), ['current', 'stale', 'unavailable']);
  for (const claim of claims) {
    click(claim, 'Show all listed stocks');
    for (const stock of stocks) assert.ok(claim.visibleText.toLowerCase().includes(stock));
  }
  const balances = find(claims[0], n => n.className === 'balances');
  const rows = findAll(balances, n => n.tagName === 'tbody')[0].children;
  assert.equal(rows.length, stocks.length);
  assert.equal(rows[0].children[1].textContent, '1.5');
  assert.equal(rows[0].children[2].textContent, '3');
  assert.match(rows[2].children[2].textContent, /unavailable/);
  const weights = find(root, n => n.className === 'weights').visibleText.replace(/\s+/g, ' ');
  assert.match(weights, /0\.5 balanceOfUI units from 1 endorsement/);
  assert.match(weights, /7 balanceOfUI units from 1 endorsement/);
  assert.match(weights, /partial: 1 unreadable endorsement/);
  assert.match(weights, /0\.00000001/);
  click(claims[0], 'Load Transfer history');
  await until(() => find(claims[0], n => n.className === 'history-status history-partial'), 'history');
  const panel = find(claims[0], n => n.className === 'history').visibleText.replace(/\s+/g, ' ');
  assert.match(panel, /Window 100001–200000: scanned 599998 of 600000/);
  assert.match(panel, /Missing coverage \(2\)/);
  assert.match(panel, /1 transfers, amounts in raw Transfer units/);
  assert.match(panel, / self .* 2\.5 /);
  const ranges = chain.trace.filter(r => r.method === 'eth_getLogs').map(r => r.params[0]);
  console.log('History RPC trace: ' + ranges.length + ' eth_getLogs requests including retries');
  assert.ok(ranges.every(r => BigInt(r.fromBlock) >= firstBlock && BigInt(r.toBlock) <= initialBlock &&
    BigInt(r.toBlock) - BigInt(r.fromBlock) < 1000n));
  for (const width of [1n, 500n, 1000n]) assert.ok(ranges.some(r => BigInt(r.toBlock) - BigInt(r.fromBlock) + 1n === width));
  for (const method of ['eth_call', 'eth_getCode']) {
    assert.ok(chain.trace.filter(r => r.method === method).every(r => r.params[1] === q(initialBlock)));
  }
  assert.equal(chain.trace.filter(r => r.params[0] === 'safe').length, 1);
  assert.ok(chain.trace.some(r => r.method === 'eth_call' && r.url === RPC_URLS[0]));
  assert.ok(chain.trace.some(r => r.method === 'eth_call' && r.url === RPC_URLS[1]));
  assert.ok(chain.trace.filter(r => r.block).every(r => r.block.hash === hash(initialBlock)));
  chain.fork = true;
  click(root, 'Details for #1');
  await until(() => app.view.snapshot?.hash === hash(initialBlock + 1000000n) &&
    app.view.detail?.status === 'ready', 'fork replacement');
  assert.equal(chain.trace.filter(r => r.params[0] === 'safe').length, 2);
});

for (const fork of [false, true]) test(fork ? 'known defect: exported wallet confirms a cached orphaned receipt' :
  'exported wallet waits for safe inclusion and refreshes the roster', async t => {
  const h = await boot(t);
  await connect(h);
  prepare(h, writes[0]);
  await walletState(h, 'review');
  click(h.root, 'Submit in wallet');
  await walletState(h, 'pending');
  const receiptBlock = initialBlock + 2n;
  h.chain.receipt = { status: '0x1', transactionHash: txHash, blockNumber: q(receiptBlock), blockHash: hash(receiptBlock) };
  click(h.root, 'Check transaction');
  await walletState(h, 'refreshing');
  assert.match(h.app.wallet.getState().message, /Waiting for a new safe read/);
  h.chain.fork = fork;
  h.chain.number = receiptBlock;
  if (fork) h.chain.receipt = null;
  click(h.root, 'Check transaction');
  await walletState(h, 'confirmed');
  assert.equal(h.app.view.snapshot.hash, hash(receiptBlock + (fork ? 1000000n : 0n)));
  assert.equal(h.chain.trace.filter(r => r.method === 'eth_getTransactionReceipt').length, 1);
});

test('known defect: wallet submits a reviewed action after its safe block changes', async t => {
  const h = await boot(t);
  await connect(h);
  prepare(h, writes[1]);
  await walletState(h, 'review');
  h.chain.fork = true;
  const before = h.chain.trace.length;
  click(h.root, 'Submit in wallet');
  await walletState(h, 'pending');
  assert.equal(h.wallet.sends.length, 1);
  assert.equal(h.chain.trace.length, before, 'no public RPC check between review and send');
});
