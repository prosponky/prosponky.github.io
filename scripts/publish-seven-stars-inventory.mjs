import {savePollingTimings} from './polling-timings.mjs';
import {sevenStarsStockOrigin,matchSevenStarsStockDetail} from '../src/seven-stars-stock.js';
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {validateSevenStarsFeed,finalizeSevenStars} from '../src/seven-stars-inventory.js';
import {retainHutchinsonPrices} from '../src/hutchinson-price-retention.js';
import {inventoryChanges} from '../src/inventory-changes.js';
import {acquireRunLock} from './local-inventory-recovery.mjs';
import {verifyPublishedSnapshots} from './verify-published-inventory.mjs';
const [input,...flags]=process.argv.slice(2);if(!input)throw Error('Supply a complete Seven Stars checkpoint');
const state=JSON.parse(await readFile(input,'utf8'));let data=finalizeSevenStars(state);if(Date.now()-Date.parse(data.checkedAt)>3600000)throw Error('Stale Seven Stars snapshot');
const publish=flags.includes('--publish'),repo=resolve('tmp/hosted-preview'),file='seven-stars.json',unlock=await acquireRunLock(resolve('tmp/official-price-publish.lock'));
const git=args=>execFileSync('git',['-C',repo,'-c','user.name=Pocket Desking inventory','-c','user.email=github-actions[bot]@users.noreply.github.com',...args],{encoding:'utf8'});
try{
 if(publish){if(git(['status','--porcelain']).trim())throw Error('Publishing checkout has unfinished changes');git(['pull','--rebase','origin','main']);}
 let previous;try{previous=validateSevenStarsFeed(JSON.parse(await readFile(resolve(publish?repo+'/inventory':'public/inventory',file),'utf8')));}catch(e){if(e.code!=='ENOENT')throw e;}
 if(previous&&Date.parse(previous.checkedAt)>Date.parse(data.checkedAt))throw Error('Newer evidence already published');
 if(data.source===sevenStarsStockOrigin){
  const prior=new Map(previous?.vehicles.map(v=>[v.stockNumber.toUpperCase(),v]));
  state.initial.cards.forEach((card,i)=>matchSevenStarsStockDetail(card,state.details[i],prior.get(data.vehicles[i].stockNumber)));
  if(previous?.source===data.source){
   for(const row of data.vehicles){
    const old=prior.get(row.stockNumber);
    if(row.advertisedPrice===null&&old?.advertisedPrice>0){
     row.advertisedPrice=old.advertisedPrice;
     row.priceCheckedAt=old.priceCheckedAt;
     row.priceRetained=true;
    }
   }
  }
  data=validateSevenStarsFeed(data);
 }else{
  data=validateSevenStarsFeed(retainHutchinsonPrices(data,previous));
  data.dailyChanges=inventoryChanges(previous,data.vehicles,data.checkedAt);
 }
 for(const directory of ['public/inventory',...(publish?[repo+'/inventory']:[])]){await mkdir(directory,{recursive:true});const path=resolve(directory,file);await writeFile(path+'.tmp',JSON.stringify(data));await rename(path+'.tmp',path);}
 if(publish){git(['add','--','inventory/'+file]);if(git(['diff','--cached','--name-only']).trim()){git(['commit','-m','Add verified Seven Stars Auto Sales inventory']);let pushed=false;for(let i=0;i<5;i++){git(['pull','--rebase','origin','main']);try{git(['push','origin','main']);pushed=true;break;}catch{}}if(!pushed)throw Error('Seven Stars push failed');}
  try{execFileSync('gh',['api','--method','POST','repos/prosponky/prosponky.github.io/pages/builds'],{stdio:'pipe',timeout:20000});}catch{}
  const report=await verifyPublishedSnapshots([file],{readExpected:async()=>data,fetchLive:async()=>{const r=await fetch('https://prosponky.github.io/inventory/'+file+'?verify='+Date.now(),{signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error('Live map HTTP '+r.status);return r.json();},onProgress:p=>console.log(JSON.stringify(p))});await writeFile('tmp/seven-stars-publication.json',JSON.stringify(report,null,2));try{console.log('Polling timings',await savePollingTimings(resolve('tmp')));}catch(error){console.warn('Timing report unavailable',error.message);}
  if(!report.allVerified)throw Error('Seven Stars exact live verification failed');console.log(JSON.stringify(report));
 }else console.log(JSON.stringify({validated:true,total:data.total}));
}finally{await unlock();}
