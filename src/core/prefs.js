// Reading back what's remembered in localStorage. Anything missing or malformed comes back as null (or empty),
// so the built-in default applies and a bad value can never stop the boot. Writing goes through UI.save.

const oneOf = (raw, list) => (list.includes(raw) ? raw : null);
const num = (raw, list) => (oneOf(raw, list) === null ? null : Number(raw));
const flag = (raw) => (raw === '1' ? true : raw === '0' ? false : null);

// the dock settings; load(key) returns the stored string or null
export function readPrefs(load) {
  const wind = parseFloat(load('riffle.wind'));
  return {
    quality: num(load('riffle.quality'), ['0', '1', '2']),
    season: num(load('riffle.season'), ['0', '1', '2']),
    weather: oneOf(load('riffle.weather'), ['clear', 'cloudy', 'rain']),
    wind: wind >= 0 && wind <= 1.6 ? wind : null,
    musicOn: flag(load('riffle.musicOn')),
    muted: flag(load('riffle.muted')),
  };
}

function json(raw) {
  try { return JSON.parse(raw); } catch { return null; }
}
export const jsonArray = (raw) => { const v = json(raw); return Array.isArray(v) ? v : []; };
export const jsonObject = (raw) => { const v = json(raw); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; };

// the pitched camp: { pose: { x, z, rot }, lantern }, or null. Whether the spot is still good is Camp.check's job
export function parseCamp(raw) {
  const { x, z, rot, lantern } = jsonObject(raw);
  if (![x, z, rot].every(Number.isFinite)) return null;
  return { pose: { x, z, rot }, lantern: lantern !== false };
}
