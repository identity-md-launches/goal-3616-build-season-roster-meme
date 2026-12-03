/** Fetch Transfer logs in a nonoverlapping coverage of the latest 100,000 blocks.
 * fetchRange(fromBlock, toBlock) receives inclusive numeric bounds and returns logs.
 * Failed ranges are bisected recursively; a failed single block is recorded as a gap.
 */
export async function fetchRecentTransferLogs(endBlock, fetchRange) {
  if (!Number.isSafeInteger(endBlock) || endBlock < 0) throw new TypeError('endBlock must be a nonnegative safe integer');
  if (typeof fetchRange !== 'function') throw new TypeError('fetchRange must be a function');
  const startBlock = Math.max(0, endBlock - 99_999);
  const logs = [];
  const gaps = [];
  const fetchChunk = async (from, to) => {
    try {
      const result = await fetchRange(from, to);
      if (!Array.isArray(result)) throw new TypeError('fetchRange must return an array');
      logs.push(...result);
    } catch (error) {
      if (from === to) gaps.push({ fromBlock: from, toBlock: to, error });
      else {
        const mid = Math.floor((from + to) / 2);
        await fetchChunk(from, mid);
        await fetchChunk(mid + 1, to);
      }
    }
  };
  for (let from = startBlock; from <= endBlock; from += 1000) {
    await fetchChunk(from, Math.min(endBlock, from + 999));
  }
  return { startBlock, endBlock, logs, gaps };
}
