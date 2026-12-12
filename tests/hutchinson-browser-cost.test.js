import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {hutchinsonBrowserBatch} from '../scripts/hutchinson-browser-batch.mjs';

const fixture=JSON.parse(await readFile(new URL('./fixtures/hutchinson-browser.json',import.meta.url),'utf8'));

// Count executed browser operations, never lazy locator construction or local work.
function listing(key, {count=1, interrupted=false, change}={}) {
 const store=fixture.stores[key], page=store.pages[0], card=page.cards[0];
 const config={origin:store.origin,sections:store.sections.map(s=>({path:new URL(s.url).pathname,condition:s.condition}))};
 const state={phase:'list',sectionIndex:0,nextUrl:page.url,pages:[],details:{},detailQueue:[],detailIndex:0};
 const detail=fixture.details[key][card.url].text;
 const rows=Array.from({length:count},(_,i)=>{
  const url=card.url+(i?'?example='+i:'');
  return {
   pricing:true,
   get innerText(){return this.pricing?card.text:change==='vin'?detail+'\nVIN: BADVIN':detail;},
   querySelector(selector){
    if(selector==='button[aria-label="pricing tab"].active')return this.pricing?{}:null;
    assert.equal(selector,'a[href*="/inventory/"]');
    return {href:url,getAttribute:()=>change==='href'?'/inventory/different/':url.slice(store.origin.length)};
   }
  };
 });
 const calls={total:0,details:0,pricing:0};
 const op=fn=>(...args)=>{calls.total++;return fn?.(...args);};
 const lastPage=interrupted?2:1;
 let advanced=false;
 const tab={
  url:op(()=>advanced?page.url+'?_p=2&view=all':page.url),
  playwright:{
   domSnapshot:op(()=>''),
   waitForURL:op(()=>{if(interrupted){interrupted=false;advanced=false;throw Error('URL timed out');}}),
   getByText:()=>({waitFor:op(),allTextContents:op(()=>['Page 1 of '+lastPage])}),
   getByRole:role=>role==='heading'?{allTextContents:op(()=>page.heading)}:{isEnabled:op(()=>true),press:op(()=>{advanced=true;})},
   locator:selector=>{
    assert.equal(selector,'.hit');
    return {
     evaluateAll:op(fn=>fn(rows)),
     nth:i=>({
      getByRole:(_role,{name})=>({press:op(key=>{
       assert.equal(key,'Enter');assert.ok(['pricing tab','details tab'].includes(name));
       rows[i].pricing=name==='pricing tab';calls[rows[i].pricing?'pricing':'details']++;
      })}),
      evaluate:op(fn=>fn(rows[i])),
      innerText:op(()=>rows[i].innerText),
      locator:sel=>({first:()=>({getAttribute:op(attr=>rows[i].querySelector(sel).getAttribute(attr))})})
     })
    };
   }
  }
 };
 return {tab,state,config,calls,card,detail};
}

function reports({wrongVin=false,challenge=false}={}) {
 const {origin}=fixture.stores.kia;
 const queue=Array.from({length:6},(_,i)=>({url:origin+'/inventory/example-'+i+'/',vin:'5XXG64J27PG21547'+i}));
 const state={phase:'details',pages:[],detailIndex:0,detailQueue:queue,reports:{}};
 const calls={total:0,navigated:0};
 const op=fn=>(...args)=>{calls.total++;return fn?.(...args);};
 const context={location:{},document:{body:{}},links:[]};
 const tab={
  goto:op(url=>{
   const item=queue[calls.navigated++];assert.equal(url,item.url);
   context.location.href=url;
   context.document.body.innerText=wrongVin?'Wrong vehicle':item.vin+'\nExterior: Crème';
   context.links=calls.navigated===1?[{href:origin},{href:'https://www.carfax.com/vehiclehistory/ar20/example'}]:[];
  }),
  url:op(()=>context.location.href),
  playwright:{
   domSnapshot:op(()=>challenge?'Access denied':''),
   getByText:vin=>({first:()=>({waitFor:op(()=>assert.equal(vin,queue[calls.navigated-1].vin))})}),
   evaluate:op(fn=>runInNewContext('('+fn+')()',context)),
   locator:selector=>{
    assert.equal(selector,'a[href]');
    return {evaluateAll:op(fn=>structuredClone(runInNewContext('('+fn+')(links)',context)))};
   }
  }
 };
 return {state,tab,config:{origin},calls};
}

for(const key of ['kia','gmc','cadillac'])test(key+' reads pricing and detail text without extra columns or a separate URL read',async()=>{
 const {state,tab,config,calls,card,detail}=listing(key,{count:12});
 await hutchinsonBrowserBatch(tab,state,config);
 assert.equal(state.pages.length,1);
 assert.equal(state.pages[0].cards.length,12);
 assert.deepEqual(state.pages[0].cards[0],{text:card.text,url:card.url});
 for(const row of state.pages[0].cards){
  assert.equal(state.details[row.url].text,detail);
  assert.ok(Number.isFinite(Date.parse(state.details[row.url].checkedAt)));
 }
 assert.equal(calls.details,12);
 assert.equal(calls.pricing,0);
 assert.equal(calls.total,31);
});

test('interrupted pagination resumes the same page without duplicating it or replacing details',async()=>{
 const {state,tab,config,calls,card}=listing('kia',{interrupted:true});
 await assert.rejects(hutchinsonBrowserBatch(tab,state,config),/URL timed out/);
 assert.equal(state.pages.length,0);
 assert.equal(state.nextUrl,fixture.stores.kia.pages[0].url);
 const accepted=structuredClone(state.details);
 await hutchinsonBrowserBatch(tab,state,config);
 assert.deepEqual(state.details,accepted);
 assert.equal(state.pages.length,1);
 assert.equal(state.pages[0].cards[0].text,card.text);
 assert.equal(new URL(state.nextUrl).searchParams.get('_p'),'2');
 assert.equal(calls.details,1);
 assert.equal(calls.pricing,1);
});

test('a changed href or conflicting printed VIN rejects the combined read',async()=>{
 for(const change of ['href','vin']){
  const {state,tab,config}=listing('cadillac',{change});
  await assert.rejects(hutchinsonBrowserBatch(tab,state,config),/identity changed/);
  assert.equal(state.pages.length,0);
  assert.deepEqual(state.details,{});
 }
});

test('five detail reads preserve body, URL and exact report links with a checkpoint per vehicle',async()=>{
 const {tab,state,config,calls}=reports(),saved=[];
 await hutchinsonBrowserBatch(tab,state,config,{onCheckpoint:s=>saved.push(s.detailIndex)});
 assert.deepEqual(saved,[1,2,3,4,5]);
 assert.equal(calls.navigated,5);
 assert.equal(calls.total,20);
 for(const {vin,url} of state.detailQueue.slice(0,5)){
  const report=state.reports[vin];
  assert.equal(report.url,url);
  assert.equal(report.body,vin+'\nExterior: Crème');
  assert.deepEqual(report.hrefs,vin===state.detailQueue[0].vin?['https://www.carfax.com/vehiclehistory/ar20/example']:[]);
 }
});

test('a challenge or wrong detail VIN stops before accepting a report or navigating again',async()=>{
 for(const option of [{challenge:true},{wrongVin:true}]){
  const {tab,state,config,calls}=reports(option);
  await assert.rejects(hutchinsonBrowserBatch(tab,state,config),option.challenge?/access challenge/:/VIN not visible/);
  assert.equal(calls.navigated,1);
  assert.equal(state.detailIndex,0);
  assert.deepEqual(state.reports,{});
 }
});
