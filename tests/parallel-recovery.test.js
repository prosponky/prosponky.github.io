import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as pause} from 'node:timers/promises';
import {recoverStores} from '../scripts/local-inventory-recovery.mjs';

const vin='1N4BL4DV0SN300001';
const dealers=['first','second','first'].map((host,i)=>[String(i),{origin:'https://'+host+'.example'}]);
function snapshot({origin}){
 return {source:origin,checkedAt:new Date().toISOString(),complete:true,total:1,inventoryVins:[vin],
  stocks:{ABC:origin+'/new/nissan/altima.htm'},offers:{[vin]:[]},retailPrices:{[vin]:null},
  trims:{[vin]:'SV'},interiorColors:{[vin]:'Sport'},carfax:{[vin]:null},certified:{[vin]:false}};
}
test('separate hosts overlap, each origin, release and progress write stays single-file',async()=>{
 const active=new Set(),saved=new Map();
 let max=0,writing=false,publishing=false,overlap=false,waiting=0;
 const result=await recoverStores(dealers,{
  force:true,
  async collect(key,config){
   assert.ok(!active.has(config.origin));
   active.add(config.origin);max=Math.max(max,active.size);
   await pause(15);active.delete(config.origin);
   return snapshot(config);
  },
  async save(key,data){saved.set(key,data);},
  async publish(key,config,data){
   assert.equal(data,saved.get(key));assert.ok(!publishing);
   if(waiting)overlap=true;
   publishing=true;await pause(10);publishing=false;
  },
  async live(config,date){
   if(!date)return null;
   waiting++;await pause(30);waiting--;
   return [...saved.values()].find(row=>row.source===config.origin&&row.checkedAt===date);
  },
  async onProgress(){assert.ok(!writing);writing=true;await pause(1);writing=false;}
 });
 assert.equal(max,2);assert.ok(overlap);
 for(const item of Object.values(result.stores)){
  assert.equal(item.status,'published-live-verified');
  for(const phase of ['initialLiveMs','collectMs','archiveMs','queueMs','publishMs','verifyMs','totalMs'])assert.ok(item.timing[phase]>=0);
 }
});
test('a rejected release leaves a queued store eligible for exact verification',async()=>{
 const published=[];
 const report=await recoverStores(dealers.slice(0,2),{
  force:true,collect:async(k,c)=>snapshot(c),save:async()=>{},
  publish:async(k,c,data)=>{published.push(data);if(k==='0')throw Error('conflict');},
  live:async(c,expected)=>expected?published.find(d=>d.source===c.origin):null
 });
 assert.equal(report.stores['0'].status,'failed');assert.equal(report.stores['0'].reason,'conflict');
 assert.equal(report.stores['1'].status,'published-live-verified');
});
test('an unwritable initial journal stops both workers before any collection or release',async()=>{
 let work=0;const run=async()=>{work++;};
 await assert.rejects(recoverStores(dealers.slice(0,2),{collect:run,live:run,publish:run,save:run,
  onProgress:async()=>{throw Error('journal unavailable');}
 }),/journal unavailable/);
 assert.equal(work,0);
});
