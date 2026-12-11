// Saved progress read back defensively: a hand-edited, truncated or wrong-shaped localStorage value must never stop
// the canyon from loading. The saved formats themselves are unchanged (plain JSON under the riffle.* keys).

export const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const warned = new Set();

// Parse the JSON stored under `key`. Missing → `fallback`. Unparseable or the wrong shape → `fallback`, with one
// console warning per key. `check` validates the parsed value; by default it must match the fallback's shape
// (an array for an array fallback, a plain object otherwise).
export function loadJSON(key, fallback, check = Array.isArray(fallback) ? Array.isArray : isPlainObject) {
  let raw = null;
  try { raw = localStorage.getItem(key); } catch { return fallback; }
  if (raw == null) return fallback;
  try {
    const v = JSON.parse(raw);
    if (check(v)) return v;
    throw new Error('unexpected shape');
  } catch (e) {
    if (!warned.has(key)) { warned.add(key); console.warn(`Riffle: ignoring unreadable saved data in ${key} (${e.message})`); }
    return fallback;
  }
}

// Write `value` as JSON under `key`. Private mode, a full quota or a throwing localStorage just means "not remembered":
// it never breaks the page. Returns whether it was written.
export function saveJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

// Forget `key` (same promise: a throwing localStorage is ignored).
export function removeKey(key) {
  try { localStorage.removeItem(key); } catch { /* ignore */ }
}
