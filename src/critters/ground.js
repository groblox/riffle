// Ground critters: chipmunks (and golden-mantled ground squirrels, desert cottontails), lizards (and western
// whiptails), chorus frogs (and Woodhouse's toads), mule deer, garter snakes, grasshoppers.
import * as THREE from 'three';
import { RNG, clamp, smoothstep, lerp } from '../noise.js';
import { groundAt, waterLevel, isWater, streamCenter, streamHalfW, streamSlope, bioAt, normalAt, lateral, BOUNDS, VIEW } from '../world/shape.js';
import { U } from '../core/env.js';
import { build, critterMaterial } from './kit.js';
import { loft, limb, pair, eyes, mix3, sstep, band, turnToward, angleDiff } from './model.js';
import { splashFx, dustFx } from '../fx/particles.js';
import { rockTopAt } from '../world/rocks.js';

const _n = new THREE.Vector3(); // scratch for normalAt (no per-frame allocation)

// inside the part of the valley the camera can actually reach (the focus bounds, and the eye's square), with margin m
export function inView(x, z, m = 0) {
  if (Math.abs(z) > VIEW.z - m || Math.abs(x) > VIEW.cam - m || Math.abs(z) > VIEW.cam - m) return false;
  const c = streamCenter(z);
  return x > c - VIEW.west + m && x < c + VIEW.east - m;
}

// Lay a body along the slope it stands on: eased pitch (o.tp, nose up) and roll (o.tr, right side up) from the
// rise per metre ahead (fwd) and to the right (right), clamped to maxT radians. Apply with rotation order 'YXZ' as
// rotation.set(-o.tp, heading, o.tr).
function easeTilt(o, fwd, right, maxT, dt, rate = 8) {
  const k = Math.min(1, dt * rate);
  o.tp = (o.tp || 0) + (clamp(Math.atan(fwd), -maxT, maxT) - (o.tp || 0)) * k;
  o.tr = (o.tr || 0) + (clamp(Math.atan(right), -maxT, maxT) - (o.tr || 0)) * k;
}
// the same from the terrain's normal under (x, z)
function groundTilt(o, x, z, heading, maxT, dt, rate) {
  const n = normalAt(x, z, _n), sh = Math.sin(heading), ch = Math.cos(heading);
  easeTilt(o, -(n.x * sh + n.z * ch) / n.y, -(n.x * ch - n.z * sh) / n.y, maxT, dt, rate);
}

// A coarse grid of the dry rocks, shared by the systems here (filled by the first Lizards, which gets the rock list;
// main.js builds it before the snakes and frogs). rockTop(x, z): the highest rock top over (x, z), or -Infinity.
const ROCK_CELL = 4, rockGrid = new Map();
function indexRocks(rocks) {
  if (rockGrid.size) return;
  for (const r of rocks) {
    if (r.stream || !(r.r > 0.2)) continue;
    const cx = r.cx ?? r.x, cz = r.cz ?? r.z, R = r.r * 1.3;
    for (let i = Math.floor((cx - R) / ROCK_CELL); i <= Math.floor((cx + R) / ROCK_CELL); i++) for (let j = Math.floor((cz - R) / ROCK_CELL); j <= Math.floor((cz + R) / ROCK_CELL); j++) {
      const k = i * 4096 + j; let L = rockGrid.get(k); if (!L) rockGrid.set(k, (L = [])); L.push(r);
    }
  }
}
function rockTop(x, z) {
  let y = -Infinity;
  const L = rockGrid.get(Math.floor(x / ROCK_CELL) * 4096 + Math.floor(z / ROCK_CELL));
  if (L) for (const r of L) {
    if (Math.hypot(x - (r.cx ?? r.x), z - (r.cz ?? r.z)) > r.r * 1.3) continue;
    const t = rockTopAt(r, x, z);
    if (t > y) y = t;
  }
  return y;
}
// clear of rocks: no rock top above the ground here or within reach (body length) around
function clearOfRocks(x, z, g, reach = 0.2) {
  for (const [dx, dz] of [[0, 0], [reach, 0], [-reach, 0], [0, reach], [0, -reach]]) if (rockTop(x + dx, z + dz) > g + 0.03) return false;
  return true;
}

function findSpot(rng, test, tries = 600) {
  for (let i = 0; i < tries; i++) {
    const x = rng.range(-BOUNDS, BOUNDS), z = rng.range(-BOUNDS, BOUNDS);
    if (!inView(x, z, 4)) continue;
    const g = groundAt(x, z);
    if (g < waterLevel(z) + 0.05) continue;
    const n = normalAt(x, z, _n);
    if (n.y < 0.92) continue; // gentle ground only (was 0.85): bodies are tilted to the slope, but only so far
    const b = bioAt(x, z);
    const u = Math.abs(lateral(x, z)) / streamHalfW(z);
    if (test({ x, z, g, b, u })) return { x, z };
  }
  return { x: rng.range(-20, 20), z: rng.range(-20, 20) };
}

// ---------------- Chipmunks (and their look-alikes: the same scurrying, sitting-up critter) ----------------
// Each body is one lofted skin from nose to rump, painted with the species' markings (a: angle around the body
// from the top of the back, 0 on the spine, +-pi/2 on the flanks, +-pi on the belly); legs, ears and eyes are
// added on. The tail is its own mesh, hinged at the rump (tailAt) and built pointing up.
const dark = [0.035, 0.03, 0.025], white = [0.56, 0.51, 0.42]; // "white" fur stays cream (pure white reads as paint)
// a crisp stripe: full strength out to about half its half-width w, then a quick falloff (band() smears into the fur)
const stripe = (A, c, w) => sstep(w, w * 0.45, Math.abs(A - c));
function rodent(o) {
  const parts = [{ geo: loft(o.rings, { rad: 48, sub: 5, color: o.color, mottle: o.mottle ?? 0.12, mottleF: 150, cap: [0.7, 0.9] }) }];
  if (o.earLoft) parts.push(...pair(o.earLoft));
  else for (const s of [1, -1]) {
    const [ex, ey, ez, sx, sy, sz, tilt] = o.ears;
    parts.push({ p: [s * ex, ey, ez], s: [sx, sy, sz], r: [-0.3, s * 0.4, s * tilt], c: o.earC, seg: 10 });
  }
  parts.push(...o.eye);
  parts.push({ p: o.nose, s: [o.noseR, o.noseR * 0.8, o.noseR * 0.8], c: [0.05, 0.035, 0.03], seg: 8 });
  for (const leg of o.legs) parts.push(...pair(limb(leg.pts, leg.r, { c: leg.c || o.legC, rad: 10 })));
  return build(parts);
}
const rings = (list) => list.map(([z, y, w, hu, hd]) => ({ p: [0, y, z], w, hu, hd: hd ?? hu }));

const chipC = (q) => {
  const z = q.p.z, A = Math.abs(q.a);
  let c = mix3([0.3, 0.165, 0.075], [0.22, 0.19, 0.15], sstep(-0.025, -0.065, z) * 0.7); // tawny, greying at the rump
  // five dark stripes, four pale ones between, from the shoulders to the rump: sharp-edged, the dark ones near black
  const body = sstep(0.034, 0.016, z) * sstep(-0.07, -0.052, z);
  c = mix3(c, dark, Math.max(stripe(A, 0, 0.1), stripe(A, 0.46, 0.09), stripe(A, 0.9, 0.085)) * body);
  c = mix3(c, [0.44, 0.36, 0.25], Math.max(stripe(A, 0.23, 0.08), stripe(A, 0.68, 0.08)) * body * 0.9);
  // the face: grey-brown crown, a dark stripe through the eye between two pale ones
  const face = sstep(0.034, 0.048, z);
  c = mix3(c, [0.24, 0.2, 0.16], face * sstep(0.95, 0.4, A) * 0.7);
  c = mix3(c, dark, face * stripe(A, 1.2, 0.15) * sstep(0.088, 0.078, z));
  c = mix3(c, white, face * Math.max(stripe(A, 0.88, 0.13), stripe(A, 1.6, 0.15)) * 0.85);
  return mix3(c, [0.45, 0.39, 0.3], sstep(2.0, 2.5, A)); // buff-grey belly
};
// scale: the models are a little over life size; these bring them to about 1.5-2.5x (TR-030), big enough to spot
const CHIPMUNK = { seed: 707, label: 'Least Chipmunk', guide: 'chipmunk', scale: 1.4, hop: 0.04, sitK: 0.9,
  where: ({ b, u }, rng) => u > 2.2 && b.canyon < 0.6 && rng.chance(0.3 + b.forest * 0.7),
  tailAt: [0, 0.05, -0.064],
  make() {
    const body = rodent({
      rings: rings([[-0.071, 0.046, 0.006, 0.006], [-0.063, 0.047, 0.021, 0.022, 0.02], [-0.045, 0.048, 0.03, 0.03, 0.029], [-0.018, 0.048, 0.029, 0.03, 0.029],
        [0.008, 0.05, 0.025, 0.027, 0.026], [0.028, 0.056, 0.019, 0.021, 0.02], [0.046, 0.062, 0.021, 0.02, 0.018], [0.062, 0.062, 0.019, 0.017, 0.015],
        [0.077, 0.058, 0.012, 0.011, 0.009], [0.088, 0.055, 0.005, 0.005, 0.004]]),
      color: chipC, ears: [0.012, 0.079, 0.05, 0.0062, 0.0085, 0.0026, 0.25], earC: [0.3, 0.22, 0.15],
      eye: eyes(0.0163, 0.0681, 0.062, 0.0042, [0.012, 0.01, 0.009], [0.5, 0.42, 0.32], 1.15),
      nose: [0, 0.0555, 0.0905], noseR: 0.0034, legC: [0.36, 0.25, 0.15],
      legs: [{ pts: [[0.014, 0.036, 0.016], [0.017, 0.018, 0.022], [0.016, 0.004, 0.028], [0.016, 0.002, 0.034]], r: [0.0065, 0.0048, 0.0038, 0.003] },
        { pts: [[0.02, 0.045, -0.04], [0.025, 0.024, -0.028], [0.021, 0.009, -0.048], [0.02, 0.003, -0.034], [0.019, 0.002, -0.02]], r: [0.014, 0.009, 0.006, 0.0045, 0.003] }],
    });
    // the tail, flattened side to side as its hairs spread: dark down the middle, a pale tawny fringe
    // (bushy and only a little flattened, not a paddle)
    const tail = build([{ geo: loft(rings([[0, 0, 0.006, 0.005], [-0.012, 0.01, 0.0105, 0.0078], [-0.02, 0.032, 0.0132, 0.0095], [-0.02, 0.06, 0.0135, 0.0095], [-0.012, 0.085, 0.011, 0.008], [-0.004, 0.097, 0.005, 0.004]]),
      { rad: 16, sub: 4, mottle: 0.18, mottleF: 200, color: (q) => mix3(mix3([0.26, 0.17, 0.1], dark, band(Math.abs(q.cx), 0.72, 0.14) * 0.85), [0.42, 0.3, 0.17], sstep(0.85, 0.97, Math.abs(q.cx))) }) }]);
    return { body, tail };
  } };
// bigger, with a coppery head and shoulders and its stripes on the flanks only
export const GROUND_SQUIRREL = { seed: 727, label: 'Golden-mantled Ground Squirrel', guide: 'groundsquirrel', scale: 1.85, hop: 0.035, sitK: 0.9,
  where: ({ b, u }, rng) => u > 2.6 && b.canyon < 0.8 && b.arid < 0.5 && rng.chance(0.4 + b.forest * 0.4),
  tailAt: [0, 0.05, -0.068],
  make() {
    const sqC = (q) => {
      const z = q.p.z, A = Math.abs(q.a);
      let c = mix3([0.2, 0.17, 0.13], [0.4, 0.2, 0.08], sstep(0.014, 0.03, z));              // grizzled back, crisp copper mantle
      const fl = sstep(0.026, 0.012, z) * sstep(-0.07, -0.054, z);
      c = mix3(c, dark, fl * Math.max(stripe(A, 0.78, 0.1), stripe(A, 1.18, 0.1)));          // a cream stripe edged in black
      c = mix3(c, [0.6, 0.55, 0.45], fl * stripe(A, 0.98, 0.1));
      return mix3(c, [0.44, 0.36, 0.25], sstep(1.6, 2.2, A));
    };
    const body = rodent({
      rings: rings([[-0.074, 0.046, 0.007, 0.007], [-0.066, 0.047, 0.025, 0.025, 0.022], [-0.047, 0.049, 0.035, 0.033, 0.032], [-0.018, 0.05, 0.034, 0.034, 0.032],
        [0.01, 0.052, 0.029, 0.03, 0.029], [0.03, 0.058, 0.022, 0.023, 0.022], [0.048, 0.064, 0.024, 0.022, 0.02], [0.064, 0.064, 0.021, 0.019, 0.017],
        [0.078, 0.06, 0.013, 0.012, 0.01], [0.087, 0.057, 0.006, 0.006, 0.005]]),
      color: sqC, mottle: 0.16, ears: [0.014, 0.082, 0.052, 0.006, 0.007, 0.0028, 0.2], earC: [0.42, 0.22, 0.09],
      eye: eyes(0.0182, 0.0706, 0.064, 0.0046, [0.012, 0.01, 0.009], [0.7, 0.65, 0.55], 1.22),
      nose: [0, 0.0575, 0.0895], noseR: 0.0036, legC: [0.42, 0.3, 0.17],
      legs: [{ pts: [[0.016, 0.036, 0.018], [0.019, 0.018, 0.024], [0.018, 0.004, 0.03], [0.018, 0.002, 0.036]], r: [0.007, 0.0052, 0.004, 0.0032] },
        { pts: [[0.023, 0.046, -0.042], [0.028, 0.024, -0.029], [0.024, 0.009, -0.05], [0.023, 0.003, -0.036], [0.022, 0.002, -0.021]], r: [0.016, 0.01, 0.0065, 0.0048, 0.0032] }],
    });
    const tail = build([{ geo: loft(rings([[0, 0, 0.007, 0.006], [-0.01, 0.01, 0.0115, 0.0085], [-0.016, 0.028, 0.014, 0.0105], [-0.014, 0.05, 0.013, 0.0095], [-0.007, 0.064, 0.006, 0.0045]]),
      { rad: 16, sub: 4, mottle: 0.2, mottleF: 220, color: (q) => mix3(mix3([0.2, 0.15, 0.1], dark, band(Math.abs(q.cx), 0.7, 0.14) * 0.7), [0.6, 0.48, 0.3], sstep(0.84, 0.97, Math.abs(q.cx))) }) }]);
    return { body, tail };
  } };
// long ears, big dark eyes, a white powder-puff tail and long hind feet
export const COTTONTAIL = { seed: 747, label: 'Desert Cottontail', guide: 'cottontail', scale: 2.4, hop: 0.07, sitK: 0.2,
  where: ({ b, u }) => u > 2.6 && (b.arid > 0.3 || b.canyon > 0.4),
  tailAt: [0, 0.066, -0.074],
  make() {
    const cottonC = (q) => {
      const z = q.p.z, A = Math.abs(q.a);
      let c = mix3([0.27, 0.19, 0.12], [0.22, 0.18, 0.14], sstep(0.4, 1.2, A) * 0.4);       // buff-brown back, greyer sides
      // grizzled: dark-tipped and pale-banded guard hairs flecked through the coat
      const fl = Math.sin(q.p.x * 940 + 1.3) * Math.sin(q.p.y * 870) * Math.sin(q.p.z * 810 + 2.1);
      c = mix3(c, [0.11, 0.085, 0.06], sstep(0.25, 0.7, fl) * 0.55 * sstep(2.0, 1.4, A));
      c = mix3(c, [0.42, 0.34, 0.23], sstep(-0.25, -0.7, fl) * 0.45 * sstep(2.0, 1.4, A));
      c = mix3(c, [0.38, 0.19, 0.08], band(z, 0.046, 0.013) * sstep(1.3, 0.3, A));        // rusty nape
      c = mix3(c, [0.33, 0.27, 0.19], sstep(1.2, 1.8, A) * 0.7);                          // buff-grey flanks
      c = mix3(c, [0.36, 0.29, 0.2], sstep(0.078, 0.095, z) * 0.6);                       // paler muzzle
      return mix3(c, [0.6, 0.56, 0.48], sstep(2.0, 2.5, A) * sstep(0.08, 0.06, z));       // cream-white belly
    };
    const ear = loft([{ p: [0.011, 0.1, 0.054], w: 0.0035, h: 0.0055 }, { p: [0.015, 0.125, 0.049], w: 0.004, h: 0.0115 }, { p: [0.0195, 0.155, 0.042], w: 0.0035, h: 0.012 },
      { p: [0.022, 0.176, 0.036], w: 0.0022, h: 0.0065 }, { p: [0.023, 0.182, 0.034], w: 0.001, h: 0.0015 }],
    { rad: 10, sub: 3, color: (q) => mix3(mix3([0.29, 0.24, 0.18], [0.5, 0.4, 0.34], sstep(0.2, 0.9, q.cx) * 0.6), [0.06, 0.05, 0.045], sstep(0.72, 0.92, q.u) * sstep(0.55, 0.9, Math.abs(q.cy))) });
    const body = rodent({
      rings: rings([[-0.078, 0.052, 0.016, 0.018], [-0.066, 0.056, 0.035, 0.04, 0.038], [-0.038, 0.058, 0.041, 0.045, 0.042], [-0.006, 0.06, 0.036, 0.04, 0.035],
        [0.024, 0.066, 0.033, 0.036, 0.034], [0.045, 0.08, 0.025, 0.026, 0.025], [0.065, 0.088, 0.027, 0.026, 0.024], [0.082, 0.086, 0.022, 0.02, 0.019],
        [0.096, 0.08, 0.014, 0.013, 0.013], [0.104, 0.077, 0.007, 0.007, 0.007]]),
      color: cottonC, mottle: 0.2, earLoft: ear,
      eye: eyes(0.0225, 0.0942, 0.07, 0.0072, [0.02, 0.014, 0.01], [0.42, 0.37, 0.3], 1.14),
      nose: [0, 0.0785, 0.106], noseR: 0.0045, legC: [0.33, 0.28, 0.21],
      legs: [{ pts: [[0.015, 0.04, 0.03], [0.017, 0.02, 0.036], [0.016, 0.004, 0.042], [0.016, 0.002, 0.05]], r: [0.007, 0.005, 0.004, 0.0032] },
        { pts: [[0.03, 0.032, -0.044], [0.032, 0.012, -0.055], [0.03, 0.0045, -0.064], [0.029, 0.003, -0.03]], r: [0.013, 0.008, 0.0062, 0.005], c: [0.4, 0.35, 0.28] }],
    });
    const tail = build([{ p: [0, 0, 0], s: [0.017, 0.018, 0.015], c: [0.88, 0.86, 0.82], seg: 10 }, { p: [0, 0.006, 0.004], s: [0.013, 0.011, 0.011], c: [0.32, 0.27, 0.21], seg: 8 }]);
    return { body, tail };
  } };

export class Chipmunks {
  constructor(scene, ctx, count = 7, spec = CHIPMUNK) {
    this.ctx = ctx; this.list = []; this.spec = spec;
    const rng = this.rng = new RNG(spec.seed);
    const { body: geo, tail: tailGeo } = spec.make();
    const mat = critterMaterial({ key: 'chip', rough: 0.85 });
    for (let i = 0; i < count; i++) {
      const s = findSpot(rng, (p) => spec.where(p, rng));
      const grp = new THREE.Group();
      const body = new THREE.Mesh(geo, mat);
      const tail = new THREE.Mesh(tailGeo, mat); tail.position.set(...spec.tailAt);
      const bodyPivot = new THREE.Group(); bodyPivot.add(body, tail);
      grp.add(bodyPivot);
      grp.scale.setScalar(spec.scale);
      grp.rotation.order = 'YXZ';
      grp.traverse((o) => { o.castShadow = true; });
      scene.add(grp);
      const heading = rng.range(0, 6.28);
      const c = { grp, body: bodyPivot, tail, x: s.x, z: s.z, home: { ...s }, state: 'idle', timer: rng.range(1, 4), heading, headT: heading, sit: 0, hop: 0, tx: s.x, tz: s.z, tp: 0, tr: 0,
        pick: { r: Math.max(0.3, 0.35 * spec.scale / 1.6), label: spec.label, guide: spec.guide, kind: 'chipmunk', sys: this } };
      c.pick.obj = c;
      this.list.push(c);
    }
  }
  pickables() { return this.list.filter((c) => c.grp.visible).map((c) => { c.pick.x = c.x; c.pick.y = groundAt(c.x, c.z) + 0.1; c.pick.z = c.z; return c.pick; }); }
  scare(x, z, r) {
    for (const c of this.list) {
      const d = Math.hypot(c.x - x, c.z - z);
      if (d < r) {
        const a = Math.atan2(c.x - x, c.z - z) + this.rng.range(-0.5, 0.5);
        c.tx = c.x + Math.sin(a) * 5; c.tz = c.z + Math.cos(a) * 5;
        c.state = 'run'; c.speed = 4.5; c.timer = 3;
      }
    }
  }
  update(dt, cursor) {
    const rng = this.rng, t = U.uTime.value;
    if (!this.rockChecked && rockGrid.size) {
      // spawned before the rocks were indexed: move any that landed inside a boulder out into the open
      this.rockChecked = true;
      for (const c of this.list) if (!clearOfRocks(c.x, c.z, groundAt(c.x, c.z), 0.15)) {
        const s = findSpot(rng, (p) => this.spec.where(p, rng) && clearOfRocks(p.x, p.z, p.g, 0.15));
        c.x = c.tx = c.home.x = s.x; c.z = c.tz = c.home.z = s.z;
      }
    }
    for (const c of this.list) {
      c.grp.visible = U.uNight.value < 0.55 && U.uSeason.value < 1.7;
      if (!c.grp.visible) continue;
      c.timer -= dt;
      if (cursor && cursor.active && Math.hypot(cursor.x - c.x, cursor.z - c.z) < 1.4 && c.state !== 'run') this.scare(cursor.x, cursor.z, 2);
      if (c.state === 'idle') {
        c.sit += ((Math.sin(t * 0.5 + c.home.x) > 0.2 ? 1 : 0) - c.sit) * Math.min(1, dt * 4);
        // a look about now and then: a new heading, turned to over a quarter second or so
        if (rng.next() < dt * 0.8) c.headT = c.heading + rng.range(-1, 1);
        c.heading = turnToward(c.heading, c.headT, 4 * dt);
        c.tail.rotation.x = -0.6 + Math.sin(t * 9) * 0.25 * (rng.next() < 0.5 ? 1 : 0.2);
        if (c.timer < 0) {
          c.state = 'run'; c.speed = 2.8; c.timer = 3;
          const a = rng.range(0, 6.28), d = rng.range(1.5, 4.5);
          c.tx = clamp(c.home.x + Math.sin(a) * d, -BOUNDS, BOUNDS); c.tz = clamp(c.home.z + Math.cos(a) * d, -BOUNDS, BOUNDS);
        }
      } else {
        c.sit += (0 - c.sit) * Math.min(1, dt * 10);
        const dx = c.tx - c.x, dz = c.tz - c.z, d = Math.hypot(dx, dz);
        // turn at a capped rate (quicker when bolting), and hold back until roughly facing the way to go
        c.headT = Math.atan2(dx, dz);
        c.heading = turnToward(c.heading, c.headT, (c.speed > 3.5 ? 10 : 5) * dt);
        const face = Math.max(0, Math.cos(angleDiff(c.heading, c.headT)));
        const step = Math.min(d, c.speed * dt * (0.1 + 0.9 * face));
        const nx = c.x + Math.sin(c.heading) * step, nz = c.z + Math.cos(c.heading) * step;
        if (!isWater(nx, nz)) { c.x = nx; c.z = nz; } else { c.tx = c.x - dx; c.tz = c.z - dz; }
        c.hop += dt * 16;
        c.tail.rotation.x = -0.2 + Math.sin(c.hop) * 0.2;
        if (d < 0.1 || c.timer < 0) { c.state = 'idle'; c.timer = rng.range(1.5, 5); c.headT = c.heading; }
      }
      const g = groundAt(c.x, c.z);
      const hopY = c.state === 'run' ? Math.abs(Math.sin(c.hop)) * this.spec.hop : 0;
      groundTilt(c, c.x, c.z, c.heading, 0.35, dt);
      c.grp.position.set(c.x, g + hopY, c.z);
      c.grp.rotation.set(-c.tp, c.heading, c.tr);
      c.body.rotation.x = -c.sit * this.spec.sitK;
      c.body.position.z = -c.sit * 0.02;
    }
  }
}

// ---------------- Lizards (sagebrush lizards on the warm rocks, whiptails out on the sand) ----------------
// One flattened skin from snout to tail tip, the tail laid in a lazy curve; elbows and knees out to the sides.
const lizardSage = (q) => {
  const z = q.p.z, A = Math.abs(q.a), body = sstep(0.05, 0.036, z) * sstep(-0.12, -0.06, z);
  let c = mix3([0.2, 0.16, 0.105], [0.2, 0.18, 0.145], sstep(0.6, 1.3, A));               // warm grey-brown back, greyer flanks
  // paired dark-brown blotches down the back, between a pale dorsolateral stripe along each side
  const row = 0.5 + 0.5 * Math.sin(z * 250 + 1.0);
  c = mix3(c, [0.075, 0.06, 0.045], body * sstep(0.35, 0.75, row) * stripe(A, 0.38, 0.24));
  c = mix3(c, [0.42, 0.37, 0.27], body * stripe(A, 0.82, 0.15) * 0.9);
  c = mix3(c, [0.12, 0.08, 0.055], body * sstep(0.5, 0.85, row) * stripe(A, 1.2, 0.15) * 0.6); // smaller flank bars
  c = mix3(c, [0.15, 0.21, 0.34], stripe(A, 2.3, 0.3) * band(z, 0.0, 0.024) * 0.9);       // blue patches low on the belly's sides
  c = mix3(c, [0.5, 0.48, 0.42], sstep(2.45, 2.85, A));
  // banded tail
  return mix3(c, [0.15, 0.125, 0.09], sstep(-0.06, -0.08, z) * sstep(0.55, 0.85, 0.5 + 0.5 * Math.sin(z * 160)) * 0.6);
};
const lizardWhip = (q) => {
  const z = q.p.z, A = Math.abs(q.a), body = sstep(0.05, 0.036, z) * sstep(-0.075, -0.045, z);
  let c = mix3([0.17, 0.135, 0.095], [0.3, 0.27, 0.21], sstep(-0.04, -0.09, z));           // dark brown body, grey-brown tail
  // pale cream stripes down the back and sides, light spots in the dark fields between them
  c = mix3(c, [0.52, 0.46, 0.32], body * Math.max(stripe(A, 0.15, 0.1), stripe(A, 0.58, 0.1), stripe(A, 1.02, 0.1)) * 0.9);
  const spot = sstep(0.55, 0.8, 0.5 + 0.5 * Math.sin(z * 330) * Math.sin(A * 11));
  c = mix3(c, [0.46, 0.42, 0.31], body * spot * 0.6);
  return mix3(c, [0.52, 0.51, 0.45], sstep(2.2, 2.7, A));
};
const LIZARD = { seed: 5151, label: 'Sagebrush Lizard', guide: 'lizard', scale: 1.35, tail: 1, rocks: 0.7, dash: 0.75, color: lizardSage, lid: [0.4, 0.34, 0.25] };
export const WHIPTAIL = { seed: 5353, label: 'Western Whiptail', guide: 'whiptail', scale: 1.6, tail: 1.6, rocks: 0.15, dash: 0.6, color: lizardWhip, lid: [0.3, 0.26, 0.2] };
function lizardGeo(spec) {
  const tl = 0.13 * spec.tail;
  const r = [
    { p: [0, 0.011, 0.088], w: 0.003, h: 0.002 },
    { p: [0, 0.012, 0.08], w: 0.0068, hu: 0.0045, hd: 0.0035 },
    { p: [0, 0.0135, 0.066], w: 0.0105, hu: 0.0068, hd: 0.0052 },
    { p: [0, 0.014, 0.053], w: 0.0118, hu: 0.0075, hd: 0.006 },
    { p: [0, 0.014, 0.043], w: 0.0098, hu: 0.0068, hd: 0.0058 },
    { p: [0, 0.0145, 0.028], w: 0.0135, hu: 0.0078, hd: 0.0068 },
    { p: [0, 0.0145, 0.002], w: 0.0165, hu: 0.0085, hd: 0.0075 },
    { p: [0, 0.014, -0.026], w: 0.0138, hu: 0.0078, hd: 0.0068 },
    { p: [0, 0.012, -0.042], w: 0.009, hu: 0.006, hd: 0.0052 },
  ].reverse();
  const tailR = [];
  for (let i = 7; i >= 1; i--) {
    const t = i / 7;
    tailR.push({ p: [0.016 * Math.sin(t * 2.4) * t, 0.012 - 0.0065 * t, -0.042 - tl * t], w: Math.max(0.0012, 0.009 * (1 - t * 0.9)), hu: Math.max(0.001, 0.006 * (1 - t * 0.88)), hd: Math.max(0.0009, 0.0052 * (1 - t * 0.88)) });
  }
  const skin = loft([...tailR, ...r], { rad: 40, sub: 5, color: spec.color, mottle: 0.14, mottleF: 260, cap: [0.5, 0.7] });
  const sand = spec.color({ p: { z: 0.02 }, a: 1.4 });
  const leg = (pts, rr) => pair(limb(pts, rr, { c: sand, rad: 7 }));
  return build([
    { geo: skin },
    ...leg([[0.011, 0.013, 0.03], [0.024, 0.013, 0.027], [0.029, 0.004, 0.036], [0.035, 0.0015, 0.042]], [0.0038, 0.003, 0.0024, 0.0013]),
    ...leg([[0.011, 0.012, -0.028], [0.028, 0.014, -0.02], [0.033, 0.004, -0.036], [0.044, 0.0015, -0.047]], [0.0048, 0.0034, 0.0026, 0.0013]),
    ...eyes(0.0089, 0.0165, 0.064, 0.0021, [0.02, 0.016, 0.01], spec.lid, 1.45),
  ]);
}

export class Lizards {
  constructor(scene, ctx, rocks, count = 6, spec = LIZARD) {
    this.ctx = ctx; this.list = []; this.spec = spec;
    const rng = this.rng = new RNG(spec.seed);
    const geo = lizardGeo(spec);
    const mat = critterMaterial({ key: 'lizard', rough: 0.6 });
    // index the dry rocks, so a dashing lizard climbs over any rock in its way instead of through it
    indexRocks(rocks);
    // basking rocks inside the camera's reach only (no lizard should live where nobody can see it)
    const basking = rocks.filter((r) => r.kind === 0 && !r.stream && r.r > 0.8 && !r.hoodoo && inView(r.cx ?? r.x, r.cz ?? r.z, 4));
    for (let i = 0; i < count; i++) {
      let s;
      if (basking.length && rng.chance(spec.rocks)) { const r = basking[rng.int(0, basking.length - 1)]; s = { x: r.cx, z: r.cz, rock: r }; }
      else { const p = findSpot(rng, ({ x, z, g, b, u }) => b.canyon > 0.5 && u > 3 && clearOfRocks(x, z, g)); s = { ...p }; }
      const grp = new THREE.Group();
      const m = new THREE.Mesh(geo, mat); grp.add(m);
      grp.scale.setScalar(spec.scale);
      grp.rotation.order = 'YXZ';
      grp.traverse((o) => { o.castShadow = true; });
      scene.add(grp);
      const heading = rng.range(0, 6.28);
      const L = { grp, m, x: s.x, z: s.z, y: 0, rock: s.rock, home: { x: s.x, z: s.z }, heading, headT: heading, state: 'bask', timer: rng.range(2, 6), push: 0, tp: 0, tr: 0, climb: 0,
        pick: { r: 0.35, label: spec.label, guide: spec.guide, kind: 'lizard', sys: this } };
      L.y = this.bodyY(L.x, L.z, heading);
      L.pick.obj = L;
      this.list.push(L);
    }
  }
  // the top of the ground or of any dry rock at (x, z)
  surfaceAt(x, z) { return Math.max(groundAt(x, z), rockTop(x, z)); }
  surfaceY(L) { return this.surfaceAt(L.x, L.z); }
  // where the body rides: on the surface under its middle, raised if the snout or the base of the tail would poke
  // into a rise steeper than the body's own (eased, clamped) pitch tp can follow
  bodyY(x, z, h, tp = 0) {
    const k = this.spec.scale, sh = Math.sin(h), ch = Math.cos(h), t = Math.tan(tp), rn = 0.09 * k, rt = 0.1 * k;
    return Math.max(this.surfaceAt(x, z), this.surfaceAt(x + sh * rn, z + ch * rn) - t * rn, this.surfaceAt(x - sh * rt, z - ch * rt) + t * rt);
  }
  // A heading back toward home when the lizard has strayed: off its basking rock, or more than ~6 m from its spot
  homeward(L) {
    const dx = L.home.x - L.x, dz = L.home.z - L.z, d = Math.hypot(dx, dz);
    const far = L.rock ? Math.max(1.2, L.rock.r * 0.9) : 6;
    return d > far ? Math.atan2(dx, dz) + this.rng.range(-0.5, 0.5) : null;
  }
  pickables() { return this.list.filter((l) => l.grp.visible).map((l) => { l.pick.x = l.x; l.pick.y = l.y + 0.05; l.pick.z = l.z; return l.pick; }); }
  scare(x, z, r) {
    for (const L of this.list) if (Math.hypot(L.x - x, L.z - z) < r) {
      L.state = 'dash'; L.timer = 0.5 + Math.random() * 0.4; L.headT = Math.atan2(L.x - x, L.z - z) + (Math.random() - 0.5);
    }
  }
  update(dt, cursor) {
    const rng = this.rng;
    for (const L of this.list) {
      L.grp.visible = U.uNight.value < 0.4 && U.uRain.value < 0.5 && U.uSeason.value < 1.6;
      if (!L.grp.visible) continue;
      L.timer -= dt;
      if (cursor && cursor.active && Math.hypot(cursor.x - L.x, cursor.z - L.z) < 1.2 && L.state !== 'dash') this.scare(cursor.x, cursor.z, 2);
      let climbing = false, riseTo = -Infinity;
      if (L.state === 'bask') {
        if (L.timer < 0) {
          const r = rng.next();
          if (r < 0.45) { L.push = 1; L.timer = rng.range(2, 6); this.ctx.onEvent && this.ctx.onEvent('pushup', L); }
          else if (r < this.spec.dash) { L.state = 'dash'; L.timer = rng.range(0.2, 0.5); L.headT = this.homeward(L) ?? L.heading + rng.range(-1.5, 1.5); }
          else L.timer = rng.range(2, 6);
        }
        L.push = Math.max(0, L.push - dt * 0.8);
        L.m.position.y = Math.abs(Math.sin(L.push * Math.PI * 5)) * 0.02 * (L.push > 0 ? 1 : 0);
        L.heading = turnToward(L.heading, L.headT, 4 * dt);
      } else {
        // a quick pivot, then the dash; no running sideways or backwards while still turning
        L.heading = turnToward(L.heading, L.headT, 10 * dt);
        const err = Math.abs(angleDiff(L.heading, L.headT)), go = Math.max(0, Math.cos(err)) ** 2;
        const nx = L.x + Math.sin(L.heading) * 4.5 * dt * go, nz = L.z + Math.cos(L.heading) * 4.5 * dt * go;
        if (isWater(nx, nz) || !inView(nx, nz, 1)) {
          // the water's edge (or the edge of the valley): turn about once, not every frame
          if (err < 0.4) L.headT = L.heading + Math.PI + rng.range(-0.5, 0.5);
        } else if (go > 0) {
          const sN = this.bodyY(nx, nz, L.heading, L.tp);
          // a rock face ahead: hold there and scramble up it before moving on, rather than popping onto the top
          if (sN - L.y > 0.05) { riseTo = sN; L.timer = Math.max(L.timer, 0.08); } else { L.x = nx; L.z = nz; }
        }
        L.m.rotation.y = Math.sin(L.timer * 60) * 0.25;
        if (L.timer < 0) { L.state = 'bask'; L.timer = rng.range(2, 6); L.m.rotation.y = 0; }
      }
      // height: small steps are followed at once, a rise is climbed at about 5 m/s (a 1.4 m boulder in ~0.3 s), and
      // a drop off a rock edge is a short hop down (~0.2 s); never an instant jump
      const sy = Math.max(this.bodyY(L.x, L.z, L.heading, L.tp), riseTo);
      if (sy - L.y > 0.05) { L.y = Math.min(sy, L.y + 5 * dt); climbing = sy - L.y > 0.02; }
      else if (sy >= L.y) L.y = sy;
      else L.y += (sy - L.y) * (1 - Math.exp(-dt / 0.07));
      L.climb += ((climbing ? 1 : 0) - L.climb) * Math.min(1, dt * 14);
      // lie along the rock or ground underfoot: pitched from snout to tail base, rolled across the shoulders
      const sh = Math.sin(L.heading), ch = Math.cos(L.heading), k = this.spec.scale, rn = 0.09 * k, rt = 0.1 * k, w = 0.03 * k;
      easeTilt(L, (this.surfaceAt(L.x + sh * rn, L.z + ch * rn) - this.surfaceAt(L.x - sh * rt, L.z - ch * rt)) / (rn + rt),
        (this.surfaceAt(L.x + ch * w, L.z - sh * w) - this.surfaceAt(L.x - ch * w, L.z + sh * w)) / (2 * w), 0.6, dt, 10);
      L.grp.position.set(L.x, L.y, L.z);
      L.grp.rotation.set(-(L.tp + L.climb * 1.1), L.heading, L.tr);
    }
  }
}

// ---------------- Frogs (and toads) ----------------
// Sitting up on the bank: the body tilted up at the front, the hind legs folded in a Z beside it, bulging eyes.
// scale: chorus frogs are tiny (~3 cm); these are brought down toward the other small animals' 1.5-2.5x (TR-030),
// a little larger for the frog so it can still be found on the bank
const FROG = { seed: 6161, label: 'Boreal Chorus Frog', guide: 'frog', call: 'chorusfrog', gap: [1.5, 6], scale: 1.1, toad: false };
export const TOAD = { seed: 6363, label: 'Woodhouse’s Toad', guide: 'toad', call: 'toad', gap: [6, 20], scale: 2.1, toad: true };
function frogGeo(spec) {
  const toad = spec.toad, W = toad ? 1.14 : 1, legK = toad ? 0.82 : 1, dy = toad ? -0.005 : 0, lr = toad ? 1.35 : 1;
  const eyeA = (z) => 1.25 - 0.6 * sstep(0.0, 0.034, z); // the eye stripe climbs from the flank to the eye, on to the snout
  const chorus = (q) => {
    const z = q.p.z, A = Math.abs(q.a);
    let c = [0.22, 0.2, 0.13];
    // three broken dark stripes down the back, in irregular lengths (not even dashes)
    const brk = sstep(-0.1, 0.45, Math.sin(z * 140 + 1.3) + 0.55 * Math.sin(z * 330 + A * 3));
    c = mix3(c, [0.08, 0.075, 0.045], Math.max(stripe(A, 0, 0.14), stripe(A, 0.5, 0.13)) * brk * sstep(0.036, 0.024, z) * 0.75);
    // the dark stripe from the snout through the eye and down the flank, a cream line along the lip beneath it
    c = mix3(c, [0.04, 0.035, 0.025], stripe(A, eyeA(z), 0.22) * sstep(0.056, 0.05, z));
    c = mix3(c, [0.5, 0.47, 0.37], stripe(A, eyeA(z) + 0.42, 0.15) * sstep(0.012, 0.03, z));
    return mix3(c, [0.5, 0.48, 0.38], sstep(1.95, 2.4, A));
  };
  // warts: a lumpy relief over the back and flanks, each wart darker with a rusty tip where it sits in a dark spot
  const wart = (p) => sstep(0.5, 0.9, Math.sin(p.x * 900 + 0.4) * Math.sin(p.y * 760 + 0.7) * Math.sin(p.z * 820 + 1.9) * 0.5 + 0.5);
  const toadC = (q) => {
    const z = q.p.z, A = Math.abs(q.a);
    let c = [0.24, 0.19, 0.12];
    const spot = sstep(0.35, 0.8, Math.sin(z * 210 + 0.5) * Math.sin(A * 6.5)) * sstep(1.7, 1.2, A);
    c = mix3(c, [0.1, 0.08, 0.05], spot * 0.8);
    c = mix3(c, mix3([0.3, 0.2, 0.11], [0.32, 0.16, 0.07], spot), (q.bump || 0) * 6 * sstep(1.9, 1.2, A));   // the warts
    c = mix3(c, [0.48, 0.42, 0.28], stripe(A, 0, 0.1) * sstep(0.04, 0.03, z));             // pale line down the spine
    return mix3(c, [0.5, 0.47, 0.38], sstep(1.8, 2.4, A));
  };
  const color = toad ? toadC : chorus;
  const body = loft([
    { p: [0, 0.016 + dy, -0.037], w: 0.009 * W, h: 0.007 },
    { p: [0, 0.019 + dy, -0.031], w: 0.019 * W, hu: 0.014, hd: 0.011 },
    { p: [0, 0.025 + dy, -0.014], w: 0.025 * W, hu: 0.017 * W, hd: 0.014 },
    { p: [0, 0.03 + dy, 0.006], w: 0.026 * W, hu: 0.016 * W, hd: 0.014 },
    { p: [0, 0.033 + dy, 0.024], w: 0.024 * W, hu: 0.012, hd: 0.012 },
    { p: [0, 0.033 + dy, 0.038], w: 0.018 * W, hu: 0.0095, hd: 0.0085 },
    { p: [0, 0.031 + dy, 0.049], w: 0.0095 * W, hu: 0.0065, hd: 0.0055 },
    { p: [0, 0.03 + dy, 0.054], w: 0.003, h: 0.003 },
  ], { rad: toad ? 48 : 40, sub: toad ? 7 : 5, color, mottle: toad ? 0.18 : 0.12, mottleF: 300, cap: [0.8, 0.8],
    bump: toad ? (q) => (q.cy > -0.35 && q.p.z < 0.032 ? wart(q.p) * 0.1 : 0) : null });
  const legC = color({ p: { x: 0, y: 0, z: -0.02 }, a: 1.5 }), barC = toad ? [0.13, 0.1, 0.06] : [0.06, 0.06, 0.035];
  const legColor = (q) => mix3(legC, barC, sstep(0.4, 0.75, Math.sin((q.p.x + q.p.z) * 330)) * 0.7);
  const L = (p) => [p[0], p[1], -0.03 + (p[2] + 0.03) * legK];
  const parts = [{ geo: body }];
  // hind legs folded in a Z, thicker and lower on the toad (crouched, not up on stilts)
  const hind = [[0.014 * W, 0.018 + dy, -0.028], [0.031 * W, 0.012 + dy * 0.6, -0.004], [0.027 * W, 0.007, -0.036], [0.035 * W, 0.003, -0.014], [0.042 * W, 0.002, 0.0]].map(L);
  parts.push(...pair(limb(hind, [0.0085, 0.0062, 0.0045, 0.0032, 0.0022].map((r) => r * lr), { color: legColor, rad: 10 })));
  const toes = (f, spread) => { for (const [dx, dz] of spread) parts.push(...pair(limb([f, [f[0] + dx, 0.0015, f[2] + dz]], [0.0018 * lr, 0.0012 * lr], { c: legC, rad: 5 }))); };
  toes(hind[4], [[0.009, 0.006], [0.005, 0.011], [0.0, 0.012]]);
  // forelegs: upper arm, forearm bent at the elbow, and a hand of splayed fingers
  const fore = [[0.016 * W, 0.025 + dy, 0.018], [0.025 * W, 0.016 + dy * 0.7, 0.016], [0.022 * W, 0.006, 0.027], [0.024 * W, 0.002, 0.034]];
  parts.push(...pair(limb(fore, [0.005, 0.0042, 0.0032, 0.0022].map((r) => r * lr), { color: legColor, rad: 9 })));
  toes(fore[3], [[0.006, 0.004], [0.002, 0.007], [-0.003, 0.006]]);
  // eyes: dark bronze, set on the sides of the head, with a dark horizontal pupil on the outer face
  const ex = (toad ? 0.016 : 0.0146) * W, ey = (toad ? 0.0425 : 0.0432) + dy;
  for (const s of [1, -1]) {
    parts.push({ p: [s * ex, ey, 0.034], s: [0.0056, 0.0054, 0.0058], c: toad ? [0.2, 0.15, 0.07] : [0.21, 0.16, 0.07], seg: 12 });
    parts.push({ p: [s * (ex + 0.0049), ey + 0.0004, 0.0352], s: [0.0009, 0.0019, 0.0034], r: [0, s * 0.35, 0], c: [0.01, 0.01, 0.01], seg: 10 });
    parts.push({ p: [s * (ex + 0.0036), ey + 0.0027, 0.0357], s: [0.0009, 0.0009, 0.0009], c: [0.42, 0.42, 0.4], seg: 6 }); // catch-light
  }
  // the toad's parotoid glands: long raised kidneys behind each eye, a touch paler than the skin
  if (toad) for (const s of [1, -1]) parts.push({ p: [s * 0.0165, 0.0415 + dy, 0.0145], s: [0.0062, 0.0042, 0.012], r: [0.12, s * 0.28, 0], c: [0.3, 0.23, 0.13], seg: 10 });
  return build(parts);
}

export class Frogs {
  constructor(scene, ctx, count = 7, spec = FROG) {
    this.ctx = ctx; this.list = []; this.spec = spec;
    const rng = this.rng = new RNG(spec.seed);
    const geo = frogGeo(spec);
    const mat = critterMaterial({ key: 'frog', rough: spec.toad ? 0.75 : 0.35 });
    for (let i = 0; i < count; i++) {
      const grp = new THREE.Group(); grp.add(new THREE.Mesh(geo, mat));
      grp.scale.setScalar(spec.scale);
      grp.rotation.order = 'YXZ';
      grp.traverse((o) => { o.castShadow = true; });
      scene.add(grp);
      const f = { grp, state: 'sit', timer: 0, croak: rng.range(2, 20), tp: 0, tr: 0, pick: { r: 0.3, label: spec.label, guide: spec.guide, kind: 'frog', sys: this } };
      f.pick.obj = f;
      this.place(f);
      this.list.push(f);
    }
  }
  place(f) {
    const rng = this.rng;
    for (let k = 0; k < 200; k++) {
      const z = rng.range(-BOUNDS + 5, BOUNDS - 5);
      const hw = streamHalfW(z), side = rng.chance(0.5) ? 1 : -1;
      const lat = side * hw * rng.range(1.0, 1.25);
      const x = streamCenter(z) + lat * Math.sqrt(1 + streamSlope(z) ** 2);
      const g = groundAt(x, z), wl = waterLevel(z);
      if (g < wl + 0.02 || g > wl + 0.3) continue;
      if (streamHalfW(z) > 7 || !inView(x, z, 4) || !clearOfRocks(x, z, g, 0.15)) continue;
      f.x = x; f.z = z; f.y = g;
      f.heading = f.headT = Math.atan2(streamCenter(z) - x, 0);
      f.state = 'sit'; f.grp.visible = true;
      groundTilt(f, x, z, f.heading, 0.4, 1, 1); // settle straight onto the bank slope while unseen
      return;
    }
  }
  pickables() { return this.list.filter((f) => f.state === 'sit' && f.grp.visible).map((f) => { f.pick.x = f.x; f.pick.y = f.y + 0.05; f.pick.z = f.z; return f.pick; }); }
  scare(x, z, r) { for (const f of this.list) if (f.state === 'sit' && Math.hypot(f.x - x, f.z - z) < r) this.jump(f); }
  jump(f) {
    f.state = 'jump';
    const cx = streamCenter(f.z);
    const dir = Math.sign(cx - f.x) || 1;
    f.vx = dir * 1.6; f.vz = (Math.random() - 0.5) * 0.6; f.vy = 2.2; f.headT = Math.atan2(f.vx, f.vz);
    this.ctx.audio && this.ctx.audio.play('frogeep', { x: f.x, y: f.y, z: f.z, gain: 0.5 });
  }
  update(dt, cursor) {
    // frogs and toads are down in the mud for the winter, as the lizards are (a plain gate for now; a
    // leave-and-return comes later)
    const cold = U.uSeason.value >= 1.6;
    for (const f of this.list) {
      if (cold) { f.grp.visible = false; continue; }
      if (f.state !== 'gone') f.grp.visible = true;
      if (f.state === 'sit') {
        if (cursor && cursor.active && Math.hypot(cursor.x - f.x, cursor.z - f.z) < 1.0) this.jump(f);
        f.croak -= dt;
        if (U.uNight.value > 0.4 && f.croak < 0) {
          f.croak = this.spec.gap[0] + Math.random() * (this.spec.gap[1] - this.spec.gap[0]);
          this.ctx.audio && this.ctx.audio.play(this.spec.call, { x: f.x, y: f.y, z: f.z, gain: 0.6 });
          f.puff = 1;
        }
        f.puff = Math.max(0, (f.puff || 0) - dt * 2);
        f.grp.scale.setScalar(this.spec.scale * (1 + Math.sin((f.puff || 0) * 20) * 0.05 * (f.puff > 0 ? 1 : 0)));
      } else if (f.state === 'jump') {
        f.heading = turnToward(f.heading, f.headT, 10 * dt);
        f.vy -= 9.8 * dt;
        f.x += f.vx * dt; f.z += f.vz * dt; f.y += f.vy * dt;
        const wl = waterLevel(f.z);
        if (f.vy < 0 && f.y < wl && isWater(f.x, f.z)) {
          splashFx(this.ctx.parts, f.x, wl, f.z, 0.3);
          this.ctx.water.disturb(f.x, f.z, 0.35, 0.05);
          this.ctx.audio && this.ctx.audio.play('plop', { x: f.x, y: wl, z: f.z, gain: 0.7 });
          f.state = 'gone'; f.timer = 12 + Math.random() * 20; f.grp.visible = false;
        } else if (f.y < groundAt(f.x, f.z)) { f.y = groundAt(f.x, f.z); f.state = 'sit'; f.settle = 0.6; }
      } else if (f.state === 'gone') {
        f.timer -= dt;
        if (f.timer < 0) this.place(f);
      }
      // just landed: settle onto the bank's slope (it doesn't change while the frog sits still)
      if (f.settle > 0) { f.settle -= dt; groundTilt(f, f.x, f.z, f.heading, 0.4, dt, 10); }
      f.grp.position.set(f.x, f.y, f.z);
      f.grp.rotation.set((f.state === 'jump' ? -Math.atan2(f.vy, 1.6) * 0.6 : 0) - f.tp, f.heading, f.tr, 'YXZ');
    }
  }
}

// ---------------- Grasshoppers (spawned from grass on click) ----------------
export class Grasshoppers {
  constructor(scene, ctx) {
    this.ctx = ctx; this.pool = [];
    const geo = build([
      { p: [0, 0.01, 0], s: [0.008, 0.008, 0.03], c: [0.45, 0.42, 0.2] },
      { p: [0, 0.014, 0.025], s: [0.007, 0.008, 0.008], c: [0.4, 0.38, 0.18] },
      { type: 'box', p: [0.008, 0.016, -0.015], s: [0.003, 0.018, 0.03], r: [0.5, 0, 0], c: [0.38, 0.32, 0.15] },
      { type: 'box', p: [-0.008, 0.016, -0.015], s: [0.003, 0.018, 0.03], r: [0.5, 0, 0], c: [0.38, 0.32, 0.15] },
    ]);
    const wing = build([{ type: 'box', p: [0, 0.018, -0.005], s: [0.05, 0.002, 0.03], c: [0.85, 0.6, 0.15] }]);
    const mat = critterMaterial({ key: 'hopper' });
    for (let i = 0; i < 14; i++) {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(geo, mat));
      const w = new THREE.Mesh(wing, mat); g.add(w);
      g.scale.setScalar(1.6); g.visible = false;
      scene.add(g);
      this.pool.push({ g, w, active: false });
    }
  }
  burst(x, z, n = 4) {
    let k = 0;
    for (const h of this.pool) {
      if (h.active || k >= n) continue;
      k++;
      h.active = true; h.g.visible = true;
      const a = Math.random() * Math.PI * 2, s = 1 + Math.random() * 1.5;
      h.x = x + Math.cos(a) * 0.3; h.z = z + Math.sin(a) * 0.3; h.y = groundAt(h.x, h.z) + 0.05;
      h.vx = Math.cos(a) * s; h.vz = Math.sin(a) * s; h.vy = 2.2 + Math.random() * 1.6;
      h.hops = 1 + Math.floor(Math.random() * 2);
    }
    this.ctx.audio && this.ctx.audio.play('hopper', { x, y: groundAt(x, z), z, gain: 0.6 });
  }
  update(dt) {
    for (const h of this.pool) {
      if (!h.active) continue;
      h.vy -= 9.8 * dt;
      h.x += h.vx * dt; h.y += h.vy * dt; h.z += h.vz * dt;
      h.w.visible = h.vy > -1;
      h.w.scale.x = 1 + Math.sin(U.uTime.value * 80) * 0.3;
      const g = groundAt(h.x, h.z);
      if (h.y < g) {
        if (isWater(h.x, h.z)) { this.ctx.water.disturb(h.x, h.z, 0.2, 0.01); h.active = false; h.g.visible = false; continue; }
        if (h.hops-- > 0) { h.y = g; h.vy = 2 + Math.random(); } else { h.active = false; h.g.visible = false; continue; }
      }
      h.g.position.set(h.x, h.y, h.z);
      h.g.rotation.set(0, Math.atan2(h.vx, h.vz), 0);
    }
  }
}

// ---------------- Mule deer ----------------
// A few browse the meadows: heads down, then up to look about with those big ears; they amble on a few steps,
// and anything that comes too close sends them off in stiff-legged bounds.
export class Deer {
  constructor(scene, ctx, count = 4) {
    this.ctx = ctx; this.list = [];
    const rng = this.rng = new RNG(8383);
    const coat = [0.19, 0.145, 0.1], white = [0.7, 0.67, 0.6], black = [0.025, 0.022, 0.02], leg = [0.3, 0.24, 0.17];
    const R = (z, y, w, hu, hd) => ({ p: [0, y, z], w, hu, hd });
    // the barrel, deep in the chest, tucked up at the flank, a level back rising to the withers
    const bodyC = (q) => {
      const z = q.p.z, A = Math.abs(q.a);
      let c = mix3(coat, [0.12, 0.09, 0.065], band(A, 0, 0.3) * 0.45);
      // a grizzled, hairy coat: grey-tipped guard hairs flecked over the brown, thicker on the shoulders and back
      const fl = Math.sin(q.p.x * 61 + 0.3) * Math.sin(q.p.y * 57 + 1.1) * Math.sin(q.p.z * 53 + 2.3);
      c = mix3(c, [0.26, 0.23, 0.19], sstep(0.2, 0.7, fl) * 0.45 * sstep(1.9, 1.0, A));
      c = mix3(c, [0.12, 0.09, 0.065], sstep(-0.3, -0.75, fl) * 0.35);
      c = mix3(c, [0.34, 0.29, 0.22], sstep(1.7, 2.3, A));
      c = mix3(c, [0.5, 0.46, 0.4], sstep(2.4, 2.9, A) * sstep(-0.3, -0.1, z) * sstep(0.35, 0.2, z) * 0.6);
      return mix3(c, white, sstep(-0.45, -0.53, z) * sstep(2.3, 1.7, A)); // the white rump patch
    };
    const body = build([
      { geo: loft([R(-0.6, 1.0, 0.03, 0.04, 0.04), R(-0.55, 0.96, 0.115, 0.135, 0.14), R(-0.44, 0.92, 0.17, 0.2, 0.21), R(-0.28, 0.9, 0.185, 0.22, 0.24),
        R(-0.06, 0.88, 0.2, 0.235, 0.26), R(0.14, 0.89, 0.195, 0.245, 0.275), R(0.3, 0.9, 0.165, 0.255, 0.275), R(0.43, 0.94, 0.125, 0.22, 0.22),
        R(0.51, 1.0, 0.08, 0.14, 0.13), R(0.55, 1.03, 0.03, 0.05, 0.05)], { rad: 24, sub: 4, color: bodyC, mottle: 0.14, mottleF: 16 }) },
      // a narrow white tail with a black tip, hanging over the rump patch
      { geo: loft([R(-0.585, 1.06, 0.022, 0.018, 0.018), R(-0.625, 1.01, 0.03, 0.02, 0.02), R(-0.64, 0.93, 0.024, 0.017, 0.017), R(-0.635, 0.86, 0.012, 0.01, 0.01)].map((r) => ({ ...r })),
        { rad: 10, sub: 3, color: (q) => (q.p.y < 0.91 ? black : white) }) },
    ]);
    // neck (built rising up and forward from its pivot in the chest) and head (built about the top of the neck)
    // (its base is as broad and deep as the chest where it meets it, so the neck grows out of the withers and brisket
    // in one line instead of a tube plugged into the body)
    const neck = build([{ geo: loft([R(-0.1, -0.03, 0.12, 0.15, 0.17), R(-0.02, 0.06, 0.1, 0.125, 0.135), R(0.05, 0.16, 0.08, 0.095, 0.1), R(0.11, 0.26, 0.066, 0.078, 0.082), R(0.145, 0.34, 0.058, 0.07, 0.072)],
      { rad: 20, sub: 4, mottle: 0.14, mottleF: 16, color: (q) => mix3(mix3(coat, [0.3, 0.25, 0.19], sstep(1.6, 2.6, Math.abs(q.a))), white, sstep(2.3, 2.7, Math.abs(q.a)) * band(q.p.y, 0.3, 0.06)) }) }]);
    const headC = (q) => {
      const z = q.p.z, A = Math.abs(q.a);
      let c = [0.24, 0.2, 0.15];
      c = mix3(c, [0.09, 0.075, 0.06], band(z, 0.05, 0.05) * sstep(0.9, 0.2, A) * 0.8);        // dark brow
      c = mix3(c, white, sstep(0.165, 0.2, z));                                               // white muzzle
      c = mix3(c, black, band(z, 0.215, 0.022) * sstep(1.2, 2.0, A));                         // dark chin band
      c = mix3(c, black, sstep(0.238, 0.252, z) * sstep(1.7, 0.6, A));                        // black nose
      return mix3(c, [0.6, 0.56, 0.48], sstep(2.3, 2.8, A) * sstep(0.12, 0.03, z));           // pale throat
    };
    const ear = loft([{ p: [0.04, 0.07, -0.02], w: 0.016, h: 0.028 }, { p: [0.1, 0.12, -0.04], w: 0.017, h: 0.058 }, { p: [0.17, 0.155, -0.05], w: 0.014, h: 0.064 },
      { p: [0.225, 0.172, -0.052], w: 0.006, h: 0.03 }, { p: [0.24, 0.175, -0.052], w: 0.002, h: 0.004 }],
    { rad: 12, sub: 3, side: [0, 0, 1], color: (q) => mix3(mix3([0.22, 0.19, 0.15], [0.55, 0.5, 0.44], sstep(0.1, 0.8, q.cx) * 0.8), black, sstep(0.82, 0.97, Math.abs(q.cy)) * sstep(0.35, 0.7, q.u)) });
    const head = build([
      { geo: loft([R(-0.065, 0.035, 0.05, 0.045, 0.045), R(0.0, 0.035, 0.066, 0.06, 0.055), R(0.06, 0.02, 0.06, 0.05, 0.05), R(0.13, -0.01, 0.043, 0.038, 0.042),
        R(0.2, -0.04, 0.032, 0.03, 0.035), R(0.245, -0.055, 0.025, 0.025, 0.028), R(0.262, -0.06, 0.012, 0.012, 0.012)], { rad: 18, sub: 4, color: headC, mottle: 0.06, mottleF: 14 }) },
      ...pair(ear),
      ...eyes(0.052, 0.034, 0.062, 0.011, [0.02, 0.015, 0.012], [0.12, 0.1, 0.08], 1.3), // set into the head, not a proud bead
    ]);
    // legs: the upper leg on the shoulder / hip pivot, the cannon below the knee / hock on its own joint
    const legC = (top, hoof = false) => (q) => mix3(mix3(coat, leg, sstep(top, top - 0.22, q.p.y)), black, hoof ? sstep(-0.355, -0.375, q.p.y) : 0);
    const fUp = build([{ geo: loft([R(0.0, 0.1, 0.05, 0.1, 0.1), R(0.0, -0.05, 0.06, 0.095, 0.095), R(-0.025, -0.2, 0.045, 0.058, 0.058), R(0.0, -0.33, 0.028, 0.035, 0.035), R(0.005, -0.44, 0.024, 0.028, 0.028)],
      { rad: 14, sub: 4, color: legC(-0.1) }) }]);
    const fLo = build([{ geo: loft([R(0.0, 0.01, 0.026, 0.03, 0.03), R(0.0, -0.17, 0.017, 0.021, 0.021), R(0.0, -0.3, 0.021, 0.025, 0.025), R(0.025, -0.355, 0.017, 0.019, 0.019), R(0.045, -0.388, 0.02, 0.022, 0.016), R(0.062, -0.398, 0.01, 0.008, 0.004)],
      { rad: 10, sub: 3, color: legC(0.2, true) }) }]);
    const hUp = build([{ geo: loft([R(-0.02, 0.1, 0.06, 0.13, 0.13), R(0.03, -0.08, 0.07, 0.14, 0.14), R(0.065, -0.24, 0.045, 0.062, 0.062), R(-0.04, -0.36, 0.029, 0.042, 0.042), R(-0.11, -0.46, 0.024, 0.03, 0.03)],
      { rad: 14, sub: 4, color: legC(-0.2) }) }]);
    const hLo = build([{ geo: loft([R(0.0, 0.01, 0.025, 0.033, 0.033), R(0.05, -0.2, 0.017, 0.021, 0.021), R(0.07, -0.33, 0.021, 0.025, 0.025), R(0.09, -0.38, 0.017, 0.019, 0.019), R(0.105, -0.41, 0.019, 0.021, 0.016), R(0.12, -0.42, 0.01, 0.008, 0.004)],
      { rad: 10, sub: 3, color: legC(0.2, true) }) }]);
    const mat = critterMaterial({ key: 'deer', rough: 0.9 });
    const herd = findSpot(rng, ({ b, u }) => u > 5 && b.canyon < 0.4 && b.arid < 0.3 && b.forest < 0.85);
    // each deer keeps its own patch of the meadow, at least 6 m from the others'
    const homes = [];
    for (let i = 0; i < count; i++) {
      let h = null;
      for (let k = 0; k < 80 && !h; k++) {
        const a = rng.range(0, 6.28), r = rng.range(i ? 6 : 0, 11) * (k < 40 ? 1 : 1.6), x = herd.x + Math.sin(a) * r, z = herd.z + Math.cos(a) * r;
        if (isWater(x, z) || !inView(x, z, 6) || normalAt(x, z, _n).y < 0.85) continue;
        if (homes.every((o) => Math.hypot(o.x - x, o.z - z) >= 6)) h = { x, z };
      }
      homes.push(h || { x: herd.x + 6.5 * i, z: herd.z });
    }
    for (let i = 0; i < count; i++) {
      const grp = new THREE.Group(), rig = new THREE.Group();
      rig.add(new THREE.Mesh(body, mat));
      const neckG = new THREE.Group(); neckG.position.set(0, 1.0, 0.44); neckG.add(new THREE.Mesh(neck, mat)); rig.add(neckG);
      const headJ = new THREE.Group(); headJ.position.set(0, 0.34, 0.145); headJ.add(new THREE.Mesh(head, mat)); neckG.add(headJ);
      const legs = [[0.1, 0.84, 0.33, 1], [-0.1, 0.84, 0.33, 1], [0.11, 0.88, -0.38, 0], [-0.11, 0.88, -0.38, 0]].map(([x, y, z, front]) => {
        const g = new THREE.Group(); g.position.set(x, y, z);
        g.add(new THREE.Mesh(front ? fUp : hUp, mat));
        const j = new THREE.Group(); j.position.set(0, front ? -0.44 : -0.46, front ? 0.005 : -0.11); j.add(new THREE.Mesh(front ? fLo : hLo, mat)); g.add(j);
        g.userData.j = j; g.userData.front = !!front;
        rig.add(g); return g;
      });
      grp.add(rig);
      grp.scale.setScalar(rng.range(0.85, 1.05));
      grp.rotation.order = 'YXZ';
      grp.traverse((o) => { o.castShadow = true; });
      scene.add(grp);
      const { x, z } = homes[i], heading = rng.range(0, 6.28);
      const d = { grp, rig, neck: neckG, headJ, legs, x, z, home: { x, z }, heading, headT: heading, avoid: 0, tp: 0, tr: 0, state: 'browse', timer: rng.range(2, 8), phase: rng.range(0, 6), head: 1.6, tx: x, tz: z, speed: 0,
        pick: { r: 0.9, label: 'Mule Deer', guide: 'deer', kind: 'deer', sys: this } };
      d.pick.obj = d;
      this.list.push(d);
    }
  }
  pickables() { return this.list.map((d) => { d.pick.x = d.x; d.pick.y = groundAt(d.x, d.z) + 1.0; d.pick.z = d.z; return d.pick; }); }
  scare(x, z, r) {
    for (const d of this.list) {
      if (d.state === 'flee' || Math.hypot(d.x - x, d.z - z) > r + 6) continue;
      d.state = 'flee'; d.timer = this.rng.range(3, 4.5); d.headT = Math.atan2(d.x - x, d.z - z) + this.rng.range(-0.4, 0.4); d.avoid = 0;
    }
  }
  // keep the deer from walking into one another: a soft push apart inside ~1.7 m, firm when nearly touching
  separate(dt) {
    const L = this.list, min = 1.7;
    for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
      const a = L[i], b = L[j], dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz);
      if (d >= min) continue;
      const ux = d > 1e-4 ? dx / d : 1, uz = d > 1e-4 ? dz / d : 0;
      const push = (min - d) * (d < 1.0 ? 0.5 : Math.min(0.5, dt * 2.5));
      for (const [o, s] of [[a, -1], [b, 1]]) {
        const nx = o.x + ux * push * s, nz = o.z + uz * push * s;
        if (!isWater(nx, nz) && Math.abs(nx) < BOUNDS && Math.abs(nz) < BOUNDS) { o.x = nx; o.z = nz; }
      }
    }
  }
  update(dt, cursor, camPos) {
    const rng = this.rng;
    this.separate(dt);
    for (const d of this.list) {
      d.timer -= dt;
      d.avoid -= dt;
      if (cursor && cursor.active && Math.hypot(cursor.x - d.x, cursor.z - d.z) < 4) this.scare(cursor.x, cursor.z, 0);
      if (camPos && Math.hypot(camPos.x - d.x, camPos.z - d.z) < 7) this.scare(camPos.x, camPos.z, 0);
      let headT = 0, speedT = 0;
      if (d.state === 'browse') {
        headT = 1.9;
        if (d.timer < 0) { d.state = 'look'; d.timer = rng.range(1.5, 4); }
      } else if (d.state === 'look') {
        headT = -0.1;
        if (d.timer < 0) {
          if (rng.chance(0.5)) {
            d.state = 'walk'; d.timer = 6;
            const a = rng.range(0, 6.28), r = rng.range(2, 6);
            d.tx = d.home.x + Math.sin(a) * r; d.tz = d.home.z + Math.cos(a) * r;
          } else { d.state = 'browse'; d.timer = rng.range(3, 9); }
        }
      } else if (d.state === 'walk') {
        headT = 0.5; speedT = 0.7;
        const dx = d.tx - d.x, dz = d.tz - d.z;
        if (d.avoid <= 0) d.headT = Math.atan2(dx, dz);
        if (Math.hypot(dx, dz) < 0.4 || d.timer < 0) { d.state = 'browse'; d.timer = rng.range(3, 9); }
      } else if (d.state === 'flee') {
        headT = -0.25; speedT = 6;
        if (d.timer < 0) { d.state = 'look'; d.timer = rng.range(3, 6); this.rehome(d); }
      }
      // turn at a capped rate: an easy amble, a quick wheel when bolting
      const fleeing = d.state === 'flee';
      d.heading = turnToward(d.heading, d.headT, (fleeing ? 10 : 1.6) * dt);
      d.speed += (speedT - d.speed) * Math.min(1, dt * 3);
      if (d.speed > 0.05) {
        const nx = d.x + Math.sin(d.heading) * d.speed * dt, nz = d.z + Math.cos(d.heading) * d.speed * dt;
        if (isWater(nx, nz) || normalAt(nx, nz, _n).y < 0.8 || !inView(nx, nz, 2)) {
          // blocked (water, a steep bank, the valley's edge): veer off, once, and hold the new line a moment
          if (d.avoid <= 0 || Math.abs(angleDiff(d.heading, d.headT)) < 0.2) { d.headT = d.heading + (fleeing ? 1.3 : -1.3); d.avoid = 0.8; }
        } else { d.x = nx; d.z = nz; }
      }
      d.head += (headT - d.head) * Math.min(1, dt * 2.5);
      // the neck swings down to graze and up to look; the head stays nearer level, down to vertical when grazing
      d.neck.rotation.x = d.head * 1.1;
      d.headJ.rotation.x = -0.58 * d.neck.rotation.x;
      const bound = d.state === 'flee';
      d.phase += dt * (bound ? 9 : d.speed * 7);
      let hop = 0;
      const air = bound ? Math.abs(Math.sin(d.phase * 0.5)) : 0;
      for (let i = 0; i < d.legs.length; i++) {
        const l = d.legs[i], front = l.userData.front, sgn = front ? 1 : -1;
        if (bound) {
          // stotting: all four legs together, tucked under in the air and straight to land
          l.rotation.x = (front ? -1 : 1) * 0.3 * air;
          l.userData.j.rotation.x = sgn * 1.0 * sstep(0.3, 0.9, air);
        } else {
          const ph = d.phase + (i === 0 || i === 3 ? 0 : Math.PI) + (front ? 0 : 0.6), k = Math.min(1, d.speed);
          l.rotation.x = Math.sin(ph) * 0.38 * k;
          l.userData.j.rotation.x = sgn * Math.max(0, Math.sin(ph + 1.7)) * 0.75 * k;
        }
      }
      if (bound) hop = air * 0.55;
      d.rig.rotation.x = d.head > 1 ? 0.03 : 0;
      groundTilt(d, d.x, d.z, d.heading, 0.22, dt, 4);
      d.grp.position.set(d.x, groundAt(d.x, d.z) + hop, d.z);
      d.grp.rotation.set(-d.tp, d.heading, d.tr);
    }
  }
  // after a flight, settle a new home where the deer stopped, but not on top of another deer's
  rehome(d) {
    let hx = d.x, hz = d.z;
    for (const o of this.list) {
      if (o === d) continue;
      const dx = hx - o.home.x, dz = hz - o.home.z, r = Math.hypot(dx, dz);
      if (r >= 6) continue;
      const ux = r > 1e-3 ? dx / r : Math.sin(d.heading), uz = r > 1e-3 ? dz / r : Math.cos(d.heading);
      const x = o.home.x + ux * 6, z = o.home.z + uz * 6;
      if (!isWater(x, z) && inView(x, z, 4)) { hx = x; hz = z; }
    }
    d.home.x = hx; d.home.z = hz;
  }
}

// ---------------- Garter snakes ----------------
// Bask on the warm bank by the water in loose S-curves; disturbed, they pour away into the grass and are gone
// for a while.
export class Snakes {
  constructor(scene, ctx, count = 4) {
    this.ctx = ctx; this.list = [];
    const rng = this.rng = new RNG(9191);
    // one skin from snout to tail tip: a yellow stripe down the back and one low on each side, a double row of
    // dark checks between them on olive brown, a grey belly; the head a touch wider than the neck
    const sn = [{ p: [0, 0.0085, 0.338], w: 0.0035, hu: 0.0025, hd: 0.002 }, { p: [0, 0.009, 0.332], w: 0.0085, hu: 0.0055, hd: 0.0045 },
      { p: [0, 0.0095, 0.318], w: 0.0128, hu: 0.0072, hd: 0.0058 }, { p: [0, 0.0095, 0.304], w: 0.0118, hu: 0.0072, hd: 0.0062 },
      { p: [0, 0.0095, 0.29], w: 0.0098, hu: 0.0078, hd: 0.0075 }];
    for (let i = 1; i <= 12; i++) {
      const k = i / 12, z = 0.29 - k * 0.61, r = 0.0118 * (0.85 + 0.15 * Math.sin(Math.min(1, k * 1.6) * Math.PI)) * (1 - Math.pow(Math.max(0, k - 0.5) / 0.5, 1.3) * 0.9);
      sn.push({ p: [0, r * 0.95, z], w: r * 1.1, hu: r * 0.95, hd: r * 0.92 });
    }
    const snakeC = (q) => {
      const z = q.p.z, A = Math.abs(q.a), head = sstep(0.292, 0.3, z);
      let c = [0.17, 0.15, 0.1];
      const chk = sstep(0.1, 0.6, Math.sin(z * 150 + (q.a > 0 ? 0 : 1.6)));
      c = mix3(c, [0.03, 0.03, 0.022], Math.max(stripe(A, 0.56, 0.17), stripe(A, 1.1, 0.16)) * chk * (1 - head) * 0.95);
      c = mix3(c, [0.58, 0.49, 0.22], stripe(A, 0, 0.2) * (1 - head));                    // yellow dorsal stripe
      c = mix3(c, [0.52, 0.47, 0.3], stripe(A, 1.6, 0.2) * (1 - head));                   // paler stripe low on each side
      c = mix3(c, [0.42, 0.41, 0.35], sstep(2.05, 2.5, A));
      return mix3(c, [0.62, 0.56, 0.38], head * band(A, 1.5, 0.2)); // pale lips
    };
    const geo = build([{ geo: loft(sn.reverse(), { rad: 40, sub: 5, color: snakeC, mottle: 0.1, mottleF: 300, cap: [0.6, 0.6] }) },
      ...eyes(0.0098, 0.0118, 0.322, 0.0022, [0.015, 0.012, 0.01], null, 1, 0.22)]);
    for (let i = 0; i < count; i++) {
      const u = { uPhase: { value: rng.range(0, 6) }, uAmp: { value: 0.03 } };
      const mat = critterMaterial({ key: 'snake', rough: 0.4, uniforms: u, vertexHead: 'uniform float uPhase, uAmp;',
        vertex: { begin_vertex: '$\n  transformed.x += sin(position.z * 16.0 + uPhase) * uAmp * (0.3 + clamp(0.32 - position.z, 0.0, 0.7) * 1.5);' } });
      const grp = new THREE.Group(); grp.add(new THREE.Mesh(geo, mat));
      grp.scale.setScalar(1.3);
      grp.rotation.order = 'YXZ';
      grp.traverse((o) => { o.castShadow = true; });
      scene.add(grp);
      const s = { grp, u, state: 'bask', timer: 0, speed: 0, tp: 0, tr: 0, home: { x: 0, z: 0 }, pick: { r: 0.3, label: 'Western Terrestrial Garter Snake', guide: 'gartersnake', kind: 'snake', sys: this } };
      s.pick.obj = s;
      this.place(s);
      this.list.push(s);
    }
  }
  place(s) {
    const rng = this.rng;
    for (let k = 0; k < 200; k++) {
      const z = rng.range(-BOUNDS + 5, BOUNDS - 5), side = rng.chance(0.5) ? 1 : -1;
      const x = streamCenter(z) + side * streamHalfW(z) * rng.range(1.15, 1.7) * Math.sqrt(1 + streamSlope(z) ** 2);
      const g = groundAt(x, z), wl = waterLevel(z);
      if (g < wl + 0.05 || g > wl + 0.6 || normalAt(x, z, _n).y < 0.88 || !inView(x, z, 4) || !clearOfRocks(x, z, g, 0.35)) continue;
      s.x = x; s.z = z; s.home.x = x; s.home.z = z; s.heading = s.headT = rng.range(0, 6.28); s.state = 'bask'; s.timer = rng.range(4, 12);
      groundTilt(s, x, z, s.heading, 0.5, 1, 1);
      return;
    }
  }
  pickables() { return this.list.filter((s) => s.grp.visible).map((s) => { s.pick.x = s.x; s.pick.y = groundAt(s.x, s.z) + 0.03; s.pick.z = s.z; return s.pick; }); }
  scare(x, z, r) {
    for (const s of this.list) if (s.state !== 'gone' && s.state !== 'flee' && Math.hypot(s.x - x, s.z - z) < r) {
      s.state = 'flee'; s.timer = this.rng.range(2, 3); s.headT = Math.atan2(s.x - x, s.z - z);
      this.ctx.audio && this.ctx.audio.play('rustle', { x: s.x, y: groundAt(s.x, s.z), z: s.z, gain: 0.25, size: 0.3 });
    }
  }
  update(dt, cursor) {
    const rng = this.rng, warm = U.uNight.value < 0.5 && U.uSeason.value < 1.6 && U.uRain.value < 0.6;
    for (const s of this.list) {
      s.timer -= dt;
      if (s.state === 'gone') { if (s.timer < 0) this.place(s); s.grp.visible = false; continue; }
      s.grp.visible = warm;
      if (!warm) continue;
      if (cursor && cursor.active && Math.hypot(cursor.x - s.x, cursor.z - s.z) < 0.9) this.scare(cursor.x, cursor.z, 1.5);
      let speedT = 0;
      if (s.state === 'bask') {
        if (s.timer < 0) {
          s.state = 'go'; s.timer = rng.range(1, 2.5);
          // wander, but back toward its own stretch of bank once more than ~6 m from it
          const hx = s.home.x - s.x, hz = s.home.z - s.z;
          s.headT = Math.hypot(hx, hz) > 6 ? Math.atan2(hx, hz) + rng.range(-0.5, 0.5) : s.heading + rng.range(-1, 1);
        }
      }
      else if (s.state === 'go') { speedT = 0.3; if (s.timer < 0) { s.state = 'bask'; s.timer = rng.range(5, 14); } }
      else if (s.state === 'flee') { speedT = 1.1; if (s.timer < 0) { s.state = 'gone'; s.timer = rng.range(20, 45); } }
      s.heading = turnToward(s.heading, s.headT, (s.state === 'flee' ? 10 : 4) * dt);
      s.speed += (speedT - s.speed) * Math.min(1, dt * 4);
      const nx = s.x + Math.sin(s.heading) * s.speed * dt, nz = s.z + Math.cos(s.heading) * s.speed * dt;
      // water, the valley's edge, or a rock: slide round it instead of through
      const hx = nx + Math.sin(s.heading) * 0.3, hz = nz + Math.cos(s.heading) * 0.3;
      if (isWater(nx, nz, -0.02) || !inView(nx, nz, 1) || rockTop(hx, hz) > groundAt(hx, hz) + 0.04) { if (Math.abs(angleDiff(s.heading, s.headT)) < 0.2) s.headT = s.heading + 1.2; }
      else { s.x = nx; s.z = nz; }
      // the wave stays put on the ground as the body slides through it
      s.u.uPhase.value += s.speed * 16 * dt / 1.3;
      if (s.speed > 0.02) groundTilt(s, s.x, s.z, s.heading, 0.5, dt, 6);
      s.grp.position.set(s.x, groundAt(s.x, s.z), s.z);
      s.grp.rotation.set(-s.tp, s.heading, s.tr);
    }
  }
}
