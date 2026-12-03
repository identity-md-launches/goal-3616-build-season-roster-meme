import test from 'node:test';
import assert from 'node:assert/strict';
import { createWalletSession } from './session.js';

const addr = '0x' + '12'.repeat(20), roster = '0x' + '34'.repeat(20);
const tx = '0x' + '56'.repeat(32), block = '0x' + '78'.repeat(32), fork = '0x' + '90'.repeat(32);
const fields = { name: 'A', repoURL: 'https://example.org', demoXURL: 'https://example.org', track: '0' };
const receipt = (status = '0x1', height = '0x65', blockHash = block) => ({ transactionHash: tx, blockNumber: height, blockHash, status });

async function setup(t) {
  const state = { snapshot: { number: 100n, timestamp: 1n }, receipt: null, canonical: block, safe: 105n, sends: 0, calls: 0 };
  const binding = {
    get snapshot() { return state.snapshot; }, get address() { return roster; },
    async read() { return [0n]; },
    async assertCanonical() { if (state.assertHook) await state.assertHook(); },
    encodeWrite() { return { to: roster, data: '0x', value: '0x0' }; },
    async canonicalBlock(_snap, height) { assert.equal(height, BigInt(state.receipt.blockNumber)); if (state.blockError) throw Error('RPC unavailable'); return { hash: state.canonical }; },
  };
  const provider = { async request({ method }) {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [addr];
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'eth_sendTransaction') { state.sends++; return tx; }
    throw Error(method);
  } };
  const session = createWalletSession({ binding, pollInterval: null,
    async getReceipt() { state.calls++; return state.receiptHook ? state.receiptHook() : state.receipt; },
    async refreshSafe() { state.snapshot = { number: state.safe, timestamp: 1n }; session.setSnapshot(state.snapshot); },
  });
  t.after(() => session.destroy());
  session.setSnapshot(state.snapshot); session.chooseProvider(provider);
  assert.equal(await session.connect(), true);
  assert.equal(await session.prepare('register', fields), true);
  return { state, session };
}

for (const status of ['0x1', '0x0']) test(`canonical ${status} finalizes under a higher safe head`, async t => {
  const { state, session } = await setup(t);
  assert.equal(await session.send(), tx);
  state.receipt = receipt(status);
  await session.checkReceipt();
  assert.equal(session.getState().phase, status === '0x1' ? 'confirmed' : 'failed');
  assert.equal(state.calls, 2); assert.equal(state.sends, 1);
});

test('disappearance, same-height replacement and later reinclusion', async t => {
  const { state, session } = await setup(t);
  await session.send(); state.receipt = receipt();
  state.receiptHook = () => state.calls === 2 ? null : state.receipt;
  await session.checkReceipt(); assert.equal(session.getState().phase, 'pending');
  state.receiptHook = null; state.canonical = fork;
  await session.checkReceipt(); assert.equal(session.getState().phase, 'pending');
  state.receipt = receipt('0x1', '0x66', fork);
  await session.checkReceipt(); assert.equal(session.getState().phase, 'confirmed');
  assert.equal(state.sends, 1);
});

test('malformed, moved, or unavailable evidence never finalizes', async t => {
  const { state, session } = await setup(t); await session.send();
  for (const bad of [{...receipt(), transactionHash: fork}, {...receipt(), blockHash: '0x12'}, {...receipt(), status: '0x2'}]) {
    state.receipt = bad; await session.checkReceipt(); assert.equal(session.getState().phase, 'pending');
  }
  state.receipt = receipt(); state.blockError = true;
  await session.checkReceipt(); assert.equal(session.getState().phase, 'pending');
  state.blockError = false; let count = 0;
  state.receiptHook = () => ++count === 1 ? receipt() : receipt('0x1', '0x66');
  await session.checkReceipt(); assert.equal(session.getState().phase, 'pending');
  assert.equal(state.sends, 1);
});

for (const scenario of ['unavailable', 'cancelled', 'changed']) test(`review ${scenario} during canonical check issues no send`, async t => {
  const { state, session } = await setup(t);
  state.assertHook = async () => {
    if (scenario === 'unavailable') throw Error('RPC unavailable');
    if (scenario === 'cancelled') session.cancelReview();
    if (scenario === 'changed') { state.snapshot = { number: 101n, timestamp: 1n }; session.setSnapshot(state.snapshot); }
  };
  assert.equal(await session.send(), null);
  assert.equal(session.getState().phase, 'error');
  assert.match(session.getState().message, /Review/);
  assert.equal(state.sends, 0);
});
