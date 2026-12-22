// The rules of the fly rod, the skipping stone, the leaf boat and the creek log (core/angling.js, skipping.js, sailing.js,
// creeklog.js), run in Node with a seeded dice: what suits which fish, how a cast loads, how a fight goes, how a stone
// slows, and how a boat gets down the creek.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FLIES, KIND, flyById, nextFly, hatch, appeal, depthSuits, readWater, noticeRange, takeChance, STRIKE, newLoad, stepLoad, castQuality,
  SWEET, REACH, newFight, stepFight, IDLE, STRAIN, nth,
} from '../src/core/angling.js';
import { G, MAX_SKIPS, WIND, windPower, flatThrow, lob, touchWater, skipWords } from '../src/core/skipping.js';
import { newBoat, stepBoat } from '../src/core/sailing.js';

const dice = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const DT = 1 / 60;
const SKY = {
  noon: { sun: 0.9, night: 0, season: 0, cloud: 0, rain: 0 }, dusk: { sun: 0.08, night: 0.1, season: 0, cloud: 0, rain: 0 },
  night: { sun: -0.5, night: 1, season: 0, cloud: 0, rain: 0 }, winter: { sun: 0.45, night: 0, season: 2, cloud: 0, rain: 0 },
  grey: { sun: 0.4, night: 0, season: 0, cloud: 1, rain: 1 },
};

// ---- the fly box ----
test('each fly has its hour', () => {
  const best = (w, rising) => readWater(w, rising).fly;
  assert.equal(best(SKY.noon), 'hopper');
  assert.equal(best(SKY.dusk), 'dry');
  assert.equal(best(SKY.night), 'streamer');
  assert.equal(best(SKY.winter), 'nymph');
  assert.ok(hatch('streamer', SKY.grey) > hatch('streamer', { ...SKY.noon, sun: 0.4 }), 'grey light wakes the big ones');
});

test('the advice always names a real fly and says why, at any hour, season and weather', () => {
  for (let sun = -1; sun <= 1; sun += 0.2) for (const night of [0, 0.5, 1]) for (const season of [0, 0.5, 1, 1.5, 2]) for (const cloud of [0, 1]) for (const rising of [false, true]) {
    const w = { sun, night, season, cloud, rain: cloud }, r = readWater(w, rising);
    assert.ok(FLIES.some((f) => f.id === r.fly) && r.why.length > 10);
    for (const f of FLIES) { const h = hatch(f.id, w); assert.ok(h > 0 && h < 2, `${f.id} ${h}`); }
  }
});

test('fish have their own tastes: whitefish off the bottom, cutthroat off the top, big browns after a streamer', () => {
  const w = SKY.dusk;
  assert.ok(appeal('nymph', 'whitefish', w, 1) > 4 * appeal('dry', 'whitefish', w, 1));
  assert.ok(appeal('dry', 'cutthroat', w, 0.6) > appeal('streamer', 'cutthroat', w, 0.6));
  assert.ok(KIND.brown.streamer > KIND.brown.dry);
  assert.ok(appeal('dry', 'rainbow', w, 0.6, true) > appeal('dry', 'rainbow', w, 0.6), 'rising fish want a dry fly');
  assert.ok(depthSuits('nymph', 1.2) > depthSuits('nymph', 0.2), 'a nymph wants some depth');
  assert.ok(appeal('dry', 'no such fish', w, 1) > 0, 'an unknown kind falls back');
});

test('the fly box goes round, and an unknown saved fly falls back to the first', () => {
  let id = FLIES[0].id; const seen = new Set();
  for (let i = 0; i < FLIES.length; i++) { seen.add(id); id = nextFly(id); }
  assert.equal(seen.size, FLIES.length);
  assert.equal(id, FLIES[0].id);
  for (const bad of [null, undefined, '', '{"x":1}']) assert.equal(flyById(bad).id, FLIES[0].id);
});

// ---- the cast ----
const load = (D, secs) => { const ch = newLoad(); for (let t = 0; t < secs; t += DT) stepLoad(ch, D, DT); return ch; };
test('a cast let go early falls short, waits on the mark a good while, and slaps down only if held much too long', () => {
  for (const D of [4, 9, 14, REACH]) {
    let t = 0; const ch = newLoad();
    while (ch.sweet === 0 && t < 5) { stepLoad(ch, D, DT); t += DT; }
    assert.ok(t < 2.2, `${D} m loads in ${t.toFixed(2)} s`);
    assert.equal(castQuality(load(D, t + 0.05), D), 'true');
    assert.equal(castQuality(load(D, t + SWEET), D), 'true', 'the window is generous');
    assert.equal(castQuality(load(D, t + SWEET + 1.5), D), 'slap');
  }
  assert.equal(castQuality(load(14, 0.3), 14), 'short');
  assert.ok(load(50, 20).out <= REACH + 5.01, 'the line never runs on for ever');
});

test('moving the mark while loading keeps the line honest', () => {
  const ch = load(6, 2.6);
  assert.equal(castQuality(ch, 6), 'slap');
  for (let i = 0; i < 60; i++) stepLoad(ch, 16, DT);
  assert.notEqual(castQuality(ch, 16), 'slap', 'aiming further off takes the extra line up');
});

// ---- the take ----
test('a dragging fly is refused, the streamer has to swim, and bad luck cannot last', () => {
  const base = { fly: 'dry', appeal: 1.2, len: 0.33 };
  assert.ok(takeChance(base) > 0.6);
  assert.equal(takeChance({ ...base, drag: 0.6 }), 0);
  assert.ok(takeChance({ ...base, fly: 'hopper', drag: 0.6 }) > 0, 'a hopper may skitter');
  assert.ok(takeChance({ ...base, fly: 'streamer', moving: 1 }) > takeChance({ ...base, fly: 'streamer', moving: 0 }) * 1.5);
  assert.ok(takeChance({ ...base, len: 0.6 }) < takeChance(base), 'big fish are warier');
  assert.ok(takeChance({ ...base, appeal: 0.1, snubs: 4 }) > 0.65);
  for (let a = 0; a < 3; a += 0.3) for (const drag of [0, 1]) for (const f of FLIES) { const p = takeChance({ fly: f.id, appeal: a, len: 0.4, drag }); assert.ok(p >= 0 && p <= 0.92); }
  for (const f of FLIES) assert.ok(STRIKE[f.id] >= 1.2, 'more than a second to strike');
  assert.ok(noticeRange(0) >= 4 && noticeRange(1e3) <= 9 && noticeRange(-5) >= 4);
});

// ---- the fight ----
const POOL = { gx: 0, gz: 0, fx: 0.2, fz: 0.4, edge: 2, ok: (x, z) => z < -1.4 && z > -16 && Math.abs(x) < 9 };
function fight(kind, len, policy, seed, env = POOL) {
  const rnd = dice(seed), F = newFight({ kind, len, x: 1, z: -8, gx: 0, gz: 0 }, rnd);
  for (let t = 0; t < 120; t += DT) {
    const ev = stepFight(F, policy(F), env, DT, rnd);
    assert.ok(Number.isFinite(F.x + F.z + F.T + F.L) && F.T >= 0 && F.T <= 1.3 && F.stam >= 0, 'the numbers stay sane');
    if (ev === 'in' || ev === 'pulled' || ev === 'slipped') return { ev, t, F };
  }
  return { ev: 'still on', t: 120, F };
}
const ease = (F) => ({ reel: F.T < 0.85, side: 0 });                                  // winds, and eases off when it bends hard
const lean = (F) => ({ reel: F.T < 0.95 && !F.leap, side: -F.run });                    // and leans against the runs
const mash = () => ({ reel: true, side: 0 });                                         // holds the button down throughout
test('anyone who eases off lands their fish, in seconds rather than minutes', () => {
  for (const [kind, len] of [['brook', 0.22], ['rainbow', 0.43], ['whitefish', 0.44], ['brown', 0.6]]) {
    const times = [];
    for (let s = 1; s <= 60; s++) { const r = fight(kind, len, ease, s * 7919); assert.equal(r.ev, 'in', `${kind} seed ${s}: ${r.ev}`); times.push(r.t); }
    times.sort((a, b) => a - b);
    assert.ok(times[30] > 2 && times[30] < 25, `${kind} median ${times[30].toFixed(1)} s`);
    assert.ok(times[59] < 60, `${kind} longest ${times[59].toFixed(1)} s`);
  }
});
test('leaning against the runs is quicker, and holding on regardless still lands the ordinary ones', () => {
  const mean = (p, kind, len) => { let t = 0; for (let s = 1; s <= 60; s++) t += fight(kind, len, p, s * 104729).t; return t / 60; };
  assert.ok(mean(lean, 'brown', 0.55) < mean(ease, 'brown', 0.55));
  let won = 0; for (let s = 1; s <= 60; s++) if (fight('rainbow', 0.4, mash, s * 31).ev === 'in') won++;
  assert.ok(won >= 54, `mashing landed ${won}/60`);
});
test('a line left slack slips the hook, but not for a good while', () => {
  const r = fight('rainbow', 0.4, () => ({ reel: false, side: 0 }), 5);
  assert.equal(r.ev, 'slipped');
  assert.ok(r.t >= IDLE && r.t < IDLE * 2.5, `${r.t.toFixed(1)} s`);
  assert.ok(STRAIN >= 2);
});
test('the fish stays in its water, even in a puddle', () => {
  const tiny = { ...POOL, ok: (x, z) => Math.hypot(x - 1, z + 8) < 0.7, edge: 7 };
  for (let s = 1; s < 20; s++) { const { F } = fight('rainbow', 0.4, ease, s, tiny); assert.ok(tiny.ok(F.x, F.z)); }
});
test('ordinals', () => assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 111, 113].map(nth), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '101st', '111th', '113th']));

// ---- skipping stones ----
function skip(power, calm, seed) {
  const rnd = dice(seed), s = flatThrow(0, 0, 0, -6, 10, power, rnd), hops = [], heights = [];
  let last = 0, top = 0;
  for (let t = 0; t < 20; t += 1 / 240) {
    s.vy -= G / 240; s.x += s.vx / 240; s.y += s.vy / 240; s.z += s.vz / 240; top = Math.max(top, s.y - 10);
    if (s.y > 10) continue;
    s.y = 10;
    const d = Math.hypot(s.x, s.z);
    if (s.skips) { hops.push(d - last); heights.push(top); }
    last = d; top = 0;
    if (!touchWater(s, calm, rnd)) return { n: s.skips, d, hops, heights };
  }
  throw new Error('it never went down');
}
const median = (f) => { const a = Array.from({ length: 101 }, (_, i) => f(i * 6101 + 3)).sort((x, y) => x - y); return a[50]; };
test('a stone skips more for a stronger throw and calmer water', () => {
  const tap = median((s) => skip(windPower(0), 1, s).n), full = median((s) => skip(1, 1, s).n), rough = median((s) => skip(1, 0, s).n);
  assert.ok(tap >= 3, `a tap skips ${tap}`);
  assert.ok(full > tap && full >= 7, `a full throw ${full}`);
  assert.ok(rough < full, `a rapid ${rough}`);
  for (let s = 0; s < 200; s++) { const r = skip(1, 1, s); assert.ok(r.n <= MAX_SKIPS && r.d < 40); }
});
test('its hops shorten and flatten into a patter', () => {
  for (let s = 1; s < 40; s++) {
    const { hops, heights } = skip(1, 1, s * 17);
    if (hops.length < 4) continue;
    assert.ok(hops.at(-1) < hops[0], 'the last hop is shorter than the first');
    assert.ok(heights.at(-1) <= heights[0] + 1e-6);
  }
});
test('a steep or slow stone goes straight in, and a lob arrives where it was sent', () => {
  assert.equal(touchWater({ vx: 3, vy: -6, vz: 0, spin: 1, hand: 1, skips: 0 }, 1), false);
  assert.equal(touchWater({ vx: 1, vy: -0.1, vz: 0, spin: 1, hand: 1, skips: 0 }, 1), false);
  assert.equal(touchWater({ vx: 12, vy: -1, vz: 0, spin: 1, hand: 1, skips: MAX_SKIPS }, 1), false);
  const s = lob(0, 1.4, 0, 6, 0.5, -4, dice(1)), T = 6 / s.vx;
  assert.ok(Math.abs(s.vz * T + 4) < 1e-9 && Math.abs(1.4 + s.vy * T - 0.5 * G * T * T - 0.5) < 1e-9);
  assert.ok(Number.isFinite(flatThrow(2, 2, 2, 2, 0, 1).vx), 'thrown at your own feet');
  assert.ok(windPower(0) > 0.2 && windPower(-1) === windPower(0) && windPower(WIND) === 1 && windPower(99) === 1);
});
test('what is said of a throw is quiet until there is something to say', () => {
  assert.equal(skipWords(0, 0), null);
  assert.equal(skipWords(2, 9), null);
  assert.deepEqual(skipWords(5, 0), { count: '5 skips', note: '' });
  assert.match(skipWords(8, 6).note, /your best yet/);
  assert.match(skipWords(4, 11).note, /your best is 11/);
});

// ---- leaf boats ----
// a straight creek flowing down +z at 0.6 m/s, 2 m half width, over a 1.6 m fall at z = 0
const creek = (stones = [], flow = 0.6) => ({
  flow: (x, z, o) => { o.x = 0; o.z = flow; return o; }, level: (x, z) => (z < 0.6 ? 1.6 : 0), wave: () => 0, center: () => 0, wind: { x: 0, z: 0 }, still: () => false,
  top: (x, z) => { let t = Math.abs(x) > 2 ? 9 : (z < 0.6 ? 0.8 : -1); for (const s of stones) if (Math.hypot(x - s.x, z - s.z) < s.r) t = Math.max(t, (z < 0.6 ? 1.6 : 0) + s.h); return t; },
  lip: 0, foot: 1.4, end: 30,
});
function sail(b, env, secs) {
  const ev = [];
  for (let t = 0; t < secs && b.mode !== 'gone' && b.mode !== 'aground'; t += DT) {
    const e = stepBoat(b, env, DT); if (e) ev.push(e);
    assert.ok(Number.isFinite(b.x + b.y + b.z + b.heading + b.pitch + b.roll));
    assert.ok(Math.abs(b.pitch) < 2 && Math.abs(b.roll) < 1.5);
  }
  return ev;
}
test('a leaf boat is set down, sails, goes over the falls, under, up again, and away', () => {
  const b = newBoat(0.3, 1.9, -5), ev = sail(b, creek(), 120).filter((e) => e !== 'knock');
  assert.deepEqual(ev, ['afloat', 'over', 'plunge', 'up', 'gone']);
  assert.equal(b.falls, 1);
  assert.ok(b.dist > 25, `sailed ${b.dist.toFixed(0)} m`);
});
test('it knocks round a boulder in midstream, and works out from behind a wall of stones', () => {
  const b = newBoat(0.02, 1.9, -8), ev = sail(b, creek([{ x: 0, z: -5, r: 0.6, h: 0.5 }]), 120);
  assert.ok(ev.includes('gone'), ev.join());
  const c = newBoat(-0.4, 1.9, -8), wall = [-1.6, -0.8, 0].map((x) => ({ x, z: -5, r: 0.5, h: 0.6 }));
  assert.ok(sail(c, creek(wall), 200).includes('gone'), 'there is a gap on the right');
});
test('it is lifted over a low bar, but a real dam leaves it aground', () => {
  const bar = [-2, -1.2, -0.4, 0.4, 1.2, 2].map((x) => ({ x, z: 8, r: 0.6, h: 0.02 }));
  assert.ok(sail(newBoat(0, 1.9, -3), creek(bar), 200).includes('gone'));
  const dam = bar.map((s) => ({ ...s, h: 1 })), b = newBoat(0, 0.3, 4), ev = sail(b, creek(dam), 200);
  assert.equal(ev.at(-1), 'aground');
  assert.equal(stepBoat(b, creek(dam), DT), null, 'and nothing more happens to it');
});
test('on still water it only has the breeze', () => {
  const env = { ...creek(), still: () => true, lip: 1e9, end: 1e9, wind: { x: 0, z: 1 }, level: () => 0, top: () => -3 }, b = newBoat(0, 0.3, 0);
  sail(b, env, 20);
  assert.equal(b.mode, 'sail');
  assert.ok(b.z > 1 && b.z < 8, `drifted ${b.z.toFixed(1)} m`);
});

// ---- the creek log ----
test('the creek log keeps the better result, and shrugs off a broken save', async () => {
  const box = new Map([['riffle.log', '{"skip":"lots","boat":-4,"cairn":3.7,"x":1}']]);
  globalThis.localStorage = { getItem: (k) => box.get(k) ?? null, setItem: (k, v) => box.set(k, String(v)), removeItem: (k) => box.delete(k) };
  const { creekLog, logBest, logLine, LOG_KEY } = await import('../src/core/creeklog.js');
  assert.deepEqual(creekLog(), { skip: 0, boat: 0, cairn: 3 });
  assert.equal(logBest('skip', 6), 0);
  assert.equal(logBest('skip', 4), 6);
  assert.equal(creekLog().skip, 6);
  assert.equal(JSON.parse(box.get(LOG_KEY)).skip, 6);
  assert.equal(logLine({ skip: 0, boat: 0, cairn: 0 }), '');
  assert.equal(logLine({ skip: 6, boat: 84, cairn: 5 }, 3), '3 fish landed · 6 skips · a leaf boat 84 m · a cairn of 5');
  delete globalThis.localStorage;
});
