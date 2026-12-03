import test from 'node:test';
import assert from 'node:assert/strict';
import {createEntries} from './index.js';
import {rosterCodec,proofCodec} from '../binding/index.js';
import {id} from '../binding/vendor/ethers.js';

const address = n => `0x${n.toString(16).padStart(40,'0')}`;
const roster=address(100), admin=address(1), other=address(2), target=address(3), w=address(4), x=address(5), tokens=[address(10),address(11)];
const snapshot={number:100n,timestamp:1000n};
function fixture(opts={}) {
  const calls=[]; let active=0, max=0;
  const entries={1n:{name:'One',repoURL:'repo',demoXURL:'demo',track:0n,admin:opts.admin||admin,pendingAdmin:other},2n:{name:'Two',repoURL:'r',demoXURL:'d',track:1n,admin,pendingAdmin:other}};
  const binding={address:roster,state:{codec:rosterCodec},async assertCanonical(){if(opts.discard) throw Object.assign(Error(),{code:'SNAPSHOT_DISCARDED'});},
    async read(s,name,args=[]) {
      calls.push({name,args});
      if(opts.failRead===name) throw Object.assign(Error(),{code:'RPC_UNAVAILABLE'});
      if(name==='owner') return [admin]; if(name==='pendingOwner') return [other];
      if(name==='pausedUntil') return [opts.paused?1100n:0n]; if(name==='pauseBudgetUsed') return [8n];
      if(name==='entryCount') return [2n]; if(name==='stockTokens') return [tokens];
      if(name==='entry') return [entries[args[0]]];
      if(name==='contractsOf') return args[0]===1n ? [[target],[opts.role?1n:0n],[55n]] : [[],[],[]];
      if(name==='endorsersOf') return [[w,x],[0n,1n]].map(a=>a.slice(Number(args[1]),Number(args[1]+args[2])));
      if(name==='endorsementsOf') { if(opts.failWallet===args[0]) throw Error('offline'); return args[0]===w ? [[1n,2n,3n],[0n,0n,1n]] : [[1n],[1n]]; }
      throw Error(name);
    },
    async readContract(s,o){ active++; max=Math.max(active,max); await new Promise(resolve=>setTimeout(resolve,1)); active--; calls.push({name:o.functionName,args:o.args,address:o.address}); if(opts.failedBalance===o.args[0]) throw Error('offline'); return [o.address===tokens[0]?11n:0n]; },
    async getCode(){return '0x1234'}, encodeWrite(s,name,args){return {to:roster,data:rosterCodec.encodeFunctionData(name,args)}},
    async ethCall(s,o){calls.push({name:'call',...o}); if(o.to===roster) { if(opts.simError) throw opts.simError; return '0x'; }
      if(opts.callError) throw opts.callError;
      return opts.role ? proofCodec.encodeFunctionResult('hasRole',[opts.roleValue ?? true]) : proofCodec.encodeFunctionResult('owner',[opts.owner||admin]); }
  };
  return {model:createEntries(binding,snapshot,{concurrency:2}),calls,getMax:()=>max};
}

test('overview and paged metadata retain chain order, ids, claims and pause fields',async()=>{
  const {model}=fixture(); const info=await model.overview(); assert.equal(info.owner,admin); assert.equal(info.pendingOwner,other); assert.equal(info.pauseBudgetUsed,8n); assert.deepEqual(info.tokens.map(x=>x.address),tokens);
  const first=await model.page({limit:1}); assert.equal(first.entries[0].id,1n); assert.equal(first.nextOffset,1n); assert.equal(first.entries[0].claims[0].claimBlock,55n);
  assert.equal((await model.page({offset:1n,limit:1})).entries[0].id,2n);
  await assert.rejects(model.page({limit:201}),RangeError);
});
test('detail fetches all token balances with bounded concurrency and distinguishes raw and UI',async()=>{
  const f=fixture(); const {entry}=await f.model.detail(1n); const claim=entry.claims[0]; assert.equal(claim.balances.length,2);
  assert.equal(claim.balances[0].raw.units,11n); assert.equal(claim.balances[0].scaled.display,'0.00000011'); assert.equal(claim.balances[1].raw.units,0n);
  assert.ok(f.getMax()<=2); assert.equal(claim.proof.status,'current');
  const observation=f.calls.find(c=>c.name==='call'&&c.to===target); assert.equal(observation.from,roster); assert.equal(observation.gas,undefined);
  const simulation=f.calls.find(c=>c.name==='call'&&c.to===roster); assert.equal(simulation.from,admin);
});
test('weights include off-page same-token endorsements and separate stocks, with dust',async()=>{
  const {model}=fixture(); const result=await model.weights(1n,{limit:10});
  assert.equal(result.complete,true); assert.equal(result.rows[0].count,2n); assert.equal(result.rows[0].weight,5n); assert.equal(result.rows[0].dust,1n);
  assert.equal(result.rows[1].weight,0n); assert.deepEqual(result.totals.map(x=>x.units),[5n,0n]);
  const paged=await model.weights(1n,{limit:1}); assert.equal(paged.complete,false); assert.equal(paged.nextOffset,1n); assert.equal(paged.rows[0].weight,5n);
});
test('failed balances and failed endorsement lists are unavailable, never zero',async()=>{
  let f=fixture({failedBalance:w}); let result=await f.model.weights(1n,{limit:10}); assert.equal(result.rows[0].status,'unavailable'); assert.equal(result.totals[0].complete,false); assert.equal(result.rows[1].weight,0n);
  f=fixture({failWallet:w}); result=await f.model.weights(1n,{limit:10}); assert.equal(result.rows[0].status,'unavailable');
  f=fixture({failedBalance:target}); const detail=await f.model.detail(1n); assert.equal(detail.entry.claims[0].balances[0].raw.units,null);
});
test('changed admin and exact InvalidProof classify stale; observation is independently labelled',async()=>{
  const data=id('InvalidProof()').slice(0,10);
  const f=fixture({admin:other,simError:{code:'RPC_UNAVAILABLE',errors:[{data},{data}]}});
  const p=(await f.model.detail(1n)).entry.claims[0].proof; assert.equal(p.observation.status,'stale'); assert.equal(p.simulation.status,'stale');
});
test('pause retains observation and never classifies simulation as stale',async()=>{
  const f=fixture({paused:true,owner:other}); const p=(await f.model.detail(1n)).entry.claims[0].proof;
  assert.equal(p.observation.status,'stale'); assert.equal(p.simulation.status,'unavailable'); assert.equal(p.status,'unavailable'); assert.equal(f.calls.filter(x=>x.name==='call'&&x.to===roster).length,0);
});
test('failed RPC is unavailable and discarded snapshot rejects whole view',async()=>{
  const f=fixture({callError:Error('offline'),simError:Error('offline')}); const p=(await f.model.detail(1n)).entry.claims[0].proof; assert.equal(p.status,'unavailable'); assert.equal(p.observation.status,'unavailable');
  await assert.rejects(fixture({discard:true}).model.detail(1n),{code:'SNAPSHOT_DISCARDED'});
  await assert.rejects(fixture({callError:Object.assign(Error(),{code:'SNAPSHOT_DISCARDED'})}).model.detail(1n),{code:'SNAPSHOT_DISCARDED'});
});

test('role observation checks the current administrator in the roster caller context',async()=>{
  const f=fixture({role:true,admin:other,roleValue:false}); const result=await f.model.detail(1n);
  assert.equal(result.entry.claims[0].proof.observation.status,'stale');
  const call=f.calls.find(c=>c.name==='call' && c.to===target);
  assert.equal(call.from,roster); assert.equal(proofCodec.decodeFunctionData('hasRole',call.data)[1],other);
});
test('paused or mixed provider simulation errors remain unavailable',async()=>{
  const invalid=id('InvalidProof()').slice(0,10), paused=id('Paused()').slice(0,10);
  for (const errors of [[{data:paused}],[{data:invalid},{data:paused}]]) {
    const f=fixture({simError:{code:'RPC_UNAVAILABLE',errors}});
    assert.equal((await f.model.detail(1n)).entry.claims[0].proof.simulation.status,'unavailable');
  }
});
