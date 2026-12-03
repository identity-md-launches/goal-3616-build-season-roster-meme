import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createBinding, createHTTPTransport, RPCError, RPC_URLS, CHAIN_ID, ROSTER_ABI,
  ROSTER_WRITES, ROSTER_READS, rosterCodec, stockCodec, proofCodec, createCodec,
  abiHash, canonicalJSON, ZERO_ROLE, TRANSFER_TOPIC, toQuantity } from './index.js';

const fixtures = JSON.parse(await readFile(new URL('./fixtures/roundtrips.json', import.meta.url)));
const { a, b } = fixtures;
const hash = '0x' + 'ab'.repeat(32), replacement = '0x' + 'cd'.repeat(32);
const q = n => '0x' + BigInt(n).toString(16);
const word = n => '0x' + BigInt(n).toString(16).padStart(64, '0');
const plain = v => Array.isArray(v) ? Array.from(v, plain) : typeof v === 'string' && /^0x[0-9a-f]{40}$/i.test(v) ? v.toLowerCase() : v;
const output = name => fixtures.outputs.find(x => x.name === name).data;
const baseBlock = () => ({ number: q(200123), hash, timestamp: q(1796292000) });
function handoff() {
  // Test-only synthetic provenance; never published as a deployment asset.
  return { version: 1, chainId: 8453, launchId: 'b7b649e0-f786-4a61-a46f-a2f291d8ff6b',
    sourceCommit: 'be1079b332413671aca935d4284391ecdf51f65e', attestationHash: '12'.repeat(32),
    contracts: [{ name: 'SeasonRoster', address: a, abiHash: fixtures.abiHash, abiPath: 'abi/SeasonRoster.json' }] };
}
function harness(options = {}) {
  const h = { handoff: options.handoff ?? handoff(), abi: structuredClone(ROSTER_ABI),
    calls: [], assets: [], blocks: RPC_URLS.map(baseBlock), code: '0x6080', logs: [], hook: null,
    missing: false, assetHook: null, ...options };
  h.fetch = async (url, init) => {
    h.assets.push({ url, init });
    if (h.assetHook) {
      const override = await h.assetHook(url, init);
      if (override !== undefined) return override;
    }
    const path = new URL(url).pathname;
    if (path === '/export/imd-deployment.json') return { ok: !h.missing, status: h.missing ? 404 : 200, json: async () => structuredClone(h.handoff) };
    if (path === '/export/abi/SeasonRoster.json') return { ok: true, status: 200, json: async () => structuredClone(h.abi) };
    assert.fail(`Unexpected asset fetch: ${url}`);
  };
  h.transport = async (url, method, params) => {
    assert.ok(RPC_URLS.includes(url));
    h.calls.push({ url, method, params: structuredClone(params) });
    if (h.hook) {
      const result = await h.hook(url, method, params);
      if (result !== undefined) return result;
    }
    if (method === 'eth_chainId') return q(CHAIN_ID);
    if (method === 'eth_getBlockByNumber') return { ...h.blocks[RPC_URLS.indexOf(url)] };
    if (method === 'eth_getCode') return h.code;
    if (method === 'eth_call') {
      const selector = params[0].data.slice(0, 10);
      for (const name of ['owner', 'entry', 'contractsOf', 'entryOf', 'endorsementsOf', 'endorsersOf', 'stockTokens']) {
        if (selector === rosterCodec.selector(name)) return output(name);
      }
      if (selector === stockCodec.selector('balanceOf')) return output('balanceOf');
      if (selector === stockCodec.selector('decimals')) return output('decimals');
      if (selector === proofCodec.selector('hasRole')) return output('hasRole');
      return word(7);
    }
    if (method === 'eth_getLogs') return structuredClone(h.logs);
    assert.fail(`Unexpected RPC method: ${method}`);
  };
  h.binding = createBinding({ fetch: h.fetch, transport: h.transport, baseURL: 'https://local.invalid/export/' });
  return h;
}
async function ready(options) {
  const h = harness(options);
  const state = await h.binding.refresh();
  assert.equal(state.status, 'ready');
  h.snapshot = state.snapshot;
  return h;
}
const codeIs = code => error => error.code === code;

for (const fixture of fixtures.writes) {
  const name = fixture.signature.split('(')[0];
  const codec = name === 'balanceOf' || name === 'decimals' ? stockCodec : name === 'hasRole' ? proofCodec : rosterCodec;
  test(`Foundry calldata round trip: ${fixture.signature}`, () => {
    assert.equal(codec.signature(name), fixture.signature);
    assert.equal(codec.encodeFunctionData(name, fixture.args), fixture.data);
    const decoded = codec.decodeFunctionData(name, fixture.data);
    assert.equal(codec.encodeFunctionData(name, decoded), fixture.data);
    assert.equal(codec.parseTransaction({ data: fixture.data }).name, name);
  });
}

test('real ABI hash matches independent cast Keccak fixture and recursive key ordering', () => {
  assert.equal(abiHash(ROSTER_ABI), fixtures.abiHash);
  const reversedKeys = v => Array.isArray(v) ? v.map(reversedKeys) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).reverse().map(k => [k, reversedKeys(v[k])])) : v;
  assert.equal(abiHash(reversedKeys(ROSTER_ABI)), fixtures.abiHash);
  assert.notEqual(abiHash([...ROSTER_ABI].reverse()), fixtures.abiHash);
  assert.equal(canonicalJSON({ z: [{ b: 1, a: 2 }], a: 'x' }), '{"a":"x","z":[{"a":2,"b":1}]}');
  assert.throws(() => abiHash({ abi: ROSTER_ABI }), TypeError);
});

test('dynamic Entry tuple, parallel arrays and large numbers decode real Solidity output', () => {
  const expected = {
    entry: [[fixtures.name, fixtures.repo, fixtures.demo, 2n, a, '0x' + '00'.repeat(20)]],
    contractsOf: [[a, b], [0n, 1n], [200000n, 200001n]],
    entryOf: [7n, 1n, 200001n],
    endorsementsOf: [[1n, 7n, 9n], [0n, 444n, 2n]],
    endorsersOf: [[a, b], [0n, 444n]],
    stockTokens: [[a, b]],
  };
  for (const [name, values] of Object.entries(expected)) {
    const result = rosterCodec.decodeFunctionResult(name, output(name));
    assert.deepEqual(plain(result), values);
    assert.equal(rosterCodec.encodeFunctionResult(name, result), output(name));
  }
  const [entry] = rosterCodec.decodeFunctionResult('entry', output('entry'));
  assert.equal(entry.name, fixtures.name);
  assert.equal(entry.repoURL, fixtures.repo);
  assert.equal(entry.track, 2n);
  assert.deepEqual(plain(rosterCodec.decodeFunctionResult('contractsOf', output('contractsOf')).kinds), [0n, 1n]);
  assert.equal(stockCodec.decodeFunctionResult('balanceOf', output('balanceOf'))[0], (1n << 128n) - 1n);
  assert.equal(stockCodec.decodeFunctionResult('decimals', output('decimals'))[0], 8n);
  assert.equal(proofCodec.decodeFunctionResult('hasRole', output('hasRole'))[0], true);
  assert.equal(proofCodec.decodeFunctionResult('owner', output('owner'))[0].toLowerCase(), a);
});

test('nested dynamic tuple arrays use real ABI offsets', () => {
  const codec = createCodec(['function nested() view returns ((string name, (uint256 n,string s)[] rows)[])']);
  const values = [[['hello', [[3n, '世界'], [5n, '']]], ['bye', []]]];
  const encoded = codec.encodeFunctionResult('nested', values);
  assert.deepEqual(plain(codec.decodeFunctionResult('nested', encoded)), values);
  assert.throws(() => codec.decodeFunctionResult('nested', '0x20'));
});

test('Transfer topics/log decoding and roster error decoding', () => {
  assert.equal(TRANSFER_TOPIC, '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef');
  const topics = stockCodec.encodeFilterTopics('Transfer', [a, b]);
  const parsed = stockCodec.parseLog({ topics, data: word(9007199254740993n) });
  assert.equal(parsed.name, 'Transfer');
  assert.equal(parsed.args.from.toLowerCase(), a);
  assert.equal(parsed.args.to.toLowerCase(), b);
  assert.equal(parsed.args.value, 9007199254740993n);
  assert.equal(rosterCodec.parseError('0x82b42900').name, 'Unauthorized');
});

test('missing handoff is normal, makes no RPC requests and cannot enable reads/writes', async () => {
  const h = harness({ missing: true });
  assert.deepEqual(await h.binding.refresh(), { status: 'awaiting-deployment' });
  assert.equal(h.calls.length, 0);
  assert.equal(h.binding.address, null);
  assert.equal(h.binding.snapshot, null);
  assert.throws(() => h.binding.encodeWrite(null, 'acceptOwner'), codeIs('SNAPSHOT_DISCARDED'));
  await assert.rejects(h.binding.read(null, 'owner'), codeIs('SNAPSHOT_DISCARDED'));
  assert.equal(h.assets[0].url, 'https://local.invalid/export/imd-deployment.json');
  assert.equal(h.assets[0].init.cache, 'no-store');
});

for (const [label, mutate] of [
  ['wrong version', h => { h.version = 2; }],
  ['wrong chain', h => { h.chainId = 1; }],
  ['string chain', h => { h.chainId = '8453'; }],
  ['no contracts', h => { h.contracts = []; }],
  ['duplicate roster', h => { h.contracts.push({ ...h.contracts[0] }); }],
  ['additional contract', h => { h.contracts.push({ ...h.contracts[0], name: 'Other' }); }],
  ['wrong name', h => { h.contracts[0].name = 'Other'; }],
  ['missing provenance', h => { delete h.attestationHash; }],
  ['missing ABI hash', h => { delete h.contracts[0].abiHash; }],
  ['missing ABI path', h => { delete h.contracts[0].abiPath; }],
  ['remote ABI', h => { h.contracts[0].abiPath = 'https://evil.invalid/abi.json'; }],
  ['traversal ABI', h => { h.contracts[0].abiPath = '../abi.json'; }],
  ['encoded traversal ABI', h => { h.contracts[0].abiPath = '%2e%2e/abi.json'; }],
  ['absolute ABI', h => { h.contracts[0].abiPath = '/abi.json'; }],
]) {
  test(`handoff fails closed: ${label}`, async () => {
    const h = harness(); mutate(h.handoff);
    await assert.rejects(h.binding.refresh(), codeIs('INVALID_HANDOFF'));
    assert.equal(h.binding.state.status, 'error');
    assert.equal(h.binding.address, null);
    assert.equal(h.binding.snapshot, null);
    assert.equal(h.calls.length, 0);
  });
}
for (const addr of ['0x' + '00'.repeat(20), '0x1234', null]) {
  test(`handoff rejects invalid or zero address ${addr}`, async () => {
    const h = harness(); h.handoff.contracts[0].address = addr;
    await assert.rejects(h.binding.refresh(), codeIs('INVALID_ADDRESS'));
    assert.equal(h.calls.length, 0);
  });
}

test('ABI hash mismatch cannot use RPC or enable writes', async () => {
  const h = harness(); h.abi[1].name = 'changed';
  await assert.rejects(h.binding.refresh(), codeIs('ABI_MISMATCH'));
  assert.equal(h.calls.length, 0);
});

test('attested ABI with wrong outputs still cannot substitute another contract interface', async () => {
  const h = harness();
  h.abi.find(f => f.name === 'entry').outputs[0].components[0].type = 'uint256';
  h.handoff.contracts[0].abiHash = abiHash(h.abi);
  await assert.rejects(h.binding.refresh(), codeIs('ABI_MISMATCH'));
  assert.equal(h.calls.length, 0);
});

test('ABI JSON array required; no artifact wrapper silently accepted', async () => {
  const h = harness({ abi: { abi: ROSTER_ABI } });
  await assert.rejects(h.binding.refresh(), codeIs('ABI_MISMATCH'));
});

test('no deployed code at safe block prevents enabling use', async () => {
  const h = harness({ code: '0x' });
  await assert.rejects(h.binding.refresh(), codeIs('NO_CODE'));
  assert.equal(h.binding.state.status, 'error');
  assert.equal(h.binding.address, null);
  assert.equal(h.binding.snapshot, null);
});

test('code validation remains private until it succeeds', async () => {
  const h = harness();
  h.hook = async (_url, method) => {
    if (method === 'eth_getCode') {
      assert.equal(h.binding.address, null);
      assert.equal(h.binding.snapshot, null);
      assert.equal(h.binding.state.status, 'loading');
    }
  };
  assert.equal((await h.binding.refresh()).status, 'ready');
});

test('all RPCs on wrong chain fail before safe or code', async () => {
  const h = harness(); h.hook = async (_url, method) => method === 'eth_chainId' ? '0x1' : undefined;
  await assert.rejects(h.binding.refresh(), codeIs('WRONG_CHAIN'));
  assert.ok(h.calls.every(c => c.method === 'eth_chainId'));
});

test('safe resolves once and every read uses its explicit number, hash and timestamp', async () => {
  const h = await ready();
  assert.equal(h.snapshot.chainId, 8453);
  assert.equal(h.snapshot.number, 200123n);
  assert.equal(h.snapshot.hash, hash);
  assert.equal(h.snapshot.timestamp, 1796292000n);
  assert.ok(Object.isFrozen(h.snapshot));
  assert.equal(h.binding.address, a);
  const [entry] = await h.binding.read(h.snapshot, 'entry', [7n]);
  assert.equal(entry.name, fixtures.name);
  await h.binding.read(h.snapshot, 'entryCount');
  assert.equal(h.calls.filter(c => c.method === 'eth_getBlockByNumber' && c.params[0] === 'safe').length, 1);
  for (const c of h.calls.filter(c => c.method === 'eth_call')) {
    assert.equal(c.params[1], q(200123));
    assert.equal(c.params[0].from, a);
    assert.equal(c.params[0].to, a);
  }
  const methods = h.calls.slice(-4).map(c => c.method);
  assert.deepEqual(methods, ['eth_chainId', 'eth_getBlockByNumber', 'eth_call', 'eth_getBlockByNumber']);
});

test('unsigned write requests cover every exact roster write, no wallet RPC', async () => {
  const h = await ready();
  assert.equal(ROSTER_WRITES.length, 12);
  assert.equal(ROSTER_READS.length, 11);
  for (const name of ROSTER_WRITES) {
    const f = fixtures.writes.find(f => f.signature.split('(')[0] === name);
    assert.deepEqual(h.binding.encodeWrite(h.snapshot, name, f.args), { to: a, data: f.data, value: '0x0' });
  }
  assert.throws(() => h.binding.encodeWrite(h.snapshot, 'approve', [a, 1n]), codeIs('INVALID_ARGUMENT'));
  assert.throws(() => h.binding.encodeWrite(h.snapshot, 'owner'), codeIs('INVALID_ARGUMENT'));
  await assert.rejects(h.binding.read(h.snapshot, 'pause', [1n]), codeIs('INVALID_ARGUMENT'));
  assert.ok(!h.calls.some(c => /send|sign|approve/i.test(c.method)));
});

test('stock and proof calls require explicit caller and preserve the 30000 gas cap', async () => {
  const h = await ready();
  assert.throws(() => h.binding.ethCall(h.snapshot, { to: b, data: '0x' }), codeIs('INVALID_ADDRESS'));
  const [balance] = await h.binding.readContract(h.snapshot, {
    address: b, codec: stockCodec, functionName: 'balanceOf', args: [a], from: a,
  });
  assert.equal(balance, (1n << 128n) - 1n);
  const raw = await h.binding.ethCall(h.snapshot, {
    to: b, from: a, gas: 30000n, data: proofCodec.encodeFunctionData('hasRole', [ZERO_ROLE, a]),
  });
  assert.equal(raw, word(1));
  const call = h.calls.filter(c => c.method === 'eth_call').at(-1);
  assert.equal(call.params[0].gas, '0x7530');
  assert.equal(call.params[0].from, a);
  assert.equal(call.params[0].to, b);
  assert.equal(call.params[1], q(h.snapshot.number));
});

test('same-hash fallback uses chosen number without resolving safe on the fallback', async () => {
  const h = await ready();
  h.hook = async (url, method) => { if (url === RPC_URLS[0] && method === 'eth_call') throw Error('offline'); };
  assert.equal((await h.binding.read(h.snapshot, 'owner'))[0].toLowerCase(), a);
  const calls = h.calls.filter(c => c.url === RPC_URLS[1]);
  assert.deepEqual(calls.map(c => c.method), ['eth_chainId', 'eth_getBlockByNumber', 'eth_call', 'eth_getBlockByNumber']);
  assert.ok(calls.filter(c => c.method === 'eth_getBlockByNumber').every(c => c.params[0] === q(200123)));
  await h.binding.assertCanonical(h.snapshot);
  assert.equal(h.binding.state.status, 'ready');
});

test('wrong-chain fallback is skipped before reading data', async () => {
  const h = harness();
  h.hook = async (url, method) => url === RPC_URLS[0] && method === 'eth_chainId' ? '0x1' : undefined;
  const state = await h.binding.refresh();
  assert.equal(state.status, 'ready');
  assert.ok(h.calls.filter(c => c.url === RPC_URLS[0]).every(c => c.method === 'eth_chainId'));
});

test('replaced block on fallback discards whole snapshot rather than mixing reads', async () => {
  const h = await ready();
  h.blocks[1].hash = replacement;
  h.hook = async (url, method) => { if (url === RPC_URLS[0] && method === 'eth_call') throw Error('down'); };
  await assert.rejects(h.binding.read(h.snapshot, 'owner'), codeIs('SNAPSHOT_DISCARDED'));
  assert.equal(h.binding.state.status, 'snapshot-discarded');
  assert.equal(h.binding.snapshot, null);
  assert.equal(h.binding.address, null);
  assert.ok(!h.calls.some(c => c.url === RPC_URLS[1] && c.method === 'eth_call'));
  assert.throws(() => h.binding.encodeWrite(h.snapshot, 'acceptOwner'), codeIs('SNAPSHOT_DISCARDED'));
});

for (const [label, change] of [
  ['hash', x => { x.hash = replacement; }],
  ['number', x => { x.number = q(200124); }],
  ['timestamp', x => { x.timestamp = q(1796292001); }],
]) {
  test(`block ${label} changed during eth_call: returned data is discarded`, async () => {
    const h = await ready();
    h.hook = async (_url, method) => { if (method === 'eth_call') change(h.blocks[0]); };
    await assert.rejects(h.binding.read(h.snapshot, 'owner'), codeIs('SNAPSHOT_DISCARDED'));
    assert.ok(!h.calls.some(c => c.url === RPC_URLS[1]));
  });
}

test('disappeared chosen block discards snapshot', async () => {
  const h = await ready(); h.hook = async (_url, method) => method === 'eth_getBlockByNumber' ? null : undefined;
  await assert.rejects(h.binding.assertCanonical(h.snapshot), codeIs('SNAPSHOT_DISCARDED'));
});

test('code check fallback also checks the identical safe hash', async () => {
  const h = harness();
  h.blocks[1].hash = replacement;
  h.hook = async (url, method) => { if (url === RPC_URLS[0] && method === 'eth_getCode') throw Error('offline'); };
  await assert.rejects(h.binding.refresh(), codeIs('SNAPSHOT_DISCARDED'));
  assert.equal(h.calls.filter(c => c.method === 'eth_getBlockByNumber' && c.params[0] === 'safe').length, 1);
  assert.equal(h.binding.state.status, 'snapshot-discarded');
});

test('new refresh invalidates old snapshots, including lookalikes', async () => {
  const h = await ready();
  const old = h.snapshot;
  assert.throws(() => h.binding.getCode({ ...old }, a), codeIs('SNAPSHOT_DISCARDED'));
  h.blocks.forEach(x => { x.number = q(200124); });
  const state = await h.binding.refresh();
  assert.equal(state.snapshot.number, 200124n);
  await assert.rejects(h.binding.read(old, 'owner'), codeIs('SNAPSHOT_DISCARDED'));
  h.binding.invalidate();
  assert.equal(h.binding.snapshot, null);
  assert.throws(() => h.binding.encodeWrite(state.snapshot, 'acceptOwner'), codeIs('SNAPSHOT_DISCARDED'));
});

function log(n = 200123n) {
  return { address: b, blockNumber: q(n), blockHash: hash,
    transactionHash: '0x' + 'ef'.repeat(32), transactionIndex: '0x0', logIndex: '0x1', removed: false,
    topics: stockCodec.encodeFilterTopics('Transfer', [a, b]), data: word(99) };
}
test('bounded logs pin both endpoints, filter, and freeze the returned log records', async () => {
  const h = await ready({ logs: [log()] });
  const logs = await h.binding.getLogs(h.snapshot, { address: b, fromBlock: 199124n, toBlock: 200123n, topics: [TRANSFER_TOPIC] });
  assert.equal(logs.length, 1);
  assert.ok(Object.isFrozen(logs[0]));
  assert.ok(Object.isFrozen(logs[0].topics));
  const call = h.calls.find(c => c.method === 'eth_getLogs');
  assert.deepEqual(call.params, [{ address: b, fromBlock: q(199124), toBlock: q(200123), topics: [TRANSFER_TOPIC] }]);
  assert.equal(stockCodec.parseLog(logs[0]).args.value, 99n);
});
test('address-set logs send the set and accept only logs from its members', async () => {
  const c = '0x' + '0c'.repeat(20);
  const fromA = { ...log(), address: a.toUpperCase().replace('0X', '0x') };
  const h = await ready({ logs: [log(), fromA] });
  const logs = await h.binding.getLogs(h.snapshot, { address: [b, a], fromBlock: 200123n, toBlock: 200123n, topics: [TRANSFER_TOPIC] });
  assert.equal(logs.length, 2);
  const call = h.calls.find(x => x.method === 'eth_getLogs');
  assert.deepEqual(call.params[0].address, [b.toLowerCase(), a.toLowerCase()]);
  const outside = await ready({ logs: [log()] });
  await assert.rejects(outside.binding.getLogs(outside.snapshot, { address: [a, c], fromBlock: 200123n, toBlock: 200123n }),
    codeIs('RPC_UNAVAILABLE'));
  for (const set of [[], [a, a.toUpperCase().replace('0X', '0x')], Array.from({ length: 101 }, (_, i) => '0x' + (i + 1).toString(16).padStart(40, '0')),
    [a, '0x' + '0'.repeat(40)]]) {
    assert.throws(() => h.binding.getLogs(h.snapshot, { address: set, fromBlock: 200123n, toBlock: 200123n }),
      e => ['INVALID_ARGUMENT', 'INVALID_ADDRESS'].includes(e.code));
  }
  assert.equal(h.calls.filter(x => x.method === 'eth_getLogs').length, 1);
});
for (const [start, end] of [[199123n, 200123n], [200124n, 200124n], [2n, 1n], [100123n, 100124n]]) {
  test(`out-of-bounds logs rejected: ${start}..${end}`, async () => {
    const h = await ready();
    assert.throws(() => h.binding.getLogs(h.snapshot, { address: b, fromBlock: start, toBlock: end }), codeIs('INVALID_LOG_RANGE'));
    assert.equal(h.calls.filter(c => c.method === 'eth_getLogs').length, 0);
  });
}

test('genesis and lower boundary are inclusive, topic OR filters work', async () => {
  const h = await ready({ blocks: RPC_URLS.map(() => ({ ...baseBlock(), number: '0x0' })), logs: [log(0n)] });
  const topics = [[TRANSFER_TOPIC], null, stockCodec.encodeFilterTopics('Transfer', [null, b])[2]];
  assert.equal((await h.binding.getLogs(h.snapshot, { address: b, fromBlock: 0n, toBlock: 0n, topics })).length, 1);
  const normal = await ready();
  await normal.binding.getLogs(normal.snapshot, { address: b, fromBlock: 100124n, toBlock: 100124n });
});
for (const [label, mutate] of [
  ['outside range', l => { l.blockNumber = q(200122); }],
  ['removed', l => { l.removed = true; }],
  ['wrong address', l => { l.address = a; }],
  ['wrong topic', l => { l.topics[0] = replacement; }],
  ['wrong block hash', l => { l.blockHash = replacement; }],
  ['invalid data', l => { l.data = '0x1'; }],
  ['invalid log index', l => { l.logIndex = '0x01'; }],
]) {
  test(`RPC log validation: ${label}`, async () => {
    const row = log(); mutate(row);
    const h = await ready({ logs: [row] });
    await assert.rejects(h.binding.getLogs(h.snapshot, { address: b, fromBlock: 200123n, toBlock: 200123n, topics: [TRANSFER_TOPIC] }), codeIs('RPC_UNAVAILABLE'));
  });
}

test('a log request cannot accept results after a snapshot replacement', async () => {
  const h = await ready({ logs: [log()] });
  h.hook = async (_url, method) => { if (method === 'eth_getLogs') h.blocks[0].hash = replacement; };
  await assert.rejects(h.binding.getLogs(h.snapshot, { address: b, fromBlock: 200123n, toBlock: 200123n }), codeIs('SNAPSHOT_DISCARDED'));
});

test('invalid query topics, unsafe numbers and absent explicit ranges fail locally', async () => {
  const h = await ready();
  for (const topics of [['0x1'], [[]], 'latest']) {
    assert.throws(() => h.binding.getLogs(h.snapshot, { address: b, fromBlock: 200123n, toBlock: 200123n, topics }), codeIs('INVALID_ARGUMENT'));
  }
  assert.throws(() => h.binding.getLogs(h.snapshot, { address: b }), codeIs('INVALID_ARGUMENT'));
  assert.throws(() => toQuantity(Number.MAX_SAFE_INTEGER + 1), codeIs('INVALID_ARGUMENT'));
  assert.throws(() => toQuantity(-1n), codeIs('INVALID_ARGUMENT'));
  assert.equal(toQuantity(200123n), q(200123));
});

test('RPC failures preserve errors for callers that halve log chunks', async () => {
  const h = await ready();
  h.hook = async (_url, method) => { if (method === 'eth_getLogs') throw new RPCError({ code: -32005, message: 'range too large' }); };
  await assert.rejects(h.binding.getLogs(h.snapshot, { address: b, fromBlock: 200122n, toBlock: 200123n }), error => {
    assert.equal(error.code, 'RPC_UNAVAILABLE');
    assert.equal(error.errors.length, 2);
    assert.equal(error.cause.rpcCode, -32005);
    return true;
  });
  assert.equal(h.binding.state.status, 'ready');
});

test('in-flight read cannot leak a previous snapshot after refresh', async () => {
  const h = await ready();
  let release, entered;
  const pending = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  h.hook = async (_url, method) => { if (method === 'eth_call') { entered(); await pending; return output('owner'); } };
  const read = h.binding.read(h.snapshot, 'owner');
  await started;
  const fresh = await h.binding.refresh();
  release();
  await assert.rejects(read, codeIs('SNAPSHOT_DISCARDED'));
  assert.equal(h.binding.snapshot, fresh.snapshot);
  assert.equal(h.binding.state.status, 'ready');
});

test('superseded asynchronous refresh cannot clobber a newer state', async () => {
  const h = harness();
  let release, entered, first = true;
  const pending = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  h.assetHook = async () => {
    if (first) { first = false; entered(); await pending; return { status: 404, ok: false }; }
  };
  const older = h.binding.refresh();
  await started;
  const newer = await h.binding.refresh();
  release();
  await assert.rejects(older, codeIs('SNAPSHOT_DISCARDED'));
  assert.equal(h.binding.state, newer);
});

test('malformed or unavailable handoff differs from absent handoff', async () => {
  for (const response of [
    { ok: false, status: 500 },
    { ok: true, status: 200, json: async () => { throw Error('bad JSON'); } },
  ]) {
    const h = harness({ assetHook: async () => response });
    await assert.rejects(h.binding.refresh());
    assert.equal(h.binding.state.status, 'error');
    assert.equal(h.calls.length, 0);
  }
});

test('HTTP transport validates envelopes and retains JSON-RPC revert details', async () => {
  const sent = [];
  const transport = createHTTPTransport({ fetch: async (url, init) => {
    sent.push({ url, init }); const body = JSON.parse(init.body);
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: body.id, result: '0x2105' }) };
  } });
  assert.equal(await transport(RPC_URLS[0], 'eth_chainId', []), '0x2105');
  assert.equal(JSON.parse(sent[0].init.body).method, 'eth_chainId');
  assert.equal(sent[0].init.redirect, 'error');
  const badID = createHTTPTransport({ fetch: async () => ({ ok: true,
    json: async () => ({ jsonrpc: '2.0', id: 99, result: '0x2105' }) }) });
  await assert.rejects(badID(RPC_URLS[0], 'eth_chainId', []), codeIs('INVALID_RPC_RESULT'));
  const revert = createHTTPTransport({ fetch: async (_url, init) => ({ ok: true,
    json: async () => ({ jsonrpc: '2.0', id: JSON.parse(init.body).id, error: { code: 3, message: 'execution reverted', data: '0x82b42900' } }) }) });
  await assert.rejects(revert(RPC_URLS[0], 'eth_call', []), e => e instanceof RPCError && e.rpcCode === 3 && e.data === '0x82b42900');
});

test('HTTP transport has a finite timeout (tested with an abort-aware offline fetch)', async () => {
  const transport = createHTTPTransport({ timeoutMs: 5, fetch: async (_url, init) =>
    new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(Error('aborted')), { once: true })) });
  await assert.rejects(transport(RPC_URLS[0], 'eth_chainId', []), /aborted/);
});

test('JSON null is a wrong handoff, not the awaiting-deployment sentinel', async () => {
  const h = harness({ assetHook: async () => ({ ok: true, status: 200, json: async () => null }) });
  await assert.rejects(h.binding.refresh(), codeIs('INVALID_HANDOFF'));
  assert.equal(h.binding.state.status, 'error');
});

test('handoff removed after a successful refresh disables the old deployment', async () => {
  const h = await ready();
  h.missing = true;
  assert.deepEqual(await h.binding.refresh(), { status: 'awaiting-deployment' });
  assert.equal(h.binding.address, null);
  await assert.rejects(h.binding.read(h.snapshot, 'owner'), codeIs('SNAPSHOT_DISCARDED'));
});

test('same-hash fallback can validate initial code without selecting a new safe block', async () => {
  const h = harness();
  h.hook = async (url, method) => { if (url === RPC_URLS[0] && method === 'eth_getCode') throw Error('rate limited'); };
  const state = await h.binding.refresh();
  assert.equal(state.status, 'ready');
  assert.equal(h.calls.filter(c => c.method === 'eth_getBlockByNumber' && c.params[0] === 'safe').length, 1);
  assert.equal(h.calls.filter(c => c.method === 'eth_getCode').at(-1).url, RPC_URLS[1]);
  assert.equal(h.calls.filter(c => c.method === 'eth_getCode').at(-1).params[1], q(200123));
});

test('chainId is rechecked for reads even after a successful refresh', async () => {
  const h = await ready();
  h.hook = async (_url, method) => method === 'eth_chainId' ? '0x1' : undefined;
  const before = h.calls.filter(c => c.method === 'eth_call').length;
  await assert.rejects(h.binding.read(h.snapshot, 'owner'), codeIs('WRONG_CHAIN'));
  assert.equal(h.calls.filter(c => c.method === 'eth_call').length, before);
});

test('default handoff path is relative to the shipped module, without a deployment override', async () => {
  const urls = [];
  const binding = createBinding({ address: b, rpcURL: 'https://evil.invalid', fetch: async url => {
    urls.push(url); return { ok: false, status: 404 };
  }, transport: async () => assert.fail('No RPC may be called for absent deployment') });
  await binding.refresh();
  assert.deepEqual(urls, [new URL('../imd-deployment.json', import.meta.url).href]);
  assert.equal(binding.address, null);
});

test('HTTP transport rejects ambiguous, primitive and malformed error envelopes', async () => {
  for (const body of [
    'not an envelope', [], null,
    { jsonrpc: '2.0', id: 1 },
    { jsonrpc: '2.0', id: 1, error: null },
    { jsonrpc: '2.0', id: 1, error: { code: '3', message: 'bad' } },
    { jsonrpc: '2.0', id: 1, error: { code: 3 } },
    { jsonrpc: '2.0', id: 1, error: { code: 3, message: 'bad' }, result: '0x' },
  ]) {
    const transport = createHTTPTransport({ fetch: async () => ({ ok: true, json: async () => body }) });
    await assert.rejects(transport(RPC_URLS[0], 'eth_call', []), codeIs('INVALID_RPC_RESULT'));
  }
});

test('canonicalBlock pins an earlier height to the active safe view', async () => {
  const h = await ready();
  h.hook = async (_url, method, params) => method === 'eth_getBlockByNumber' && params[0] === q(200120)
    ? { number: q(200120), hash: replacement, timestamp: q(1796291990) } : undefined;
  assert.equal((await h.binding.canonicalBlock(h.snapshot, 200120n)).hash, replacement);
  assert.throws(() => h.binding.canonicalBlock(h.snapshot, 200124n), codeIs('INVALID_ARGUMENT'));
  h.hook = async (_url, method, params) => method === 'eth_getBlockByNumber' && params[0] === q(200120)
    ? { number: q(200119), hash: replacement, timestamp: q(1796291990) } : undefined;
  await assert.rejects(h.binding.canonicalBlock(h.snapshot, 200120n), codeIs('RPC_UNAVAILABLE'));
});
