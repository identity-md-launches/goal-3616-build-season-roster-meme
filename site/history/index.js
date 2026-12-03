import { BindingError, MAX_LOG_ADDRESSES, stockCodec } from '../binding/index.js';
import { formatUnits } from '../lib/format.js';
import { bisectRange, historyRanges, partitionGroups } from '../lib/logs.js';

const ADDRESS = /^0x[0-9a-f]{40}$/i;
const ADDRESS_WORD = /^0x0{24}[0-9a-f]{40}$/i;
const UINT_WORD = /^0x[0-9a-f]{64}$/i;
const MAX_CONSECUTIVE_FAILURES = 16;
const MAX_SPLIT_ATTEMPTS = 4096;
const RPC_FAILURES = new Set(['RPC_UNAVAILABLE', 'WRONG_CHAIN', 'INVALID_RPC_RESULT']);
/** Default number of frozen stock addresses per eth_getLogs filter. */
export const HISTORY_GROUP_SIZE = 50;

function normalizeAddress(address) {
  if (typeof address !== 'string' || !ADDRESS.test(address) || /^0x0{40}$/i.test(address)) {
    throw new TypeError('Expected a nonzero EVM address');
  }
  return address.toLowerCase();
}

function transferRow(log, target, filter) {
  if (log.topics.length !== 3 || !ADDRESS_WORD.test(log.topics[1]) ||
      !ADDRESS_WORD.test(log.topics[2]) || !UINT_WORD.test(log.data)) {
    throw new BindingError('INVALID_RPC_RESULT', 'Invalid stock Transfer log');
  }
  const { tokenAddress, tokenIndex } = filter;
  const from = '0x' + log.topics[1].slice(-40).toLowerCase();
  const to = '0x' + log.topics[2].slice(-40).toLowerCase();
  if ((filter.direction === 'outgoing' ? from : to) !== target) {
    throw new BindingError('INVALID_RPC_RESULT', 'Transfer log does not match the requested direction');
  }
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
export async function loadTransferHistory(binding, snapshot, claimedContract,
  { signal, onProgress, groupSize = HISTORY_GROUP_SIZE } = {}) {
  const target = normalizeAddress(claimedContract);
  if (!Number.isSafeInteger(groupSize) || groupSize < 1 || groupSize > MAX_LOG_ADDRESSES) {
    throw new TypeError(`groupSize must be an integer from 1 to ${MAX_LOG_ADDRESSES}`);
  }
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
  let groupLimit = groupSize;
  let groupRejections = 0;
  let stopReason = signal?.aborted ? 'cancelled' : null;

  const progress = () => ({
    snapshot, target, startBlock, endBlock, totalCoverage, scannedCoverage,
    missingCoverage, attempts, rowCount: rows.size, groupLimit, groupRejections,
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

  const topics = {
    outgoing: stockCodec.encodeFilterTopics('Transfer', [target]),
    incoming: stockCodec.encodeFilterTopics('Transfer', [null, target]),
  };
  const directions = Object.keys(topics);
  // One coverage record per stock and direction, in roster index order; groups only batch requests.
  const filters = tokens.flatMap((tokenAddress, tokenIndex) => directions.map(direction =>
    ({ tokenAddress, tokenIndex, direction, nextBlock: startBlock, gaps: [] })));
  const filterFor = (tokenIndex, direction) => filters[tokenIndex * directions.length + directions.indexOf(direction)];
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

  // Scans one direction for a group of same-direction filters; returns whether all of it was covered.
  async function scan(group, fromBlock, toBlock, isSplit = false) {
    if (signal?.aborted) stopReason = 'cancelled';
    if (stopReason) return false;
    if (isSplit && splitAttempts >= MAX_SPLIT_ATTEMPTS) {
      stopReason = 'retry-limit';
      return false;
    }
    if (isSplit) splitAttempts++;
    attempts++;

    const byAddress = new Map(group.map(filter => [filter.tokenAddress, filter]));
    let decoded;
    try {
      const logs = await binding.getLogs(snapshot, {
        address: group.length === 1 ? group[0].tokenAddress : group.map(filter => filter.tokenAddress),
        fromBlock, toBlock, topics: topics[group[0].direction],
      });
      decoded = logs.map(log => {
        const filter = byAddress.get(String(log.address).toLowerCase());
        const blockNumber = BigInt(log.blockNumber);
        if (!filter || blockNumber < fromBlock || blockNumber > toBlock) {
          throw new BindingError('INVALID_RPC_RESULT', 'Transfer log is outside the requested addresses or range');
        }
        return transferRow(log, target, filter);
      });
    } catch (error) {
      if (!RPC_FAILURES.has(error.code)) throw error;
    }
    ensureSnapshot();
    if (signal?.aborted) {
      stopReason = 'cancelled';
      return false;
    }

    if (decoded) {
      consecutiveFailures = 0;
      for (const row of decoded) rows.set(row.id, row);
      scannedCoverage += (toBlock - fromBlock + 1n) * BigInt(group.length);
      for (const filter of group) filter.nextBlock = toBlock + 1n;
      onProgress?.(progress());
      return true;
    }
    onProgress?.(progress());
    if (group.length > 1) {
      // A rejected address group is halved over the same range before any range halving.
      // Split attempts bound this; only singleton failures count toward an outage.
      const middle = Math.ceil(group.length / 2);
      let covered = true;
      for (const half of [group.slice(0, middle), group.slice(middle)]) {
        // A limit lowered while scanning the first half applies to the second.
        for (const part of partitionGroups(half, groupLimit)) {
          if (!await scan(part, fromBlock, toBlock, true)) covered = false;
          if (stopReason) return false;
        }
      }
      if (covered) {
        // Every part succeeded, so the provider rejected this group size: use smaller groups from now on.
        groupRejections++;
        if (middle < groupLimit) groupLimit = middle;
      }
      return covered;
    }
    const [filter] = group;
    if (++consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      stopReason = 'outage';
      return false;
    }
    if (fromBlock === toBlock) {
      addGap(filter, fromBlock, toBlock, 'provider-error');
      onProgress?.(progress());
      return false;
    }
    let covered = true;
    for (const [left, right] of bisectRange(fromBlock, toBlock)) {
      if (!await scan(group, left, right, true)) covered = false;
    }
    return covered;
  }

  onProgress?.(progress());
  const indexes = tokens.map((_, index) => index);
  scanning:
  for (const [from, to] of ranges) {
    for (const batch of partitionGroups(indexes, groupLimit)) {
      for (const direction of directions) {
        for (const members of partitionGroups(batch, groupLimit)) {
          await scan(members.map(index => filterFor(index, direction)), from, to);
          if (stopReason) break scanning;
        }
      }
    }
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
