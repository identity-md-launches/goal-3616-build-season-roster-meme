import test from 'node:test';
import assert from 'node:assert/strict';
import { RPC_URLS } from '../binding/index.js';
import { fixture, other, rejectRange, stocks, target, transferLog, word } from './fixture.mjs';

const chunks = Array.from({ length: 100 }, (_, i) => [501 + 1000 * i, 1500 + 1000 * i]);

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
  for (const direction of ['outgoing', 'incoming']) {
    const calls = f.logCalls.filter(call => call.direction === direction);
    assert.ok(calls.every(call => call.tokens.join() === stocks.join()), 'both stocks share one filter');
    assert.deepEqual(calls.map(({ from, to }) => [from, to]), chunks);
  }
  assert.equal(result.attempts, 200);
});

test('singleton groups keep the per-stock request pattern', async () => {
  const f = await fixture({ height: 100500 });
  const result = await f.load({ groupSize: 1 });
  assert.equal(result.status, 'complete');
  assert.equal(result.scannedCoverage, 400000n);
  for (const token of stocks) {
    for (const direction of ['outgoing', 'incoming']) {
      const calls = f.logCalls.filter(call => call.token === token && call.direction === direction);
      assert.deepEqual(calls.map(({ from, to }) => [from, to]), chunks);
    }
  }
  assert.equal(f.logCalls.length, 400);
  await assert.rejects(f.load({ groupSize: 0 }), TypeError);
  await assert.rejects(f.load({ groupSize: 101 }), TypeError);
});

for (const groupSize of [1, 2]) {
  test(`includes genesis on a short chain and orders raw transfers with self-transfers deduplicated (group ${groupSize})`, async () => {
    const incoming = transferLog(stocks[0], 0, 1, other, target, 1n);
    const outgoing = transferLog(stocks[1], 3, 2, target, other, 12345678901234567890n);
    const self = transferLog(stocks[1], 3, 0, target, target, 100000001n);
    const byToken = {
      [stocks[0]]: { incoming: [incoming], outgoing: [] },
      [stocks[1]]: { incoming: [self], outgoing: [outgoing, self, self] },
    };
    const f = await fixture({ height: 3, getLogs: ({ tokens, direction }) =>
      tokens.flatMap(token => byToken[token][direction]) });
    const result = await f.load({ groupSize });
    assert.equal(f.logCalls.length, groupSize === 1 ? 4 : 2);
    assert.ok(f.logCalls.every(({ from, to }) => from === 0 && to === 3));
    assert.deepEqual(result.rows.map(row => [
      row.direction, row.amountRaw, row.amount, row.decimals, row.blockNumber, row.transactionHash, row.tokenIndex,
    ]), [
      ['incoming', 1n, '0.00000001', 8, 0n, incoming.transactionHash, 0],
      ['self', 100000001n, '1.00000001', 8, 3n, self.transactionHash, 1],
      ['outgoing', 12345678901234567890n, '123456789012.3456789', 8, 3n, outgoing.transactionHash, 1],
    ]);
  });
}

test('a grouped log for a stock outside the requested set or direction is not accepted', async () => {
  for (const bad of [
    transferLog(stocks[1], 1, 0, other, target, 1n), // wrong address for a singleton
    transferLog(stocks[0], 1, 0, other, other, 1n), // wrong indexed recipient
  ]) {
    const f = await fixture({ height: 3, getLogs: ({ direction, token }) =>
      direction === 'incoming' && token === stocks[0] ? [bad] : [] });
    const result = await f.load({ groupSize: 1 });
    assert.equal(result.status, 'partial');
    assert.deepEqual(result.rows, []);
    assert.ok(result.gaps.length > 0);
  }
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
  const f = await fixture({ height: 7, getLogs: ({ from, to, direction, tokens }) => {
    if (direction === 'incoming' && tokens.includes(stocks[1]) && from <= 0 && to >= 0) rejectRange();
    if (direction === 'outgoing' && tokens.includes(stocks[0]) && from <= 6 && to >= 5) rejectRange();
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
  assert.equal(result.groupLimit, 50, 'a single bad stock does not shrink later groups');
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
  assert.equal(result.scannedCoverage, 2000n);
  assert.equal(result.missingCoverage, result.totalCoverage - 2000n);
  assert.equal(result.gaps.length, 4);
  assert.deepEqual(result.gaps.map(gap => [gap.tokenIndex, gap.direction, gap.fromBlock, gap.toBlock, gap.reason]), [
    [0, 'outgoing', 1000n, 2000n, 'cancelled'], [0, 'incoming', 0n, 2000n, 'cancelled'],
    [1, 'outgoing', 1000n, 2000n, 'cancelled'], [1, 'incoming', 0n, 2000n, 'cancelled'],
  ]);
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
  // One rejected group of two, then sixteen consecutive singleton failures; each attempt tries both URLs.
  assert.equal(result.attempts, 17);
  assert.equal(f.logCalls.length, 34);
  // stockTokens read (4 requests), then chainId, block and logs on each URL per attempt.
  assert.equal(f.requests.length - before, 4 + 17 * 2 * 3);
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
