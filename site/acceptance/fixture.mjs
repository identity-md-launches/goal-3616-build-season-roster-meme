import { abiHash, createCodec, proofCodec, rosterCodec, RPC_URLS, ROSTER_ABI, stockCodec } from '../binding/index.js';
import { id } from '../binding/vendor/ethers.js';

export const addr = n => '0x' + n.toString(16).padStart(40, '0');
export const q = n => '0x' + BigInt(n).toString(16);
export const hash = n => '0x' + BigInt(n).toString(16).padStart(64, 'b');
const pad = a => '0x' + a.slice(2).padStart(64, '0');
export const [roster, admin, nominee, outsider, endorser, other, missing, ...targets] =
  [0xb00, 0xb01, 0xb02, 0xb03, 0xb04, 0xb05, 0xb06, 0xb07, 0xb08, 0xb09].map(addr);
export const stocks = [0xc00, 0xc01, 0xc02].map(addr);
export const txHash = hash(999);
export const hostile = '<img src=x onerror=alert(1)>' + 'L'.repeat(35);
export const handoff = {
  version: 1, chainId: 8453, launchId: '79f542dc-c2ec-4c85-972e-fbf48162dc13',
  sourceCommit: 'ab'.repeat(20), attestationHash: 'cd'.repeat(32),
  contracts: [{ name: 'SeasonRoster', address: roster, abiPath: 'abi.json', abiHash: abiHash(ROSTER_ABI) }],
};
const scaled = createCodec(['function balanceOfUI(address) view returns (uint256)']);
const failure = (message, data) => ({ error: { code: data ? 3 : -32000, message, data } });
export const firstBlock = 100001n;
export const initialBlock = 200000n;
const selfBlock = 100050n;
const gapBlock = 100101n;

export function makeChain() {
  const trace = [];
  const chain = { trace, number: initialBlock, fork: false, paused: false, primaryDown: false, receipt: null };
  const views = {
    owner: () => [admin], pendingOwner: () => [nominee],
    pausedUntil: () => [chain.paused ? 1700005000n : 0n], pauseBudgetUsed: () => [3600n],
    stockTokens: () => [stocks], entryCount: () => [22n],
    entry: ([entry]) => [[entry === 1n ? hostile : 'Entry ' + entry, 'javascript:alert(1)',
      'https://example.test/' + 'p'.repeat(175), 0n, admin, nominee]],
    contractsOf: ([entry]) => entry === 1n ? [targets, [0n, 1n, 0n], [80n, 81n, 82n]] : [[], [], []],
    entryOf: ([target]) => [targets.includes(target.toLowerCase()) ? 1n : 0n, 0n, 80n],
    endorsementsOf: ([wallet]) => {
      if (wallet.toLowerCase() === endorser) return [[1n, 21n, 22n], [0n, 0n, 1n]];
      if (wallet.toLowerCase() === other) return [[1n], [1n]];
      if (wallet.toLowerCase() === missing) return [[1n], [2n]];
      if (wallet.toLowerCase() === admin) return [[2n], [0n]];
      return [[], []];
    },
    endorsersOf: ([entry]) => entry === 1n ? [[endorser, other, missing], [0n, 1n, 2n]] : [[], []],
  };
  function call({ to, data }) {
    to = to.toLowerCase();
    if (to === roster) {
      const { name, args } = rosterCodec.parseTransaction({ data });
      if (views[name]) return rosterCodec.encodeFunctionResult(name, views[name](args));
      if (name !== 'claim') throw new Error('Unexpected roster call ' + name);
      switch (args[1].toLowerCase()) {
        case targets[0]: return '0x';
        case targets[1]: return failure('execution reverted', id('InvalidProof()').slice(0, 10));
        case targets[2]: return failure('claim simulation unavailable');
        default: throw new Error('Unexpected claim simulation');
      }
    }
    const token = stocks.indexOf(to);
    if (token >= 0) {
      const ui = data.startsWith(scaled.selector('balanceOfUI'));
      const codec = ui ? scaled : stockCodec;
      const name = ui ? 'balanceOfUI' : 'balanceOf';
      const [address] = codec.decodeFunctionData(name, data);
      const wallet = address.toLowerCase();
      if (ui && (wallet === missing || (wallet === targets[0] && token === 2))) return failure('balance unavailable');
      let amount = 0n;
      if (wallet === targets[0] && token === 0) amount = ui ? 300000000n : 150000000n;
      if (wallet === endorser && token === 0) amount = 100000001n;
      if (wallet === other && token === 1) amount = 700000000n;
      if (wallet === admin && token === 0) amount = 1n;
      return codec.encodeFunctionResult(name, [amount]);
    }
    if (to === targets[0] || to === targets[2]) return proofCodec.encodeFunctionResult('owner', [admin]);
    if (to === targets[1]) return proofCodec.encodeFunctionResult('hasRole', [false]);
    throw new Error('Unexpected eth_call destination ' + to);
  }
  chain.rpc = (url, method, params) => {
    const item = { url, method, params, head: q(chain.number) };
    trace.push(item);
    const primary = url === RPC_URLS[0];
    if (chain.primaryDown && primary && method === 'eth_call' &&
      params[0].to === roster && params[0].data === rosterCodec.selector('owner')) {
      return failure('primary owner read outage');
    }
    switch (method) {
      case 'eth_chainId': return '0x2105';
      case 'eth_getBlockByNumber': {
        const height = params[0] === 'safe' ? chain.number : BigInt(params[0]);
        return item.block = { number: q(height), timestamp: q(1700000000),
          hash: hash(height + (chain.fork ? 1000000n : 0n)) };
      }
      case 'eth_getCode': return '0x6080';
      case 'eth_call': return call(params[0]);
      case 'eth_getTransactionReceipt': return chain.receipt;
      case 'eth_getLogs': {
        const [{ address, fromBlock, toBlock, topics }] = params;
        const from = BigInt(fromBlock), to = BigInt(toBlock);
        const transfer = id('Transfer(address,address,uint256)');
        // A filter names one frozen stock or a unique group of them.
        const group = Array.isArray(address) ? address : [address];
        if (!group.length || new Set(group).size !== group.length || !group.every(a => stocks.includes(a)) ||
          topics[0] !== transfer ||
          ![[pad(targets[0])], [null, pad(targets[0])]].some(t => JSON.stringify(t) === JSON.stringify(topics.slice(1)))) {
          throw new Error('Unexpected log filter');
        }
        if (from <= gapBlock && gapBlock <= to && group.includes(stocks[0])) return failure('gap at 100101');
        if (from <= selfBlock && selfBlock <= to && group.includes(stocks[0])) {
          return [{ address: stocks[0], topics: [transfer, pad(targets[0]), pad(targets[0])], data: pad(q(250000000)),
            blockHash: hash(selfBlock), blockNumber: q(selfBlock), transactionHash: hash(987),
            logIndex: '0x2', transactionIndex: '0x1', removed: false }];
        }
        return [];
      }
      default: throw new Error('Unexpected public RPC method ' + method);
    }
  };
  return chain;
}
