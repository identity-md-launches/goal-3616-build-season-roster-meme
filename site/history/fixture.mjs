// Offline scripted Base RPC for history tests: one safe block, two vetted URLs, no network.
import assert from 'node:assert/strict';
import {
  abiHash, createBinding, rosterCodec, ROSTER_ABI, RPCError, toQuantity, TRANSFER_TOPIC,
} from '../binding/index.js';
import { loadTransferHistory } from './index.js';

export const address = n => '0x' + n.toString(16).padStart(40, '0');
export const word = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
export const target = address(1);
export const other = address(2);
export const stocks = [address(10), address(11)];
export const roster = address(20);
const manifest = {
  version: 1, chainId: 8453, launchId: '11111111-1111-1111-1111-111111111111',
  sourceCommit: 'a'.repeat(40), attestationHash: 'b'.repeat(64),
  contracts: [{ name: 'SeasonRoster', address: roster, abiPath: 'roster.json', abiHash: abiHash(ROSTER_ABI) }],
};

export function transferLog(token, block, index, from, to, amount, txIndex = 0) {
  return {
    address: token, blockNumber: toQuantity(block), blockHash: word(block + 1000),
    logIndex: toQuantity(index), transactionIndex: toQuantity(txIndex), transactionHash: word(999 + block),
    topics: [TRANSFER_TOPIC, word(from), word(to)], data: word(amount), removed: false,
  };
}

export function rejectRange() {
  throw new RPCError({ code: -32005, message: 'fixture limit' });
}

/** getLogs({url, tokens, token, direction, from, to}) scripts each eth_getLogs response. */
export async function fixture({ height, tokens = stocks, getLogs = () => [], blockHash = () => word(height + 1000) }) {
  const requests = [];
  const logCalls = [];
  const binding = createBinding({
    fetch: async url => Response.json(url.endsWith('imd-deployment.json') ? manifest : ROSTER_ABI),
    transport: async (url, method, params) => {
      requests.push({ url, method, params });
      switch (method) {
        case 'eth_chainId':
          return toQuantity(8453);
        case 'eth_getBlockByNumber':
          assert.ok(['safe', toQuantity(height)].includes(params[0]));
          return { number: toQuantity(height), hash: blockHash(url), timestamp: '0x100' };
        case 'eth_getCode':
          return '0x6000';
        case 'eth_call':
          assert.deepEqual(params, [{
            from: roster, to: roster, data: rosterCodec.encodeFunctionData('stockTokens'),
          }, toQuantity(height)]);
          return rosterCodec.encodeFunctionResult('stockTokens', [tokens]);
        case 'eth_getLogs': {
          const [filter] = params;
          const group = Array.isArray(filter.address) ? filter.address : [filter.address];
          assert.ok(group.length >= 1 && new Set(group).size === group.length, 'filter must name unique stocks');
          assert.ok(group.every(token => tokens.includes(token)), 'filter must use frozen stocks');
          assert.equal(Array.isArray(filter.address), group.length > 1, 'singletons stay string filters');
          assert.equal(filter.topics[0], TRANSFER_TOPIC);
          const direction = filter.topics.length === 2 ? 'outgoing' : 'incoming';
          assert.deepEqual(filter.topics, direction === 'outgoing' ?
            [TRANSFER_TOPIC, word(target)] : [TRANSFER_TOPIC, null, word(target)]);
          const call = {
            url, tokens: group, token: group.length === 1 ? group[0] : null, direction,
            from: Number(filter.fromBlock), to: Number(filter.toBlock),
          };
          logCalls.push(call);
          return getLogs(call);
        }
        default:
          assert.fail('Unexpected RPC method ' + method);
      }
    },
  });
  const { snapshot } = await binding.refresh();
  const setup = requests.length;
  return { binding, snapshot, requests, logCalls, setup,
    load: options => loadTransferHistory(binding, snapshot, target, options) };
}
