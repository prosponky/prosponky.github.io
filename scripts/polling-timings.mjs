// Diagnostics only. Never launch collectors, publish, or change a verification date.
import {mkdir,readdir,readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

export function dailyStart(now=new Date()){
 const calendar=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'});
 const p=Object.fromEntries(calendar.formatToParts(now).map(({type,value})=>[type,value]));
 const noon=new Date(Date.UTC(+p.year,+p.month-1,+p.day-(+p.hour<4?1:0),16));
 const zone=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',timeZoneName:'longOffset'}).formatToParts(noon).find(v=>v.type==='timeZoneName').value;
 return noon.toISOString().slice(0,10)+'T04:00:00'+zone.replace('GMT','');
}

export async function pollingTimings(directory,now=new Date()){
 const since=dailyStart(now),start=Date.parse(since);
 const inSlot=s=>Date.parse(s)>=start&&Date.parse(s)<=now.getTime();
 const report={through:now.toISOString(),since,browser:[],recovery:[],stock:[],verification:[],unreadable:[]};
 async function list(subdir){
  try{return (await readdir(resolve(directory,subdir))).sort();}
  catch(e){if(e.code!=='ENOENT')report.unreadable.push(subdir);return [];}
 }
 async function read(name,required=false){
  try{return JSON.parse(await readFile(resolve(directory,name),'utf8'));}
  catch(e){if(required||e.code!=='ENOENT')report.unreadable.push(name);return null;}
 }
 // Bound reads by the reservation filename, then check actual startedAt.
 const lower=new Date(start).toISOString().replaceAll(':','-');
 const recent=name=>/\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z/.exec(name)?.[0]>=lower;
 for(const file of await list('browser-bridge')){
  if(!file.endsWith('-run.json')||!recent(file))continue;
  const meta=await read('browser-bridge/'+file,true);
  const saved=await read('browser-bridge/'+file.replace(/-run\.json$/,'-checkpoint.json'),true);
  if(!meta||!inSlot(saved?.state?.startedAt))continue;
  const {phase,pages,details,done,timing}=saved.progress??{};
  report.browser.push({store:meta.store,trigger:meta.trigger,startedAt:saved.state.startedAt,phase,pages,details,
    complete:done===true,version:saved.version,timing:timing??null});
 }
 for(const dir of await list('local-inventory-recovery')){
  if(!recent(dir))continue;
  const run=await read('local-inventory-recovery/'+dir+'/report.json',true);
  if(inSlot(run?.startedAt))report.recovery.push({startedAt:run.startedAt,
   wallMs:run.finishedAt?Date.parse(run.finishedAt)-Date.parse(run.startedAt):null,
   stores:Object.fromEntries(Object.entries(run.stores).map(([k,v])=>[k,{status:v.status,total:v.total,timing:v.timing??null}]))});
 }
 for(const file of await list('seven-stars')){
  if(!recent(file)||!file.endsWith('-checkpoint.json'))continue;
  const s=await read('seven-stars/'+file,true);
  if(inSlot(s?.startedAt))report.stock.push({store:'seven-stars',trigger:s.trigger,startedAt:s.startedAt,phase:s.phase,
   details:s.details?.length,wallMs:s.listRecheckedAt?Date.parse(s.listRecheckedAt)-Date.parse(s.startedAt):null});
 }
 // Latest publication attempts are separate observations. Do not assign one
 // to a particular run by store name alone, especially for reports-only merges.
 for(const file of ['official-publication-verification-greenway','autonation-publication','seven-stars-publication',
                     'hutchinson-kia-publication','hutchinson-gmc-publication','hutchinson-cadillac-publication']){
  const result=await read(file+'.json');
  if(!inSlot(result?.checkedAt))continue;
  for(const [map,v] of Object.entries(result.files??{}))report.verification.push({
   map,observedAt:result.checkedAt,status:v.status,checkedAt:v.checkedAt??v.expectedCheckedAt,elapsedMs:v.elapsedMs,attempts:v.attempts
  });
 }
 return report;
}
export async function savePollingTimings(directory,now=new Date()){
 const report=await pollingTimings(directory,now);
 const dir=resolve(directory,'polling-timings');
 await mkdir(dir,{recursive:true});
 const file=resolve(dir,report.through.replaceAll(':','-')+'.json');
 await writeFile(file,JSON.stringify(report,null,2),{flag:'wx'});
 return file;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)
 console.log(await savePollingTimings(fileURLToPath(new URL('../tmp/',import.meta.url))));
