import { Interface, keccak256, toUtf8Bytes } from './vendor/ethers.js';
import { ROSTER_ABI } from './roster-abi.js';

function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
freeze(ROSTER_ABI);
export { ROSTER_ABI };

/** IMD canonical JSON: recursively sorted object keys; array order is significant. */
export function canonicalJSON(value) {
  function sort(v) {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.keys(v).sort().map(k => [k, sort(v[k])]));
    }
    return v;
  }
  return JSON.stringify(sort(value));
}

/** Bare lower-case hex, matching contracts[].abiHash in the published v1 handoff. */
export function abiHash(abi) {
  if (!Array.isArray(abi)) throw new TypeError('ABI must be a JSON ABI array');
  return keccak256(toUtf8Bytes(canonicalJSON(abi))).slice(2);
}

export function createCodec(abi) {
  const iface = new Interface(abi);
  // Keep the mutable Interface private. Returned Results are ethers Results: positional
  // arrays with named fields, and BigInt integers (including uint8).
  return Object.freeze({
    encodeFunctionData: (name, args = []) => iface.encodeFunctionData(name, args),
    decodeFunctionData: (name, data) => iface.decodeFunctionData(name, data),
    encodeFunctionResult: (name, values = []) => iface.encodeFunctionResult(name, values),
    decodeFunctionResult: (name, data) => iface.decodeFunctionResult(name, data),
    parseTransaction: tx => iface.parseTransaction(tx),
    parseLog: log => iface.parseLog(log),
    parseError: data => iface.parseError(data),
    encodeFilterTopics: (name, values = []) => iface.encodeFilterTopics(name, values),
    signature: name => iface.getFunction(name).format('sighash'),
    selector: name => iface.getFunction(name).selector,
    function: name => iface.getFunction(name),
  });
}

export const rosterCodec = createCodec(ROSTER_ABI);
export const STOCK_ABI = freeze([
  'function balanceOf(address wallet) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);
export const PROOF_ABI = freeze([
  'function owner() view returns (address)',
  'function hasRole(bytes32 role,address account) view returns (bool)',
]);
export const stockCodec = createCodec(STOCK_ABI);
export const proofCodec = createCodec(PROOF_ABI);
export const ZERO_ROLE = '0x' + '00'.repeat(32);
export const TRANSFER_TOPIC = stockCodec.encodeFilterTopics('Transfer')[0];
export const ROSTER_WRITES = freeze(ROSTER_ABI.filter(f => f.type === 'function' && f.stateMutability === 'nonpayable').map(f => f.name));
export const ROSTER_READS = freeze(ROSTER_ABI.filter(f => f.type === 'function' && f.stateMutability === 'view').map(f => f.name));

/** Do not accept a different function shape merely because its ABI was hashed. */
export function assertRosterABI(abi) {
  const codec = createCodec(abi);
  for (const f of ROSTER_ABI.filter(f => f.type === 'function')) {
    const expected = rosterCodec.function(f.name);
    const actual = codec.function(f.name);
    if (!actual || actual.format('full') !== expected.format('full')) {
      throw new TypeError(`SeasonRoster ABI function mismatch: ${f.name}`);
    }
  }
  const functions = abi.filter(f => f.type === 'function');
  if (functions.length !== ROSTER_READS.length + ROSTER_WRITES.length) {
    throw new TypeError('Unexpected SeasonRoster ABI functions');
  }
  return codec;
}
