// Deterministic offline 445-stock full window: known transfers, gaps, failover, reorg and measured call counts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RPC_URLS } from '../binding/index.js';
import { address, fixture, other, rejectRange, target, transferLog, word } from './fixture.mjs';

const STOCKS = 445;
const HEIGHT = 30_000_000;
const START = HEIGHT - 99_999;
const tokens = Array.from({ length: STOCKS }, (_, i) => address(0x1000 + i));

// Known chain: [tokenIndex, block, logIndex, from, to, amount]; two lie just outside the window.
const transfers = [
  [0, START - 1, 0, other, target, 5n],
  [0, START, 0, other, target, 1n],
  [49, START + 999, 3, target, other, 2n],
  [50, START + 999, 1, other, target, 3n],
  [222, START + 50_000, 7, target, target, 123456789n],
  [300, START + 50_000, 2, other, target, 10n ** 20n],
  [444, HEIGHT, 4, target, other, 6n],
  [444, HEIGHT + 1, 0, other, target, 9n],
].map(([tokenIndex, block, logIndex, from, to, amount]) =>
  ({ tokenIndex, log: transferLog(tokens[tokenIndex], block, logIndex, from, to, amount, logIndex % 2) }));

function chainLogs({ tokens: requested, direction, from, to }) {
  // Reverse provider order so the scanner's own ordering is exercised.
  return transfers.filter(({ log }) => {
    const block = Number(log.blockNumber);
    const party = log.topics[direction === 'outgoing' ? 1 : 2];
    return requested.includes(log.address) && block >= from && block <= to && party === word(target);
  }).map(({ log }) => structuredClone(log)).reverse();
}

const expectedRows = [
  ['incoming', 0, START, 1n],
  ['incoming', 50, START + 999, 3n],
  ['outgoing', 49, START + 999, 2n],
  ['incoming', 300, START + 50_000, 10n ** 20n],
  ['self', 222, START + 50_000, 123456789n],
  ['outgoing', 444, HEIGHT, 6n],
];
const rowSummary = rows => rows.map(row => [row.direction, row.tokenIndex, Number(row.blockNumber), row.amountRaw]);

async function run(options = {}, getLogs = chainLogs, extra = {}) {
  const f = await fixture({ height: HEIGHT, tokens, getLogs, ...extra });
  const result = await f.load(options);
  return { f, result, logCalls: f.logCalls.length, rpc: f.requests.length - f.setup };
}

function assertWindow(result) {
  assert.equal(result.startBlock, BigInt(START));
  assert.equal(result.endBlock, BigInt(HEIGHT));
  assert.equal(result.tokens.length, STOCKS);
  assert.equal(result.totalCoverage, 100_000n * BigInt(STOCKS) * 2n);
  assert.equal(result.scannedCoverage + result.missingCoverage, result.totalCoverage);
}

const measured = {};

test('445-stock full window: singleton baseline and grouped scan return identical complete history', async () => {
  const before = await run({ groupSize: 1 });
  const after = await run();
  for (const { result } of [before, after]) {
    assertWindow(result);
    assert.equal(result.status, 'complete');
    assert.equal(result.scannedCoverage, result.totalCoverage);
    assert.deepEqual(result.gaps, []);
    assert.deepEqual(rowSummary(result.rows), expectedRows);
  }
  assert.deepEqual(after.result.rows, before.result.rows);
  assert.equal(before.logCalls, 89_000);
  assert.equal(after.logCalls, 1_800); // 9 groups of 50 or 45 × 2 directions × 100 ranges
  assert.ok(after.f.logCalls.every(call => call.to - call.from + 1 === 1000 && call.tokens.length <= 50));
  assert.equal(new Set(after.f.logCalls.map(call => call.from)).size, 100);
  assert.equal(after.f.logCalls[0].from, START);
  assert.equal(after.f.logCalls.at(-1).to, HEIGHT);
  assert.ok(before.logCalls >= 10 * after.logCalls);
  // Each attempt is eth_chainId, the pinned block, eth_getLogs and the pinned block again,
  // after one four-request stockTokens read.
  assert.equal(before.rpc, 4 + 4 * 89_000);
  assert.equal(after.rpc, 4 + 4 * 1_800);
  measured.success = { before, after };
  console.log(`Measured successful path, 445 stocks, 100,000 blocks, offline fixture, no failures: ` +
    `before ${before.logCalls} eth_getLogs / ${before.rpc} RPC requests; ` +
    `after ${after.logCalls} eth_getLogs / ${after.rpc} RPC requests ` +
    `(${(before.logCalls / after.logCalls).toFixed(1)}x fewer log calls)`);
});

test('445-stock window reports a single-block gap by stock, direction and range and keeps group size', async () => {
  const poisoned = START + 70_123;
  const { result, logCalls } = await run({}, call => {
    if (call.direction === 'incoming' && call.tokens.includes(tokens[300]) && call.from <= poisoned && poisoned <= call.to) {
      rejectRange();
    }
    return chainLogs(call);
  });
  assertWindow(result);
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.gaps, [{ tokenAddress: tokens[300], tokenIndex: 300, direction: 'incoming',
    fromBlock: BigInt(poisoned), toBlock: BigInt(poisoned), reason: 'provider-error' }]);
  assert.equal(result.missingCoverage, 1n);
  assert.deepEqual(rowSummary(result.rows), expectedRows);
  assert.equal(result.groupLimit, 50);
  // Six group halvings and ten range halvings fail on both URLs; their siblings succeed once.
  assert.ok(logCalls <= 1_800 + 64, `bounded retries, got ${logCalls}`);
});

test('a provider that rejects address groups still yields complete coverage with bounded extra calls', async () => {
  const { result, logCalls, f } = await run({}, call => {
    if (call.tokens.length > 1) rejectRange();
    return chainLogs(call);
  });
  assertWindow(result);
  assert.equal(result.status, 'complete');
  assert.deepEqual(rowSummary(result.rows), expectedRows);
  assert.equal(result.groupLimit, 1);
  assert.ok(result.groupRejections > 0);
  const rejected = f.logCalls.filter(call => call.tokens.length > 1).length;
  // Only the first group pays for discovering the limit; each attempt tried both URLs.
  assert.ok(rejected <= 2 * 50, `rejected group calls ${rejected}`);
  assert.equal(logCalls - rejected, 89_000);
  measured.rejecting = { logCalls, rejected };
  console.log(`Measured group-rejecting provider: ${logCalls} eth_getLogs (${rejected} rejected group requests across both URLs)`);
});

test('a provider that limits group size settles on the largest accepted size', async () => {
  const { result, f } = await run({}, call => {
    if (call.tokens.length > 20) rejectRange();
    return chainLogs(call);
  });
  assert.equal(result.status, 'complete');
  assert.deepEqual(rowSummary(result.rows), expectedRows);
  assert.ok(result.groupLimit <= 20 && result.groupLimit >= 13, `limit ${result.groupLimit}`);
  const accepted = f.logCalls.filter(call => call.tokens.length <= 20).length;
  assert.ok(accepted * 10 <= 89_000, `accepted calls ${accepted}`);
});

test('failover to a second vetted URL keeps grouped requests at the pinned block', async () => {
  const { result, f, logCalls } = await run({}, call => {
    if (call.url === RPC_URLS[0]) rejectRange();
    return chainLogs(call);
  });
  assert.equal(result.status, 'complete');
  assert.equal(result.groupLimit, 50);
  assert.deepEqual(rowSummary(result.rows), expectedRows);
  assert.ok(f.logCalls.some(call => call.url === RPC_URLS[1] && call.tokens.length > 1));
  assert.ok(logCalls <= 2 * 1_800);
  assert.equal(f.requests.filter(({ params }) => params[0] === 'safe').length, 1);
});

test('outage mid-window leaves truthful per-stock gaps after partial results', async () => {
  const cutoff = START + 40_000;
  const { result } = await run({}, call => {
    if (call.to >= cutoff) rejectRange();
    return chainLogs(call);
  });
  assertWindow(result);
  assert.equal(result.status, 'outage');
  assert.deepEqual(rowSummary(result.rows), expectedRows.slice(0, 3));
  // Every stock and direction is accounted for, and each gap ends at the safe head.
  const keys = new Set(result.gaps.map(gap => gap.tokenIndex + gap.direction));
  assert.equal(keys.size, STOCKS * 2);
  for (const gap of result.gaps) assert.ok(gap.fromBlock >= BigInt(START + 39_000) && gap.toBlock <= BigInt(HEIGHT));
  const ends = result.gaps.filter(gap => gap.toBlock === BigInt(HEIGHT));
  assert.equal(ends.length, STOCKS * 2);
  assert.ok(result.scannedCoverage >= 39_000n * BigInt(STOCKS) * 2n);
});

test('cancellation during a grouped scan stops scheduling and reports every unfinished stock', async () => {
  const controller = new AbortController();
  const { result, logCalls } = await run({ signal: controller.signal }, call => {
    if (call.from >= START + 2_000) controller.abort();
    return chainLogs(call);
  });
  assert.equal(result.status, 'cancelled');
  assert.equal(logCalls, 2 * 18 + 1);
  assert.equal(result.scannedCoverage, 2_000n * BigInt(STOCKS) * 2n);
  assert.equal(result.gaps.length, STOCKS * 2);
  assert.ok(result.gaps.every(gap => gap.fromBlock === BigInt(START + 2_000) && gap.reason === 'cancelled'));
  assert.deepEqual(rowSummary(result.rows), expectedRows.slice(0, 3));
});

test('a reorg of the pinned block during a grouped scan discards the snapshot', async () => {
  let calls = 0;
  const f = await fixture({ height: HEIGHT, tokens, getLogs: call => { calls++; return chainLogs(call); },
    blockHash: () => word(calls >= 25 ? 1 : HEIGHT + 1000) });
  await assert.rejects(f.load(), { code: 'SNAPSHOT_DISCARDED' });
  assert.equal(f.binding.snapshot, null);
  assert.equal(calls, 25);
});
