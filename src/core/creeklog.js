// Your bests along the creek, kept quietly between visits (the field guide shows them at the foot of its left page):
// skip: most skips from one stone; boat: metres a leaf boat has sailed; cairn: stones in your tallest stack.
import { loadJSON, saveJSON, isPlainObject } from './storage.js';

export const LOG_KEY = 'riffle.log';
const MAX = { skip: 99, boat: 5000, cairn: 99 };
const clean = (o) => {
  const r = {};
  for (const k in MAX) { const v = o && o[k]; r[k] = typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(MAX[k], Math.floor(v)) : 0; }
  return r;
};
let log = null;
export const creekLog = () => log || (log = clean(loadJSON(LOG_KEY, null, isPlainObject)));
// note a result; returns the best there was before it (0 if none), having kept the better of the two
export function logBest(key, v) {
  const L = creekLog(), was = L[key], n = Math.min(MAX[key], Math.floor(v));
  if (n > was) { L[key] = n; saveJSON(LOG_KEY, L); }
  return was;
}
// the line at the foot of the field guide's page ('' until there is something to say)
export function logLine(L, fish = 0) {
  const out = [];
  if (fish > 0) out.push(`${fish} fish landed`);
  if (L.skip > 1) out.push(`${L.skip} skips`);
  if (L.boat >= 10) out.push(`a leaf boat ${L.boat} m`);
  if (L.cairn > 2) out.push(`a cairn of ${L.cairn}`);
  return out.join(' · ');
}
