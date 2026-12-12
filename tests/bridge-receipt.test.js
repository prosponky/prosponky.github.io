import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {reserveBridgeRun,bridgeServer} from '../scripts/browser-checkpoint-bridge.mjs';
import {runCheckpointBatch} from '../scripts/browser-checkpoint-client.mjs';
import {applyCheckpointDelta} from '../scripts/checkpoint-delta.mjs';

const sha=env=>createHash('sha256').update(JSON.stringify(env)).digest('hex');
const origin='https://dealer.example';
const vin=n=>'1HGCR2F53HA'+String(n).padStart(6,'0');
const url=n=>origin+'/inventory/vehicle-'+vin(n).toLowerCase()+'/';
const card=n=>({text:'Stock: S'+n+'\nVIN: '+vin(n)+'\nGreenway Price\n$14,597\nMSRP\n$20,000',url:url(n)});

function fixture({tamper,drop=false,wrongUrl=false,expired=false}={}){
 const config={origin,adapter:'dealer-inspire-browser',salePriceLabel:'Greenway Price',
   sections:[{path:'/new-vehicles/',condition:'new'},{path:'/pre-owned-vehicles/',condition:'used'}]};
 const startedAt=new Date(Date.now()-(expired?3700000:1000)).toISOString();
 const start={source:origin,adapter:config.adapter,startedAt,nextUrl:null,inventoryCheckedAt:startedAt,sections:[
  {condition:'new',total:1,done:true,pages:[[card(1)]]},
  {condition:'used',total:3,done:true,pages:[[card(2),card(3),card(4)]]}
 ],reportDetails:[{vin:vin(2),url:url(2),body:vin(2)+' Crème 車 🚙'.repeat(60000),hrefs:[],checkedAt:startedAt}]};
 let envelope={version:1,state:start,progress:{phase:'reports'},config};
 let incoming,current,corrupt=tamper==='before';
 const counts={chunks:0,gets:0,writes:0,visits:0};
 const status=()=>JSON.stringify({version:envelope.version,...envelope.progress,
   receipt:{sha256:corrupt?'wrong':sha(envelope),inventoryCheckedAt:startedAt}});
 const formUrl='http://127.0.0.1:4001/reserved';
 const form={url:async()=>wrongUrl&&current?formUrl+'-other':formUrl,goto:async target=>{
   assert.equal(target,formUrl);counts.gets++;corrupt=false;
  },playwright:{locator:selector=>{
   if(selector==='#status')return {evaluate:async fn=>fn({textContent:status()}),filter:()=>({waitFor:async()=>{}})};
   if(selector==='#checkpoint')return {evaluate:async(fn,arg)=>{
    const result=fn({value:JSON.stringify(envelope)},arg);
    if(typeof result==='string'){counts.chunks++;assert.ok(result.length<=50000);}
    return result;
   }};
   if(selector==='#update')return {fill:async value=>{incoming=JSON.parse(value);}};
   assert.equal(selector,'form button');
   return {click:async()=>{
    counts.writes++;assert.equal(incoming.version,envelope.version);
    const state=applyCheckpointDelta(envelope.state,incoming.delta);
    envelope={version:envelope.version+1,state,progress:{phase:'reports',timing:{saves:counts.writes},done:state.reportDetails.length===3},config};
    corrupt=tamper==='after';
    if(drop)throw Error('Navigation interrupted');
   }};
  }}};
 const tab={goto:async target=>{counts.visits++;current=target;},playwright:{
  domSnapshot:async()=>'',locator:()=>({evaluateAll:async()=>({url:current,body:current.toUpperCase(),hrefs:[]})})
 }};
 return {form,tab,counts,envelope:()=>envelope};
}
test('cold read is chunked, warm batches verify receipts and keep every accepted detail',async()=>{
 const {tab,form,counts,envelope}=fixture();
 const first=await runCheckpointBatch(tab,form,{maxVehicles:1});
 assert.equal(first.batchTiming.receipts,1);assert.equal(first.batchTiming.fullReads,1);
 const cold=counts.chunks;assert.ok(cold>10);
 const last=await runCheckpointBatch(tab,form,{maxVehicles:1});
 assert.equal(last.batchTiming.fullReads,0);assert.equal(last.done,true);
 assert.equal(counts.chunks,cold);assert.equal(counts.writes,2);
 assert.deepEqual(envelope().state.reportDetails.map(d=>d.vin),[vin(2),vin(3),vin(4)]);
});
test('lost response is recovered by GET, with no second write or dealer navigation',async()=>{
 const {tab,form,counts}=fixture({drop:true});
 const result=await runCheckpointBatch(tab,form,{maxVehicles:1});
 assert.equal(counts.writes,1);assert.equal(counts.gets,1);assert.equal(counts.visits,1);
 assert.equal(result.batchTiming.fullReads,2);
});
test('wrong receipt, changed form or expired evidence cannot be trusted',async()=>{
 for(const [opts,error,visits,writes,gets] of [
  [{tamper:'before'},/do not match/,0,0,0],[{tamper:'after'},/checksum mismatch/,1,1,1],
  [{wrongUrl:true},/form changed/,1,0,0],[{expired:true},/Expired/,0,0,0]
 ]){
  const {tab,form,counts}=fixture(opts);
  await assert.rejects(runCheckpointBatch(tab,form,{maxVehicles:1}),error);
  assert.deepEqual([counts.visits,counts.writes,counts.gets],[visits,writes,gets]);
 }
});
test('the loopback receipt hashes the entire persisted UTF-8 envelope with the actual progress',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'pd-hash-'));
 const meta=await reserveBridgeRun('greenway',{directory,trigger:'test'});
 const {server,url:link}=bridgeServer(meta,{port:43797});server.listen(43797,'127.0.0.1');
 await once(server,'listening');
 try{
  const post=await fetch(link,{method:'POST',headers:{Origin:new URL(link).origin},body:new URLSearchParams({
   checkpoint:JSON.stringify({version:0,delta:[{path:['sections',0],value:{condition:'new',total:2,done:false,pages:[[
    {text:card(1).text+'\nCrème 車 🚙',url:card(1).url.replace(origin,meta.config.origin)}
   ]]}}]})
  })});
  const html=await post.text();assert.equal(post.status,200,html);
  const message=JSON.parse(html.match(/<p id="status">(.*?)<\/p>/)[1]);
  const saved=JSON.parse(await readFile(meta.checkpoint,'utf8'));
  assert.equal(message.receipt.sha256,sha({...saved,config:meta.config}));
  assert.equal(saved.progress.timing.byPhase.list.saves,1);
  assert.equal(saved.version,1);
 }finally{server.close();}
});
