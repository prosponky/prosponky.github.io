import {cogginOfferPage} from '../src/coggin-offers.js';
import {retainCogginPrices} from '../src/retained-official-prices.js';
import {verifiedCogginVehicles} from '../src/coggin-inventory.js';
import {inventoryChanges} from '../src/inventory-changes.js';
import {mkdir,writeFile,rename,readFile} from 'node:fs/promises';
const registry=JSON.parse(await readFile(new URL('../data/dealership-sources.json',import.meta.url),'utf8'));
const selected=process.argv[2];
const configs=Object.entries(registry).filter(([key,config])=>config.adapter==='dealer-com-public-html'&&(!selected||key===selected));
if(!configs.length)throw Error('Unknown official store');
for(const [file,{origin,account,priceFile}] of configs){
 const started = performance.now();
 const pages = [];
 let nextRequestAt = 0;
 let status = 'failure';
 try {
 const checkedAt=new Date().toISOString(),vehicles=[],stocks={},stockNumbers={},conditions={},offers={},retailPrices={},msrps={},trims={},interiorColors={},carfax={},certified={},seen=new Set();
 const path='public/inventory/'+priceFile;let previous;
 try{previous=JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
 let start=0,total;
 do{
  const url=origin+'/all-inventory/index.htm?accountId='+account+'&start='+start;
  // One request in flight. Count download and validation toward the one-second
  // start interval, with a quiet period even after a slow page.
  const waitingAt=performance.now();
  if(pages.length)nextRequestAt=Math.max(nextRequestAt,waitingAt+250);
  while(performance.now()<nextRequestAt)
   await new Promise(resolve=>setTimeout(resolve,Math.ceil(nextRequestAt-performance.now())));
  const requestedAt=performance.now();
  nextRequestAt=requestedAt+1000;
  const timing={start,waitMs:Math.round(requestedAt-waitingAt)};
  pages.push(timing);
  let html;
  try{
   const response=await fetch(url,{signal:AbortSignal.timeout(30000)});
   timing.http=response.status;
   if(!response.ok)throw Error('Official site HTTP '+response.status+'; previous offers retained.');
   html=await response.text();
  }finally{timing.readMs=Math.round(performance.now()-requestedAt);}
  const parsingAt=performance.now();
  try{
  const page=cogginOfferPage(html,account);total??=page.total;
  if(page.total!==total||page.start!==start||!page.records.length)throw Error('Official count changed; previous offers retained.');
  for(const row of page.records){
   if(seen.has(row.vin)||Object.hasOwn(stocks,row.stock))throw Error('Repeated official VIN or stock number');seen.add(row.vin);
   const link=new URL(row.link,origin);
   if(link.origin!==origin||!/^\/(new|used|certified)\//.test(link.pathname))throw Error('Invalid official link');
   const condition=link.pathname.startsWith('/new/')?'new':'used';if(row.condition!==condition)throw Error('Official condition and listing link disagree');
   stocks[row.stock]=link.href;stockNumbers[row.vin]=row.stock;conditions[row.vin]=condition;
   vehicles.push({stockNumber:row.stock,vin:row.vin,condition,year:row.year,make:row.make,model:row.model,trim:row.trim,color:row.color,interiorColor:row.interiorColor,mileage:row.mileage,msrp:row.msrp,advertisedPrice:null,dealerDiscount:null,discountKind:'',sourceName:'Official dealer public inventory',sourceUrl:link.href,checkedAt});
   trims[row.vin]=row.trim;interiorColors[row.vin]=row.interiorColor;certified[row.vin]=row.certified;carfax[row.vin]=row.carfaxUrl;offers[row.vin]=row.offers;retailPrices[row.vin]=row.retailPrice;msrps[row.vin]=row.msrp;
  }
  timing.rows=page.records.length;
  start+=page.size;console.log(file,seen.size,'of',total);
  }finally{timing.parseMs=Math.round(performance.now()-parsingAt);}
 }while(start<total);
 if(seen.size!==total)throw Error('Incomplete official collection');
 const baseline=previous?.vehicles?previous:previous?.inventoryVins?{...previous,vehicles:previous.inventoryVins.map(vin=>({vin}))}:null;
 const data=retainCogginPrices({checkedAt,source:origin,account,complete:true,total,inventoryVins:[...seen],vehicles,dailyChanges:inventoryChanges(baseline,vehicles,checkedAt),stocks,stockNumbers,conditions,offers,retailPrices,msrps,trims,interiorColors,carfax,certified},previous);
 if(!verifiedCogginVehicles(data,{origin,account}))throw Error('Complete official vehicle rows failed verification; previous snapshot retained.');
 await mkdir('public/inventory',{recursive:true});await writeFile(path+'.tmp',JSON.stringify(data));await rename(path+'.tmp',path);
 console.log('Saved',file,'offers for',Object.values(offers).filter(a=>a.length).length,'vehicles');
 status = 'success';
 } finally {
  console.log(JSON.stringify({store:file,source:'official public HTML',status,requests:pages.length,elapsedMs:Math.round(performance.now()-started),pages}));
 }
}
