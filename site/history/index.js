import { BindingError, stockCodec } from '../binding/index.js';
import { formatUnits } from '../lib/format.js';
import { bisectRange, historyRanges } from '../lib/logs.js';

const ADDRESS = /^0x[0-9a-f]{40}$/i;
const ADDRESS_WORD = /^0x0{24}[0-9a-f]{40}$/i;
const UINT_WORD = /^0x[0-9a-f]{64}$/i;
const MAX_CONSECUTIVE_FAILURES = 16;
const MAX_SPLIT_ATTEMPTS = 4096;
const RPC_FAILURES = new Set(['RPC_UNAVAILABLE', 'WRONG_CHAIN', 'INVALID_RPC_RESULT']);

function normalizeAddress(address) {
  if (typeof address !== 'string' || !ADDRESS.test(address) || /^0x0{40}$/i.test(address)) {
    throw new TypeError('Expected a nonzero EVM address');
  }
  return address.toLowerCase();
}

function transferRow(log, target, tokenAddress, tokenIndex) {
  if (log.topics.length !== 3 || !ADDRESS_WORD.test(log.topics[1]) ||
      !ADDRESS_WORD.test(log.topics[2]) || !UINT_WORD.test(log.data)) {
    throw new BindingError('INVALID_RPC_RESULT', 'Invalid stock Transfer log');
  }
  const from = '0x' + log.topics[1].slice(-40).toLowerCase();
  const to = '0x' + log.topics[2].slice(-40).toLowerCase();
  const direction = from === target && to === target ? 'self' : from === target ? 'outgoing' : 'incoming';
  const amountRaw = BigInt(log.data);
  const blockHash = log.blockHash.toLowerCase();
  const logIndex = BigInt(log.logIndex);
  return {
    id: blockHash + ':' + logIndex,
    tokenAddress, tokenIndex, direction, from, to,
    amountRaw, decimals: 8, amount: formatUnits(amountRaw),
    blockNumber: BigInt(log.blockNumber), blockHash,
    transactionHash: log.transactionHash.toLowerCase(),
    transactionIndex: BigInt(log.transactionIndex), logIndex,
  };
}

function compareRows(a, b) {
  const order = a.blockNumber - b.blockNumber || a.transactionIndex - b.transactionIndex ||
    a.logIndex - b.logIndex;
  return order < 0n ? -1 : order > 0n ? 1 : a.id.localeCompare(b.id);
}

/** Load Transfer history for a target selected from the active roster snapshot. */
export async function loadTransferHistory(binding, snapshot, claimedContract, { signal, onProgress } = {}) {
  const target = normalizeAddress(claimedContract);
  function ensureSnapshot() {
    if (!snapshot || binding.snapshot !== snapshot) {
      throw new BindingError('SNAPSHOT_DISCARDED', 'History snapshot is no longer active');
    }
  }
  ensureSnapshot();

  const endBlock = snapshot.number;
  const ranges = [...historyRanges(endBlock)];
  const startBlock = ranges[0][0];
  const rows = new Map();
  let tokens = null;
  let totalCoverage = null;
  let scannedCoverage = 0n;
  let missingCoverage = 0n;
  let attempts = 0;
  let splitAttempts = 0;
  let consecutiveFailures = 0;
  let stopReason = signal?.aborted ? 'cancelled' : null;

  const progress = () => ({
    snapshot, target, startBlock, endBlock, totalCoverage, scannedCoverage,
    missingCoverage, attempts, rowCount: rows.size,
  });

  if (!stopReason) {
    try {
      const [listed] = await binding.read(snapshot, 'stockTokens');
      tokens = Array.from(listed, normalizeAddress);
      if (tokens.length < 1 || tokens.length > 500 || new Set(tokens).size !== tokens.length) {
        throw new TypeError('Invalid frozen stock list');
      }
    } catch (error) {
      if (!RPC_FAILURES.has(error.code)) throw error;
      stopReason = 'outage';
    }
    ensureSnapshot();
    if (signal?.aborted) stopReason = 'cancelled';
  }
  if (!tokens) {
    const gaps = [{ tokenAddress: null, tokenIndex: null, direction: 'both',
      fromBlock: startBlock, toBlock: endBlock, reason: stopReason }];
    onProgress?.(progress());
    ensureSnapshot();
    return { ...progress(), status: stopReason, tokens, rows: [], gaps };
  }

  const filters = tokens.flatMap((tokenAddress, tokenIndex) => [
    { tokenAddress, tokenIndex, direction: 'outgoing', topics: stockCodec.encodeFilterTopics('Transfer', [target]) },
    { tokenAddress, tokenIndex, direction: 'incoming', topics: stockCodec.encodeFilterTopics('Transfer', [null, target]) },
  ].map(filter => ({ ...filter, nextBlock: startBlock, gaps: [] })));
  totalCoverage = (endBlock - startBlock + 1n) * BigInt(filters.length);

  function addGap(filter, fromBlock, toBlock, reason) {
    const previous = filter.gaps.at(-1);
    if (previous?.reason === reason && previous.toBlock + 1n === fromBlock) {
      previous.toBlock = toBlock;
    } else {
      const { tokenAddress, tokenIndex, direction } = filter;
      filter.gaps.push({ tokenAddress, tokenIndex, direction, fromBlock, toBlock, reason });
    }
    missingCoverage += toBlock - fromBlock + 1n;
    filter.nextBlock = toBlock + 1n;
  }

  async function scan(filter, fromBlock, toBlock, isSplit = false) {
    if (signal?.aborted) stopReason = 'cancelled';
    if (stopReason) return;
    if (isSplit && splitAttempts >= MAX_SPLIT_ATTEMPTS) {
      stopReason = 'retry-limit';
      return;
    }
    if (isSplit) splitAttempts++;
    attempts++;

    let decoded;
    try {
      const logs = await binding.getLogs(snapshot, {
        address: filter.tokenAddress, fromBlock, toBlock, topics: filter.topics,
      });
      decoded = logs.map(log => transferRow(log, target, filter.tokenAddress, filter.tokenIndex));
    } catch (error) {
      if (!RPC_FAILURES.has(error.code)) throw error;
    }
    ensureSnapshot();
    if (signal?.aborted) {
      stopReason = 'cancelled';
      return;
    }

    if (decoded) {
      consecutiveFailures = 0;
      for (const row of decoded) rows.set(row.id, row);
      scannedCoverage += toBlock - fromBlock + 1n;
      filter.nextBlock = toBlock + 1n;
    } else if (++consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      stopReason = 'outage';
    } else if (fromBlock === toBlock) {
      addGap(filter, fromBlock, toBlock, 'provider-error');
    } else {
      onProgress?.(progress());
      for (const [left, right] of bisectRange(fromBlock, toBlock)) {
        await scan(filter, left, right, true);
      }
      return;
    }
    onProgress?.(progress());
  }

  onProgress?.(progress());
  for (const [from, to] of ranges) {
    for (const filter of filters) {
      await scan(filter, from, to);
      if (stopReason) break;
    }
    if (stopReason) break;
  }
  if (stopReason) {
    for (const filter of filters) {
      if (filter.nextBlock <= endBlock) addGap(filter, filter.nextBlock, endBlock, stopReason);
    }
    onProgress?.(progress());
  }
  ensureSnapshot();

  const gaps = filters.flatMap(filter => filter.gaps);
  return {
    ...progress(),
    status: stopReason ?? (gaps.length ? 'partial' : 'complete'),
    tokens, rows: [...rows.values()].sort(compareRows), gaps,
  };
}
