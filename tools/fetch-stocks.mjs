import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const endpoint = 'https://api.coinbase.com/v1/tokenized-stocks';
const destination = new URL('../data/stocks.json', import.meta.url);

async function fetchStocks() {
  const tokensByAddress = new Map();
  const seenCursors = new Set();
  let cursor;

  do {
    const url = new URL(endpoint);
    if (cursor) url.searchParams.set('page_token', cursor);
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`Coinbase returned HTTP ${response.status}`);

    const page = await response.json();
    if (!Array.isArray(page.tokens)) throw new Error('Invalid Coinbase tokens page');
    for (const { contract_address, symbol, name, decimals } of page.tokens) {
      if (typeof contract_address !== 'string' || !/^0x[0-9a-f]{40}$/i.test(contract_address)) {
        throw new Error(`Invalid stock address: ${contract_address}`);
      }
      const address = contract_address.toLowerCase();
      if (/^0x0{40}$/.test(address)) throw new Error('Zero stock address');
      if (tokensByAddress.has(address)) throw new Error(`Duplicate stock address: ${address}`);
      if (decimals !== 8) throw new Error(`Invalid decimals for ${address}: ${decimals}`);
      if (typeof symbol !== 'string' || typeof name !== 'string') {
        throw new Error(`Invalid metadata for ${address}`);
      }
      tokensByAddress.set(address, { contract_address: address, symbol, name, decimals });
      if (tokensByAddress.size > 500) throw new Error('Stock count exceeds 500');
    }

    cursor = page.next_page_token;
    if (cursor != null && typeof cursor !== 'string') throw new Error('Invalid Coinbase page token');
    if (cursor && seenCursors.has(cursor)) throw new Error('Repeated Coinbase page token');
    if (cursor) seenCursors.add(cursor);
  } while (cursor);

  const addresses = [...tokensByAddress.keys()].sort();
  if (addresses.length === 0) throw new Error('Stock list is empty');
  const sha256 = createHash('sha256').update(addresses.join('\n')).digest('hex');
  return {
    chainId: 8453,
    count: addresses.length,
    sha256,
    addresses,
    tokens: addresses.map((address) => tokensByAddress.get(address)),
  };
}

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) {
  throw new Error('Usage: node tools/fetch-stocks.mjs [--check]');
}
const snapshot = await fetchStocks();
const json = JSON.stringify(snapshot, null, 2) + '\n';
if (args[0] === '--check') {
  if (await readFile(destination, 'utf8') !== json) {
    throw new Error(`Fresh snapshot differs (count ${snapshot.count}, SHA-256 ${snapshot.sha256})`);
  }
} else {
  await writeFile(destination, json);
}
console.log(`${snapshot.count} stocks, SHA-256 ${snapshot.sha256}`);
