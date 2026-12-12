import {collectCarfaxBatch} from './browser-carfax.mjs';
import {readFile,writeFile,rename,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve,dirname} from 'node:path';
import {collectBrowserBatch} from './browser-inventory.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
async function save(path,value){await mkdir(dirname(path),{recursive:true});await writeFile(path+'.tmp',JSON.stringify(value));await rename(path+'.tmp',path);}
export async function createBrowserRun(store,{directory=resolve(root,'tmp'),trigger='manual recovery'}={}){
 const registry=JSON.parse(await readFile(resolve(root,'data/dealership-sources.json'),'utf8')),config=registry[store];
 if(config?.adapter!=='dealer-inspire-browser')throw Error('Store does not use the registered browser adapter');
 const startedAt=new Date().toISOString(),id=startedAt.replaceAll(':','-');
 const base=resolve(directory,store+'-official-'+id);
 const run={store,config,startedAt,trigger,checkpoint:base+'-checkpoint.json',snapshot:base+'-snapshot.json',health:resolve(directory,'inventory-health-'+store+'.json')};
 await save(run.checkpoint,{source:config.origin,adapter:config.adapter,startedAt,sections:[],nextUrl:new URL(config.sections[0].path,config.origin).href});
 await save(base+'-run.json',run);return run;
}
export async function runBrowserBatch(tab,run,{maxPages=3,maxVehicles=5}={}){
 const begin=Date.now();
 const checkpoint=JSON.parse(await readFile(run.checkpoint,'utf8'));
 if(run.startedAt&&checkpoint.startedAt!==run.startedAt)throw Error('Original checkpoint date changed');
 if(!Number.isInteger(maxPages)||maxPages<1||maxPages>3)throw Error('Use one to three listing pages');
 const phase=checkpoint.nextUrl?'list':'reports';
 const health=async(status,progress)=>save(run.health,{status,store:run.store,trigger:run.trigger,
  startedAt:checkpoint.startedAt,updatedAt:new Date().toISOString(),elapsedMs:Date.now()-begin,...progress});
 const progress=(done,extra={})=>({phase:done?'done':phase,done,snapshot:done?run.snapshot:null,
  checkpoint:run.checkpoint,elapsedMs:Date.now()-begin,...extra});
 try{
  let checkedAt=checkpoint.inventoryCheckedAt;
  const result=await collectBrowserBatch(tab,run.config,{checkpoint,maxPages,onCheckpoint:async(state,detail)=>{
   if(state.nextUrl===null)state.inventoryCheckedAt=checkedAt=new Date().toISOString();
   await save(run.checkpoint,state);
   await health('collecting',{...detail,checkpoint:run.checkpoint});
  }});
  if(!result.done)return progress(false);
  // A resumed report batch must never re-date the inventory or restart the list.
  if(!checkedAt){
   const prior=JSON.parse(await readFile(run.snapshot,'utf8'));
   if(JSON.stringify(prior.prices)!==JSON.stringify(result.snapshot.prices))throw Error('Listing evidence changed');
   checkedAt=prior.checkedAt;
  }
  if(!(Date.parse(checkedAt)>=Date.parse(checkpoint.startedAt)&&Date.parse(checkedAt)<=Date.now()))throw Error('Invalid inventory completion date');
  result.snapshot.checkedAt=checkedAt;
  if(phase==='list'){
   await save(run.snapshot,result.snapshot);
   return progress(false,{nextPhase:'reports'});
  }
  // The checkpoint is authoritative even after an interrupted inventory write.
  let previous;
  try{previous=JSON.parse(await readFile(run.snapshot,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
  if(!previous)await save(run.snapshot,result.snapshot);
  else if(previous.checkedAt!==checkedAt||previous.source!==result.snapshot.source||JSON.stringify(previous.prices)!==JSON.stringify(result.snapshot.prices))throw Error('Report batch inventory changed');
  const reports=await collectCarfaxBatch(tab,run.snapshot,run.snapshot.replace('-snapshot.json','-carfax.json'),{maxVehicles});
  const counts={count:reports.count,total:reports.total};
  if(!reports.done){await health('collecting-carfax',counts);return progress(false,counts);}
  result.snapshot.carfax=reports.map;
  await save(run.snapshot,result.snapshot);
  await health('verified',{total:result.snapshot.total,snapshot:run.snapshot});
  return progress(true,counts);
 }catch(error){await health('failed',{reason:error.message,checkpoint:run.checkpoint});throw error;}
}
