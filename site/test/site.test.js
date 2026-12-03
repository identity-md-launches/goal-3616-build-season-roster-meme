import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateWeights } from '../lib/weights.js';
import { fetchRecentTransferLogs } from '../lib/logs.js';
import { recheckProof } from '../lib/proof.js';
import { formatUnits, parseUnits } from '../lib/format.js';

test('three endorsements on one token split one balance across entries', () => {
  const result = calculateWeights([{wallet:'w',entryId:1,tokenIndex:0},{wallet:'w',entryId:2,tokenIndex:0},{wallet:'w',entryId:3,tokenIndex:0}], {w:{0:90n}});
  assert.deepEqual(result.endorsements.map(x=>x.weight), [30n,30n,30n]);
  assert.equal([...result.totalsByToken.get(0).values()].reduce((a,b)=>a+b), 90n);
});
test('three endorsements on three tokens keep totals separate', () => {
  const r = calculateWeights([0,1,2].map(tokenIndex=>({wallet:'w',entryId:1,tokenIndex})), {w:{0:10n,1:20n,2:30n}});
  assert.deepEqual([...r.totalsByEntry.get(1)], [[0,10n],[1,20n],[2,30n]]);
});
test('zero balance yields zero weight', () => assert.equal(calculateWeights([{wallet:'w',entryId:1,tokenIndex:0}],{w:{0:0n}}).endorsements[0].weight,0n));
test('one unit split three ways floors to zero', () => assert.deepEqual(calculateWeights([1,2,3].map(entryId=>({wallet:'w',entryId,tokenIndex:0})),{w:{0:1n}}).endorsements.map(x=>x.weight),[0n,0n,0n]));
test('case-insensitive wallet grouping', () => {
  const r=calculateWeights([{wallet:'0xAb',entryId:1,tokenIndex:0},{wallet:'0xaB',entryId:2,tokenIndex:0}],{'0xab':{0:7n}});
  assert.deepEqual(r.endorsements.map(x=>x.weight),[3n,3n]);
});
test('supports nested Map inputs', () => {
  const r=calculateWeights([{wallet:'w',entryId:1,tokenIndex:4}],new Map([['w',new Map([[4,8n]])]]));
  assert.equal(r.endorsements[0].weight,8n);
});
test('rejects non-BigInt balances', () => assert.throws(()=>calculateWeights([{wallet:'w',entryId:1,tokenIndex:0}],{w:{0:1}}),TypeError));
test('rejects negative balances', () => assert.throws(()=>calculateWeights([{wallet:'w',entryId:1,tokenIndex:0}],{w:{0:-1n}}),TypeError));
test('duplicate same-token endorsements divide by their count', () => {
  const r=calculateWeights([1,1,2].map((entryId,i)=>({wallet:'w',entryId,tokenIndex:0})),{w:{0:10n}});
  assert.deepEqual(r.endorsements.map(x=>x.weight),[3n,3n,3n]);
});
test('different wallets have independent denominators', () => {
  const r=calculateWeights([{wallet:'a',entryId:1,tokenIndex:0},{wallet:'a',entryId:2,tokenIndex:0},{wallet:'b',entryId:1,tokenIndex:0}],{a:{0:9n},b:{0:4n}});
  assert.deepEqual(r.endorsements.map(x=>x.weight),[4n,4n,4n]);
});
test('seeded random property: aggregate wallet weights never exceed balance', () => {
  let seed=0x12345678;
  const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0; return seed;};
  for(let run=0;run<200;run++) {
    const balance=BigInt(rand()); const n=1+rand()%3;
    const rows=Array.from({length:n},(_,i)=>({wallet:'w',entryId:i+1,tokenIndex:0}));
    const weights=calculateWeights(rows,{w:{0:balance}}).endorsements.reduce((s,x)=>s+x.weight,0n);
    assert.ok(weights<=balance);
  }
});
test('empty endorsements produce empty totals',()=>assert.equal(calculateWeights([],{ }).endorsements.length,0));

test('logs query inclusive latest 100000-block window',async()=>{
  const ranges=[]; const r=await fetchRecentTransferLogs(100500,async(a,b)=>{ranges.push([a,b]);return [];});
  assert.equal(r.startBlock,501); assert.equal(ranges[0][0],501); assert.equal(ranges.at(-1)[1],100500); assert.equal(ranges.length,100);
});
test('logs include genesis when requested window extends below zero',async()=>{
  const r=await fetchRecentTransferLogs(4,async()=>[]); assert.equal(r.startBlock,0);
});
test('log chunks are at most 1000 blocks',async()=>{
  let max=0; await fetchRecentTransferLogs(2500,async(a,b)=>{max=Math.max(max,b-a+1);return [];}); assert.equal(max,1000);
});
test('failed large log range is bisected and retried without overlap',async()=>{
  const calls=[]; const r=await fetchRecentTransferLogs(999,async(a,b)=>{calls.push([a,b]);if(b-a+1>250)throw Error('range');return [{a,b}];});
  assert.equal(r.gaps.length,0); const good=calls.filter(([a,b])=>b-a+1<=250);
  assert.equal(good.length,4); assert.deepEqual(good.sort((x,y)=>x[0]-y[0]),[[0,249],[250,499],[500,749],[750,999]]);
});
test('failed one-block RPC range is reported as gap',async()=>{
  const r=await fetchRecentTransferLogs(0,async()=>{throw Error('down');}); assert.equal(r.gaps.length,1); assert.equal(r.gaps[0].fromBlock,0);
});
test('log fetch preserves successful logs',async()=>{
  const r=await fetchRecentTransferLogs(1,async(a,b)=>[{blockNumber:a},{blockNumber:b}]); assert.equal(r.logs.length,2);
});
test('range failures are retried left to right',async()=>{
  const calls=[]; await fetchRecentTransferLogs(3,async(a,b)=>{calls.push([a,b]);if(a===0&&b===3)throw Error();return [];});
  assert.deepEqual(calls,[[0,3],[0,1],[2,3]]);
});
test('invalid block is rejected',async()=>await assert.rejects(fetchRecentTransferLogs(-1,async()=>[]),TypeError));

const addr='0x00000000000000000000000000000000000000ab';
const word=(v)=>`0x${BigInt(v).toString(16).padStart(64,'0')}`;
test('owner proof current on matching owner',async()=>assert.equal(await recheckProof({kind:0,admin:addr,hasCode:true,ethCall:async()=>word(0xab)}),'current'));
test('owner proof stale on different owner',async()=>assert.equal(await recheckProof({kind:0,admin:addr,hasCode:true,ethCall:async()=>word(4)}),'stale'));
test('role proof current only for canonical one',async()=>assert.equal(await recheckProof({kind:1,admin:addr,hasCode:true,ethCall:async()=>word(1)}),'current'));
test('role proof zero is stale',async()=>assert.equal(await recheckProof({kind:1,admin:addr,hasCode:true,ethCall:async()=>word(0)}),'stale'));
test('role proof noncanonical integer is stale',async()=>assert.equal(await recheckProof({kind:1,admin:addr,hasCode:true,ethCall:async()=>word(2)}),'stale'));
test('proof revert is stale',async()=>assert.equal(await recheckProof({kind:0,admin:addr,hasCode:true,ethCall:async()=>({reverted:true})}),'stale'));
test('proof short response is stale',async()=>assert.equal(await recheckProof({kind:0,admin:addr,hasCode:true,ethCall:async()=>'0x12'}),'stale'));
test('proof no code is stale without call',async()=>assert.equal(await recheckProof({kind:0,admin:addr,hasCode:false,ethCall:async()=>{throw Error();}}),'stale'));
test('proof RPC rejection is unknown',async()=>assert.equal(await recheckProof({kind:0,admin:addr,hasCode:true,ethCall:async()=>{throw Error('rpc');}}),'unknown'));
test('unknown code status is unknown',async()=>assert.equal(await recheckProof({kind:0,admin:addr,hasCode:'unknown',ethCall:async()=>word(0xab)}),'unknown'));
test('unknown kind is stale',async()=>assert.equal(await recheckProof({kind:2,admin:addr,hasCode:true,ethCall:async()=>word(1)}),'stale'));

test('formats whole UI units',()=>assert.equal(formatUnits(120000000n),'1.2'));
test('formats zero',()=>assert.equal(formatUnits(0n),'0'));
test('formats fractional precision without trailing zeroes',()=>assert.equal(formatUnits(10000001n),'0.10000001'));
test('format rejects numbers',()=>assert.throws(()=>formatUnits(1),TypeError));
test('parses whole units',()=>assert.equal(parseUnits('2'),200000000n));
test('parses 8-place fraction',()=>assert.equal(parseUnits('0.00000001'),1n));
test('parse/format round trip',()=>assert.equal(parseUnits(formatUnits(987654321n)),987654321n));
test('parse rejects excessive precision',()=>assert.throws(()=>parseUnits('1.000000001'),TypeError));
test('parse rejects signs and exponent notation',()=>{assert.throws(()=>parseUnits('-1'),TypeError);assert.throws(()=>parseUnits('1e3'),TypeError);});
