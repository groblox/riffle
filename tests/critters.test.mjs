// How the animals move, checked in plain Node: the shared rules in src/critters/motion.js, then every kind let loose on
// the real land for a few minutes of game time and watched for feet that skate, snap turns, animals on top of one
// another, animals where they can't be, and numbers that aren't.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import * as THREE from 'three';
import * as shape from '../src/world/shape.js';
import { layoutRocks } from '../src/world/rocks.js';
import { RNG } from '../src/noise.js';
import { U } from '../src/core/env.js';
import {
  approach, bankTurn, flapBouts, foot, kneeBend, leadHead, legGeom, roomFor, steerYaw, stopSpeed, strideOf, turnBank, wingbeat, wrapAngle,
} from '../src/critters/motion.js';
import { Chipmunks, GROUND_SQUIRREL, COTTONTAIL, Lizards, WHIPTAIL, Frogs, TOAD, FROG_ROOM, Deer, Snakes, Grasshoppers } from '../src/critters/ground.js';
import { Ravens, HAWK, Dippers, KINGFISHER, Heron } from '../src/critters/birds.js';
import { Butterflies, Dragonflies } from '../src/critters/bugs.js';
import { Fishes, tailBeat } from '../src/critters/fish.js';
import { UnderRock } from '../src/critters/under.js';

// ---------------- the shared rules ----------------
test('a foot on the ground goes back exactly as fast as the body goes forward, at every pace', () => {
  const G = {};
  for (const spec of [{ base: 0.52, gain: 0.36, reach: 0.52, duty: 0.63 }, { base: 0.09, gain: 0.075, reach: 0.045, duty: 0.6 }, { base: 0.27, gain: 0.13, reach: 0.105, duty: 0.32 }]) {
    for (let v = 0.05; v < 4; v += 0.17) {
      strideOf(spec, v, G);
      assert.ok(G.duty > 0 && G.duty <= spec.duty + 1e-9 && G.sweep <= spec.reach + 1e-9);
      const a = foot(G.duty * 0.2, G.duty, {}), b = foot(G.duty * 0.7, G.duty, {});
      assert.ok(a.down && b.down && a.lift === 0);
      const back = (a.x - b.x) * G.sweep, forward = G.duty * 0.5 * G.stride; // over the same share of a stride
      assert.ok(Math.abs(back - forward) < 1e-9, `skating at ${v} m/s: ${back} against ${forward}`);
    }
  }
});

test('a foot never jumps: its path is continuous all the way round the stride', () => {
  for (const duty of [0.2, 0.38, 0.63]) {
    let last = foot(0, duty, {});
    for (let p = 0.001; p <= 2; p += 0.001) {
      const f = foot(p, duty, {});
      assert.ok(Math.abs(f.x - last.x) < 0.012 && Math.abs(f.lift - last.lift) < 0.012, `at ${p}`);
      last = f;
    }
  }
});

test('a two-joint leg puts its foot where it is asked, and admits it when it cannot reach', () => {
  for (const g of [legGeom(-0.46, -0.11, -0.42, 0.105, -1), legGeom(-0.44, 0.005, -0.4, 0.05, 1)]) {
    for (let y = -0.84; y < -0.6; y += 0.03) for (let z = -0.25; z <= 0.25; z += 0.05) {
      const o = kneeBend(g, y, z, {});
      const ck = Math.cos(o.knee), sk = Math.sin(o.knee), ky = g.ay + g.by * ck - g.bz * sk, kz = g.az + g.by * sk + g.bz * ck;
      const c = Math.cos(o.hip), s = Math.sin(o.hip), fy = ky * c - kz * s, fz = ky * s + kz * c;
      if (o.short < 1e-6) assert.ok(Math.hypot(fy - y, fz - z) < 1e-6, `${fy},${fz} for ${y},${z}`);
    }
    assert.ok(kneeBend(g, -2, 0, {}).short > 0.5);
  }
});

test('a turn builds up and dies away: yaw rate and yaw acceleration stay capped, and it stops on the mark', () => {
  for (const dt of [1 / 144, 1 / 60, 1 / 20]) for (const [rate, acc] of [[2.6, 11], [6, 60], [0.9, 2]]) {
    const o = { yawV: 0 };
    let h = 0, v0 = 0;
    for (let t = 0; t < 12; t += dt) {
      const n = steerYaw(o, h, 2.5, rate, acc, dt), v = (n - h) / dt;
      assert.ok(Math.abs(v) <= rate + 1e-6);
      // (it may let go of what is left of a turn all at once, in the last degree or so)
      if (Math.abs(wrapAngle(2.5 - n)) > 0.05) assert.ok(Math.abs(v - v0) <= acc * dt + 1e-6, `jerk ${(v - v0) / dt}`);
      h = n; v0 = v;
      assert.ok(h < 2.5 + 0.08, 'swung well past the mark');
    }
    assert.ok(Math.abs(wrapAngle(2.5 - h)) < 0.01);
  }
  // the short way round
  assert.ok(steerYaw({ yawV: 0 }, 3, -3, 3, 30, 1 / 60) > 3);
});

test('the head leads the body round, and getting going and pulling up both take time', () => {
  const o = { hy: 0, yawV: 0 };
  let h = 0;
  for (let i = 0; i < 12; i++) { leadHead(o, h, 1.2, 1, 0.08, 1 / 60); h = steerYaw(o, h, 1.2, 3, 12, 1 / 60); }
  assert.ok(o.hy > h && o.hy <= 1);
  let v = 0;
  for (let i = 0; i < 30; i++) { const n = approach(v, 2, 3, 6, 1 / 60); assert.ok(n - v <= 3 / 60 + 1e-9); v = n; }
  assert.ok(v < 2 && v > 1);
  assert.equal(stopSpeed(0, 4, 3), 0);
  assert.ok(stopSpeed(0.1, 4, 3) < stopSpeed(1, 4, 3) && stopSpeed(100, 4, 3) === 3);
});

test('wings: the bank and the turn agree, the beat is smooth, and flapping comes in uneven bouts', () => {
  assert.ok(Math.abs(turnBank(bankTurn(0.4, 9), 9, 1) - 0.4) < 1e-9);
  assert.ok(bankTurn(0.4, 12) < bankTurn(0.4, 6));
  for (let p = 0; p < 12; p += 0.01) assert.ok(Math.abs(wingbeat(p + 0.01) - wingbeat(p)) < 0.03);
  const w = { t: 0, on: false, k: 0 }, rng = new RNG(5), runs = [];
  let was = w.on, n = 0;
  for (let t = 0; t < 120; t += 1 / 60) { flapBouts(w, 0.5, rng, 1 / 60, 1); n++; if (w.on !== was) { runs.push(n); n = 0; was = w.on; } assert.ok(w.k >= 0 && w.k <= 1); }
  assert.ok(runs.length > 20 && Math.max(...runs) > 1.5 * Math.min(...runs));
});

test('the tail beats faster the faster a fish swims, slower the longer it is, and never absurdly', () => {
  assert.ok(tailBeat(1, 0.35) > tailBeat(0.3, 0.35) && tailBeat(1, 0.6) < tailBeat(1, 0.3) && tailBeat(0.5, 0.4, 1) > tailBeat(0.5, 0.4));
  assert.ok(tailBeat(50, 0.2, 1) <= 40 && tailBeat(0, 0.4) > 0);
});

test('no room beside an animal, nor where one is about to land', () => {
  const a = { x: 0, z: 0, state: 'sit' }, b = { x: 9, z: 9, state: 'jump', landing: true, lx: 3, lz: 0 }, L = [[a], [b]];
  assert.ok(!roomFor(L, 0.3, 0, 0.6) && !roomFor(L, 3.2, 0, 0.6) && roomFor(L, 1.5, 0, 0.6) && roomFor(L, 0.3, 0, 0.6, a));
});

// ---------------- let loose on the land ----------------
let ctx, scene, rocks;
before(() => {
  // (the butterflies' wings are painted on a canvas: one that takes any brush and draws nothing)
  const data = (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
  const g = new Proxy({}, { get: (t, k) => (k in t ? t[k] : /Gradient$/.test(k) ? () => ({ addColorStop() {} }) : k === 'getImageData' ? (x, y, w, h) => data(w, h) : k === 'createImageData' ? data : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
  globalThis.document = { createElement: () => ({ width: 0, height: 0, style: {}, getContext: () => g }) };
  globalThis.Path2D = class { constructor() { return new Proxy(this, { get: () => () => {} }); } };
  shape.buildGrid();
  const laid = layoutRocks(7);
  rocks = laid.rocks || laid;
  for (const r of rocks) { r.cx = r.x; r.cz = r.z; r.center = { x: r.x, y: r.y, z: r.z }; }
  scene = new THREE.Scene();
  ctx = { veg: { rocks, trees: [] }, parts: { spawn() {} }, water: { disturb() {}, rocks }, audio: null };
});

// Run `sys` for `T` s of game time at uneven frame rates, poking at it now and then, with each(o, seen, dt) looking at
// every animal every frame. Every number it keeps must stay a number.
function live(sys, T, each, { update = (s, dt) => s.update(dt), poke = true } = {}) {
  const list = sys.list || [sys], last = new Map(), steps = [1 / 60, 1 / 30, 1 / 120, 0.05];
  for (let t = 0, k = 0; t < T; k++) {
    const dt = steps[Math.floor(t / 7) % 4];
    t += dt; U.uTime.value += dt;
    if (poke && k % 700 === 350) {
      const o = list[(k / 700 | 0) % list.length];
      if ((k / 700 | 0) % 3 && sys.notice) sys.notice(o.x + 0.8, o.z + 0.3, 4, 0.5); else if (sys.scare) sys.scare(o.x + 0.4, o.z + 0.3, 1.5);
    }
    update(sys, dt);
    for (const o of list) {
      for (const q in o) if (typeof o[q] === 'number' && !Number.isFinite(o[q])) assert.fail(`${sys.constructor.name}: ${q} is ${o[q]} (${o.state}, ${t.toFixed(1)} s)`);
      const p = last.get(o);
      if (p) {
        each(o, { t, dt, v: Math.hypot(o.x - p.x, o.z - p.z) / dt, w: Math.abs(wrapAngle((o.heading || 0) - p.h)) / dt, was: p.state }, dt);
        p.x = o.x; p.z = o.z; p.h = o.heading || 0; p.state = o.state;
      } else last.set(o, { x: o.x, z: o.z, h: o.heading || 0, state: o.state });
    }
  }
}
const shown = (o) => o.lv === undefined || o.lv === 'out';

test('chipmunks, squirrels and cottontails keep off the water, never bolt faster than they can run, and never snap round', () => {
  for (const spec of [undefined, GROUND_SQUIRREL, COTTONTAIL]) {
    const sys = new Chipmunks(scene, ctx, 5, spec);
    let ran = 0, still = 0;
    live(sys, 90, (o, s) => {
      if (!shown(o)) return;
      assert.ok(s.v < 6.9 && s.w < 14, `${s.v} m/s, ${s.w} rad/s`);
      assert.ok(shape.groundAt(o.x, o.z) > shape.waterLevel(o.z) - 0.02, 'in the creek');
      if (s.v > 0.3) ran += s.dt; else still += s.dt;
    });
    assert.ok(ran > 5 && still > ran, `always on the go: ${ran} s running, ${still} s still`);
  }
});

test('lizards dash and freeze, on their own patches', () => {
  for (const spec of [undefined, WHIPTAIL]) {
    const sys = new Lizards(scene, ctx, rocks, 5, spec);
    let ran = 0, still = 0;
    live(sys, 90, (o, s) => { if (!shown(o)) return; assert.ok(s.v < 5 && s.w < 20, `${s.v} m/s, ${s.w} rad/s`); if (s.v > 0.1) ran += s.dt; else still += s.dt; });
    assert.ok(ran > 1 && still > ran, `${ran} s dashing, ${still} s still`);
  }
});

test('no two frogs or toads ever share a spot, however often they are sent into the creek', () => {
  const frogs = new Frogs(scene, ctx, 7), toads = new Frogs(scene, ctx, 5, TOAD), all = [...frogs.list, ...toads.list];
  const apart = () => { for (let i = 0; i < all.length; i++) for (let j = 0; j < i; j++) { const a = all[i], b = all[j]; if (a.state === 'sit' && b.state === 'sit') assert.ok(Math.hypot(a.x - b.x, a.z - b.z) >= FROG_ROOM - 1e-6, `${Math.hypot(a.x - b.x, a.z - b.z)} m apart`); } };
  apart();
  let leaps = 0;
  live(frogs, 150, (o, s) => { if (o.state === 'jump' && s.was !== 'jump') leaps++; if (o.state === 'sit' && s.was === 'sit') assert.ok(s.v < 1e-6 && s.w < 8); }, { update: (s, dt) => { s.update(dt); toads.update(dt); apart(); } });
  assert.ok(leaps > 5, `${leaps} leaps`);
});

test('deer amble with their weight on their feet, and stay off the creek bed\'s deep water', () => {
  const sys = new Deer(scene, ctx, 4), held = new Map();
  live(sys, 150, (o, s) => {
    assert.ok(s.v < 10.3 && s.w < 4.6, `${s.v} m/s, ${s.w} rad/s`);
    if (o.state === 'walk') assert.ok(s.v < 1.6);
    // (one that finds its way barred gives up: it never goes on walking on the spot)
    held.set(o, o.state === 'walk' && s.v < 0.05 && !(o.watch > 0) ? (held.get(o) || 0) + s.dt : 0);
    assert.ok(held.get(o) < 3, 'walking on the spot');
    assert.ok(shape.waterDepthAt(o.x, o.z) < 0.35, `wading ${shape.waterDepthAt(o.x, o.z)} m deep`);
  });
});

test('snakes turn only as they go, and grasshoppers and the animals under stones keep their numbers', () => {
  live(new Snakes(scene, ctx, 4), 90, (o, s) => { if (shown(o)) assert.ok(s.v < 3 && s.w < 6); });
  live(new Grasshoppers(scene, ctx), 60, () => {});
  const under = new UnderRock(scene, ctx), rng = new RNG(3), seen = new Map();
  for (let i = 0; i < 3000; i++) {
    if (i % 60 === 0) { const wet = rng.chance(0.5), z = rng.range(-50, 50), x = shape.streamCenter(z) + (wet ? 0 : shape.streamHalfW(z) + 2.5); if (shape.isWater(x, z) === wet) under.reveal(x, z, 0.4, wet, 0.01); }
    under.update(1 / 60);
    for (const c of under.list) {
      assert.ok([c.x, c.z, c.heading, c.v, c.way].every(Number.isFinite));
      const p = seen.get(c), s = shape.isWater(c.x, c.z);
      if (p) assert.ok(Math.abs(wrapAngle(c.heading - p.h)) * 60 < 13.5 && s === p.s, `${c.kind} turned ${Math.abs(wrapAngle(c.heading - p.h)) * 60} rad/s`);
      seen.set(c, { h: c.heading, s: p ? p.s : s });
    }
  }
  assert.ok(seen.size > 10);
});

test('ravens and hawks turn no harder than their wings can carry them, well clear of the land', () => {
  for (const spec of [undefined, HAWK]) live(new Ravens(scene, ctx, 3, spec), 120, (o, s) => {
    assert.ok(s.v < 25 && s.w < 2.5, `${s.v} m/s, ${s.w} rad/s`);
    const y = o.y ?? o.grp.position.y;
    assert.ok(y > shape.groundAt(o.x, o.z) + 3, `${y - shape.groundAt(o.x, o.z)} m up`);
  });
});

test('dippers, kingfishers and herons fly at a bird\'s pace and land where they can stand', () => {
  for (const spec of [undefined, KINGFISHER]) live(new Dippers(scene, ctx, rocks, 3, spec), 150, (o, s) => assert.ok(s.v < 16, `${o.state} at ${s.v} m/s`));
  ctx.heronKin = null;
  const pair = [new Heron(scene, ctx, 2468, 66), new Heron(scene, ctx, 1357, -40)];
  let landed = 0;
  live({ list: pair, update: (dt) => pair.forEach((h) => h.update(dt)), scare: (x, z, r) => pair.forEach((h) => h.scare(x, z, r)), notice: (x, z, r, k) => pair.forEach((h) => h.notice(x, z, r, k)) }, 150, (o, s) => {
    assert.ok(s.v < 9 && s.w < 3.2, `${o.state} at ${s.v} m/s, ${s.w} rad/s`);
    if (s.was === 'fly' && o.state === 'stand') { landed++; assert.ok(shape.waterDepthAt(o.x, o.z) < 0.4); }
  });
  assert.ok(landed > 0);
});

test('butterflies bob and weave and come to rest; dragonflies dart and hover', () => {
  const flowers = [], rng = new RNG(9);
  while (flowers.length < 80) { const x = rng.range(-20, 20), z = rng.range(-20, 20); if (!shape.isWater(x, z)) flowers.push({ x, z, y: shape.groundAt(x, z) + 0.3, h: 0.3, s: 1 }); }
  const lep = new Butterflies(scene, ctx, flowers, 8);
  let up = 0, down = 0, rest = 0;
  const ys = new Map(), focus = { x: 0, y: 2, z: 0 };
  live(lep, 90, (o, s) => {
    const d = o.y - (ys.get(o) ?? o.y); ys.set(o, o.y);
    if (o.state === 'perch') rest += s.dt; else if (d > 0) up++; else down++;
    assert.ok(o.y > shape.groundAt(o.x, o.z) - 0.02, 'in the ground');
  }, { update: (s, dt) => s.update(dt, focus) });
  assert.ok(up > 200 && down > 200 && rest > 1, `${up} up, ${down} down, ${rest} s at rest`);
  let fast = 0, hover = 0;
  live(new Dragonflies(scene, ctx, 6), 90, (o, s) => {
    assert.ok(s.v < 14 && o.y > shape.groundAt(o.x, o.z), `${s.v} m/s`);
    if (o.state === 'fly') { if (s.v > 2) fast += s.dt; else if (s.v < 0.4) hover += s.dt; }
  });
  assert.ok(fast > 3 && hover > 3, `${fast} s darting, ${hover} s hovering`);
});

test('fish stay in the creek and turn smoothly; one that is startled whips round and is off', () => {
  const sys = new Fishes(scene, ctx, 16), wet = sys.list.map((f) => shape.waterDepthAt(f.x, f.z));
  assert.ok(wet.every((d) => d > 0.2));
  let fled = 0;
  live(sys, 90, (o, s) => {
    assert.ok(s.w <= (o.state === 'flee' || s.was === 'flee' ? 15.01 : 3.7), `${o.state} turning ${s.w} rad/s`);
    assert.ok(shape.waterDepthAt(o.x, o.z) > 0.15, 'out of the water');
    assert.ok(o.amp > 0 && o.amp < 0.15 && Math.abs(o.bend) <= 1.01 && Math.abs(o.pitch) < 0.7);
    if (o.state === 'flee') fled += s.dt;
  });
  assert.ok(fled > 0.3);
  // left alone, most of them hold with their noses to the current
  const flow = { x: 0, z: 0 };
  let into = 0, n = 0;
  live(sys, 60, (o) => { if (o.state !== 'hold') return; sys.ctx.water.flowAt?.(o.x, o.z, flow); shape.flowAt?.(o.x, o.z, flow); const v = Math.hypot(flow.x, flow.z); if (v < 0.15) return; n++; if (-(flow.x * Math.sin(o.heading) + flow.z * Math.cos(o.heading)) / v > 0.5) into++; }, { poke: false });
  assert.ok(n > 1000 && into / n > 0.6, `${(into / n * 100).toFixed(0)}% of ${n} facing upstream`);
});
