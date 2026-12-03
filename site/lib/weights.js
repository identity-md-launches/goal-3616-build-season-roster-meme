/**
 * Divide each wallet/token balance evenly across that wallet's endorsements of
 * the token. Balances are nested Maps or objects: balances[wallet][tokenIndex].
 * Returns per-endorsement rows and per-token/per-entry BigInt totals.
 */
export function calculateWeights(endorsements, balances) {
  const counts = new Map();
  const keyOf = (wallet, tokenIndex) => `${String(wallet).toLowerCase()}:${tokenIndex}`;
  for (const item of endorsements) {
    const key = keyOf(item.wallet, item.tokenIndex);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const getBalance = (wallet, tokenIndex) => {
    const row = balances instanceof Map ? balances.get(wallet) ?? balances.get(String(wallet).toLowerCase()) : balances?.[wallet] ?? balances?.[String(wallet).toLowerCase()];
    const value = row instanceof Map ? row.get(tokenIndex) ?? row.get(String(tokenIndex)) : row?.[tokenIndex];
    if (typeof value !== 'bigint' || value < 0n) throw new TypeError('each balance must be a nonnegative BigInt');
    return value;
  };
  const totalsByToken = new Map();
  const totalsByEntry = new Map();
  const rows = endorsements.map(({ wallet, entryId, tokenIndex }) => {
    const weight = getBalance(wallet, tokenIndex) / BigInt(counts.get(keyOf(wallet, tokenIndex)));
    if (!totalsByToken.has(tokenIndex)) totalsByToken.set(tokenIndex, new Map());
    if (!totalsByEntry.has(entryId)) totalsByEntry.set(entryId, new Map());
    const tokenEntries = totalsByToken.get(tokenIndex);
    const entryTokens = totalsByEntry.get(entryId);
    tokenEntries.set(entryId, (tokenEntries.get(entryId) ?? 0n) + weight);
    entryTokens.set(tokenIndex, (entryTokens.get(tokenIndex) ?? 0n) + weight);
    return { wallet, entryId, tokenIndex, weight };
  });
  return { endorsements: rows, totalsByToken, totalsByEntry };
}
