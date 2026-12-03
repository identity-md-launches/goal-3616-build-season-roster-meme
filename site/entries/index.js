import { createCodec, stockCodec, proofCodec, ZERO_ROLE } from '../binding/index.js';
import { formatUnits } from '../lib/format.js';
import { calculateWeights } from '../lib/weights.js';
import { recheckProof } from '../lib/proof.js';

const uiCodec = createCodec(['function balanceOfUI(address) view returns (uint256)']);
const invalidated = e => e?.code === 'SNAPSHOT_DISCARDED';
const addr = s => s.toLowerCase();
const n = (x, label) => {
  if ((typeof x !== 'number' || !Number.isSafeInteger(x)) && typeof x !== 'bigint') throw new TypeError(`${label} must be an integer`);
  const v = BigInt(x); if (v < 0n) throw new RangeError(`${label} must be nonnegative`); return v;
};
async function mapLimit(items, concurrency, fn) {
  const out = Array(items.length); let next = 0;
  await Promise.all(Array.from({length: Math.min(concurrency, items.length)}, async () => {
    for (;;) { const i = next++; if (i >= items.length) break; out[i] = await fn(items[i], i); }
  }));
  return out;
}
function failure(e) { if (invalidated(e)) throw e; return {status:'unavailable', reason: e?.code || 'RPC_ERROR'}; }
function parallelArrays(a, b) { if (a.length !== b.length) throw new Error('Inconsistent parallel arrays'); }

/**
 * Create a read model over one opaque binding snapshot. All public methods commit
 * only after assertCanonical; SNAPSHOT_DISCARDED always rejects. Numbers and raw
 * units are BigInt. No network calls occur until a method is called.
 *
 * overview(): {snapshot, owner, pendingOwner, pausedUntil, pauseBudgetUsed,
 *   paused, entryCount, tokens:[{index:bigint,address,decimals:8}]}.
 * page({offset,limit}): {snapshot,offset,nextOffset,entries}; offset is zero-based,
 *   IDs begin at 1, and limit is 1..200. Entries contain id, metadata and claims.
 * detail(id): {snapshot,entry}; each claim has target, kind, claimBlock, balances
 *   in frozen token order, and proof {observation,simulation,status}. Balances
 *   have tokenIndex, token, precision, raw and scaled read results. Each result
 *   has units (BigInt), display (decimal string) and status; failed reads are null.
 * weights(id,{offset,limit}): pages endorsers (limit <=200) and returns rows and
 *   totals by token. Each row uses balanceOfUI integer units, its complete
 *   same-token endorsement count, floor weight and wallet/token remainder dust.
 *   totals are page subtotals; complete is false for an incomplete page or any
 *   failed read. Repeated wallet dust must not be summed across pages.
 *   Totals are per token only, never NAV or a cross-token sum.
 *
 * Observation is a direct target call from the roster address and may differ
 * from a claim: simulation is the exact roster claim eth_call from current admin.
 * Paused, ambiguous reverts and transport failures are unavailable, not stale.
 * The binding's snapshot is the time reference, not an unpinned latest call.
 */
export function createEntries(binding, snapshot, {concurrency = 8} = {}) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 50) throw new RangeError('concurrency must be 1..50');
  const read = (name, args = []) => binding.read(snapshot, name, args);
  const commit = async value => { await binding.assertCanonical(snapshot); return {snapshot, ...value}; };
  async function overviewData() {
    const [[owner],[pendingOwner],[pausedUntil],[pauseBudgetUsed],[entryCount],[addresses]] = await Promise.all(
      ['owner','pendingOwner','pausedUntil','pauseBudgetUsed','entryCount','stockTokens'].map(x => read(x)));
    return {owner,pendingOwner,pausedUntil,pauseBudgetUsed,paused: pausedUntil > snapshot.timestamp,entryCount,
      tokens: addresses.map((address,index)=>({index:BigInt(index),address,decimals:8}))};
  }
  async function entryData(id) {
    const [[item], [targets,kinds,blocks]] = await Promise.all([read('entry',[id]),read('contractsOf',[id])]);
    parallelArrays(targets,kinds); parallelArrays(targets,blocks);
    return {id,name:item.name,repoURL:item.repoURL,demoXURL:item.demoXURL,track:item.track,admin:item.admin,pendingAdmin:item.pendingAdmin,
      claims:targets.map((target,i)=>({target,kind:kinds[i],claimBlock:blocks[i]}))};
  }
  async function balance(token, wallet, ui = false) {
    const common = {tokenIndex:token.index,token:token.address,precision:8};
    try {
      const [rawUnits] = await binding.readContract(snapshot,{address:token.address,codec:ui ? uiCodec : stockCodec,functionName:ui ? 'balanceOfUI' : 'balanceOf',args:[wallet],from:binding.address});
      if (typeof rawUnits !== 'bigint' || rawUnits < 0n) throw Error('invalid balance');
      return {...common,status:'ok',rawUnits,uiUnits:formatUnits(rawUnits)};
    } catch (e) { return {...common,...failure(e),rawUnits:null,uiUnits:null}; }
  }
  async function proof(entry, claim, paused) {
    let observation;
    try {
      const code = await binding.getCode(snapshot,claim.target);
      let discarded;
      const status = await recheckProof({kind:Number(claim.kind),admin:entry.admin,hasCode:code !== '0x',ethCall: async () => {
        const data = claim.kind === 0n ? proofCodec.encodeFunctionData('owner') : proofCodec.encodeFunctionData('hasRole',[ZERO_ROLE,entry.admin]);
        try { return await binding.ethCall(snapshot,{to:claim.target,from:binding.address,data}); }
        catch(e) { if (invalidated(e)) discarded=e; throw e; }
      }});
      if (discarded) throw discarded;
      observation = {status:status === 'unknown' ? 'unavailable' : status};
    } catch(e) { observation = failure(e); }
    let simulation = {status:'unavailable',reason:'PAUSED'};
    if (!paused) {
      try {
        const tx = binding.encodeWrite(snapshot,'claim',[entry.id,claim.target,claim.kind]);
        await binding.ethCall(snapshot,{to:tx.to,from:entry.admin,data:tx.data});
        simulation = {status:'current'};
      } catch(e) {
        if (invalidated(e)) throw e;
        // Only a confirmed InvalidProof revert identifies a stale stored proof.
        const errors = e?.errors?.length ? e.errors : [e];
        const names = errors.map(err => {
          try { return binding.state?.codec?.parseError(err.data)?.name; } catch { return null; }
        });
        simulation = names.length && names.every(x => x === 'InvalidProof') ? {status:'stale'} : failure(e);
      }
    }
    return {observation,simulation,status:simulation.status};
  }
  return {
    async overview() { return commit(await overviewData()); },
    async page({offset=0n,limit=20} = {}) {
      offset=n(offset,'offset'); limit=n(limit,'limit'); if (limit < 1n || limit > 200n) throw new RangeError('limit must be 1..200');
      const {entryCount} = await overviewData(); const count = offset >= entryCount ? 0 : Number((entryCount-offset) < limit ? entryCount-offset : limit);
      const entries = await mapLimit(Array.from({length:count},(_,i)=>offset+BigInt(i)+1n),concurrency,entryData);
      return commit({offset,nextOffset:offset+BigInt(count)<entryCount ? offset+BigInt(count) : null,entries});
    },
    async detail(id) {
      id=n(id,'id'); const [info,entry] = await Promise.all([overviewData(),entryData(id)]);
      // Flatten work so concurrency is bounded across all target/token calls.
      const work = entry.claims.flatMap(claim=>info.tokens.flatMap(token=>[false,true].map(ui=>({claim,token,ui}))));
      const balances = await mapLimit(work,concurrency,({claim,token,ui})=>balance(token,claim.target,ui));
      entry.claims.forEach((claim,ci)=>{ claim.balances = info.tokens.map((token,ti)=>{
        const at=(ci*info.tokens.length+ti)*2;
        const convert=x=>({status:x.status,units:x.rawUnits,display:x.uiUnits,...(x.reason ? {reason:x.reason} : {})});
        return {tokenIndex:token.index,token:token.address,precision:8,raw:convert(balances[at]),scaled:convert(balances[at+1])};
      }); });
      const checks = await mapLimit(entry.claims,concurrency,claim=>proof(entry,claim,info.paused));
      entry.claims.forEach((claim,i)=>{ claim.proof=checks[i]; });
      return commit({entry});
    },
    async weights(id,{offset=0n,limit=200} = {}) {
      id=n(id,'id'); offset=n(offset,'offset'); limit=n(limit,'limit'); if(limit<1n || limit>200n) throw new RangeError('limit must be 1..200');
      const [info,[wallets,indexes]] = await Promise.all([overviewData(),read('endorsersOf',[id,offset,limit])]);
      parallelArrays(wallets,indexes);
      const inputs = wallets.map((wallet,i)=>({wallet,tokenIndex:indexes[i]}));
      const results = await mapLimit(inputs,concurrency,async ({wallet,tokenIndex})=>{
        const token=info.tokens[Number(tokenIndex)];
        if (!token || token.index !== tokenIndex) return {status:'unavailable',reason:'INVALID_TOKEN_INDEX'};
        try {
          const [ids,tokenIndexes] = await read('endorsementsOf',[wallet]); parallelArrays(ids,tokenIndexes);
          const all=ids.map((entryId,i)=>({wallet,entryId,tokenIndex:tokenIndexes[i]}));
          if (!all.some(x=>x.entryId===id && x.tokenIndex===tokenIndex)) throw Error('inconsistent endorsements');
          const holdings=await balance(token,wallet,true); if (holdings.status !== 'ok') return holdings;
          const sameToken=all.filter(x=>x.tokenIndex===tokenIndex);
          const computed=calculateWeights(sameToken,new Map([[addr(wallet),new Map([[tokenIndex,holdings.rawUnits]])]]));
          const count=BigInt(sameToken.length);
          const row=computed.endorsements.find(x=>x.entryId===id && x.tokenIndex===tokenIndex);
          return {status:'ok',holdings,count,weight:row.weight,dust:holdings.rawUnits % count};
        } catch(e) { return failure(e); }
      });
      const rows=inputs.map((x,i)=>({...x,...results[i]}));
      const pageComplete = offset===0n && BigInt(wallets.length)<limit;
      const totals=info.tokens.map(token=>{
        const related=rows.filter(x=>x.tokenIndex===token.index); const missing=related.some(x=>x.status!=='ok');
        return {tokenIndex:token.index,token:token.address,precision:8,units:related.reduce((sum,x)=>sum+(x.weight ?? 0n),0n),complete:pageComplete && !missing && !rows.some(x=>!info.tokens[Number(x.tokenIndex)])};
      });
      return commit({id,offset,nextOffset:BigInt(wallets.length)===limit ? offset+limit : null,rows,totals,complete:pageComplete && rows.every(x=>x.status==='ok')});
    }
  };
}
