export const sevenStarsStockOrigin = 'https://sevenstarsfl.com';

export function sevenStarsStockNumber(listingUrl) {
 const url = new URL(listingUrl);
 const match = /^#vehicle\/([A-Z0-9][A-Z0-9-]{0,31})$/i.exec(url.hash);
 if (url.origin !== sevenStarsStockOrigin || url.pathname !== '/' ||
     url.username || url.password || !match ||
     (url.search && url.search !== '?vehicle=' + match[1])) {
  throw Error('Invalid Seven Stars listing URL');
 }
 return match[1].toUpperCase();
}

export function validateSevenStarsStockListings(cards, total) {
 if (!Number.isInteger(total) || total < 1 || cards.length !== total) {
  throw Error('Incomplete Seven Stars stock listing');
 }
 const stocks = new Set();
 for (const card of cards) {
  const stock = sevenStarsStockNumber(card.url);
  if (stocks.has(stock)) throw Error('Duplicate Seven Stars stock number: ' + stock);
  stocks.add(stock);
 }
 return cards;
}

export function matchSevenStarsStockDetail(card, detail, previous) {
 const stock = sevenStarsStockNumber(card.url);
 if (detail.url !== card.url || detail.stockNumber?.trim().toUpperCase() !== stock ||
     card.title !== detail.title || card.price !== detail.price ||
     card.mileage !== detail.mileage) {
  throw Error('Seven Stars listing/detail conflict for stock ' + stock);
 }
 if (previous && (previous.year !== detail.year ||
     previous.make?.trim().toUpperCase() !== detail.make?.trim().toUpperCase() ||
     previous.model?.replace(/\s+/g,'').toUpperCase() !== detail.model?.replace(/\s+/g,'').toUpperCase() ||
     previous.trim?.trim().toUpperCase() !== detail.trim?.trim().toUpperCase())) {
  throw Error('Possible Seven Stars stock number reuse: ' + stock);
 }
 return stock;
}
