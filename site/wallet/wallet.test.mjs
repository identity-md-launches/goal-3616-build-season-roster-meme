import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createBinding, ROSTER_ABI, rosterCodec, stockCodec } from '../binding/index.js';
import { createWalletSession, mountWallet } from './index.js';

const fixtures = JSON.parse(await readFile(new URL('../binding/fixtures/roundtrips.json', import.meta.url)));
const { a, b, name, repo, demo } = fixtures;
const roster = '0x' + 'ab'.repeat(20);
const zero = '0x' + '00'.repeat(20);
const hash = '0x' + '12'.repeat(32);
const blockHash = '0x' + '34'.repeat(32);
const quantity = value => '0x' + value.toString(16);
const base = '0x2105';
const fields = { name, repoURL: repo, demoXURL: demo, track: '2' };
const rejected = Object.assign(new Error('Rejected'), { code: 4001 });
const receipt = (status, number = 102n) => ({ status, transactionHash: hash, blockNumber: quantity(number), blockHash });

class FakeWallet extends EventEmitter {
  account = a;
  chain = base;
  requests = [];
  sends = [];
  failure = null;
  accountHook = null;
  async request(request) {
    this.requests.push(request);
    switch (request.method) {
      case 'eth_requestAccounts': return this.account ? [this.account] : [];
      case 'eth_accounts':
        await this.accountHook?.();
        return this.account ? [this.account] : [];
      case 'eth_chainId': return this.chain;
      case 'wallet_switchEthereumChain':
        assert.deepEqual(request.params, [{ chainId: base }]);
        this.setChain(base);
        return null;
      case 'eth_sendTransaction':
        this.sends.push(request.params[0]);
        if (this.failure) throw this.failure;
        return hash;
      default: assert.fail('Unexpected wallet method ' + request.method);
    }
  }
  setAccount(next) {
    this.account = next;
    this.emit('accountsChanged', next ? [next] : []);
  }
  setChain(next) {
    this.chain = next;
    this.emit('chainChanged', next);
  }
}

function fixture({ missing = false, paused = false, endorsed = [], balance = 1n } = {}) {
  const wallet = new FakeWallet();
  const chain = {
    number: 100n, timestamp: 1000n, owner: a, pendingOwner: b, admin: a, pendingAdmin: b,
    pausedUntil: paused ? 1100n : 0n, pauseBudgetUsed: 0n, endorsed, balance,
  };
  const stocks = Array.from({ length: 445 }, (_, i) => '0x' + (10000 + i).toString(16).padStart(40, '0'));
  const read = {
    owner: () => [chain.owner],
    pendingOwner: () => [chain.pendingOwner],
    entryCount: () => [10n],
    entry: () => [[name, repo, demo, 2n, chain.admin, chain.pendingAdmin]],
    contractsOf: () => [[a], [1n], [90n]],
    entryOf: () => [7n, 1n, 90n],
    endorsementsOf: () => [chain.endorsed, chain.endorsed.map(() => 444n)],
    stockTokens: () => [stocks],
    pausedUntil: () => [chain.pausedUntil],
    pauseBudgetUsed: () => [chain.pauseBudgetUsed],
  };
  const binding = createBinding({
    baseURL: 'https://fixture.invalid/',
    fetch: async url => {
      const path = new URL(url).pathname;
      if (path === '/roster.json') return { ok: true, json: async () => ROSTER_ABI };
      assert.equal(path, '/imd-deployment.json');
      if (missing) return { ok: false, status: 404 };
      return { ok: true, json: async () => ({
        version: 1, chainId: 8453, launchId: 'b7b649e0-f786-4a61-a46f-a2f291d8ff6b',
        sourceCommit: 'ab'.repeat(20), attestationHash: '56'.repeat(32),
        contracts: [{ name: 'SeasonRoster', address: roster, abiPath: 'roster.json', abiHash: fixtures.abiHash }],
      }) };
    },
    transport: async (_url, method, params) => {
      switch (method) {
        case 'eth_chainId': return base;
        case 'eth_getBlockByNumber':
          return { number: params[0] === 'safe' ? quantity(chain.number) : params[0], hash: blockHash, timestamp: quantity(chain.timestamp) };
        case 'eth_getCode': return '0x6080';
        case 'eth_call': {
          const [tx, block] = params;
          assert.equal(block, quantity(chain.number));
          if (tx.to.toLowerCase() === roster) {
            const call = rosterCodec.parseTransaction(tx);
            return rosterCodec.encodeFunctionResult(call.name, read[call.name]());
          }
          assert.equal(tx.to.toLowerCase(), stocks[444]);
          assert.equal(tx.from.toLowerCase(), wallet.account);
          const [account] = stockCodec.decodeFunctionData('balanceOf', tx.data);
          assert.equal(account.toLowerCase(), wallet.account);
          return stockCodec.encodeFunctionResult('balanceOf', [chain.balance]);
        }
        default: assert.fail('Unexpected binding RPC ' + method);
      }
    },
  });
  let nextReceipt = null;
  let consumer;
  const refreshed = [];
  const options = {
    binding, pollInterval: null,
    getReceipt: async requested => {
      assert.equal(requested, hash);
      return nextReceipt;
    },
    async refreshSafe(event) {
      refreshed.push(event);
      await refresh();
    },
  };
  async function refresh() {
    const state = await binding.refresh();
    const snapshot = state.snapshot;
    consumer?.update({ snapshot, stockTokens: snapshot ? stocks : [] });
  }
  function useSession() {
    const session = createWalletSession(options);
    session.chooseProvider(wallet);
    consumer = { update: ({ snapshot }) => session.setSnapshot(snapshot) };
    return session;
  }
  return {
    wallet, chain, binding, options, refreshed, refresh, useSession,
    setReceipt: value => { nextReceipt = value; },
    setConsumer: value => { consumer = value; },
  };
}

class Element extends EventTarget {
  children = [];
  dataset = {};
  #value;
  constructor(tag, doc) {
    super();
    this.tagName = tag;
    this.ownerDocument = doc;
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; this.#value = undefined; }
  setAttribute() {}
  focus() {}
  remove() {}
  get value() { return this.#value ?? this.children[0]?.value ?? ''; }
  set value(value) { this.#value = value; }
}
function find(root, condition) {
  if (condition(root)) return root;
  for (const child of root.children) {
    const result = find(child, condition);
    if (result) return result;
  }
}
function documentFixture() {
  const defaultView = Object.assign(new EventTarget(), { Event });
  const doc = { defaultView, createElement: tag => new Element(tag, doc) };
  return doc.createElement('div');
}
async function until(predicate) {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail('Event did not complete');
}
const click = node => node.dispatchEvent(new Event('click'));

const cases = [
  ['register', 'Register entry', fields],
  ['update', 'Update entry', { id: '7', ...fields, track: '1' }],
  ['proposeAdmin', 'Propose entry admin', { id: '7', nominee: b }],
  ['acceptAdmin', 'Accept entry administration', { id: '7' }, { account: b }],
  ['claim', 'Claim contract', { id: '7', target: a, kind: '1' }],
  ['unclaim', 'Remove contract claim', { id: '7', target: a }, { paused: true }],
  ['endorse', 'Endorse entry', { id: '7', tokenIndex: '444' }],
  ['unendorse', 'Remove endorsement', { id: '7' }, { paused: true, endorsed: [7n] }],
  ['pause', 'Pause roster', { duration: fixtures.writes.find(x => x.signature.startsWith('pause(')).args[0] }],
  ['unpause', 'Unpause roster', {}, { paused: true }],
  ['proposeOwner', 'Propose roster owner', { nominee: b }, { paused: true }],
  ['acceptOwner', 'Accept roster ownership', {}, { account: b, paused: true }],
];

for (const [action, title, values, state = {}] of cases) {
  test(`form ${action} matches independent Foundry selector and calldata`, async t => {
    const h = fixture(state);
    h.wallet.account = state.account ?? a;
    const root = documentFixture();
    root.ownerDocument.defaultView.ethereum = h.wallet;
    const view = mountWallet(root, h.options);
    t.after(() => view.destroy());
    h.setConsumer(view);
    await h.refresh();
    const form = find(root, node => node.tagName === 'details' && node.children[0].textContent === title)
      .children[1];
    const [fieldset] = form.children;
    assert.equal(fieldset.disabled, true);
    click(find(root, node => node.textContent === 'Connect wallet'));
    await until(() => !fieldset.disabled);
    for (const [key, value] of Object.entries(values)) {
      find(form, node => node.name === key).value = value;
    }
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await until(() => view.getState().phase === 'review' && !view.getState().busy);
    assert.equal(h.wallet.sends.length, 0);
    assert.equal(view.getState().review.to, roster);
    const submit = find(root, node => node.textContent === 'Submit in wallet');
    click(submit);
    click(submit);
    await until(() => view.getState().phase === 'pending');
    const expected = fixtures.writes.find(x => x.signature.startsWith(action + '('));
    assert.deepEqual(h.wallet.sends, [{ to: roster, from: h.wallet.account, data: expected.data, value: '0x0', chainId: base }]);
    assert.equal(h.wallet.sends[0].data.slice(0, 10), expected.data.slice(0, 10));
  });
}

async function sessionFixture(t, options) {
  const h = fixture(options);
  const session = h.useSession();
  t.after(() => session.destroy());
  await h.refresh();
  assert.equal(await session.connect(), true);
  return { ...h, session };
}
async function denied(session, action, values, pattern) {
  assert.equal(await session.prepare(action, values), false);
  assert.match(session.getState().message, pattern);
  assert.equal(await session.send(), null);
}

test('rejects absent handoff, even after account connection', async t => {
  const { session, wallet } = await sessionFixture(t, { missing: true });
  await denied(session, 'register', fields, /deployment is unavailable/);
  assert.equal(wallet.sends.length, 0);
});

test('rejects invalid fields by UTF-8 bytes, track, nominee, token index and entry range', async t => {
  const { session } = await sessionFixture(t);
  for (const [field, value, pattern] of [
    ['name', '🧪'.repeat(17), /64 UTF-8/],
    ['repoURL', 'é'.repeat(101), /200 UTF-8/],
    ['demoXURL', '', /200 UTF-8/],
    ['track', '3', /out of range/],
  ]) await denied(session, 'register', { ...fields, [field]: value }, pattern);
  await denied(session, 'proposeAdmin', { id: '7', nominee: zero }, /nonzero/);
  await denied(session, 'proposeOwner', { nominee: zero }, /nonzero/);
  await denied(session, 'endorse', { id: '7', tokenIndex: '445' }, /out of range/);
  await denied(session, 'update', { id: '11', ...fields }, /does not exist/);
  assert.equal(await session.prepare('register', { ...fields, name: '🧪'.repeat(16), repoURL: 'é'.repeat(100) }), true);
});

test('checks fixed pause budget and keeps permitted writes usable during pause', async t => {
  const { session, chain } = await sessionFixture(t);
  chain.pauseBudgetUsed = 604790n;
  await denied(session, 'pause', { duration: '11' }, /10 seconds/);
  assert.equal(await session.prepare('pause', { duration: '10' }), true);
  session.cancelReview();
  chain.pausedUntil = chain.timestamp + 1n;
  for (const action of ['register', 'claim', 'endorse', 'pause']) {
    await denied(session, action, { id: '7', ...fields, duration: '1' }, /roster is paused/);
  }
  assert.equal(await session.prepare('update', { id: '7', ...fields }), true);
  session.cancelReview();
  assert.equal(await session.prepare('unpause'), true);
});

test('checks endorsement uniqueness, three-entry limit and raw balance', async t => {
  const { session, chain } = await sessionFixture(t, { balance: 0n });
  const selection = { id: '7', tokenIndex: '444' };
  await denied(session, 'endorse', selection, /positive raw balance/);
  chain.balance = 1n;
  chain.endorsed = [1n, 2n, 3n];
  await denied(session, 'endorse', selection, /three entries/);
  chain.endorsed = [7n];
  await denied(session, 'endorse', selection, /already endorses that entry/);
  chain.endorsed = [1n, 2n];
  assert.equal(await session.prepare('endorse', selection), true);
});

test('admin and owner handoffs require nominees and retire previous privileges after safe read', async t => {
  const { session, wallet, chain, setReceipt } = await sessionFixture(t);
  await denied(session, 'acceptAdmin', { id: '7' }, /nominated entry admin/);
  await denied(session, 'acceptOwner', {}, /nominated roster owner/);
  wallet.setAccount(b);
  await denied(session, 'update', { id: '7', ...fields }, /entry admin/);
  await denied(session, 'pause', { duration: '10' }, /roster owner/);
  assert.equal(await session.prepare('acceptAdmin', { id: '7' }), true);
  assert.equal(await session.send(), hash);
  chain.admin = b;
  chain.pendingAdmin = zero;
  chain.number = 101n;
  setReceipt(receipt('0x1', 101n));
  await session.checkReceipt();
  assert.equal(session.getState().phase, 'confirmed');
  assert.equal(await session.prepare('update', { id: '7', ...fields }), true);
  session.cancelReview();
  assert.equal(await session.prepare('acceptOwner'), true);
  assert.equal(await session.send(), hash);
  chain.owner = b;
  chain.pendingOwner = zero;
  chain.number = 102n;
  setReceipt(receipt('0x1'));
  await session.checkReceipt();
  assert.equal(session.getState().phase, 'confirmed');
  assert.equal(await session.prepare('pause', { duration: '10' }), true);
  wallet.setAccount(a);
  await denied(session, 'pause', { duration: '10' }, /roster owner/);
  await denied(session, 'update', { id: '7', ...fields }, /entry admin/);
});

test('switches explicitly and detects a silent wrong chain before sending', async t => {
  const { session, wallet } = await sessionFixture(t);
  wallet.setChain('0x1');
  await denied(session, 'register', fields, /Base/);
  assert.equal(await session.connect(), true);
  assert.ok(wallet.requests.some(req => req.method === 'wallet_switchEthereumChain'));
  assert.equal(await session.prepare('register', fields), true);
  wallet.chain = '0x1';
  assert.equal(await session.send(), null);
  assert.match(session.getState().message, /Switch.*Base/);
  assert.equal(wallet.sends.length, 0);
});

test('rechecks silent account change and disconnect during send checks', async t => {
  const { session, wallet } = await sessionFixture(t);
  assert.equal(await session.prepare('register', fields), true);
  wallet.account = b;
  assert.equal(await session.send(), null);
  assert.match(session.getState().message, /account or network changed/);
  assert.equal(session.getState().account, b);
  assert.equal(await session.prepare('register', fields), true);
  wallet.accountHook = () => wallet.emit('disconnect', { code: 4900 });
  assert.equal(await session.send(), null);
  assert.equal(session.getState().account, null);
  assert.equal(wallet.sends.length, 0);
});

test('a new safe view or wallet event invalidates a prepared action', async t => {
  const { session, wallet, refresh } = await sessionFixture(t);
  assert.equal(await session.prepare('register', fields), true);
  await refresh();
  assert.equal(session.getState().review, null);
  assert.equal(await session.send(), null);
  assert.equal(await session.prepare('register', fields), true);
  wallet.setAccount(b);
  assert.equal(session.getState().review, null);
  assert.equal(await session.send(), null);
  assert.equal(wallet.sends.length, 0);
});

test('rejection, duplicate submit, receipt revert, and confirmed receipt followed by safe read', async t => {
  const { session, wallet, chain, setReceipt, refreshed } = await sessionFixture(t);
  wallet.failure = rejected;
  assert.equal(await session.prepare('register', fields), true);
  assert.equal(await session.send(), null);
  assert.match(session.getState().message, /rejected/);
  wallet.failure = null;
  assert.equal(await session.prepare('register', fields), true);
  const sending = session.send();
  assert.equal(await session.send(), null);
  assert.equal(await sending, hash);
  assert.equal(await session.prepare('register', fields), false);
  await session.checkReceipt();
  assert.equal(session.getState().phase, 'pending');
  setReceipt(receipt('0x0'));
  chain.number = 102n;
  await session.checkReceipt();
  assert.equal(session.getState().phase, 'failed');
  assert.equal(refreshed.length, 1);
  assert.equal(await session.prepare('register', fields), true);
  assert.equal(await session.send(), hash);
  setReceipt(receipt('0x1'));
  wallet.emit('disconnect', { code: 4900 });
  chain.number = 100n;
  await session.checkReceipt();
  assert.equal(session.getState().phase, 'refreshing');
  assert.equal(session.getState().busy, true);
  chain.number = 102n;
  await session.checkReceipt();
  assert.equal(session.getState().phase, 'confirmed');
  assert.equal(session.getState().busy, false);
  assert.deepEqual(refreshed.at(-1), { minimumBlock: 102n, hash, action: 'register', account: a });
  assert.equal(wallet.sends.length, 3);
});

test('EIP-6963 discovery and Coinbase Smart Wallet use the shared connect control', async t => {
  const h = fixture();
  const root = documentFixture();
  const win = root.ownerDocument.defaultView;
  const announced = new FakeWallet();
  const updates = [];
  let smartStarts = 0;
  win.addEventListener('eip6963:requestProvider', () => {
    const event = new Event('eip6963:announceProvider');
    event.detail = { provider: announced, info: { name: 'Announced wallet' } };
    win.dispatchEvent(event);
  });
  const view = mountWallet(root, {
    ...h.options, createSmartWallet: () => { smartStarts++; return h.wallet; },
    onWalletChange: state => updates.push(state),
  });
  t.after(() => view.destroy());
  const chooser = find(root, node => node.tagName === 'select');
  const connect = find(root, node => node.textContent === 'Connect wallet');
  const select = label => {
    chooser.value = find(chooser, node => node.textContent === label).value;
    chooser.dispatchEvent(new Event('change'));
    click(connect);
  };
  select('Announced wallet');
  await until(() => announced.requests.some(req => req.method === 'eth_accounts') && !view.getState().connecting);
  assert.equal(view.getState().account, a);
  announced.setAccount(b);
  assert.equal(updates.at(-1).account, b);
  select('Coinbase Smart Wallet');
  await until(() => !view.getState().connecting);
  assert.equal(smartStarts, 1);
  assert.equal(view.getState().account, a);
});

test('automatic receipt polling recovers from an RPC error', async t => {
  const h = fixture();
  let attempts = 0;
  let resolveConfirmed;
  const confirmed = new Promise(resolve => { resolveConfirmed = resolve; });
  const session = createWalletSession({
    ...h.options, pollInterval: 1,
    async getReceipt() {
      attempts++;
      if (attempts === 1) throw new Error('Temporary receipt RPC failure');
      return receipt('0x1');
    },
    onChange(state) {
      if (state.phase === 'confirmed') resolveConfirmed();
    },
  });
  t.after(() => session.destroy());
  h.setConsumer({ update: ({ snapshot }) => session.setSnapshot(snapshot) });
  await h.refresh();
  session.chooseProvider(h.wallet);
  assert.equal(await session.connect(), true);
  assert.equal(await session.prepare('register', fields), true);
  h.chain.number = 102n;
  assert.equal(await session.send(), hash);
  await confirmed;
  assert.equal(attempts, 3);
  assert.equal(h.refreshed.length, 1);
});
