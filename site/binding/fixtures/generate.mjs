// Optional fixture regeneration. Tests need neither Foundry nor the network.
// Run from the repository root: node site/binding/fixtures/generate.mjs
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const cast = (...args) => execFileSync('cast', args, { encoding: 'utf8' }).trim();
const a = '0x1234567890123456789012345678901234567890';
const b = '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd';
const zero = '0x' + '00'.repeat(20);
const role = '0x' + '00'.repeat(32);
const name = 'Stocks 🧪';
const repo = 'https://example.org/repo', demo = 'https://example.org/demo';
const functions = [
  ['register(string,string,string,uint8)', [name, repo, demo, '2']],
  ['update(uint256,string,string,string,uint8)', ['7', name, repo, demo, '1']],
  ['proposeAdmin(uint256,address)', ['7', b]],
  ['acceptAdmin(uint256)', ['7']],
  ['claim(uint256,address,uint8)', ['7', a, '1']],
  ['unclaim(uint256,address)', ['7', a]],
  ['endorse(uint256,uint256)', ['7', '444']],
  ['unendorse(uint256)', ['7']],
  ['pause(uint256)', ['604800']],
  ['unpause()', []],
  ['proposeOwner(address)', [b]],
  ['acceptOwner()', []],
  ['balanceOf(address)', [a]],
  ['decimals()', []],
  ['owner()', []],
  ['hasRole(bytes32,address)', [role, a]],
];
const writes = functions.map(([signature, args]) => ({ signature, args, data: cast('calldata', signature, ...args) }));
const outputs = [
  ['entry', 'f((string,string,string,uint8,address,address))', [`("${name}","${repo}","${demo}",2,${a},${zero})`]],
  ['contractsOf', 'f(address[],uint8[],uint256[])', [`[${a},${b}]`, '[0,1]', '[200000,200001]']],
  ['entryOf', 'f(uint256,uint8,uint256)', ['7', '1', '200001']],
  ['endorsementsOf', 'f(uint256[],uint256[])', ['[1,7,9]', '[0,444,2]']],
  ['endorsersOf', 'f(address[],uint256[])', [`[${a},${b}]`, '[0,444]']],
  ['stockTokens', 'f(address[])', [`[${a},${b}]`]],
  ['balanceOf', 'f(uint256)', ['340282366920938463463374607431768211455']],
  ['decimals', 'f(uint8)', ['8']],
  ['owner', 'f(address)', [a]],
  ['hasRole', 'f(bool)', ['true']],
].map(([name, signature, args]) => ({ name, data: cast('abi-encode', signature, ...args) }));
const sort = v => Array.isArray(v) ? v.map(sort) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sort(v[k])])) : v;
const abi = JSON.parse(execFileSync('forge', ['inspect', '--offline', 'SeasonRoster', 'abi', '--json'], { encoding: 'utf8' }));
const fixtures = { provenance: 'Foundry cast calldata / abi-encode, compiled SeasonRoster at be1079b332413671aca935d4284391ecdf51f65e',
  abiHash: cast('keccak', JSON.stringify(sort(abi))).slice(2), a, b, name, repo, demo, writes, outputs };
writeFileSync(new URL('roundtrips.json', import.meta.url), JSON.stringify(fixtures, null, 2) + '\n');
