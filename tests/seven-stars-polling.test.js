import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runInNewContext} from 'node:vm';
import {createSevenStarsRun,runSevenStarsBatch,stockListing,stockDetail} from '../scripts/seven-stars-browser-run.mjs';
import {sevenStarsStockOrigin as origin} from '../src/seven-stars-stock.js';


const labels=fields=>Object.entries(fields).map(([textContent,value])=>({textContent,nextElementSibling:{textContent:value}}));
const rows=()=>Array.from({length:8},(_,i)=>{
 const stock=String(i+1).padStart(6,'0');
 return {url:origin+'/'+(i?'?vehicle='+stock:'')+'#vehicle/'+stock,title:'2020 KIA Optima',
  fields:{Price:i?'$7,700':'Contact Dealer',Mileage:'30,012 mi','Stock number':stock,Year:'2020',Make:'KIA',Model:'Optima'}};
});

// Exercise the real DOM read callbacks without connecting to any external site.
function browser(cars,{loading=false,denied=false,count=cars.length,heading}={}){
 const calls={navigation:0,url:0,read:0,wait:0};
 let href='about:blank';
 const marker={getByRole:()=>marker,waitFor:async opts=>{
  calls.wait++;
  assert.equal(opts.state,'visible');
  assert.equal(opts.timeout,10000);
  loading=false;
 }};
 const node=car=>({
  querySelector:selector=>selector.startsWith('a[')?{href:car.url}:{textContent:car.title},
  querySelectorAll:()=>labels(car.fields)
 });
 function documentForPage(){
  const status=count+' vehicles';
  const car=cars.find(item=>item.url===href);
  const main=car?node(car):{
   querySelector:()=>({textContent:status}),
   querySelectorAll:()=>cars.map(node)
  };
  const visible=car?'STOCK NUMBER\n'+car.fields['Stock number']:status;
  return {body:{innerText:denied?'Access denied':loading?'Loading':visible},querySelector:selector=>{
   if(loading)return null;
   if(car||selector==='main')return main;
   if(heading===undefined)return selector.includes('[aria-label="Vehicle inventory"]')?main:null;
   if(selector==='main h1#ss-catalog-title')return {textContent:heading};
   return selector==='main section[aria-labelledby="ss-catalog-title"]'?main:null;
  }};
 }
 return {calls,url:async()=>{calls.url++;return href;},goto:async url=>{calls.navigation++;href=url;},reload:async()=>{calls.navigation++;},
  playwright:{
   getByRole:()=>marker,getByText:()=>marker,
   evaluate:async fn=>{
    calls.read++;
    return structuredClone(runInNewContext('('+fn.toString()+')()',{document:documentForPage(),location:{href}}));
   }
  }};
}

test('eight ready stock pages keep full evidence, two list reads and batches of five then three',async()=>{
 const cars=rows(),tab=browser(cars);
 const run=await createSevenStarsRun({directory:await mkdtemp(join(tmpdir(),'seven-stars-run-')),trigger:'fixture'});
 for(const [phase,details] of [['details',0],['details',5],['recheck',8],['done',8]]){
  const current=await runSevenStarsBatch(tab,run);
  assert.equal(current.phase,phase);
  assert.equal(current.details,details);
 }
 const checkpoint=JSON.parse(await readFile(run.checkpoint,'utf8'));
 assert.deepEqual(checkpoint.initial,checkpoint.final);
 assert.equal(checkpoint.startedAt,run.startedAt);
 const feed=JSON.parse(await readFile(run.snapshot,'utf8'));
 assert.deepEqual(feed.vehicles.map(v=>v.stockNumber),cars.map(c=>c.fields['Stock number']));
 assert.equal(feed.vehicles[0].advertisedPrice,null);
 assert.equal(feed.vehicles[1].advertisedPrice,7700);
 assert.ok(feed.vehicles.every(v=>v.mileage===30012&&v.vin===''&&v.carfaxUrl===null));
 assert.deepEqual(tab.calls,{navigation:10,url:2,read:10,wait:0});
});

test('slow rendering waits once for the visible marker without re-opening the page',async()=>{
 const cars=rows();
 const list=browser(cars,{loading:true});
 const {cards}=await stockListing(list);
 assert.deepEqual(list.calls,{navigation:1,url:1,read:2,wait:1});
 const detail=browser(cars,{loading:true});
 await detail.goto(cards[0].url);
 assert.equal((await stockDetail(detail,cards[0])).stockNumber,'000001');
 assert.deepEqual(detail.calls,{navigation:1,url:0,read:2,wait:1});
});

test('a challenge stops immediately, including on the detail path',async()=>{
 const cars=rows(),tab=browser(cars,{denied:true});
 await assert.rejects(stockListing(tab),/access challenge/);
 assert.deepEqual(tab.calls,{navigation:1,url:1,read:1,wait:0});
 const other=browser(cars,{denied:true});
 await other.goto(cars[0].url);
 await assert.rejects(stockDetail(other),/access challenge/);
 assert.deepEqual(other.calls,{navigation:1,url:0,read:1,wait:0});
});

test('incomplete lists, duplicate stocks, mismatched public URLs, and changed detail prices fail closed',async()=>{
 const cars=rows();
 await assert.rejects(stockListing(browser(cars,{count:10})),/Incomplete/);
 await assert.rejects(stockListing(browser([cars[0],cars[0]])),/Duplicate/);
 await assert.rejects(stockListing(browser([{...cars[0],url:origin+'/?vehicle=88#vehicle/99'}])),/Invalid Seven Stars listing URL/);
 const tab=browser(cars),{cards}=await stockListing(tab);
 cars[1].fields.Price='$7,900';
 await tab.goto(cards[1].url);
 await assert.rejects(stockDetail(tab,cards[1]),/listing\/detail conflict/);
});

test('the current heading-labelled section and the previous direct label return identical stock lists',async()=>{
 const cars=rows(),tab=browser(cars,{heading:'Vehicle inventory'});
 assert.deepEqual(await stockListing(tab),await stockListing(browser(cars)));
 assert.deepEqual(tab.calls,{navigation:1,url:1,read:1,wait:0});
 await assert.rejects(stockListing(browser(cars,{heading:'Other catalog'})),/did not render/);
});
