import test from 'node:test';
import assert from 'node:assert/strict';
import {
  abiHash, createBinding, rosterCodec, ROSTER_ABI, RPCError, RPC_URLS, toQuantity, TRANSFER_TOPIC,
} from '../binding/index.js';
import { loadTransferHistory } from './index.js';

const address = n => '0x' + n.toString(16).padStart(40, '0');
const word = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
const target = address(1);
const other = address(2);
const stocks = [address(10), address(11)];
const roster = address(20);
const manifest = {
  version: 1, chainId: 8453, launchId: '11111111-1111-1111-1111-111111111111',
  sourceCommit: 'a'.repeat(40), attestationHash: 'b'.repeat(64),
  contracts: [{ name: 'SeasonRoster', address: roster, abiPath: 'roster.json', abiHash: abiHash(ROSTER_ABI) }],
};

async function fixture({ height, tokens = stocks, getLogs = () => [], blockHash = () => word(height + 1000) }) {
  const requests = [];
  const logCalls = [];
  const binding = createBinding({
    fetch: async url => Response.json(url.endsWith('imd-deployment.json') ? manifest : ROSTER_ABI),
    transport: async (url, method, params) => {
      requests.push({ url, method, params });
      switch (method) {
        case 'eth_chainId':
          return toQuantity(8453);
        case 'eth_getBlockByNumber':
          assert.ok(['safe', toQuantity(height)].includes(params[0]));
          return { number: toQuantity(height), hash: blockHash(url), timestamp: '0x100' };
        case 'eth_getCode':
          return '0x6000';
        case 'eth_call':
          assert.deepEqual(params, [{
            from: roster, to: roster, data: rosterCodec.encodeFunctionData('stockTokens'),
          }, toQuantity(height)]);
          return rosterCodec.encodeFunctionResult('stockTokens', [tokens]);
        case 'eth_getLogs': {
          const [filter] = params;
          assert.ok(tokens.includes(filter.address), 'filter must use a singleton frozen stock');
          assert.equal(filter.topics[0], TRANSFER_TOPIC);
          const direction = filter.topics.length === 2 ? 'outgoing' : 'incoming';
          assert.deepEqual(filter.topics, direction === 'outgoing' ?
            [TRANSFER_TOPIC, word(target)] : [TRANSFER_TOPIC, null, word(target)]);
          const call = {
            url, token: filter.address, direction,
            from: Number(filter.fromBlock), to: Number(filter.toBlock),
          };
          logCalls.push(call);
          return getLogs(call);
        }
        default:
          assert.fail('Unexpected RPC method ' + method);
      }
    },
  });
  const { snapshot } = await binding.refresh();
  return { binding, snapshot, requests, logCalls,
    load: options => loadTransferHistory(binding, snapshot, target, options) };
}

function rejectRange() {
  throw new RPCError({ code: -32005, message: 'fixture limit' });
}

test('on demand, scans exactly the latest 100,000 blocks in both directions for every frozen stock', async () => {
  const f = await fixture({ height: 100500 });
  assert.equal(f.logCalls.length, 0);
  const result = await f.load();
  assert.equal(result.snapshot, f.snapshot);
  assert.equal(result.status, 'complete');
  assert.equal(result.startBlock, 501n);
  assert.equal(result.endBlock, 100500n);
  assert.equal(result.totalCoverage, 400000n);
  assert.equal(result.scannedCoverage, 400000n);
  assert.deepEqual(result.gaps, []);
  for (const token of stocks) {
    for (const direction of ['outgoing', 'incoming']) {
      const calls = f.logCalls.filter(call => call.token === token && call.direction === direction);
      assert.deepEqual(calls.map(({ from, to }) => [from, to]),
        Array.from({ length: 100 }, (_, i) => [501 + 1000 * i, 1500 + 1000 * i]));
    }
  }
});

test('includes genesis on a short chain and orders raw transfers with self-transfers deduplicated', async () => {
  const log = (address, block, index, from, to, amount) => ({
    address, blockNumber: toQuantity(block), blockHash: word(block + 1000),
    logIndex: toQuantity(index), transactionIndex: '0x0', transactionHash: word(999 + block),
    topics: [TRANSFER_TOPIC, word(from), word(to)], data: word(amount),
  });
  const incoming = log(stocks[0], 0, 1, other, target, 1n);
  const outgoing = log(stocks[1], 3, 2, target, other, 12345678901234567890n);
  const self = log(stocks[1], 3, 0, target, target, 100000001n);
  const f = await fixture({ height: 3, getLogs: ({ token, direction }) => {
    if (token === stocks[0]) return direction === 'incoming' ? [incoming] : [];
    return direction === 'outgoing' ? [outgoing, self, self] : [self];
  } });
  const result = await f.load();
  assert.equal(f.logCalls.length, 4);
  assert.ok(f.logCalls.every(({ from, to }) => from === 0 && to === 3));
  assert.deepEqual(result.rows.map(row => [
    row.direction, row.amountRaw, row.amount, row.decimals, row.blockNumber, row.transactionHash, row.tokenIndex,
  ]), [
    ['incoming', 1n, '0.00000001', 8, 0n, incoming.transactionHash, 0],
    ['self', 100000001n, '1.00000001', 8, 3n, self.transactionHash, 1],
    ['outgoing', 12345678901234567890n, '123456789012.3456789', 8, 3n, outgoing.transactionHash, 1],
  ]);
});

test('bisects a rejected 1,000-block chunk and accepts both halves', async () => {
  const f = await fixture({ height: 999, tokens: stocks.slice(0, 1), getLogs: ({ from, to, direction }) => {
    if (direction === 'outgoing' && to - from >= 500) rejectRange();
    return [];
  } });
  const result = await f.load();
  assert.equal(result.status, 'complete');
  assert.deepEqual(f.logCalls.map(({ from, to }) => [from, to]),
    [[0, 999], [0, 999], [0, 499], [500, 999], [0, 999]]);
});

test('groups adjacent provider failures while reporting a separate single-block gap', async () => {
  const f = await fixture({ height: 7, getLogs: ({ from, to, direction, token }) => {
    if (direction === 'incoming' && token === stocks[1] && from <= 0 && to >= 0) rejectRange();
    if (direction === 'outgoing' && token === stocks[0] && from <= 6 && to >= 5) rejectRange();
    return [];
  } });
  const result = await f.load();
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.gaps, [
    { tokenAddress: stocks[0], tokenIndex: 0, direction: 'outgoing', fromBlock: 5n, toBlock: 6n, reason: 'provider-error' },
    { tokenAddress: stocks[1], tokenIndex: 1, direction: 'incoming', fromBlock: 0n, toBlock: 0n, reason: 'provider-error' },
  ]);
  assert.equal(result.missingCoverage, 3n);
  assert.equal(result.scannedCoverage, result.totalCoverage - 3n);
});

test('cancellation preserves completed coverage and discards the active response', async () => {
  const controller = new AbortController();
  const f = await fixture({ height: 2000, getLogs: ({ direction }) => {
    if (direction === 'incoming') controller.abort();
    return [];
  } });
  const updates = [];
  const result = await f.load({ signal: controller.signal, onProgress: update => updates.push(update) });
  assert.equal(result.status, 'cancelled');
  assert.equal(f.logCalls.length, 2);
  assert.equal(result.scannedCoverage, 1000n);
  assert.equal(result.missingCoverage, result.totalCoverage - 1000n);
  assert.equal(result.gaps.length, 4);
  assert.equal(result.gaps[0].fromBlock, 1000n);
  assert.equal(result.gaps[1].fromBlock, 0n);
  assert.equal(updates.at(-1).missingCoverage, result.missingCoverage);
});

test('already cancelled history does not query the roster or logs', async () => {
  const f = await fixture({ height: 100 });
  const before = f.requests.length;
  const result = await f.load({ signal: AbortSignal.abort() });
  assert.equal(f.requests.length, before);
  assert.equal(result.status, 'cancelled');
  assert.equal(result.gaps[0].tokenAddress, null);
  assert.equal(result.gaps[0].toBlock, 100n);
});

test('a permanent log outage ends after bounded requests with explicit coverage for every filter', async () => {
  const f = await fixture({ height: 100000, getLogs: rejectRange });
  const before = f.requests.length;
  const result = await f.load();
  assert.equal(result.status, 'outage');
  assert.equal(result.attempts, 16);
  assert.equal(f.logCalls.length, 32);
  assert.ok(f.requests.length - before <= 101);
  assert.equal(result.scannedCoverage, 0n);
  assert.equal(result.missingCoverage, result.totalCoverage);
  for (const token of stocks) {
    for (const direction of ['incoming', 'outgoing']) {
      const gaps = result.gaps.filter(gap => gap.tokenAddress === token && gap.direction === direction);
      assert.equal(gaps[0].fromBlock, 1n);
      assert.equal(gaps.at(-1).toBlock, 100000n);
      for (let i = 1; i < gaps.length; i++) assert.equal(gaps[i].fromBlock, gaps[i - 1].toBlock + 1n);
    }
  }
});

test('uses the original height and hash across failover', async () => {
  const f = await fixture({ height: 99, getLogs: ({ url }) => {
    if (url === RPC_URLS[0]) rejectRange();
    return [];
  } });
  const result = await f.load();
  assert.equal(result.status, 'complete');
  assert.equal(result.snapshot.hash, word(1099));
  assert.ok(f.logCalls.some(({ url }) => url === RPC_URLS[1]));
  assert.equal(f.requests.filter(({ params }) => params[0] === 'safe').length, 1);
});

test('rejects a replaced block during failover without retrying smaller ranges', async () => {
  const f = await fixture({
    height: 99,
    blockHash: url => url === RPC_URLS[0] ? word(1099) : word(9999),
    getLogs: rejectRange,
  });
  await assert.rejects(f.load(), { code: 'SNAPSHOT_DISCARDED' });
  assert.equal(f.logCalls.length, 1);
  assert.equal(f.binding.snapshot, null);
});

test('intermittent success cannot bypass the split retry limit', async () => {
  const f = await fixture({
    height: 7999,
    tokens: stocks.slice(0, 1),
    getLogs: ({ from, to }) => {
      if (from !== to) rejectRange();
      return [];
    },
  });
  const result = await f.load();
  assert.equal(result.status, 'retry-limit');
  assert.ok(result.scannedCoverage > 0n);
  assert.equal(result.scannedCoverage + result.missingCoverage, result.totalCoverage);
  assert.ok(result.attempts <= 4096 + 16);
  assert.ok(result.gaps.every(gap => gap.reason === 'retry-limit'));
});
