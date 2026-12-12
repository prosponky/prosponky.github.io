import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,writeFile,readFile} from 'node:fs/promises';import {resolve} from 'node:path';import {collectCarfaxBatch} from '../scripts/browser-carfax.mjs';
test('report collection resumes a bounded checkpoint and keeps missing reports unavailable',async()=>{
 const dir=await mkdtemp(resolve('tmp/carfax-test-')),snapshot=dir+'/snapshot.json',checkpoint=dir+'/checkpoint.json',vins=['1HGCR2F53HA219379','2HKRS6H93RH802022'];
 await writeFile(snapshot,JSON.stringify({source:'https://www.greenwaykiaattheavenues.com',prices:Object.fromEntries(vins.map((vin,i)=>[vin,{condition:'used',stockNumber:'STOCK'+i,url:'https://www.greenwaykiaattheavenues.com/inventory/used-car-'+vin.toLowerCase()+'/'}]))}));
 let current;const tab={goto:async url=>{current=url;},playwright:{domSnapshot:async()=>'',locator:()=>({evaluateAll:async()=>({body:current.toUpperCase(),url:current,hrefs:current.includes(vins[0].toLowerCase())?['https://www.carfax.com/vehiclehistory/ar20/report']:[]})})}};
 const first=await collectCarfaxBatch(tab,snapshot,checkpoint,{maxVehicles:1});assert.equal(first.done,false);assert.equal(first.count,1);assert.equal(first.map,null);
 const second=await collectCarfaxBatch(tab,snapshot,checkpoint,{maxVehicles:1});assert.equal(second.done,true);assert.equal(second.map.reports[vins[1]].url,null);assert.match(second.map.reports[vins[0]].url,/vehiclehistory/);assert.equal(JSON.parse(await readFile(checkpoint)).index,2);
});

import {createBrowserRun,runBrowserBatch} from '../scripts/official-browser-run.mjs';
test('direct listing and report batches stay separate and preserve original verification dates',async()=>{
 const directory=await mkdtemp(resolve('tmp/carfax-test-'));
 const run=await createBrowserRun('greenway',{directory,trigger:'test'});
 const {origin}=run.config;
 let current='',visits=0;
 const card=n=>{
  const vin='1HGCR2F53HA'+String(n).padStart(6,'0');
  return {text:'Stock: S'+n+'\nVIN: '+vin+'\nGreenway Price\n$14,597\nMSRP\n$20,000',url:origin+'/inventory/vehicle-'+vin.toLowerCase()+'/'};
 };
 const tab={url:async()=>current,goto:async url=>{current=url;visits++;},playwright:{
  domSnapshot:async()=>'',getByText:()=>({waitFor:async()=>{},allTextContents:async()=>['Page 1 of 1']}),
  getByRole:()=>({allTextContents:async()=>['1 Vehicles for Sale']}),
  locator:selector=>({evaluateAll:async()=>selector==='a[href]'?{url:current,body:current.toUpperCase(),hrefs:[]}:[card(current.includes('/new-')?1:2)]})
 }};
 const first=await runBrowserBatch(tab,run);
 assert.equal(first.done,false);assert.equal(first.nextPhase,'reports');assert.equal(visits,2);
 const inventory=JSON.parse(await readFile(run.snapshot,'utf8'));
 assert.equal(JSON.parse(await readFile(run.checkpoint,'utf8')).startedAt,run.startedAt);
 const second=await runBrowserBatch(tab,run);
 assert.ok(second.done);assert.equal(visits,3);
 const completed=JSON.parse(await readFile(run.snapshot,'utf8'));
 assert.equal(completed.checkedAt,inventory.checkedAt);assert.equal(completed.carfax.total,1);
 await runBrowserBatch(tab,run);
 assert.deepEqual(JSON.parse(await readFile(run.snapshot,'utf8')),completed);assert.equal(visits,3);
});
