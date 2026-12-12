// Supported browser APIs only: no local writes, network clients or private APIs.
const {collectBrowserBatch,restoreOfficialCheckpoint}=await import(new URL('./browser-inventory.mjs',import.meta.url).href+'?fresh='+Date.now());
const {hutchinsonBrowserBatch}=await import(new URL('./hutchinson-browser-batch.mjs',import.meta.url).href+'?fresh='+Date.now());
const {autoNationBrowserBatch}=await import(new URL('./autonation-browser-batch.mjs',import.meta.url).href+'?fresh='+Date.now());
const {checkpointDelta}=await import(new URL('./checkpoint-delta.mjs',import.meta.url).href+'?fresh='+Date.now());

export async function readCheckpointEnvelope(form,expectedVersion) {
 const field = form.playwright.locator('#checkpoint');
 const chunkSize = 50000;
 for (let attempt = 0; attempt < 3; attempt++) {
  // The bridge serializes the version first. Check its prefix and the total
  // length on each slice so equal-sized versions cannot be spliced together.
  const {length,prefix} = await field.evaluate(e=>({length:e.value.length,prefix:e.value.slice(0,32)}));
  if (!Number.isInteger(length) || length < 1 || length > 12000000) throw Error('Invalid checkpoint length');
  let text = '';
  for (let start = 0; start < length; start += chunkSize) {
   const end = Math.min(start + chunkSize,length);
   const chunk = await field.evaluate((element,{start,end,length,prefix})=>{
    const value = element.value;
    if (value.length !== length || !value.startsWith(prefix)) return null;
    return value.slice(start,end);
   },{start,end,length,prefix});
   if (typeof chunk !== 'string' || chunk.length !== end - start) break;
   text += chunk;
  }
  if (text.length !== length) continue;
  const envelope = JSON.parse(text);
  if (!Number.isSafeInteger(envelope.version) || envelope.version < 0) throw Error('Invalid checkpoint version');
  if (expectedVersion === undefined || envelope.version === expectedVersion) return envelope;
  if (envelope.version > expectedVersion) throw Error('Checkpoint was not saved at the expected version');
 }
 throw Error(expectedVersion === undefined ? 'Checkpoint changed while reading' : 'Checkpoint was not saved at the expected version');
}

// Keep one verified copy per live form. Dropping a tab or reimporting this
// module simply forces a bounded read. Never share state across store runs.
const verifiedForms=new WeakMap();
const statusText=status=>status.evaluate(element=>element.textContent.trim());
const supportsDigest=()=>typeof globalThis.crypto?.subtle?.digest==='function'&&typeof TextEncoder==='function';
async function digest(envelope){
 const bytes=new TextEncoder().encode(JSON.stringify(envelope));
 const hash=await globalThis.crypto.subtle.digest('SHA-256',bytes);
 return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
}
async function getAccepted(form,formUrl,status,read){
 await form.goto(formUrl); // GET only. Reload could repeat a rejected POST.
 const accepted=await read();
 const info=JSON.parse(await statusText(status));
 if(info.version!==accepted.version)throw Error('Recovered status and checkpoint versions differ');
 if(info.receipt&&supportsDigest()&&await digest(accepted)!==info.receipt.sha256)throw Error('Recovered checkpoint checksum mismatch');
 return info;
}

export async function runCheckpointBatch(tab,form,{maxPages,maxVehicles=5}={}){
 const start=Date.now(),status=form.playwright.locator('#status');
 const cached=verifiedForms.get(form);
 verifiedForms.delete(form);
 let fullReads=0,saves=0,saveMs=0,receipts=0;
 const read=async version=>{fullReads++;return readCheckpointEnvelope(form,version);};
 const formUrl=await form.url();
 if(!/^http:\/\/127\.0\.0\.1:\d+\/[^/?#]+$/.test(formUrl))throw Error('Expected the reserved loopback checkpoint form');
 const initialMessage=await statusText(status);
 const envelope=cached&&cached.url===formUrl&&cached.message===initialMessage?cached.envelope:await read();
 if(fullReads){
  const initial=JSON.parse(initialMessage);
  if(initial.version!==envelope.version||initial.receipt&&supportsDigest()&&await digest(envelope)!==initial.receipt.sha256)
   throw Error('Initial status and checkpoint do not match');
 }
 const {state,config}=envelope;
 const limit=config.adapter==='dealer-inspire-browser'?3600000:7200000;
 const age=Date.now()-Date.parse(state.startedAt);
 if(!Number.isFinite(age)||age<0||age>limit)throw Error('Expired or invalid checkpoint; reserve a fresh run');
 if(envelope.progress.done)return envelope.progress;
 const loaded=Date.now();
 let acceptedState=structuredClone(state);
 const persist=async()=>{
  const saving=Date.now();
  const expectedVersion=envelope.version+1;
  const update=JSON.stringify({version:envelope.version,delta:checkpointDelta(acceptedState,state)});
  if(await form.url()!==formUrl)throw Error('Checkpoint form changed during collection');
  verifiedForms.delete(form);
  await form.playwright.locator('#update').fill(update);
  let message;
  try{
   await form.playwright.locator('form button').click();
   const changedStatus=new RegExp('^(?!\\{"version":'+envelope.version+',).+');
   await status.filter({hasText:changedStatus}).waitFor({state:'visible',timeout:10000});
   message=await statusText(status);
  }catch(error){
   // A lost response can follow an accepted write. A GET is safe, a second POST is not.
   const recovered=await getAccepted(form,formUrl,status,read);
   if(recovered.version!==expectedVersion||!recovered.receipt||!supportsDigest())throw error;
   message=JSON.stringify(recovered);
  }
  if(!message.startsWith('{"version":')){
   let recovered;
   try{recovered=await getAccepted(form,formUrl,status,read);}
   catch(error){throw Error('Checkpoint rejected: '+message+'. Reloading the accepted checkpoint failed: '+error.message);}
   throw Error('Checkpoint rejected: '+message+' Accepted checkpoint version '+recovered.version+'.');
  }
  const {version,receipt,...progress}=JSON.parse(message);
  if(version!==expectedVersion)throw Error('Checkpoint was not saved at the expected version');
  if(receipt&&supportsDigest()){
   // The only server-added evidence is Greenway's inventory completion date.
   if(config.adapter==='dealer-inspire-browser'&&state.nextUrl===null&&!state.inventoryCheckedAt){
    state.inventoryCheckedAt=receipt.inventoryCheckedAt;
   }
   const candidate={version,state,progress,config};
   if(await digest(candidate)!==receipt.sha256){
    await getAccepted(form,formUrl,status,read);
    throw Error('Checkpoint checksum mismatch; resume from the accepted checkpoint');
   }
   receipts++;
   envelope.version=version;
   envelope.progress=progress;
   acceptedState=structuredClone(state);
   verifiedForms.set(form,{url:formUrl,message,envelope:{version,state:acceptedState,progress:structuredClone(progress),config}});
  }else{
   // Pre-upgrade servers and hosts without Web Crypto still perform a full read.
   const accepted=await read(expectedVersion);
   envelope.version=accepted.version;envelope.progress=accepted.progress;
   acceptedState=structuredClone(accepted.state);
   Object.assign(state,accepted.state);
  }
  saves++;saveMs+=Date.now()-saving;
 };
 if(config.adapter==='dealer-inspire-browser'){
  if(maxPages!==undefined&&(!Number.isInteger(maxPages)||maxPages<1||maxPages>3))throw Error('Use one to three listing pages');
  if(state.nextUrl)await collectBrowserBatch(tab,config,{checkpoint:state,maxPages:maxPages??3,onCheckpoint:async next=>{Object.assign(state,next);await persist();}});
  else{
   if(!Number.isInteger(maxVehicles)||maxVehicles<1||maxVehicles>5)throw Error('Use one to five details');
   const used=Object.entries(restoreOfficialCheckpoint(config,state).snapshot().prices).filter(([,r])=>r.condition==='used');
   for(let n=0;n<maxVehicles&&state.reportDetails.length<used.length;n++){
    const [vin,row]=used[state.reportDetails.length];await tab.goto(row.url);const dom=await tab.playwright.domSnapshot();if(/access denied|verify you are human|security challenge/i.test(dom))throw Error('Dealer access challenge');
    const {body,hrefs,url}=await tab.playwright.locator('a[href]').evaluateAll(es=>({
     body:document.body.innerText,url:location.href,
     hrefs:es.filter(e=>/carfax/i.test(e.href)).map(e=>e.href)
    }));
    if(url!==row.url||!body.toUpperCase().includes(vin))throw Error('Detail VIN or listing changed');
    state.reportDetails.push({vin,url:row.url,body,hrefs,checkedAt:new Date().toISOString()});await persist();
   }
  }
 }else if(config.adapter==='hutchinson-browser'){
  if(maxPages!==undefined&&maxPages!==1)throw Error('Use one Hutchinson listing page');
  await hutchinsonBrowserBatch(tab,state,config,{maxPages:1,maxVehicles,onCheckpoint:persist});
 }
 else if(config.adapter==='autonation-browser'){await autoNationBrowserBatch(tab,state,config,{maxPages:maxPages??3,maxVehicles});await persist();}
 else throw Error('Unsupported browser store');
 if(!envelope.progress.timing)return envelope.progress;
 const totalMs=Date.now()-start;
 return {...envelope.progress,batchTiming:{totalMs,loadMs:loaded-start,collectMs:totalMs-(loaded-start)-saveMs,saveMs,saves,fullReads,receipts}};
}
