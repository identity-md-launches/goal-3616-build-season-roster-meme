const ADDRESS_WORD = /^0x[0-9a-fA-F]{64}$/;
const BOOL_WORD = /^0x[0-9a-fA-F]{64}$/;

/** Classify a live proof recheck. ethCall must resolve to encoded return data;
 * reject means RPC failure (unknown), while a resolved {reverted:true} is stale.
 */
export async function recheckProof({ kind, admin, hasCode, ethCall }) {
  if (hasCode === false) return 'stale';
  if (hasCode === 'unknown') return 'unknown';
  if (typeof ethCall !== 'function') throw new TypeError('ethCall must be a function');
  try {
    const result = await ethCall();
    if (result?.reverted === true) return 'stale';
    const data = typeof result === 'string' ? result : result?.data;
    if (typeof data !== 'string' || data.length < 66) return 'stale';
    const word = `0x${data.slice(2, 66)}`;
    if (kind === 0) {
      if (!ADDRESS_WORD.test(word) || !/^0x[0-9a-fA-F]{40}$/.test(admin)) return 'stale';
      return word.toLowerCase() === `0x${admin.slice(2).padStart(64, '0')}`.toLowerCase() ? 'current' : 'stale';
    }
    if (kind === 1) {
      if (!BOOL_WORD.test(word)) return 'stale';
      return BigInt(word) === 1n ? 'current' : 'stale';
    }
    return 'stale';
  } catch {
    return 'unknown';
  }
}
