// Supported CUA only. Bounded public DOM reads; no private endpoints or challenge retries.
export function isHutchinsonAccessChallenge(text) {
 return /access denied|verify(?:ing)? you are human|security challenge/i.test(text);
}

export async function hutchinsonBrowserBatch(tab,state,config,{maxPages=1,maxVehicles=5,onCheckpoint=async()=>{},confirmDuplicates=true}={}){
 if(!Number.isInteger(maxPages)||maxPages<1||maxPages>3||!Number.isInteger(maxVehicles)||maxVehicles<1||maxVehicles>5)throw Error('Batch exceeds bounded limits');
 const sections=config.sections;
 const checkPage=async()=>{const dom=await tab.playwright.domSnapshot();if(isHutchinsonAccessChallenge(dom))throw Error('Dealer access challenge');};
 const headings=async()=>tab.playwright.getByRole('heading').allTextContents();
 if(state.phase==='list')for(let n=0;n<maxPages&&state.nextUrl;n++){
  const section=sections[state.sectionIndex],target=new URL(state.nextUrl);if(target.origin!==config.origin||target.pathname!==section.path)throw Error('Unexpected Hutchinson destination');
  if(await tab.url()!==target.href)await tab.goto(target.href);await checkPage();
  const page=Number(target.searchParams.get('_p')||1);await tab.playwright.getByText(new RegExp('Page\\s+'+page+' of \\d+')).waitFor({state:'visible',timeout:20000});
  const heading=await headings(),positions=await tab.playwright.getByText(new RegExp('Page\\s+'+page+' of \\d+')).allTextContents();
  const lastPage=Number(positions.find(t=>/of\s+\d+/.test(t))?.match(/of\s+(\d+)/)?.[1]);
  // Read prices and resume state together. Only an actual tab change requires
  // a second card read. Keep the stored {text,url} format byte-for-byte stable.
  const rows=tab.playwright.locator('.hit');
  const visible=await rows.evaluateAll(es=>es.map(e=>({
   text:e.innerText,url:e.querySelector('a[href*="/inventory/"]')?.href,
   pricingActive:!!e.querySelector('button[aria-label="pricing tab"].active')
  })));
  let reread=visible.some(row=>typeof row.text!=='string');
  for(let i=0;i<visible.length;i++){
   if(!state.details[visible[i].url]||visible[i].pricingActive)continue;
   await rows.nth(i).getByRole('button',{name:'pricing tab',exact:true}).press('Enter');
   reread=true;
  }
  const cards=reread
   ?await rows.evaluateAll(es=>es.map(e=>({text:e.innerText,url:e.querySelector('a[href*="/inventory/"]')?.href})))
   :visible.map(({text,url})=>({text,url}));
  if(!cards.length||!Number.isInteger(lastPage)||lastPage<page)throw Error('Incomplete Hutchinson page');
  for(let i=0;i<cards.length;i++){
   // Resume from the first accepted observation. Rereading an already accepted
   // detail would replace its timestamp and violate the checkpoint prefix.
   if(state.details[cards[i].url])continue;
   const row=rows.nth(i);await row.getByRole('button',{name:'details tab',exact:true}).press('Enter');
   // Capture identity and visible detail text from the same DOM observation.
   const {text,href}=typeof row.evaluate==='function'
    ?await row.evaluate(e=>({text:e.innerText,href:e.querySelector('a[href*="/inventory/"]')?.getAttribute('href')}))
    :{text:await row.innerText(),href:await row.locator('a[href*="/inventory/"]').first().getAttribute('href')};
   const vin=cards[i].text.match(/VIN\s*:\s*([A-Z0-9]+)/i)?.[1]||new URL(cards[i].url).pathname.match(/-([a-z0-9]+)\/$/i)?.[1]?.toUpperCase();
   const printedVin=text.match(/VIN\s*:\s*([A-Z0-9]+)/i)?.[1];
   if(!vin||new URL(href,config.origin).href!==cards[i].url||printedVin&&printedVin.toUpperCase()!==vin)throw Error('Listing detail identity changed');
   state.details[cards[i].url]={text,checkedAt:new Date().toISOString()};
  }
  // Keep the prior cursor and accepted details on navigation failure. A direct
  // runner saves this in-memory state on error, so never append the same page twice.
  const observed={condition:section.condition,page,lastPage,heading,cards,url:await tab.url()};
  if(page!==lastPage){const next=tab.playwright.getByRole('button',{name:'next page',exact:true});if(!await next.isEnabled())throw Error('Hutchinson pagination stopped early');await next.press('Enter');await tab.playwright.getByText(new RegExp('Page\\s+'+(page+1)+' of \\d+')).waitFor({state:'visible',timeout:20000});await tab.playwright.domSnapshot();await tab.playwright.waitForURL('**/*_p='+String(page+1)+'**',{timeout:20000});
   const destination=new URL(await tab.url());
   if(destination.origin!==config.origin||destination.pathname!==section.path||destination.searchParams.getAll('_p').length!==1||destination.searchParams.get('_p')!==String(page+1))throw Error('Unexpected Hutchinson page position');
   state.nextUrl=destination.href;}
  state.pages.push(observed);
  if(page===lastPage){state.sectionIndex++;state.nextUrl=sections[state.sectionIndex]?new URL(sections[state.sectionIndex].path,config.origin).href:null;if(!state.nextUrl){state.phase='inventory-confirm';state.inventoryConfirmIndex=0;state.inventoryFinalChecks=[];state.detailQueue=state.pages.filter(p=>p.condition==='used').flatMap(p=>p.cards).map(c=>({url:c.url,vin:(c.text.match(/VIN\s*:\s*([A-Z0-9]+)/i)?.[1]||new URL(c.url).pathname.match(/-([a-z0-9]+)\/$/i)?.[1]).toUpperCase()}));}}
  if(state.phase==='inventory-confirm'){const queue=new Map();for(const item of state.detailQueue){if(queue.has(item.vin)&&queue.get(item.vin).url!==item.url)throw Error('Duplicate listing identity changed');queue.set(item.vin,item);}state.detailQueue=[...queue.values()];}
  await onCheckpoint(state);
 }
 else if(state.phase==='duplicate-list'){
  await hutchinsonBrowserBatch(tab,state.duplicateRun,config,{maxPages,maxVehicles,confirmDuplicates:false});
  if(state.duplicateRun.phase==='inventory-ready'){state.phase='inventory-ready';state.inventoryFinishedAt=new Date().toISOString();}
  await onCheckpoint(state);
 }
 else if(state.phase==='inventory-ready'){state.phase='details';await onCheckpoint(state);}
 else if(state.phase==='inventory-confirm'){
  for(let n=0;n<maxPages&&state.inventoryConfirmIndex<sections.length;n++){const section=sections[state.inventoryConfirmIndex];await tab.goto(new URL(section.path,config.origin).href);await checkPage();await tab.playwright.getByText(/Page\s+1 of \d+/).waitFor({state:'visible',timeout:20000});state.inventoryFinalChecks.push({condition:section.condition,headings:await headings()});state.inventoryConfirmIndex++;if(state.inventoryConfirmIndex===sections.length){
   const urls=state.pages.flatMap(page=>page.cards.map(card=>card.url));
   if(confirmDuplicates&&new Set(urls).size!==urls.length){state.phase='duplicate-list';state.duplicateRun={store:state.store,source:state.source,startedAt:state.startedAt,phase:'list',sectionIndex:0,nextUrl:new URL(sections[0].path,config.origin).href,pages:[],details:structuredClone(state.details),detailQueue:[],detailIndex:0,reports:{},confirmIndex:0,finalChecks:[]};}
   else{state.phase='inventory-ready';state.inventoryFinishedAt=new Date().toISOString();}
  }await onCheckpoint(state);}
 }
 else if(state.phase==='details'){
  for(let n=0;n<maxVehicles&&state.detailIndex<state.detailQueue.length;n++){
   const item=state.detailQueue[state.detailIndex],url=new URL(item.url);if(url.origin!==config.origin)throw Error('Foreign Hutchinson detail');await tab.goto(item.url);await checkPage();await tab.playwright.getByText(item.vin,{exact:false}).first().waitFor({state:'visible',timeout:20000});
   // Keep the full anchor locator (including open shadow roots). Capture the
   // visible VIN, final URL and links together to avoid mixed-page evidence.
   const {body,hrefs,url:actualUrl}=await tab.playwright.locator('a[href]').evaluateAll(es=>({
    body:document.body.innerText,url:location.href,hrefs:es.filter(e=>/carfax/i.test(e.href)).map(e=>e.href)
   }));
   if(actualUrl!==item.url||isHutchinsonAccessChallenge(body))throw Error('Unexpected Hutchinson report destination or access challenge');
   if(!body.toUpperCase().includes(item.vin))throw Error('Detail VIN not visible');
   state.reports[item.vin]={vin:item.vin,url:actualUrl,body,hrefs,checkedAt:new Date().toISOString()};state.detailIndex++;await onCheckpoint(state);
  }
  if(state.detailIndex===state.detailQueue.length){state.phase='confirm';await onCheckpoint(state);}
 }else if(state.phase==='confirm')for(let n=0;n<maxPages&&state.confirmIndex<sections.length;n++){
  const section=sections[state.confirmIndex];await tab.goto(new URL(section.path,config.origin).href);await checkPage();await tab.playwright.getByText(/Page\s+1 of \d+/).waitFor({state:'visible',timeout:20000});state.finalChecks.push({condition:section.condition,headings:await headings()});state.confirmIndex++;
  if(state.confirmIndex===sections.length){state.phase='done';state.finishedAt=new Date().toISOString();}await onCheckpoint(state);
 }
 return {phase:state.phase,pages:state.pages.length,detailIndex:state.detailIndex,total:state.detailQueue.length,inventoryReady:state.phase==='inventory-ready',done:state.phase==='done'};
}
