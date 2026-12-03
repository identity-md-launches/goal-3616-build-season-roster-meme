import { abiHash, assertRosterABI, ROSTER_READS, ROSTER_WRITES } from './codec.js';
export { abiHash, canonicalJSON, createCodec, rosterCodec, stockCodec, proofCodec,
  STOCK_ABI, PROOF_ABI, ROSTER_ABI, ZERO_ROLE, TRANSFER_TOPIC, ROSTER_READS, ROSTER_WRITES } from './codec.js';

export const CHAIN_ID = 8453;
// Public Base endpoints; no keys, relays, runtime discovery or URL/address override.
export const RPC_URLS = Object.freeze([
  'https://base-rpc.publicnode.com',
  'https://mainnet.base.org',
]);
export const MAX_LOG_BLOCKS = 1000n;
export const HISTORY_BLOCKS = 100000n;
// Largest address set one eth_getLogs filter may carry; a string address stays a singleton filter.
export const MAX_LOG_ADDRESSES = 100;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const BARE_HASH = /^[0-9a-f]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HEX = /^0x(?:[0-9a-fA-F]{2})*$/;
const QUANTITY = /^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/;
const SITE_ROOT = new URL('../', import.meta.url);
const MISSING = Symbol('missing deployment');

export class BindingError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.name = 'BindingError';
    this.code = code;
  }
}
export class RPCError extends BindingError {
  constructor(error) {
    super('RPC_ERROR', error.message || 'RPC request failed');
    this.rpcCode = error.code;
    this.data = error.data;
  }
}
function fail(code, message) { throw new BindingError(code, message); }
function address(a) {
  if (typeof a !== 'string' || !ADDRESS.test(a) || /^0x0{40}$/i.test(a)) fail('INVALID_ADDRESS', 'A nonzero address is required');
  return a.toLowerCase();
}
function integer(n, label = 'integer') {
  if (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) return BigInt(n);
  if (typeof n === 'bigint' && n >= 0n) return n;
  fail('INVALID_ARGUMENT', `${label} must be a nonnegative BigInt or safe integer`);
}
export function toQuantity(n) { return '0x' + integer(n).toString(16); }
function quantity(q) {
  if (typeof q !== 'string' || !QUANTITY.test(q)) fail('INVALID_RPC_RESULT', 'Invalid RPC quantity');
  return BigInt(q);
}
function bytes(b) {
  if (typeof b !== 'string' || !HEX.test(b)) fail('INVALID_RPC_RESULT', 'Invalid RPC bytes');
  return b.toLowerCase();
}
function block(b) {
  if (!b || !HASH.test(b.hash)) fail('INVALID_RPC_RESULT', 'RPC did not return a block hash');
  return { number: quantity(b.number), hash: b.hash.toLowerCase(), timestamp: quantity(b.timestamp) };
}
function localURL(root, path) {
  // V1 abiPath is relative to the export root, not to the binding module. Do not
  // permit a manifest to fetch remote assets or traverse outside its static export.
  if (typeof path !== 'string' || !/^[a-zA-Z0-9_.\-/]+$/.test(path) || path.startsWith('/') ||
      path.split('/').some(s => !s || s === '.' || s === '..')) {
    fail('INVALID_HANDOFF', 'ABI path must be a local relative asset path');
  }
  return new URL(path, root);
}
function validateHandoff(h) {
  if (!h || h.version !== 1 || h.chainId !== CHAIN_ID) fail('INVALID_HANDOFF', 'Deployment must be published v1 on Base 8453');
  if (typeof h.launchId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(h.launchId) ||
      typeof h.sourceCommit !== 'string' || !/^[0-9a-f]{40}$/.test(h.sourceCommit) ||
      typeof h.attestationHash !== 'string' || !BARE_HASH.test(h.attestationHash)) {
    fail('INVALID_HANDOFF', 'Missing deployment provenance');
  }
  if (!Array.isArray(h.contracts) || h.contracts.length !== 1 || h.contracts[0]?.name !== 'SeasonRoster') {
    fail('INVALID_HANDOFF', 'Expected exactly one deployed contract named SeasonRoster');
  }
  const c = h.contracts[0];
  if (typeof c.abiHash !== 'string' || !BARE_HASH.test(c.abiHash)) fail('INVALID_HANDOFF', 'Missing attested ABI hash');
  return Object.freeze({ version: 1, chainId: CHAIN_ID, launchId: h.launchId,
    sourceCommit: h.sourceCommit, attestationHash: h.attestationHash,
    address: address(c.address), abiHash: c.abiHash, abiPath: c.abiPath });
}

/** HTTP JSON-RPC transport. Injection returns the unwrapped JSON-RPC result. */
export function createHTTPTransport({ fetch: fetcher = globalThis.fetch, timeoutMs = 15000 } = {}) {
  if (typeof fetcher !== 'function') throw new TypeError('fetch is required');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new TypeError('Positive timeoutMs required');
  let id = 0;
  return async (url, method, params) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const requestId = ++id;
    try {
      const response = await fetcher(url, { method: 'POST', redirect: 'error', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }) });
      if (!response.ok) fail('RPC_HTTP', `RPC HTTP ${response.status}`);
      const body = await response.json();
      if (!body || typeof body !== 'object' || Array.isArray(body) || body.jsonrpc !== '2.0' || body.id !== requestId ||
          ('error' in body) === ('result' in body)) fail('INVALID_RPC_RESULT', 'Invalid JSON-RPC envelope');
      if ('error' in body) {
        if (!body.error || !Number.isInteger(body.error.code) || typeof body.error.message !== 'string') {
          fail('INVALID_RPC_RESULT', 'Invalid JSON-RPC error');
        }
        throw new RPCError(body.error);
      }
      return body.result;
    } finally { clearTimeout(timer); }
  };
}

/** No wallet provider is used here. Only local assets and allowlisted read RPCs. */
export function createBinding({ fetch: fetcher = globalThis.fetch, transport,
  baseURL = SITE_ROOT, timeoutMs = 15000 } = {}) {
  if (typeof fetcher !== 'function') throw new TypeError('fetch is required');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new TypeError('Positive timeoutMs required');
  const root = new URL('./', baseURL);
  const rpc = transport ?? createHTTPTransport({ fetch: fetcher, timeoutMs });
  let generation = 0;
  let active = null;
  let state = Object.freeze({ status: 'awaiting-deployment' });

  function ensure(snapshot) {
    if (!active || active.snapshot !== snapshot || active.generation !== generation) {
      fail('SNAPSHOT_DISCARDED', 'Snapshot is no longer active; refresh and discard its results');
    }
    return active;
  }
  function discard(snapshot, reason = 'Snapshot changed') {
    if (active?.snapshot === snapshot) {
      active = null;
      generation++;
      state = Object.freeze({ status: 'snapshot-discarded', reason });
    }
    fail('SNAPSHOT_DISCARDED', `${reason}; refresh and discard all results from this snapshot`);
  }
  async function chain(url) {
    if (quantity(await rpc(url, 'eth_chainId', [])) !== BigInt(CHAIN_ID)) fail('WRONG_CHAIN', 'RPC is not Base mainnet 8453');
  }
  async function canonical(url, snapshot) {
    ensure(snapshot);
    const raw = await rpc(url, 'eth_getBlockByNumber', [toQuantity(snapshot.number), false]);
    ensure(snapshot);
    if (raw === null) discard(snapshot, 'Canonical block is no longer available');
    const b = block(raw);
    ensure(snapshot);
    if (b.number !== snapshot.number || b.hash !== snapshot.hash || b.timestamp !== snapshot.timestamp) {
      discard(snapshot, 'Canonical block was replaced or RPC returned a different block');
    }
  }
  async function pinned(snapshot, method, params, validate) {
    const session = ensure(snapshot);
    const errors = [];
    for (const url of [session.preferred, ...RPC_URLS.filter(u => u !== session.preferred)]) {
      try {
        await chain(url);
        await canonical(url, snapshot);
        const result = await rpc(url, method, params);
        await canonical(url, snapshot);
        ensure(snapshot);
        const value = validate(result);
        session.preferred = url;
        return value;
      } catch (e) {
        ensure(snapshot); // A changed snapshot is terminal, never a fallback trigger.
        errors.push(e);
      }
    }
    if (errors.every(e => e.code === 'WRONG_CHAIN')) throw errors[0];
    const error = new BindingError('RPC_UNAVAILABLE', 'No vetted RPC could complete a pinned read', { cause: errors.at(-1) });
    error.errors = errors;
    throw error;
  }
  async function asset(url, missingOK = false) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetcher(url.href, { cache: 'no-store', redirect: 'error', signal: controller.signal });
      if (missingOK && response.status === 404) return MISSING;
      if (!response.ok) fail('ASSET_UNAVAILABLE', `Local deployment asset HTTP ${response.status}`);
      try { return await response.json(); }
      catch (cause) { throw new BindingError('INVALID_HANDOFF', 'Deployment asset is not JSON', { cause }); }
    } finally { clearTimeout(timer); }
  }
  async function refresh() {
    const mine = ++generation;
    active = null;
    state = Object.freeze({ status: 'loading' });
    const current = () => { if (mine !== generation) fail('SNAPSHOT_DISCARDED', 'A newer refresh superseded this refresh'); };
    try {
      const handoff = await asset(new URL('imd-deployment.json', root), true);
      current();
      if (handoff === MISSING) {
        state = Object.freeze({ status: 'awaiting-deployment' });
        return state;
      }
      const deployment = validateHandoff(handoff);
      const abi = await asset(localURL(root, deployment.abiPath));
      current();
      if (!Array.isArray(abi) || abiHash(abi) !== deployment.abiHash) fail('ABI_MISMATCH', 'Local ABI does not match attested canonical Keccak hash');
      let codec;
      try { codec = assertRosterABI(abi); }
      catch (cause) { throw new BindingError('ABI_MISMATCH', 'ABI is not the SeasonRoster interface', { cause }); }
      let snapshot, preferred;
      const errors = [];
      for (const url of RPC_URLS) {
        try {
          await chain(url);
          current();
          const b = block(await rpc(url, 'eth_getBlockByNumber', ['safe', false]));
          current();
          snapshot = Object.freeze({ chainId: CHAIN_ID, ...b });
          preferred = url;
          break; // Never resolve safe again after successfully choosing a block.
        } catch (e) { current(); errors.push(e); }
      }
      if (!snapshot) {
        if (errors.every(e => e.code === 'WRONG_CHAIN')) throw errors[0];
        throw new BindingError('RPC_UNAVAILABLE', 'No vetted Base RPC supplied a safe block', { cause: errors.at(-1) });
      }
      active = { snapshot, deployment, codec, preferred, generation: mine };
      const code = await getCode(snapshot, deployment.address);
      current();
      if (code === '0x') fail('NO_CODE', 'No SeasonRoster code at the chosen safe block');
      state = Object.freeze({ status: 'ready', deployment, snapshot, codec });
      return state;
    } catch (error) {
      if (mine === generation) {
        active = null;
        state = Object.freeze({ status: 'error', code: error.code || 'LOAD_FAILED', message: error.message });
      }
      throw error;
    }
  }
  async function assertCanonical(snapshot) {
    return pinned(snapshot, 'eth_getBlockByNumber', [toQuantity(snapshot.number), false], raw => {
      const b = block(raw);
      if (b.hash !== snapshot.hash || b.number !== snapshot.number || b.timestamp !== snapshot.timestamp) discard(snapshot);
      return snapshot;
    });
  }
  function canonicalBlock(snapshot, height) {
    const n = integer(height, 'block height');
    if (n > snapshot.number) fail('INVALID_ARGUMENT', 'Block is above the safe snapshot');
    return pinned(snapshot, 'eth_getBlockByNumber', [toQuantity(n), false], raw => {
      const b = block(raw);
      if (b.number !== n || (n === snapshot.number && b.hash !== snapshot.hash)) {
        fail('INVALID_RPC_RESULT', 'RPC returned a different canonical block');
      }
      return Object.freeze(b);
    });
  }
  function getCode(snapshot, target) {
    ensure(snapshot);
    return pinned(snapshot, 'eth_getCode', [address(target), toQuantity(snapshot.number)], bytes);
  }
  function ethCall(snapshot, { to, from, data, gas } = {}) {
    ensure(snapshot);
    const tx = { to: address(to), from: address(from), data: bytes(data) };
    if (gas !== undefined) tx.gas = toQuantity(gas);
    return pinned(snapshot, 'eth_call', [tx, toQuantity(snapshot.number)], bytes);
  }
  async function readContract(snapshot, { address: target, codec, functionName, args = [], from, gas } = {}) {
    const data = codec.encodeFunctionData(functionName, args);
    const raw = await ethCall(snapshot, { to: target, from, data, gas });
    ensure(snapshot);
    return codec.decodeFunctionResult(functionName, raw);
  }
  async function read(snapshot, name, args = [], { from } = {}) {
    const session = ensure(snapshot);
    if (!ROSTER_READS.includes(name)) fail('INVALID_ARGUMENT', 'Only exact roster view names are allowed');
    return readContract(snapshot, { address: session.deployment.address, codec: session.codec,
      functionName: name, args, from: from ?? session.deployment.address });
  }
  function encodeWrite(snapshot, name, args = []) {
    const session = ensure(snapshot);
    if (!ROSTER_WRITES.includes(name)) fail('INVALID_ARGUMENT', 'Only exact nonpayable roster write names are allowed');
    return Object.freeze({ to: session.deployment.address, data: session.codec.encodeFunctionData(name, args), value: '0x0' });
  }
  function getLogs(snapshot, { address: target, fromBlock, toBlock, topics = [] } = {}) {
    ensure(snapshot);
    let addr, addresses;
    if (Array.isArray(target)) {
      if (target.length < 1 || target.length > MAX_LOG_ADDRESSES) {
        fail('INVALID_ARGUMENT', `Log address sets require 1–${MAX_LOG_ADDRESSES} addresses`);
      }
      addr = target.map(address);
      if (new Set(addr).size !== addr.length) fail('INVALID_ARGUMENT', 'Log address sets must be unique');
      addresses = new Set(addr);
    } else {
      addr = address(target);
      addresses = new Set([addr]);
    }
    const start = integer(fromBlock, 'fromBlock'), end = integer(toBlock, 'toBlock');
    const earliest = snapshot.number >= HISTORY_BLOCKS ? snapshot.number - HISTORY_BLOCKS + 1n : 0n;
    if (start < earliest || start > end || end > snapshot.number || end - start + 1n > MAX_LOG_BLOCKS) {
      fail('INVALID_LOG_RANGE', 'Logs require an inclusive range of 1–1000 blocks within this snapshot’s latest 100000 blocks');
    }
    if (!Array.isArray(topics) || topics.length > 4 || topics.some(t => t !== null &&
      !(typeof t === 'string' && HASH.test(t)) && !(Array.isArray(t) && t.length && t.every(x => typeof x === 'string' && HASH.test(x))))) {
      fail('INVALID_ARGUMENT', 'Invalid log topics');
    }
    // Copy caller-owned filters before yielding; the result validator uses the same filter.
    const filterTopics = topics.map(t => Array.isArray(t) ? t.map(x => x.toLowerCase()) : t?.toLowerCase() ?? null);
    const filter = { address: Array.isArray(addr) ? [...addr] : addr, fromBlock: toQuantity(start), toBlock: toQuantity(end), topics: filterTopics };
    return pinned(snapshot, 'eth_getLogs', [filter], logs => {
      if (!Array.isArray(logs)) fail('INVALID_RPC_RESULT', 'Logs result must be an array');
      return logs.map(log => {
        const n = quantity(log.blockNumber);
        if (n < start || n > end || (log.removed !== undefined && log.removed !== false) || typeof log.address !== 'string' ||
            !addresses.has(log.address.toLowerCase()) || !HASH.test(log.blockHash) || !HASH.test(log.transactionHash) ||
            !Array.isArray(log.topics) || log.topics.length > 4 || !log.topics.every(t => typeof t === 'string' && HASH.test(t)) ||
            (n === snapshot.number && log.blockHash.toLowerCase() !== snapshot.hash) ||
            filterTopics.some((t, i) => t !== null && !(Array.isArray(t) ? t : [t]).includes(log.topics[i]?.toLowerCase()))) {
          fail('INVALID_RPC_RESULT', 'RPC log does not match the pinned range or filter');
        }
        quantity(log.logIndex);
        quantity(log.transactionIndex);
        bytes(log.data);
        return Object.freeze({ ...log, topics: Object.freeze([...log.topics]) });
      });
    });
  }
  return Object.freeze({ refresh, read, readContract, getCode, ethCall, getLogs, assertCanonical, canonicalBlock, encodeWrite,
    get state() { return state; },
    get snapshot() { return state.status === 'ready' ? active?.snapshot ?? null : null; },
    get address() { return state.status === 'ready' ? active?.deployment.address ?? null : null; },
    invalidate() {
      generation++;
      active = null;
      state = Object.freeze({ status: 'snapshot-discarded', reason: 'Explicit invalidation' });
    },
  });
}
