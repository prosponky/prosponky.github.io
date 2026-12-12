import {sevenStarsStockOrigin,sevenStarsStockNumber,validateSevenStarsStockListings,matchSevenStarsStockDetail} from './seven-stars-stock.js';
import {verifiedCarfaxUrl} from './carfax.js';
export const sevenStarsOrigin='https://sevenstarsautofl.com';
const validDate=s=>Number.isFinite(Date.parse(s))&&Date.parse(s)<=Date.now();
const clean=s=>/^[-\s]*$/.test(s||'')?'':String(s).trim();
export function sevenStarsVehicle(card,detail,checkedAt){
 const url=new URL(card.url),path=decodeURIComponent(url.pathname),identity=path.match(/^\/inventory\/45932\/view\/([^/]+)\/Jacksonville-FL\/(\d{4})-([^-]+)-(.+)$/);
 if(url.origin!==sevenStarsOrigin||!identity||identity[1]!==card.stock||! /^[A-HJ-NPR-Z0-9]{17}$/.test(card.vin))throw Error('Invalid Seven Stars identity');
 const [,stockNumber,year,make,model]=identity,title=[year,make,model].join(' '),trim=card.title.startsWith(title)?card.title.slice(title.length).trim():null;
 if(trim===null||!['Used','New'].includes(card.condition))throw Error('Unrecognized Seven Stars title/condition');
 const price=value=>{const match=value.trim().match(/^\$([\d,]+\.\d{2})(?:\s*\+ tax, tag, & title fees)?$/);if(match){const n=Number(match[1].replaceAll(',',''));if(n>0)return n;}if(value.trim()==='Contact Dealer')return null;throw Error('Unrecognized Seven Stars price');};
 const advertisedPrice=price(card.price),detailPrice=detail.text.match(/(?:^|\n)Price\s*\n([^\n]+)/)?.[1];
 if(detail.url!==url.href||!detail.text.includes('Stock #'+stockNumber)||!detail.text.includes('VIN: '+card.vin)||!detail.headings.includes(card.title)||price(detailPrice||'')!==advertisedPrice)throw Error('Seven Stars list/detail conflict');
 const miles=card.mileage.replaceAll(',',''),detailMiles=detail.text.match(/(?:^|\n)Miles\s+([\d,]+)/)?.[1]?.replaceAll(',','');
 if(!/^\d+$/.test(miles)||miles!==detailMiles)throw Error('Seven Stars mileage conflict');
 const reports=[...new Set(detail.links.map(l=>verifiedCarfaxUrl(l.url)).filter(Boolean))];if(reports.length>1)throw Error('Ambiguous Seven Stars report');
 return {stockNumber,vin:card.vin,condition:card.condition.toLowerCase(),year:+year,make,model,trim,vehicleTitle:card.title,advertisedPrice,msrp:null,priceLabel:'Price',priceCheckedAt:advertisedPrice===null?null:checkedAt,mileage:+miles,exteriorColor:clean(card.exterior),interiorColor:clean(card.interior),color:clean(card.exterior),sourceUrl:url.href,dealerListingUrl:url.href,certified:false,carfaxUrl:reports[0]||null,carfaxCheckedAt:checkedAt,checkedAt};
}
export function validateSevenStarsFeed(data,config={origin:sevenStarsOrigin}){
 if(data.source===sevenStarsStockOrigin)return validateStockFeed(data);
 if(data.source!==config.origin||!data.complete||!validDate(data.checkedAt)||!validDate(data.startedAt)||!validDate(data.listRecheckedAt)||Date.parse(data.startedAt)>Date.parse(data.listRecheckedAt)||Date.parse(data.listRecheckedAt)>Date.parse(data.checkedAt)||!Array.isArray(data.vehicles)||data.total!==data.vehicles.length||data.total!==data.detailCount||data.total<1||new Set(data.vehicles.map(v=>v.vin)).size!==data.total||new Set(data.vehicles.map(v=>v.stockNumber)).size!==data.total)throw Error('Incomplete Seven Stars inventory');
 for(const row of data.vehicles){const url=new URL(row.sourceUrl);if(url.origin!==config.origin||decodeURIComponent(url.pathname).split('/')[4]!==row.stockNumber||row.dealerListingUrl!==row.sourceUrl||! /^[A-HJ-NPR-Z0-9]{17}$/.test(row.vin)||!['used','new'].includes(row.condition)||!row.make||!row.model||!Number.isInteger(row.year)||typeof row.trim!=='string'||typeof row.interiorColor!=='string'||typeof row.exteriorColor!=='string'||!Number.isInteger(row.mileage)||row.mileage<0||!validDate(row.carfaxCheckedAt)||row.carfaxUrl!==null&&!verifiedCarfaxUrl(row.carfaxUrl))throw Error('Invalid Seven Stars fields');
  if(row.msrp!==null||row.advertisedPrice!==null&&!(Number.isFinite(row.advertisedPrice)&&row.advertisedPrice>0&&validDate(row.priceCheckedAt)&&Date.parse(row.priceCheckedAt)<=Date.parse(data.checkedAt)))throw Error('Invalid Seven Stars price');
 }return data;
}
export function finalizeSevenStars(state){
 if(state.phase!=='done'||Date.now()-Date.parse(state.startedAt)>7200000||JSON.stringify(state.initial)!==JSON.stringify(state.final)||state.details.length!==state.initial.total)throw Error('Incomplete, changed or expired Seven Stars collection');
 if(state.source===sevenStarsStockOrigin)return finalizeStockFeed(state);
 const checkedAt=state.listRecheckedAt,vehicles=state.initial.cards.map((card,i)=>sevenStarsVehicle(card,state.details[i],checkedAt));
 return validateSevenStarsFeed({source:sevenStarsOrigin,storeLabel:'Seven Stars Auto Sales',complete:true,startedAt:state.startedAt,trigger:state.trigger,checkedAt,listRecheckedAt:checkedAt,carfaxAuditAt:checkedAt,total:vehicles.length,detailCount:state.details.length,vehicles});
}

function validateStockFeed(data){
 if(!data.complete||!validDate(data.startedAt)||!validDate(data.checkedAt)||
    data.checkedAt!==data.listRecheckedAt||Date.parse(data.startedAt)>Date.parse(data.checkedAt)||
    !Array.isArray(data.vehicles)||data.total!==data.detailCount)throw Error('Incomplete Seven Stars stock feed');
 validateSevenStarsStockListings(data.vehicles.map(row=>({url:row.sourceUrl})),data.total);
 for(const row of data.vehicles){
  if(row.stockNumber!==sevenStarsStockNumber(row.sourceUrl)||row.dealerListingUrl!==row.sourceUrl||
     row.vin!==''||row.condition!=='used'||!Number.isInteger(row.year)||!row.make||!row.model||
     typeof row.trim!=='string'||!Number.isInteger(row.mileage)||row.mileage<0||
     row.msrp!==null||row.carfaxUrl!==null||row.advertisedPrice!==null&&
     (!Number.isFinite(row.advertisedPrice)||row.advertisedPrice<=0||!validDate(row.priceCheckedAt)||
      Date.parse(row.priceCheckedAt)>Date.parse(data.checkedAt)))throw Error('Invalid Seven Stars stock feed row');
 }
 return data;
}

function finalizeStockFeed(state){
 const checkedAt=state.listRecheckedAt;
 validateSevenStarsStockListings(state.initial.cards,state.initial.total);
 const vehicles=state.initial.cards.map((card,i)=>{
  const detail=state.details[i],stockNumber=matchSevenStarsStockDetail(card,detail);
  const {year,make,model,trim,mileage}=detail;
  // The live app also accepts the public hash-only route used by older releases.
  const listingUrl=new URL(card.url);
  listingUrl.search='';
  return {stockNumber,vin:'',condition:'used',year,make,model,trim,mileage,
   vehicleTitle:card.title,advertisedPrice:card.price,priceCheckedAt:card.price===null?null:checkedAt,
   priceLabel:'Price',msrp:null,sourceUrl:listingUrl.href,dealerListingUrl:listingUrl.href,
   carfaxUrl:null,interiorColor:'',exteriorColor:'',color:'',certified:false,checkedAt};
 });
 return validateStockFeed({source:sevenStarsStockOrigin,storeLabel:'Seven Stars Auto Sales',
  complete:true,startedAt:state.startedAt,trigger:state.trigger,checkedAt,listRecheckedAt:checkedAt,
  total:vehicles.length,detailCount:state.details.length,vehicles});
}
