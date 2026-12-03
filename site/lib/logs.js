import { HISTORY_BLOCKS, MAX_LOG_BLOCKS } from '../binding/index.js';

export function* historyRanges(endBlock) {
  const startBlock = endBlock >= HISTORY_BLOCKS ? endBlock - HISTORY_BLOCKS + 1n : 0n;
  for (let from = startBlock; from <= endBlock; from += MAX_LOG_BLOCKS) {
    const end = from + MAX_LOG_BLOCKS - 1n;
    yield [from, end < endBlock ? end : endBlock];
  }
}

export function bisectRange(from, to) {
  const middle = from + (to - from) / 2n;
  return [[from, middle], [middle + 1n, to]];
}

/** Fetch Transfer logs in a nonoverlapping coverage of the latest 100,000 blocks.
 * fetchRange(fromBlock, toBlock) receives inclusive numeric bounds and returns logs.
 * Failed ranges are bisected recursively; a failed single block is recorded as a gap.
 */
export async function fetchRecentTransferLogs(endBlock, fetchRange) {
  if (!Number.isSafeInteger(endBlock) || endBlock < 0) throw new TypeError('endBlock must be a nonnegative safe integer');
  if (typeof fetchRange !== 'function') throw new TypeError('fetchRange must be a function');
  const ranges = [...historyRanges(BigInt(endBlock))];
  const startBlock = Number(ranges[0][0]);
  const logs = [];
  const gaps = [];
  const fetchChunk = async (from, to) => {
    try {
      const result = await fetchRange(from, to);
      if (!Array.isArray(result)) throw new TypeError('fetchRange must return an array');
      for (const log of result) logs.push(log);
    } catch (error) {
      if (from === to) gaps.push({ fromBlock: from, toBlock: to, error });
      else {
        for (const [left, right] of bisectRange(BigInt(from), BigInt(to))) {
          await fetchChunk(Number(left), Number(right));
        }
      }
    }
  };
  for (const [from, to] of ranges) await fetchChunk(Number(from), Number(to));
  return { startBlock, endBlock, logs, gaps };
}
