import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,readFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {once} from 'node:events';
import {validateBridgeProgress,reserveBridgeRun,bridgeServer} from '../scripts/browser-checkpoint-bridge.mjs';
import {runCheckpointBatch,readCheckpointEnvelope} from '../scripts/browser-checkpoint-client.mjs';
test('large browser checkpoints are read in bounded pieces without truncation',async()=>{const expected={version:1,state:{text:'車 • Sport � '.repeat(50000)}};const text=JSON.stringify(expected);let reads=0;const form={playwright:{locator:()=>({evaluate:async(fn,arg)=>{reads++;const result=fn({value:text},arg);return typeof result==='string'?result.slice(0,200000):result;}})}};assert.deepEqual(await readCheckpointEnvelope(form),expected);assert.ok(reads>10);});
const config={origin:'https://dealer.example',adapter:'dealer-inspire-browser',salePriceLabel:'Greenway Price',sections:[{path:'/new-vehicles/',condition:'new'},{path:'/pre-owned-vehicles/',condition:'used'}]};
const card=n=>({text:`Stock: S${n}\nVIN: 1HGCR2F53HA${String(n).padStart(6,'0')}\nGreenway Price\n$14,597\nMSRP\n$20,000\nInterior: Crème • Sport �`,url:`https://dealer.example/inventory/vehicle-1hgcr2f53ha${String(n).padStart(6,'0')}/`});
const initial=()=>({source:config.origin,adapter:config.adapter,startedAt:new Date().toISOString(),sections:[],nextUrl:config.origin+'/new-vehicles/',reportDetails:[]});
const completeList=old=>({...old,sections:config.sections.map((s,i)=>({condition:s.condition,total:1,done:true,pages:[[card(i+1)]]})),nextUrl:null,inventoryCheckedAt:new Date().toISOString()});
test('Greenway bridge preserves two-pass support and requires every used report',()=>{const old=initial(),s=completeList(old);assert.equal(validateBridgeProgress(old,s,config).done,undefined);const next=structuredClone(s);next.reportDetails=[{vin:'1HGCR2F53HA000002',url:card(2).url,body:'1HGCR2F53HA000002\nInterior: Sport',hrefs:[],checkedAt:new Date().toISOString()}];const done=validateBridgeProgress(s,next,config);assert.equal(done.done,true);assert.equal(done.snapshot.total,2);assert.equal(Object.values(done.snapshot.carfax.reports)[0].interiorColor,'Sport');const altered=structuredClone(next);altered.sections[0].pages[0][0].text+=' changed';assert.throws(()=>validateBridgeProgress(s,altered,config),/Accepted/);});
test('stale dates, early completion and foreign continuation fail closed',()=>{const old=initial();for(const change of [s=>s.startedAt='2020-01-01',s=>s.nextUrl=null,s=>s.nextUrl='https://other.example/new-vehicles/']){const s=structuredClone(old);change(s);assert.throws(()=>validateBridgeProgress(old,s,config));}});
test('bridge retains immutable pages across a second overlapping pass',()=>{const old=initial(),s={...old,sections:[{condition:'new',total:2,done:false,pages:[[card(1)]]}]};validateBridgeProgress(old,s,config);const next=structuredClone(s);next.sections[0].pages.push(null,[card(1),card(3)]);next.sections[0].done=true;next.nextUrl=config.origin+'/pre-owned-vehicles/';validateBridgeProgress(s,next,config);});
test('Hutchinson cannot replace an accepted listing color or report',()=>{const old={startedAt:new Date().toISOString(),source:'https://dealer.example',store:'kia',phase:'list',pages:[],finalChecks:[],details:{x:{text:'Black',checkedAt:'original'}},reports:{},detailQueue:[]},s=structuredClone(old);s.details.x.text='Red';assert.throws(()=>validateBridgeProgress(old,s,{adapter:'hutchinson-browser'}),/Accepted/);});

test('Hutchinson confirmation appends one page and preserves earlier confirmation evidence',()=>{
 const old={startedAt:new Date().toISOString(),source:'https://dealer.example',store:'kia',phase:'duplicate-list',pages:[],finalChecks:[],details:{},reports:{},detailQueue:[]};old.duplicateRun={startedAt:old.startedAt,source:old.source,pages:[],details:{}};
 const next=structuredClone(old);next.duplicateRun.pages.push({cards:[{text:'Original'}]});validateBridgeProgress(old,next,{adapter:'hutchinson-browser'});
 const changed=structuredClone(next);changed.duplicateRun.pages[0].cards[0].text='Altered';assert.throws(()=>validateBridgeProgress(next,changed,{adapter:'hutchinson-browser'}),/Accepted/);
 const tooMany=structuredClone(old);tooMany.duplicateRun.pages=[{},{}];assert.throws(()=>validateBridgeProgress(old,tooMany,{adapter:'hutchinson-browser'}),/batch too large/);
});
test('loopback bridge rejects cross-origin and stale writes, and resumes after restart',async()=>{const directory=await mkdtemp(join(tmpdir(),'pd-bridge-'));const meta=await reserveBridgeRun('greenway',{directory});let holder=bridgeServer(meta,{port:4397});holder.server.listen(4397,'127.0.0.1');await once(holder.server,'listening');
 const post=async(body,origin='http://127.0.0.1:4397')=>fetch(holder.url,{method:'POST',headers:{Connection:'close',Origin:origin,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({checkpoint:JSON.stringify(body)})});
 try{const saved=JSON.parse(await readFile(meta.checkpoint,'utf8'));const wrong=await post(saved,'https://other.example');assert.equal(wrong.status,400);assert.equal(JSON.parse(await readFile(meta.checkpoint,'utf8')).version,0);const accepted=await post(saved);assert.equal(accepted.status,200);assert.match(accepted.headers.get('content-type'),/charset=utf-8/);const repeat=await post(saved);assert.equal(repeat.status,200);assert.equal(JSON.parse(await readFile(meta.checkpoint,'utf8')).version,1);const altered=structuredClone(saved);altered.state.startedAt='2020-01-01';assert.equal((await post(altered)).status,400);
 await new Promise(r=>holder.server.close(r));holder=bridgeServer(meta,{port:4397});holder.server.listen(4397,'127.0.0.1');await once(holder.server,'listening');const page=await fetch(holder.url,{headers:{Connection:'close'}});assert.match(await page.text(),/"version":1/);assert.equal(JSON.parse(await readFile(meta.checkpoint,'utf8')).state.startedAt,saved.state.startedAt);
 const deltaSaved=await post({version:1,delta:[]});assert.equal(deltaSaved.status,200);assert.equal(JSON.parse(await readFile(meta.checkpoint,'utf8')).version,2);
 assert.equal((await post({version:1,delta:[]})).status,400);
 assert.equal((await post({version:2,delta:[{path:['startedAt'],value:'2020-01-01'}]})).status,400);assert.equal(JSON.parse(await readFile(meta.checkpoint,'utf8')).state.startedAt,saved.state.startedAt);
 }finally{await new Promise(r=>holder.server.close(r));}});

// Start in the last transition of an empty fixture detail batch. Only the
// checkpoint form is exercised; a dealership browser is never contacted.
function responseForm(outcome,latestVersion=4){
 const formUrl='http://127.0.0.1:4397/reserved-for-test';
 const envelope={version:4,config:{adapter:'autonation-browser'},state:{phase:'details',startedAt:new Date().toISOString(),cards:[],evidence:[],detailCount:0},progress:{phase:'details'}};
 const original=structuredClone(envelope);
 let status=JSON.stringify({version:4,phase:'details'}),input,submits=0,gets=0;
 const form={
  url:async()=>formUrl,
  async goto(url){
   assert.equal(url,formUrl);
   gets++;
   envelope.version=latestVersion;
   status=JSON.stringify({version:envelope.version,...envelope.progress});
  },
  playwright:{locator(selector){
   if(selector==='#checkpoint')return {evaluate:async(fn,arg)=>fn({value:JSON.stringify(envelope)},arg)};
   if(selector==='#update')return {fill:async(value)=>{input=JSON.parse(value);}};
   if(selector==='form button')return {async click(){
    submits++;
    assert.equal(input.version,4);
    if(outcome==='reject'){status='Dealer price conflict.';return;}
    envelope.version++;
    envelope.progress={phase:'confirm-list'};
    status=JSON.stringify({version:outcome==='wrong-status'?6:5,phase:'confirm-list'});
   }};
   assert.equal(selector,'#status');
   return {filter:({hasText})=>({async waitFor(){
    assert.equal(hasText.test(JSON.stringify({version:4,phase:'details'})),false);
    assert.equal(hasText.test(status),true);
   }}),evaluate:async(fn)=>fn({textContent:status})};
  }}
 };
 return {form,envelope,original,submits:()=>submits,gets:()=>gets};
}
test('the browser client reads matching accepted status and checkpoint versions after a save',async()=>{
 const f=responseForm('accept');
 assert.deepEqual(await runCheckpointBatch({},f.form),{phase:'confirm-list'});
 assert.equal(f.submits(),1);
 assert.equal(f.gets(),0);
 const mismatch=responseForm('wrong-status');
 await assert.rejects(runCheckpointBatch({},mismatch.form),/Checkpoint was not saved/);
});
test('a rejected POST surfaces its reason and GETs the latest accepted version without resubmitting',async()=>{
 for(const latestVersion of [4,5]){
  const f=responseForm('reject',latestVersion);
  await assert.rejects(runCheckpointBatch({},f.form),new RegExp('Dealer price conflict.*Accepted checkpoint version '+latestVersion));
  assert.equal(f.submits(),1);
  assert.equal(f.gets(),1);
  assert.deepEqual(f.envelope.state,f.original.state);
  assert.equal((await readCheckpointEnvelope(f.form)).version,latestVersion);
 }
});

function checkpointReader(readText) {
 let reads = 0;
 const field = {async evaluate(fn,arg) {
  const result = fn({value:readText(reads++)},arg);
  if (typeof result === 'string') assert.ok(result.length <= 50000);
  return result;
 }};
 return {field,reads:()=>reads};
}

test('checkpoint chunks restart when POST navigation changes the text length or the same-length version', async () => {
 for (const grow of [true,false]) {
  const before = JSON.stringify({version:4,state:'a'.repeat(97658)});
  const latest = {version:5,state:'b'.repeat(grow ? 100010 : 97658)};
  const after = JSON.stringify(latest);
  const reader = checkpointReader(index=>index < 2 ? before : after);
  const form = {playwright:{locator:()=>reader.field}};
  assert.deepEqual(await readCheckpointEnvelope(form),latest);
 }
});

test('an accepted POST rereads a still-visible old version without submitting again, and fails closed if it stays old', async () => {
 for (const settles of [true,false]) {
  const f = responseForm('accept');
  const originalLocator = f.form.playwright.locator;
  const old = JSON.stringify(f.original);
  const reader = checkpointReader(index=>settles && index >= 2 ? JSON.stringify(f.envelope) : old);
  f.form.playwright.locator = selector=>selector === '#checkpoint' && f.submits() ? reader.field : originalLocator(selector);
  if (settles) assert.deepEqual(await runCheckpointBatch({},f.form),{phase:'confirm-list'});
  else await assert.rejects(runCheckpointBatch({},f.form),/Checkpoint was not saved/);
  assert.equal(f.submits(),1);
  assert.equal(f.gets(),0);
  assert.ok(reader.reads() <= 9, 'accepted-state rereads are bounded');
 }
});
