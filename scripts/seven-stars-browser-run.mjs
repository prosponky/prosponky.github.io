import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {sevenStarsOrigin,finalizeSevenStars} from '../src/seven-stars-inventory.js';
import {sevenStarsStockOrigin,validateSevenStarsStockListings,matchSevenStarsStockDetail} from '../src/seven-stars-stock.js';
const root=fileURLToPath(new URL('../',import.meta.url));
async function save(path,data){await mkdir(dirname(path),{recursive:true});await writeFile(path+'.tmp',JSON.stringify(data,null,2));await rename(path+'.tmp',path);if(JSON.stringify(JSON.parse(await readFile(path,'utf8')))!==JSON.stringify(data))throw Error('Checkpoint verification failed');}
export async function createSevenStarsRun({directory=resolve(root,'tmp/seven-stars'),trigger='manual-onboarding',source=sevenStarsStockOrigin}={}){const startedAt=new Date().toISOString(),base=resolve(directory,'seven-stars-'+startedAt.replaceAll(':','-')),run={checkpoint:base+'-checkpoint.json',snapshot:base+'-snapshot.json',startedAt,trigger};await save(base+'-run.json',run);await save(run.checkpoint,{phase:'list',source,startedAt,trigger,details:[]});return run;}
async function listing(tab,source){if(source===sevenStarsStockOrigin)return stockListing(tab);await tab.goto(sevenStarsOrigin+'/inventory');return tab.playwright.evaluate(()=>{
 const total=Number(document.body.innerText.match(/(?:^|\n)(\d+)\s*\n?search results/i)?.[1]);
 const cards=[...document.querySelectorAll('.l-box')].filter(e=>e.querySelector('.title-box h3')).map(e=>{const get=selector=>{const node=e.querySelector(selector);if(!node)return '';return node.textContent.replace(node.querySelector('span')?.textContent||'','').trim();};return {title:e.querySelector('h3').innerText.trim(),url:e.querySelector('.title-box a').href,stock:get('.stock'),vin:get('.vin'),mileage:get('.mileage'),exterior:get('.colorext'),interior:get('.colorint'),condition:get('.usednew'),price:get('.inv-price')};});
 if(!Number.isInteger(total)||total<1||cards.length!==total||new Set(cards.map(c=>c.vin)).size!==total)throw Error('Seven Stars count/pagination incomplete');return {total,cards};
 });}
export async function runSevenStarsBatch(tab,run){const state=JSON.parse(await readFile(run.checkpoint,'utf8'));if(Date.now()-Date.parse(state.startedAt)>7200000||state.error)throw Error('Expired or failed Seven Stars run');try{
 if(state.phase==='list'){state.initial=await listing(tab,state.source);state.phase='details';}
 else if(state.phase==='details'){for(let n=0;n<5&&state.details.length<state.initial.total;n++){await tab.goto(state.initial.cards[state.details.length].url);const detail=state.source===sevenStarsStockOrigin?null:await tab.playwright.evaluate(()=>({url:location.href,text:document.body.innerText,headings:[...document.querySelectorAll('h2')].map(e=>e.innerText.trim()),links:[...document.querySelectorAll('a[href]')].map(a=>({url:a.href}))}));state.details.push(state.source===sevenStarsStockOrigin?await stockDetail(tab,state.initial.cards[state.details.length]):detail);await save(run.checkpoint,state);}if(state.details.length===state.initial.total)state.phase='recheck';}
 else if(state.phase==='recheck'){state.final=await listing(tab,state.source);state.listRecheckedAt=new Date().toISOString();state.phase='done';await save(run.snapshot,finalizeSevenStars(state));}
 await save(run.checkpoint,state);return {phase:state.phase,total:state.initial?.total,details:state.details.length,done:state.phase==='done',snapshot:state.phase==='done'?run.snapshot:null};
 }catch(e){state.error=e.message;await save(run.checkpoint,state);throw e;}}

const parsePrice=value=>{
 if(value==='Contact Dealer'||value==='Call for price')return null;
 if(!/^\$[\d,]+(?:\.\d{2})?$/.test(value||''))throw Error('Missing or unsupported Seven Stars price');
 const amount=Number(value.slice(1).replaceAll(',',''));
 if(!Number.isFinite(amount)||amount<=0)throw Error('Invalid Seven Stars price');
 return amount;
};
const parseMileage=value=>{
 if(!/^[\d,]+ mi$/.test(value||''))throw Error('Missing Seven Stars mileage');
 return Number(value.slice(0,-3).replaceAll(',',''));
};
// A completed navigation often already has all the rendered evidence. Read the
// readiness marker with it, only waiting on an unrendered page. No second goto.
async function readStockPage(tab,read,marker){
 const first=await tab.playwright.evaluate(read);
 if(first)return first;
 await marker().waitFor({state:'visible',timeout:10000});
 const ready=await tab.playwright.evaluate(read);
 if(!ready)throw Error('Seven Stars page did not render complete public fields');
 return ready;
}

export async function stockListing(tab){
 const url=sevenStarsStockOrigin+'/#inventory';
 if(await tab.url()===url)await tab.reload();else await tab.goto(url);
 const listing=await readStockPage(tab,()=>{
  const text=(document.body?.innerText||'').replace(/\s+/g,' ').toUpperCase();
  if(/access denied|verify(?:ing)? you are human|security challenge|checking your browser|captcha verification/i.test(text))throw Error('Dealer access challenge');
  let region=document.querySelector('main [aria-label="Vehicle inventory"], main[aria-label="Vehicle inventory"]');
  if(!region){
   const heading=document.querySelector('main h1#ss-catalog-title')?.textContent.trim();
   if(heading!=='Vehicle inventory')return null;
   region=document.querySelector('main section[aria-labelledby="ss-catalog-title"]');
  }
  const status=region?.querySelector('[role="status"]');
  const count=status?.textContent.trim();
  if(!count||!text.includes(count.toUpperCase()))return null;
  const cards=[...region.querySelectorAll('article')].map(article=>{
   const fields=Object.fromEntries([...article.querySelectorAll('dt')].map(label=>[label.textContent.trim(),label.nextElementSibling?.textContent.trim()]));
   return {url:article.querySelector('a[href^="#vehicle/"], a[href^="/?vehicle="][href*="#vehicle/"]')?.href,title:article.querySelector('h3')?.textContent.trim(),price:fields.Price,mileage:fields.Mileage};
  });
  return {count,cards,url:location.href};
 },()=>tab.playwright.getByRole('region',{name:'Vehicle inventory'}).getByRole('status'));
 if(listing.url!==url)throw Error('Unexpected Seven Stars inventory destination');
 const total=Number(listing.count?.match(/^(\d+) vehicles?$/)?.[1]);
 const cards=listing.cards.map(card=>({...card,price:parsePrice(card.price),mileage:parseMileage(card.mileage)}));
 validateSevenStarsStockListings(cards,total);
 return {total,cards};
}
export async function stockDetail(tab,card){
 const detail=await readStockPage(tab,()=>{
  const text=(document.body?.innerText||'').replace(/\s+/g,' ').toUpperCase();
  if(/access denied|verify(?:ing)? you are human|security challenge|checking your browser|captcha verification/i.test(text))throw Error('Dealer access challenge');
  const main=document.querySelector('main');
  if(!main||!text.includes('STOCK NUMBER'))return null;
  const fields=Object.fromEntries([...main.querySelectorAll('dt')].map(label=>[label.textContent.trim(),label.nextElementSibling?.textContent.trim()]));
  if(!fields['Stock number']||!text.includes(fields['Stock number'].toUpperCase()))return null;
  return {url:location.href,title:main.querySelector('h1')?.textContent.trim(),stockNumber:fields['Stock number'],year:Number(fields.Year),make:fields.Make,model:fields.Model,trim:fields.Trim||'',price:fields.Price,mileage:fields.Mileage};
 },()=>tab.playwright.getByText('Stock number',{exact:true}));
 const row={...detail,price:parsePrice(detail.price),mileage:parseMileage(detail.mileage)};
 if(card)matchSevenStarsStockDetail(card,row);
 return row;
}
