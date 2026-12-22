// Ground critters: chipmunks (and golden-mantled ground squirrels, desert cottontails), lizards (and western
// whiptails), chorus frogs (and Woodhouse's toads), mule deer, garter snakes, grasshoppers.
import * as THREE from 'three';
import { RNG, clamp, smoothstep, lerp } from '../noise.js';
import { groundAt, waterLevel, isWater, streamCenter, streamHalfW, streamSlope, bioAt, normalAt, lateral, BOUNDS, VIEW } from '../world/shape.js';
import { U } from '../core/env.js';
import { build, critterMaterial, withDetail, LOD_DETAIL, bake, screenPx, lodLevel, farFade, lowTier, listPicks } from './kit.js';
import { loft, limb, pair, eyes, mix3, sstep, band, angleDiff, legPair, pivotPair } from './model.js';
import { splashFx, dustFx } from '../fx/particles.js';
import { fadeMaterial, posedMaterial } from './pose.js';
import { rockTopAt } from '../world/rocks.js';
import { approach, follow, stopSpeed, steerYaw, leadHead, strideOf, gaitNow, foot, footNow, strideLegs, legGeom, kneeBend, legNow, temper, roomFor, smooth, wrapAngle } from './motion.js';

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

// A coarse grid of the rocks, shared by the systems here (filled from the vegetation's rock list by the first system
// built, or by the first Lizards, which gets the rock list). rockTop(x, z): the highest rock top over (x, z), or
// -Infinity. The creek's rocks are in it too, and the small ones down to a hand's width: their tops stand out of the
// bank, the shallows and the grass (TR-121).
const ROCK_CELL = 4, rockGrid = new Map();
function indexRocks(rocks) {
  if (rockGrid.size) return;
  for (const r of rocks) {
    if (!(r.r > 0.08)) continue;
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
  const y = g + 0.03;
  return rockTop(x, z) <= y && rockTop(x + reach, z) <= y && rockTop(x - reach, z) <= y && rockTop(x, z + reach) <= y && rockTop(x, z - reach) <= y;
}

// ---------------- solids the critters steer round: boulders and tree trunks (TR-121) ----------------
// The trunks come from the vegetation's tree list (read only: positions and sizes). main.js may pass the vegetation
// in ctx.veg; until it does, it is read from the app handle (it is built before the critters).
const sceneVeg = (ctx) => ctx?.veg || globalThis.__riffle?.veg || null;
// trunk radius at the ground before the tree's scale, and the canopy radius the vegetation lists (scale = r / canopy)
const TRUNKS = { aspen: [0.22, 2.0], spruce: [0.3, 2.5], juniper: [0.22, 1.6], oak: [0.13, 1.6] };
const TREE_CELL = 4, treeGrid = new Map();
let treesDone = false;
function indexWorld(ctx) {
  const veg = sceneVeg(ctx);
  if (!veg) return;
  if (!rockGrid.size && veg.rocks) indexRocks(veg.rocks);
  if (treesDone || !veg.trees) return;
  treesDone = true;
  for (const t of veg.trees) {
    const T = TRUNKS[t.kind];
    if (!T) continue;
    // krummholz is listed as spruce, but it is a low, wide mat of stems
    const r = T[0] * (t.r / T[1]) * (t.kind === 'spruce' && t.h < 2.5 ? 1.8 : 1), R = r + 1;
    const e = { x: t.x, z: t.z, r, kind: t.kind };
    for (let i = Math.floor((t.x - R) / TREE_CELL); i <= Math.floor((t.x + R) / TREE_CELL); i++) for (let j = Math.floor((t.z - R) / TREE_CELL); j <= Math.floor((t.z + R) / TREE_CELL); j++) {
      const k = i * 4096 + j; let L = treeGrid.get(k); if (!L) treeGrid.set(k, (L = [])); L.push(e);
    }
  }
}
// a trunk within pad (<= 1 m) of its bark at (x, z), or null
function trunkAt(x, z, pad) {
  const L = treeGrid.get(Math.floor(x / TREE_CELL) * 4096 + Math.floor(z / TREE_CELL));
  if (L) for (const t of L) if (Math.hypot(x - t.x, z - t.z) < t.r + pad) return t;
  return null;
}
// A body standing on the ground at (x, z), heading h: how far it reaches into a trunk (padded by pad) or under a rock
// top more than step above the ground under its middle (metres; 0 or less when clear), sampled from nose to tail
// (half a body length each way) every few cm, so a small rock can't slip between the samples. bodyClear: nowhere in.
function bodyPen(x, z, h, half, pad, step = 0.03) {
  const y = groundAt(x, z) + step, sh = Math.sin(h) * half, ch = Math.cos(h) * half, n = Math.ceil(half / Math.max(0.045, half / 4));
  let p = -1;
  for (let k = -n; k <= n; k++) {
    const px = x + sh * k / n, pz = z + ch * k / n, t = rockTop(px, pz) - y;
    if (t > p) p = t;
    const L = treeGrid.get(Math.floor(px / TREE_CELL) * 4096 + Math.floor(pz / TREE_CELL));
    if (L) for (const tr of L) { const q = tr.r + pad - Math.hypot(px - tr.x, pz - tr.z); if (q > p) p = q; }
  }
  return p;
}
const bodyClear = (x, z, h, half, pad, step) => bodyPen(x, z, h, half, pad, step) <= 0;
// May a mover go from pose 0 to pose 1 (a step, or a turn on the spot)? ok: good ground (dry, in reach, clear); pen:
// bodyPen for it. Onto good ground always; from a poor spot (the water's edge, the rim of the view) only somewhere
// still clear of solids; and from inside a solid (it can only have been put there) only out of it, never deeper.
function mayMove(ok, pen, x0, z0, h0, x1, z1, h1) {
  if (ok(x1, z1, h1)) return true;
  if (ok(x0, z0, h0)) return false;
  return pen(x1, z1, h1) <= Math.max(0, pen(x0, z0, h0));
}
// The heading for o to take toward `want`: want itself when sys.pathOK(o, want, look), else the nearest heading that is,
// trying first the side that worked last (so a critter skirting a boulder doesn't dither), or null when boxed in.
function steer(sys, o, want, look) {
  if (sys.pathOK(o, want, look)) return want;
  const s0 = o.side || 1;
  for (let k = 1; k <= 7; k++) for (let i = 0; i < 2; i++) {
    const s = i ? -s0 : s0, h = want + s * k * 0.4;
    if (sys.pathOK(o, h, look)) { o.side = s; return h; }
  }
  return null;
}

// ---------------- leave and return (TR-136) ----------------
// At dusk, in rain or for the winter a critter no longer blinks out: after its own short delay it makes for its
// shelter (a burrow under a boulder's edge, its crevice, the mud), fades out there over FADE_S, and when the light
// or the weather turns it fades back in where it hid, again each on its own delay so they don't all go at once.
// o.lv: 'new' (built, not yet updated) | 'out' | 'wait' (about to go) | 'home' (on its way; the system moves it) | 'hide' (fading out) | 'away' |
// 'wake' (about to come back) | 'back' (fading in). The fade is a dither (no sorting, no transparency), per animal.
const FADE_S = 1.5;
function gate(o, out, rng, dt) {
  o.gateT -= dt;
  switch (o.lv) {
    case 'new': o.lv = out ? 'out' : 'away'; o.fade = out ? 1 : 0; break; // first frame: already in, unseen, if it's night
    case 'out': if (!out) { o.lv = 'wait'; o.gateT = rng.range(0.2, 3.5); } break;
    case 'wait': if (out) o.lv = 'out'; else if (o.gateT < 0) { o.lv = 'home'; o.gateT = 10; } break;
    case 'home': if (out) o.lv = 'out'; else if (o.gateT < 0) o.lv = 'hide'; break;
    case 'hide': if (out) o.lv = 'back'; else if ((o.fade = Math.max(0, o.fade - dt / FADE_S)) === 0) o.lv = 'away'; break;
    case 'away': if (out) { o.lv = 'wake'; o.gateT = rng.range(0.5, 4.5); } break;
    case 'wake': if (!out) o.lv = 'away'; else if (o.gateT < 0) o.lv = 'back'; break;
    case 'back': if (!out) o.lv = 'hide'; else if ((o.fade = Math.min(1, o.fade + dt / FADE_S)) === 1) o.lv = 'out'; break;
  }
  return o.lv;
}
// the fade onto the animal's material (and the thinning-away of one too far off to see, o.distK); hidden outright at
// 0, and its shadow dropped once it is half gone
function showFade(o) {
  const f = o.fade * (o.distK ?? 1);
  o.uFade.value = f;
  o.grp.visible = f > 0.003;
  const sh = f > 0.5;
  if (sh !== o.shadow) { o.shadow = sh; o.grp.traverse((m) => { if (m.isMesh && !m.userData.noShadow) m.castShadow = sh; }); }
}
const gated = (o) => Object.assign(o, { lv: 'new', gateT: 0, fade: 1, shadow: true });

// ---------------- level of detail (TR-037) ----------------
// Every model is built at the three levels of kit.js LOD_DETAIL. An animal is drawn as modelled, with its legs (or
// tail, throat) on their own joints while they move; with them merged into the body's mesh while they are still (the
// same pose exactly, so nothing shifts: one draw instead of five or six); and, once it is small on screen, as one
// coarser mesh with everything at rest. Too small to see at all, it dithers away (o.distK, folded into its fade).
// The geometries are swapped on the same meshes, so the joints keep animating whatever is drawn.
const levels = (make) => LOD_DETAIL.map((d) => withDetail(d, make));
// o.parts: { whole (the merged mesh), split: [[mesh, (set) => its geometry in that set, stays apart while still]] }
function applyLod(o, sets, still, size, whole = 'whole') {
  const px = screenPx(o.x, o.grp.position.y, o.z, size);
  const L = lodLevel(o, px), mode = L === 2 ? 2 : still ? 1 : 0;
  o.distK = farFade(px);
  // (on Low, no shadow from the far level: it would be smaller than a texel of the shadow map)
  o.parts.whole.castShadow = o.shadow && !(L === 2 && lowTier());
  if (mode === o.lodMode && L === o.lodL && whole === o.lodPose) return;
  o.lodMode = mode; o.lodL = L; o.lodPose = whole;
  const s = sets[L], P = o.parts;
  P.whole.visible = mode > 0;
  if (mode > 0) P.whole.geometry = s[whole] || s.whole;
  for (const [m, geo, apart] of P.split) {
    m.visible = mode === 0 || (mode === 1 && apart);
    if (m.visible) m.geometry = geo(s);
  }
}

// Shorter, thinner grass at a few small-critter hangouts so they can be spotted (owner Q7), one pocket a frame
// (the vegetation's own hook; nothing in it is changed here). Queued at build, drained by the systems' updates.
const grassQ = [];
function drainGrass(ctx) {
  const veg = sceneVeg(ctx);
  if (grassQ.length && veg && veg.thinGrassAround) veg.thinGrassAround(...grassQ.shift());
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
// returns { body, legs }: the static body (skin, ears, eyes, nose) in one geometry, and the four legs apart, each
// hinged at its shoulder or hip ({ geo, pivot, side, front }) so it can swing (TR-123)
function rodent(o) {
  const parts = [{ geo: loft(o.rings, { rad: 48, sub: 5, color: o.color, mottle: o.mottle ?? 0.12, mottleF: 150, cap: [0.7, 0.9] }) }];
  if (o.earLoft) parts.push(...pair(o.earLoft));
  else for (const s of [1, -1]) {
    const [ex, ey, ez, sx, sy, sz, tilt] = o.ears;
    parts.push({ p: [s * ex, ey, ez], s: [sx, sy, sz], r: [-0.3, s * 0.4, s * tilt], c: o.earC, seg: 10 });
  }
  parts.push(...o.eye);
  parts.push({ p: o.nose, s: [o.noseR, o.noseR * 0.8, o.noseR * 0.8], c: [0.05, 0.035, 0.03], seg: 8 });
  const legs = [];
  o.legs.forEach((leg, i) => { for (const l of legPair(leg.pts, leg.r, { c: leg.c || o.legC, rad: 10 })) legs.push({ ...l, geo: build([{ geo: l.geo }]), front: i === 0 }); });
  return { body: build(parts), legs };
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
// len: body length (m, as scaled) for the rock and trunk probes; sprint, burst, hold: how fast it scurries (m/s), how far
// at a go (m) and how long it stops between (s); gait: see motion.js strideOf; neck: see posedMaterial
const CHIPMUNK = { seed: 707, label: 'Least Chipmunk', guide: 'chipmunk', scale: 1.4, hop: 0.035, sitK: 0.9, len: 0.26, sprint: 2.7, burst: [0.5, 1.5], hold: [0.12, 0.7],
  gait: { base: 0.13, gain: 0.085, reach: 0.062, duty: 0.38 }, tailUp: 0.25,
  neck: { uNeck: [0.024, 0.044, 0.03, 0.045], uNeck2: [0.055, 0.034, 0.06, 60], uTrunk: [-0.012, 0.06, 0, 0] },
  where: ({ b, u }, rng) => u > 2.2 && b.canyon < 0.6 && rng.chance(0.3 + b.forest * 0.7),
  tailAt: [0, 0.05, -0.064],
  make() {
    const { body, legs } = rodent({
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
    return { body, tail, legs };
  } };
// bigger, with a coppery head and shoulders and its stripes on the flanks only
export const GROUND_SQUIRREL = { seed: 727, label: 'Golden-mantled Ground Squirrel', guide: 'groundsquirrel', scale: 1.85, hop: 0.035, sitK: 0.9, len: 0.34, sprint: 2.4, burst: [0.7, 2], hold: [0.2, 1.0],
  gait: { base: 0.17, gain: 0.095, reach: 0.082, duty: 0.38 }, tailUp: -0.45,
  neck: { uNeck: [0.026, 0.046, 0.03, 0.045], uNeck2: [0.057, 0.036, 0.06, 60], uTrunk: [-0.012, 0.062, 0, 0] },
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
    const { body, legs } = rodent({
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
    return { body, tail, legs };
  } };
// long ears, big dark eyes, a white powder-puff tail and long hind feet
// freeze: holds stock-still when watched, then bolts with the white tail up (TR-130)
export const COTTONTAIL = { seed: 747, label: 'Desert Cottontail', guide: 'cottontail', scale: 2.4, hop: 0.075, sitK: 0.2, len: 0.42, freeze: true, sprint: 2.2, burst: [0.35, 1.2], hold: [0.3, 1.6], hops: true, dusk: true,
  gait: { base: 0.27, gain: 0.13, reach: 0.105, duty: 0.32 }, tailUp: 0,
  neck: { uNeck: [0.03, 0.055, 0.045, 0.062], uNeck2: [0.076, 0.044, 0.08, 60], uTrunk: [-0.01, 0.07, 0, 0] },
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
    const { body, legs } = rodent({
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
    return { body, tail, legs };
  } };

const threatNow = { r: 0, x: 0, z: 0 };
const FORE = 0.5;    // when in the stride the forefeet touch down (the hind feet at 0)
const PAWS = -0.25; // the forelegs of one sitting up, tucked in
export class Chipmunks {
  constructor(scene, ctx, count = 7, spec = CHIPMUNK) {
    this.ctx = ctx; this.list = []; this.spec = spec;
    // half a body length: the nose and tail probes for rocks and trunks
    this.half = spec.len * 0.5;
    this.ok = (x, z, h) => this.okAt(x, z, h);
    this.pen = (x, z, h) => bodyPen(x, z, h, this.half, 0.1);
    const rng = this.rng = new RNG(spec.seed);
    indexWorld(ctx);
    // the three levels of detail; the merged mesh of each: body and legs (the tail stays apart, it flicks even at
    // rest), and on the far level the tail too, held half up
    const sets = this.sets = levels(() => spec.make());
    sets.forEach((st, i) => {
      const root = new THREE.Group();
      root.add(new THREE.Mesh(st.body));
      if (i === 2) { const tl = new THREE.Mesh(st.tail); tl.position.set(...spec.tailAt); tl.rotation.x = -0.4; root.add(tl); }
      const joints = st.legs.map((l) => { const g = new THREE.Group(); g.position.set(...l.pivot); g.add(new THREE.Mesh(l.geo)); root.add(g); return g; });
      st.whole = bake(root);
      // and sat up on its haunches: the hind feet still flat on the ground under the tipped-up body, the paws held in
      st.legs.forEach((l, k) => { joints[k].rotation.x = l.front ? PAWS : spec.sitK; });
      st.sat = bake(root);
    });
    const { body: geo, tail: tailGeo, legs: legGeos } = sets[0];
    for (let i = 0; i < count; i++) {
      const s = findSpot(rng, (p) => spec.where(p, rng) && clearOfRocks(p.x, p.z, p.g, this.half + 0.03) && !trunkAt(p.x, p.z, this.half + 0.1));
      // its own material, so it can fade on its own (TR-136); all share one shader program
      const { mat, limb, uFade, head, bend } = posedMaterial({ coat: 'fur', rough: 0.85 }, spec.neck);
      const grp = new THREE.Group();
      const body = new THREE.Mesh(geo, mat);
      const tail = new THREE.Mesh(tailGeo, limb); tail.position.set(...spec.tailAt);
      const bodyPivot = new THREE.Group(); bodyPivot.add(body, tail);
      // the legs on their own pivots in the body's frame (so they still sit up with it): a half-bound, the hind feet
      // pushing off together, the fronts reaching out to land one after the other
      const split = [[body, (st) => st.body, false], [tail, (st) => st.tail, true]];
      const hip = new THREE.Vector3();
      const legs = legGeos.map((l, k) => {
        const g = new THREE.Group(); g.position.set(...l.pivot);
        const m = new THREE.Mesh(l.geo, limb); m.userData.noShadow = true; g.add(m);
        g.userData.gait = { off: l.front ? (l.side < 0 ? 0.42 : 0.5) : (l.side < 0 ? 0.02 : -0.02), axis: 'x', len: l.pivot[1], front: l.front, y: l.pivot[1], arch: Math.cos(clamp((l.pivot[2] - spec.neck.uTrunk[0]) / spec.neck.uTrunk[1], -1, 1) * Math.PI / 2) };
        if (!l.front) hip.set(0, l.pivot[1], l.pivot[2]);
        bodyPivot.add(g);
        split.push([m, (st) => st.legs[k].geo, false]);
        return g;
      });
      const whole = new THREE.Mesh(sets[0].whole, mat); whole.visible = false; bodyPivot.add(whole);
      grp.add(bodyPivot);
      grp.scale.setScalar(spec.scale);
      grp.rotation.order = 'YXZ';
      grp.traverse((o) => { o.castShadow = !o.userData.noShadow; });
      scene.add(grp);
      const heading = rng.range(0, 6.28);
      const c = gated({ grp, body: bodyPivot, tail, legs, hip, head, bend, parts: { whole, split }, uFade, x: s.x, z: s.z, home: { ...s }, state: 'idle', timer: rng.range(1, 4), heading, headT: heading, sit: 0, tx: s.x, tz: s.z, tp: 0, tr: 0,
        speed: 0, yawV: 0, cyc: rng.range(0, 1), legAmp: 0, stuck: 0, avoidT: 0, avoidH: 0, cool: 0, flash: 0,
        ...temper(rng), act: 'forage', actT: rng.range(0.5, 3), lookT: heading, lookIn: 0, hy: 0, hp: 0, hr: 0, arch: 0, leg: 1, hold: 0, top: 0, flee: false, zig: 1, zigT: 0, alert: 0, nib: 0, nibT: 0, tailX: -0.4, tailV: 0, flickT: rng.range(1, 6),
        pick: { r: Math.max(0.3, 0.35 * spec.scale / 1.6), label: spec.label, guide: spec.guide, kind: 'chipmunk', sys: this } });
      c.pick.obj = c;
      this.list.push(c);
    }
  }
  pickables() { return listPicks(this.list, this.picks ||= [], (c) => c.grp.visible && c.lv === 'out', (c) => groundAt(c.x, c.z) + 0.1); }
  // somewhere it can stand: dry, in reach of the camera, its body clear of rocks and trunks
  okAt(x, z, h) { return !isWater(x, z) && inView(x, z, 1) && bodyClear(x, z, h, this.half, 0.1); }
  // the way ahead clear for `look` metres
  pathOK(c, h, look) {
    const sh = Math.sin(h), ch = Math.cos(h);
    return this.okAt(c.x + sh * look * 0.5, c.z + ch * look * 0.5, h) && this.okAt(c.x + sh * look, c.z + ch * look, h);
  }
  // a run target around (cx, cz) at about angle a0, d0..d1 away, that it can reach and stand on
  pickTarget(c, cx, cz, a0, spread, d0, d1) {
    for (let k = 0; k < 10; k++) {
      const a = a0 + this.rng.range(-spread, spread), d = this.rng.range(d0, d1);
      const x = clamp(cx + Math.sin(a) * d, -BOUNDS + 1, BOUNDS - 1), z = clamp(cz + Math.cos(a) * d, -BOUNDS + 1, BOUNDS - 1);
      if (this.okAt(x, z, a)) { c.tx = x; c.tz = z; return true; }
    }
    return false;
  }
  // its shelter for the night: the foot of the nearest boulder (a burrow under its edge), else the base of the
  // nearest trunk, else its home spot
  shelterFor(c) {
    let best = null, bd = 8;
    const tryEdge = (cx, cz, R) => {
      const dx = c.home.x - cx, dz = c.home.z - cz, dd = Math.hypot(dx, dz) || 1, ux = dx / dd, uz = dz / dd, h = Math.atan2(-ux, -uz);
      for (let e = 0; e < 1.6; e += 0.1) {
        const x = cx + ux * (R + e), z = cz + uz * (R + e), d = Math.hypot(x - c.home.x, z - c.home.z);
        if (d >= bd) return;
        if (this.okAt(x, z, h)) { best = { x, z }; bd = d; return; }
      }
    };
    const i0 = Math.floor(c.home.x / ROCK_CELL), j0 = Math.floor(c.home.z / ROCK_CELL), seen = new Set();
    for (let i = i0 - 2; i <= i0 + 2; i++) for (let j = j0 - 2; j <= j0 + 2; j++) for (const r of rockGrid.get(i * 4096 + j) || []) {
      if (seen.has(r) || r.r < 0.4 || r.stream) continue;
      seen.add(r);
      tryEdge(r.cx ?? r.x, r.cz ?? r.z, r.r * 0.8);
    }
    if (!best) for (const t of treeGrid.get(Math.floor(c.home.x / TREE_CELL) * 4096 + Math.floor(c.home.z / TREE_CELL)) || []) tryEdge(t.x, t.z, t.r + 0.1);
    return best || { x: c.home.x, z: c.home.z };
  }
  scare(x, z, r) {
    for (const c of this.list) {
      if (c.lv !== 'out' || Math.hypot(c.x - x, c.z - z) >= r) continue;
      this.bolt(c, x, z);
    }
  }
  bolt(c, x, z) {
    const a = Math.atan2(c.x - x, c.z - z);
    if (!this.pickTarget(c, c.x, c.z, a, 0.7, 4, 6)) { c.tx = c.x + Math.sin(a) * 5; c.tz = c.z + Math.cos(a) * 5; }
    c.state = 'run'; c.flee = true; c.top = (this.spec.freeze ? 5 : 4.3) * c.brisk; c.timer = 3.5; c.stuck = 0; c.avoidT = 0;
    c.hold = this.rng.range(0, 0.09); c.leg = 9; c.zigT = this.rng.range(0.15, 0.4); // (the least start before it goes)
    if (this.spec.freeze) { c.flash = 1; c.cool = 6; }
  }
  // set off for (c.tx, c.tz): in short dashes with a stop between, or nosing along at a shuffle
  go(c, top, timer) {
    c.state = 'run'; c.flee = false; c.top = top * c.brisk; c.timer = timer; c.stuck = 0; c.avoidT = 0; c.hold = 0;
    c.leg = this.rng.range(this.spec.burst[0], this.spec.burst[1]);
  }
  settle(c) {
    c.state = 'idle'; c.flee = false; c.timer = this.rng.range(2.5, 8) / c.brisk; c.headT = c.heading; c.stuck = 0; c.yawV = 0;
    this.pickAct(c);
  }
  // what it does with itself while it stays put: mostly noses about for food, with a sit up, a look round or a wash
  pickAct(c) {
    const r = this.rng.next(), wary = c.alert > 0;
    c.act = wary ? 'sit' : r < 0.5 ? 'forage' : r < 0.72 ? 'sit' : r < 0.9 || this.spec.hops ? 'look' : 'groom';
    c.actT = this.rng.range(1.2, 4) * (c.act === 'forage' ? 1.4 : 1) / c.brisk;
  }
  // something nearby (a splash, a boat going by, a line slapping down): it stops and looks, up on its haunches; only
  // right beside it does it run. k 0..1: how startling
  notice(x, z, r, k = 0.5) {
    for (const c of this.list) {
      if (c.lv !== 'out' || c.flee || c.state === 'freeze') continue;
      const d = Math.hypot(c.x - x, c.z - z) * c.bold;
      if (d > r) continue;
      if (d < r * 0.35 * k) { this.bolt(c, x, z); continue; }
      c.alert = this.rng.range(1.2, 3); c.lookT = Math.atan2(x - c.x, z - c.z); c.lookIn = c.alert;
      if (c.state === 'idle') { c.act = 'sit'; c.actT = c.alert; c.timer = Math.max(c.timer, c.alert); } else if (c.state === 'run') c.hold = Math.max(c.hold, c.alert * 0.6);
    }
  }
  // a whistle: up on its haunches to listen
  listen(x, z, r) {
    for (const c of this.list) if (c.lv === 'out' && Math.hypot(c.x - x, c.z - z) < r) { this.settle(c); c.act = 'sit'; c.actT = c.timer = 3; c.alert = 3; c.lookT = Math.atan2(x - c.x, z - c.z); c.lookIn = 2.5; }
  }
  // what is watching a cottontail: the cursor on the ground, or the camera's eye; r is how near, as a fraction of
  // the distance it freezes at (1) -- bolting at about half that
  threat(c, cursor, cam) {
    let r = Infinity, x = 0, z = 0;
    if (cursor && cursor.active) { const d = Math.hypot(cursor.x - c.x, cursor.z - c.z) / 3.5; if (d < r) { r = d; x = cursor.x; z = cursor.z; } }
    if (cam) { const d = Math.hypot(cam.x - c.x, cam.y - groundAt(c.x, c.z), cam.z - c.z) / 7; if (d < r) { r = d; x = cam.x; z = cam.z; } }
    threatNow.r = r; threatNow.x = x; threatNow.z = z;
    return threatNow;
  }
  update(dt, cursor, camPos) {
    const rng = this.rng, t = U.uTime.value, spec = this.spec;
    const cam = camPos !== undefined ? camPos : globalThis.__riffle?.camera?.position;
    drainGrass(this.ctx);
    if (!this.rockChecked && rockGrid.size) {
      // built before the rocks were indexed: move any that landed inside a boulder or a trunk out into the open
      this.rockChecked = true;
      for (const c of this.list) {
        if (!this.okAt(c.x, c.z, c.heading)) {
          const s = findSpot(rng, (p) => spec.where(p, rng) && this.okAt(p.x, p.z, c.heading) && clearOfRocks(p.x, p.z, p.g, this.half + 0.03));
          c.x = c.tx = c.home.x = s.x; c.z = c.tz = c.home.z = s.z;
        }
        c.shelter = this.shelterFor(c);
        grassQ.push([c.home.x, c.home.z, 0.7 * spec.scale, 0.85]);
      }
    }
    // the cottontails keep the hours either side of dark; the others the day. A real downpour sends them all to cover
    const night = U.uNight.value, out = night < (spec.dusk ? 0.8 : 0.55) && U.uSeason.value < 1.7 && U.uRain.value < 0.65;
    // (midday finds a cottontail sitting tight; the low light has it out and about)
    const busy = spec.dusk ? 0.5 + 1.1 * smoothstep(0.02, 0.3, night) : 1;
    for (const c of this.list) {
      const lv = gate(c, out, rng, dt);
      showFade(c);
      if (lv === 'away' || lv === 'wake') continue;
      const active = lv === 'out' || lv === 'wait';
      c.timer -= dt * (c.state === 'idle' ? busy : 1); c.avoidT -= dt; c.cool -= dt; c.alert -= dt; c.lookIn -= dt;
      if (lv === 'home' && c.state !== 'home') {
        const s = c.shelter || c.home;
        this.go(c, 1.7, 9); c.state = 'home'; c.tx = s.x; c.tz = s.z;
      } else if ((lv === 'hide' || lv === 'back') && c.state !== 'idle') this.settle(c);
      if (active) {
        if (cursor && cursor.active && Math.hypot(cursor.x - c.x, cursor.z - c.z) < 1.4 && !c.flee) this.scare(cursor.x, cursor.z, 2);
        // the cottontail's freeze: stock-still while it is watched, then a bolt if the watcher keeps coming, or back to
        // its business if not (and it won't freeze again for a few seconds)
        if (spec.freeze) {
          const th = this.threat(c, cursor, cam);
          if (c.state === 'freeze') {
            if (th.r < 0.55 || (c.timer < 0 && th.r < c.freezeR - 0.12)) this.bolt(c, th.x, th.z);
            else if (c.timer < 0) { this.settle(c); c.cool = rng.range(6, 10); }
          } else if (th.r < 1 && c.flash <= 0 && c.cool <= 0) { c.state = 'freeze'; c.flee = false; c.timer = rng.range(1.0, 2.2); c.freezeR = th.r; c.headT = c.lookT = c.heading; }
        }
      }
      let moved = 0, sitT = 0, headP = 0, headR = 0, archT = 0, tailT = -0.45, wash = 0;
      const h0 = c.heading;
      if (c.state === 'idle') {
        c.speed = approach(c.speed, 0, 14, 20, dt);
        c.actT -= dt;
        if (c.actT < 0) this.pickAct(c);
        sitT = c.act === 'sit' || c.act === 'groom' ? 1 : 0;
        // the eyes go first: the head comes round, and the feet only follow if that is not far enough
        if (c.lookIn < 0) { c.lookIn = rng.range(0.5, 2.4) / c.brisk; c.lookT = c.heading + rng.range(-1.2, 1.2) * (c.act === 'forage' ? 0.5 : 1); }
        if (Math.abs(wrapAngle(c.lookT - c.heading)) > 0.85) c.headT = c.lookT;
        this.turn(c, 5 * c.brisk, 40, dt);
        if (c.act === 'forage') {
          // nose down, working at something in quick little bouts
          c.nibT -= dt;
          if (c.nibT < 0) { c.nib = c.nib ? 0 : 1; c.nibT = c.nib ? rng.range(0.4, 1.3) : rng.range(0.25, 0.9); }
          headP = -0.5 + (c.nib ? 0.07 * Math.sin((t + c.beat) * 21 * c.brisk) : 0.16); archT = 0.0025;
        } else if (c.act === 'groom') {
          wash = 1; headP = -0.35 + 0.12 * Math.sin((t + c.beat) * 9); headR = 0.25 * Math.sin((t + c.beat) * 2.3);
        } else headP = c.alert > 0 ? 0.12 : 0.04;
        if (c.timer < 0 && active) {
          // off again: a trip of dashes to somewhere else about its patch, or just a shuffle to the next mouthful
          if (rng.chance(0.4)) { if (this.pickTarget(c, c.x, c.z, c.heading, 1.4, 0.2, 0.6)) this.go(c, 0.55, 2.5); else c.timer = 1; }
          else if (this.pickTarget(c, c.home.x, c.home.z, rng.range(0, 6.28), Math.PI, 1.5, 4.5)) this.go(c, spec.sprint, 7);
          else c.timer = rng.range(1, 3);
        }
      } else if (c.state === 'freeze') {
        // crouched low, ears and tail still; not even turning its head
        c.speed = 0; c.yawV = 0; tailT = -0.25;
      } else {
        const dx = c.tx - c.x, dz = c.tz - c.z, d = Math.hypot(dx, dz);
        let want = Math.atan2(dx, dz);
        // jinking from side to side with something after it
        if (c.flee && d > 1.5) { if ((c.zigT -= dt) < 0) { c.zig = -c.zig; c.zigT = rng.range(0.22, 0.5); } want += c.zig * 0.45; }
        // round any boulder or trunk in the way: hold a clear line a moment once one is found
        if (c.avoidT <= 0) {
          const h = steer(this, c, want, Math.min(d, 0.6));
          if (h === null) c.stuck += dt;
          else { c.headT = h; if (h !== want) { c.avoidH = h; c.avoidT = 0.3; } }
        } else c.headT = c.avoidH;
        c.lookT = c.headT;
        // stopped between dashes: head up, looking about
        let top = 0;
        if (c.hold > 0) {
          c.hold -= dt; headP = 0.1;
          if (!c.flee) c.lookT = c.heading + 0.7 * Math.sin((t + c.beat) * 1.7);
          if (c.hold <= 0) c.leg = c.flee ? 9 : rng.range(spec.burst[0], spec.burst[1]);
        } else {
          // get going hard, and ease up in time to stop where the dash (or the trip) ends; never faster than it can turn
          const face = Math.max(0, Math.cos(angleDiff(c.heading, c.headT)));
          top = stopSpeed(Math.min(d, c.leg) + 0.02, 11, c.top) * (0.06 + 0.94 * face * face);
          if (c.leg < 0.03 && !c.flee) c.hold = rng.range(spec.hold[0], spec.hold[1]) / c.brisk;
        }
        this.turn(c, c.flee ? 10 : 6, c.flee ? 110 : 60, dt);
        c.speed = approach(c.speed, top, c.flee ? 20 : 12, 26, dt);
        // a hop at a time, a rabbit surges as it pushes off and gathers as it lands (flat out, it hardly shows)
        const surge = spec.hops ? 1 + (0.5 - 0.35 * Math.min(1, c.speed / 4)) * Math.cos((c.cyc - 0.3) * Math.PI * 2) : 1;
        const step = Math.min(d, c.speed * surge * dt), nx = c.x + Math.sin(c.heading) * step, nz = c.z + Math.cos(c.heading) * step;
        if (step > 0) {
          if (mayMove(this.ok, this.pen, c.x, c.z, c.heading, nx, nz, c.heading)) { c.x = nx; c.z = nz; moved = step; c.leg -= step; c.stuck = Math.max(0, c.stuck - dt); }
          else { c.stuck += dt; c.avoidT = 0; c.speed *= 0.5; }
        }
        tailT = c.flash > 0 ? 1.15 : spec.tailUp; // (the white powder-puff up and showing; a chipmunk's held straight up)
        const there = d < 0.1 || (c.state === 'home' && d < 0.35);
        if (there || c.timer < 0 || c.stuck > 0.8) {
          if (c.state === 'home') c.lv = 'hide';
          this.settle(c);
        }
      }
      if (!c.flee) c.flash = Math.max(0, c.flash - dt);
      c.tail.scale.setScalar(1 + 0.15 * Math.min(1, c.flash * 2));
      // the legs: the gait's phase runs with the ground covered (and the feet shuffle round when it turns on the
      // spot), each foot going back under it just as fast as it goes forward while it is down
      const v = moved / Math.max(dt, 1e-4), G = strideOf(spec.gait, v, gaitNow), round = Math.abs(wrapAngle(c.heading - h0)) * spec.len * 0.35;
      c.cyc += (moved + round) / G.stride; if (c.cyc > 1e4) c.cyc -= 1e4;
      c.legAmp = follow(c.legAmp, Math.min(1, (v + round / Math.max(dt, 1e-4)) / 0.2), 0.045, dt);
      strideLegs(c.legs, c.cyc, G.sweep / spec.scale, G.duty, c.legAmp);
      // the bound: off the hind feet nose up, over, and down on the fronts, the back rounding as the hind feet come
      // through and stretching as they push
      // (in the air from when the hind feet leave to when the fronts touch, as high as that time allows)
      const p = c.cyc * Math.PI * 2, go = c.legAmp * smoothstep(0.1, 1.6, v), q = c.cyc % 1, off = G.duty * 0.95, on = FORE - 0.02;
      const s1 = (q - off) / (on - off), s2 = (q - FORE - G.duty) / (1 - FORE - G.duty), T = (on - off) * G.stride / Math.max(v, 0.2);
      const hopY = c.legAmp * smoothstep(0.05, 0.3, v) * Math.min(spec.hop, Math.max(1.5 * T * T, spec.hop * 0.4 * go)) * (s1 > 0 && s1 < 1 ? Math.sin(Math.PI * s1) : s2 > 0 ? 0.35 * Math.sin(Math.PI * s2) : 0), nod = 0.16 * go * Math.sin(p + 0.2);
      archT -= 0.006 * go * Math.cos(p - 1.2);
      c.sit = follow(c.sit, sitT, sitT > c.sit ? 0.12 : 0.07, dt);
      c.hp = follow(c.hp, headP - c.sit * spec.sitK * 0.75 - nod * 0.8, 0.07, dt); c.hr = follow(c.hr, headR, 0.12, dt);
      c.arch = go > 0.02 ? archT : follow(c.arch, archT, 0.1, dt);
      leadHead(c, c.heading, c.lookT, 1.05, c.alert > 0 ? 0.06 : 0.1, dt);
      c.head.set(c.hy, c.hp, c.hr, c.arch);
      c.bend.z = clamp(c.yawV * 0.5, -3, 3);
      // the tail on a loose spring: it lags the body, and flicks now and then
      if ((c.flickT -= dt) < 0) { c.flickT = c.alert > 0 ? rng.range(0.25, 0.7) : rng.range(1.5, 7); if (c.state !== 'freeze') c.tailV += rng.range(6, 12); }
      c.tailV += ((tailT - c.tailX) * 160 - c.tailV * 13) * dt; c.tailX += c.tailV * dt;
      c.tail.rotation.x = c.tailX + 0.12 * go * Math.sin(p - 1);
      c.tail.position.y = spec.tailAt[1];
      // sat up, it tips back about its hips with the hind feet left flat on the ground
      const tip = -(c.sit * spec.sitK + nod), sn = Math.sin(tip), cs = Math.cos(tip), hy = c.hip.y, hz = c.hip.z;
      c.body.rotation.x = tip;
      c.body.position.set(0, hy - (hy * cs - hz * sn), hz - (hy * sn + hz * cs));
      for (const l of c.legs) {
        const g = l.userData.gait;
        l.position.y = g.y + c.arch * g.arch;
        l.rotation.x += g.front ? PAWS * c.sit + (wash ? wash * c.sit * (-0.5 + 0.25 * Math.sin((t + c.beat) * 17)) : 0) : c.sit * spec.sitK;
      }
      const g = groundAt(c.x, c.z);
      groundTilt(c, c.x, c.z, c.heading, 0.35, dt);
      c.grp.position.set(c.x, g + hopY - (c.state === 'freeze' ? 0.004 * spec.scale : 0), c.z);
      c.grp.rotation.set(-c.tp, c.heading, c.tr - clamp(c.yawV * v * 0.02, -0.2, 0.2));
      const still = c.legAmp < 0.02 && !wash && (c.sit < 0.03 || c.sit > 0.97);
      applyLod(c, this.sets, still, spec.len, c.sit > 0.5 ? 'sat' : 'whole');
    }
  }
  // come round toward headT (see motion.js steerYaw), but never swing the nose or tail into a rock or a trunk
  turn(c, rate, acc, dt) {
    const h = steerYaw(c, c.heading, c.headT, rate, acc, dt);
    if (h === c.heading) return;
    if (this.pen(c.x, c.z, h) <= Math.max(0, this.pen(c.x, c.z, c.heading))) c.heading = h; else c.yawV = 0;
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
// len: snout to tail tip (m, as scaled), for the rock probes; sprint, run, wait: a dash's speed (m/s), its
// length (m) and the freeze after it (s); forage: a whiptail is never still for long, nosing along in fits and starts
const LIZARD = { seed: 5151, label: 'Sagebrush Lizard', guide: 'lizard', scale: 1.35, tail: 1, rocks: 0.7, dash: 0.75, len: 0.32, sprint: 3, run: [0.25, 1.1], wait: [0.25, 1.4], color: lizardSage, lid: [0.4, 0.34, 0.25] };
export const WHIPTAIL = { seed: 5353, label: 'Western Whiptail', guide: 'whiptail', scale: 1.6, tail: 1.6, rocks: 0.15, dash: 0.85, len: 0.45, sprint: 1.7, run: [0.12, 0.7], wait: [0.12, 0.6], forage: true, color: lizardWhip, lid: [0.3, 0.26, 0.2] };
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
  // the legs apart from the body, hinged at the shoulder and hip, to sweep fore and aft in a sprawling trot (TR-123)
  const leg = (pts, rr, front) => legPair(pts, rr, { c: sand, rad: 7 }).map((l) => ({ ...l, geo: build([{ geo: l.geo }]), front }));
  return {
    body: build([{ geo: skin }, ...eyes(0.0089, 0.0165, 0.064, 0.0021, [0.02, 0.016, 0.01], spec.lid, 1.45)]),
    legs: [...leg([[0.011, 0.013, 0.03], [0.024, 0.013, 0.027], [0.029, 0.004, 0.036], [0.035, 0.0015, 0.042]], [0.0038, 0.003, 0.0024, 0.0013], true),
      ...leg([[0.011, 0.012, -0.028], [0.028, 0.014, -0.02], [0.033, 0.004, -0.036], [0.044, 0.0015, -0.047]], [0.0048, 0.0034, 0.0026, 0.0013], false)],
  };
}

const LIZARD_NECK = { uNeck: [0.034, 0.052, -2, -1], uNeck2: [0.014, 0.042, 0.017, 46], uTrunk: [0, 0.06, -0.02, 11] };
const LIZARD_GAIT = { base: 0.09, gain: 0.075, reach: 0.045, duty: 0.6 };
// how high the chest is, k = 0..1 through a bout of push-ups
const PUSHES = [[0.02, 0.2, 1], [0.24, 0.12, 0.5], [0.38, 0.12, 0.55], [0.6, 0.2, 1], [0.84, 0.12, 0.4]];
function pushUp(k) {
  for (let i = 0; i < PUSHES.length; i++) { const p = PUSHES[i], s = (k - p[0]) / p[1]; if (s > 0 && s < 1) return p[2] * Math.sin(Math.PI * s) ** 2; }
  return 0;
}

export class Lizards {
  constructor(scene, ctx, rocks, count = 6, spec = LIZARD) {
    this.ctx = ctx; this.list = []; this.spec = spec;
    const rng = this.rng = new RNG(spec.seed);
    // three levels of detail, each with the body and legs merged at rest (the still and far mesh)
    const sets = this.sets = levels(() => lizardGeo(spec));
    for (const st of sets) {
      const root = new THREE.Group();
      root.add(new THREE.Mesh(st.body));
      for (const l of st.legs) { const g = new THREE.Group(); g.position.set(...l.pivot); g.add(new THREE.Mesh(l.geo)); root.add(g); }
      st.whole = bake(root);
    }
    const { body: geo, legs: legGeos } = sets[0];
    // (both kinds know where the other is: no two on one stone)
    const kin = this.kin = ctx.lizardKin ||= []; kin.push(this.list);
    // index the rocks, so a dashing lizard climbs over any rock in its way instead of through it
    indexRocks(rocks);
    indexWorld(ctx);
    // basking rocks inside the camera's reach only (no lizard should live where nobody can see it)
    const basking = rocks.filter((r) => r.kind === 0 && !r.stream && r.r > 0.8 && !r.hoodoo && inView(r.cx ?? r.x, r.cz ?? r.z, 4) && !trunkAt(r.cx ?? r.x, r.cz ?? r.z, 0.3));
    const half = spec.len * 0.5;
    for (let i = 0; i < count; i++) {
      let s;
      if (basking.length && rng.chance(spec.rocks)) {         let r = null;
        for (let k = 0; k < 24 && !r; k++) { const q = basking[rng.int(0, basking.length - 1)]; if (roomFor(kin, q.cx, q.cz, 1.2)) r = q; }
        if (r) s = { x: r.cx, z: r.cz, rock: r };
      }
      if (!s) {
        const p = findSpot(rng, ({ x, z, g, b, u }) => b.canyon > 0.5 && u > 3 && roomFor(kin, x, z, 1.2) && clearOfRocks(x, z, g, half + 0.03) && !trunkAt(x, z, half + 0.1));
        s = { ...p };
        grassQ.push([s.x, s.z, 0.9, 0.7]); // an open patch of ground to run out on
      }
      const { mat, limb, uFade, head, bend } = posedMaterial({ coat: 'scales', rough: 0.6 }, LIZARD_NECK);
      // grp (place and lie) > rig (the push-up, and the body's sway with the stride) > body, and the four leg pivots
      const grp = new THREE.Group(), rig = new THREE.Group();
      const body = new THREE.Mesh(geo, mat);
      rig.add(body);
      const split = [[body, (st) => st.body, false]];
      const legs = legGeos.map((l, k) => {
        const g = new THREE.Group(); g.position.set(...l.pivot);
        const m = new THREE.Mesh(l.geo, limb); m.userData.noShadow = true; g.add(m);
        split.push([m, (st) => st.legs[k].geo, false]);
        // a diagonal trot: right fore with left hind, then left fore with right hind
        g.userData.gait = { off: (l.front === (l.side > 0)) ? 0 : 0.5, axis: 'y', len: l.front ? 0.022 : 0.03, side: l.side, lift: 0.4 };
        g.userData.front = l.front; g.userData.side = l.side;
        rig.add(g);
        return g;
      });
      const whole = new THREE.Mesh(sets[0].whole, mat); whole.visible = false; rig.add(whole);
      grp.add(rig);
      grp.scale.setScalar(spec.scale);
      grp.rotation.order = 'YXZ';
      grp.traverse((o) => { o.castShadow = !o.userData.noShadow; });
      scene.add(grp);
      const heading = rng.range(0, 6.28);
      const L = gated({ grp, rig, legs, head, bend, parts: { whole, split }, uFade, x: s.x, z: s.z, y: 0, rock: s.rock, home: { x: s.x, z: s.z }, heading, headT: heading, state: 'bask', timer: rng.range(2, 6), push: 0, tp: 0, tr: 0, climb: 0, cyc: rng.range(0, 1), legAmp: 0,
        ...temper(rng), speed: 0, yawV: 0, leg: 0, hold: 0, runs: 0, top: 0, flee: false, lookT: heading, lookIn: rng.range(0.5, 3), hy: 0, hp: 0, hr: 0, tilt: 0, alert: 0, wave: 0,
        pick: { r: 0.35, label: spec.label, guide: spec.guide, kind: 'lizard', sys: this } });
      L.y = this.bodyY(L.x, L.z, heading);
      L.pick.obj = L;
      this.list.push(L);
    }
  }
  // the top of the ground or of any dry rock at (x, z)
  surfaceAt(x, z) { return Math.max(groundAt(x, z), rockTop(x, z)); }
  surfaceY(L) { return this.surfaceAt(L.x, L.z); }
  // where the body rides: on the surface under its middle, raised if the snout or the tail would poke into a rise
  // steeper than the body's own (eased, clamped) pitch tp can follow (and by no more than a few cm of that pitch,
  // so neither end ever sinks into a rock)
  bodyY(x, z, h, tp = 0) {
    const r = this.spec.len * 0.5, sh = Math.sin(h), ch = Math.cos(h), t = Math.tan(tp) * r;
    return Math.max(this.surfaceAt(x, z), this.surfaceAt(x + sh * r, z + ch * r) - Math.min(0.03, t), this.surfaceAt(x - sh * r, z - ch * r) + Math.max(-0.03, t));
  }
  // nose, middle and tail clear of tree trunks
  clearOfTrunks(x, z, h) {
    const r = this.spec.len * 0.5, sh = Math.sin(h) * r, ch = Math.cos(h) * r;
    return !trunkAt(x, z, 0.05) && !trunkAt(x + sh, z + ch, 0.05) && !trunkAt(x - sh, z - ch, 0.05);
  }
  // A heading back toward home when the lizard has strayed: off its basking rock, or more than ~6 m from its spot
  homeward(L) {
    const dx = L.home.x - L.x, dz = L.home.z - L.z, d = Math.hypot(dx, dz);
    const far = L.rock ? Math.max(1.2, L.rock.r * 0.9) : 6;
    return d > far ? Math.atan2(dx, dz) + this.rng.range(-0.5, 0.5) : null;
  }
  pickables() { return listPicks(this.list, this.picks ||= [], (l) => l.grp.visible && l.lv === 'out', (l) => l.y + 0.05); }
  scare(x, z, r) {
    for (const L of this.list) if (L.lv === 'out' && Math.hypot(L.x - x, L.z - z) < r) {
      this.go(L, Math.atan2(L.x - x, L.z - z) + (Math.random() - 0.5), 1, 4.2, true); L.leg = 1.6 + Math.random() * 1.2;
    }
  }
  // a run of short dashes along a heading, dead still between them
  go(L, h, runs, top, flee = false) {
    L.state = 'dash'; L.headT = h; L.runs = runs; L.top = top * L.brisk; L.flee = flee; L.hold = flee ? this.rng.range(0, 0.08) : 0; L.timer = 4;
    L.leg = this.rng.range(this.spec.run[0], this.spec.run[1]);
  }
  settle(L) { L.state = 'bask'; L.flee = false; L.runs = 0; L.timer = this.rng.range(2, 6) / L.brisk; L.headT = L.heading; }
  // something close by: it goes flat and cocks its head at it; right beside it, it is off
  notice(x, z, r, k = 0.5) {
    for (const L of this.list) {
      if (L.lv !== 'out' || L.flee) continue;
      const d = Math.hypot(L.x - x, L.z - z) * L.bold;
      if (d > r * 0.8) continue;
      if (d < r * 0.3 * k) { this.go(L, Math.atan2(L.x - x, L.z - z) + this.rng.range(-0.5, 0.5), 1, 3.6, true); continue; }
      L.alert = L.lookIn = this.rng.range(1.2, 3); L.lookT = Math.atan2(x - L.x, z - L.z); L.push = 0;
      if (L.state === 'bask') L.timer = Math.max(L.timer, L.alert); else L.hold = Math.max(L.hold, L.alert * 0.7);
    }
  }
  update(dt, cursor) {
    const rng = this.rng, spec = this.spec, t = U.uTime.value;
    drainGrass(this.ctx);
    const out = U.uNight.value < 0.4 && U.uRain.value < 0.5 && U.uSeason.value < 1.6;
    for (const L of this.list) {
      const lv = gate(L, out, rng, dt);
      showFade(L);
      if (lv === 'away' || lv === 'wake') continue;
      L.timer -= dt; L.alert -= dt; L.lookIn -= dt;
      if (lv === 'home' && L.state !== 'home') { L.state = 'home'; L.timer = 8; L.flee = false; L.hold = 0; L.top = 1.9; L.leg = rng.range(spec.run[0], spec.run[1]); }
      else if ((lv === 'hide' || lv === 'back') && L.state !== 'bask') this.settle(L);
      if ((lv === 'out' || lv === 'wait') && cursor && cursor.active && Math.hypot(cursor.x - L.x, cursor.z - L.z) < 1.2 && L.state !== 'dash') this.scare(cursor.x, cursor.z, 2);
      let climbing = false, riseTo = -Infinity, moved = 0, headP = 0.05, tiltT = 0;
      const h0 = L.heading;
      if (L.state === 'bask') {
        L.speed = approach(L.speed, 0, 20, 26, dt);
        if (L.timer < 0 && lv === 'out') {
          const r = rng.next();
          if (r < 0.4) { L.push = 1; L.timer = rng.range(2, 6); this.ctx.onEvent && this.ctx.onEvent('pushup', L); }
          else if (r < spec.dash) this.go(L, this.homeward(L) ?? L.heading + rng.range(-1.5, 1.5), rng.int(1, spec.forage ? 5 : 2), spec.sprint);
          else {
            // shift round to lie broadside to the sun
            const S = U.uSunDir && U.uSunDir.value, side = Math.atan2(S ? S.x : 0, S ? S.z : 1) + Math.PI / 2;
            L.headT = Math.abs(wrapAngle(side - L.heading)) < Math.PI / 2 ? side : side + Math.PI;
            L.timer = rng.range(3, 7);
          }
        }
        // mostly not a muscle moves; then the head snaps round and cocks over to look
        if (L.lookIn < 0) { L.lookIn = rng.range(0.8, 4); L.lookT = L.heading + (rng.chance(0.4) ? 0 : rng.range(-0.8, 0.8)); L.tilt = rng.chance(0.4) ? rng.range(-0.4, 0.4) : 0; }
        tiltT = L.tilt; headP = L.push > 0 ? 0 : 0.12;
        L.push = Math.max(0, L.push - dt * 0.6);
        riseTo = this.turn(L, 3, 30, dt);
      } else {
        // a quick pivot, then the dash (home at a steadier scurry); no running sideways or backwards while still turning
        const home = L.state === 'home';
        let left = Infinity;
        if (home) {
          const dx = L.home.x - L.x, dz = L.home.z - L.z;
          left = Math.hypot(dx, dz); L.headT = Math.atan2(dx, dz);
          if (left < 0.3 || L.timer < 0) { L.lv = 'hide'; this.settle(L); }
        }
        L.lookT = L.headT; L.lookIn = 0.4;
        let top = 0;
        if (L.hold > 0) {
          L.hold -= dt; headP = 0.14; tiltT = L.tilt;
          if (L.alert > 0) L.lookT = L.heading + L.hy; // (still watching whatever it was)
          if (L.hold <= 0) { L.leg = rng.range(spec.run[0], spec.run[1]); if (!home) L.headT = this.homeward(L) ?? L.heading + rng.range(-0.8, 0.8); }
        } else {
          riseTo = this.turn(L, L.flee ? 11 : 8, 120, dt);
          const err = Math.abs(angleDiff(L.heading, L.headT)), go = Math.max(0, Math.cos(err)) ** 2;
          top = stopSpeed(Math.min(L.leg, left) + 0.015, 14, L.top) * go;
          if (L.leg < 0.03) {
            // stopped dead: that's it, or it's a freeze before the next dash
            if (home || --L.runs > 0) { L.hold = rng.range(spec.wait[0], spec.wait[1]) / L.brisk; L.tilt = rng.chance(0.5) ? rng.range(-0.45, 0.45) : 0; }
            else this.settle(L);
          }
        }
        L.speed = approach(L.speed, top, L.flee ? 34 : 22, 40, dt);
        const err = Math.abs(angleDiff(L.heading, L.headT)), step = L.speed * dt;
        const nx = L.x + Math.sin(L.heading) * step, nz = L.z + Math.cos(L.heading) * step;
        if (step <= 0) { /* still */ }
        else if (isWater(nx, nz) || !inView(nx, nz, 1)) {
          // the water's edge (or the edge of the valley): turn about once, not every frame
          L.speed = 0; if (err < 0.4) L.headT = L.heading + Math.PI + rng.range(-0.5, 0.5);
        } else if (!this.clearOfTrunks(nx, nz, L.heading)) {
          // a tree trunk: veer off round it
          L.speed = 0; if (err < 0.4) L.headT = L.heading + (rng.chance(0.5) ? 1.2 : -1.2);
        } else {
          const sN = this.bodyY(nx, nz, L.heading, L.tp);
          // a rock face ahead: hold there and scramble up it before moving on, rather than popping onto the top
          if (sN - L.y > 0.05) { riseTo = Math.max(riseTo, sN); L.timer = Math.max(L.timer, 0.08); } else { L.x = nx; L.z = nz; moved = step; L.leg -= step; }
        }
        if (L.timer < 0 && !home && L.state === 'dash') this.settle(L);
      }
      // height: small steps are followed at once, a rise is climbed at about 5 m/s (a 1.4 m boulder in ~0.3 s), and
      // a drop off a rock edge is a short hop down (~0.2 s); never an instant jump
      const sy = Math.max(this.bodyY(L.x, L.z, L.heading, L.tp), riseTo);
      if (sy - L.y > 0.05) { L.y = Math.min(sy, L.y + 5 * dt); climbing = sy - L.y > 0.02; }
      else if (sy >= L.y) L.y = sy;
      else L.y += (sy - L.y) * (1 - Math.exp(-dt / 0.07));
      L.climb += ((climbing ? 1 : 0) - L.climb) * Math.min(1, dt * 14);
      // the legs trot in step with the ground covered (the feet scrabble when it climbs, or turns on the spot), and the
      // whole frame snakes with them: hips and shoulders swinging against each other, a wave running off down the tail
      const v = moved / Math.max(dt, 1e-4), G = strideOf(LIZARD_GAIT, v, gaitNow);
      const extra = Math.abs(wrapAngle(L.heading - h0)) * spec.len * 0.3 + (climbing ? 1.5 * dt : 0), vv = v + extra / Math.max(dt, 1e-4);
      L.cyc += (moved + extra) / G.stride; if (L.cyc > 1e4) L.cyc -= 1e4;
      L.legAmp = follow(L.legAmp, Math.min(1, vv / 0.25), 0.04, dt);
      strideLegs(L.legs, L.cyc, G.sweep / spec.scale, G.duty, L.legAmp);
      const ph = L.cyc * Math.PI * 2;
      L.wave = follow(L.wave, 0.0085 * Math.min(1, vv / 1.4), 0.05, dt);
      L.rig.rotation.y = Math.sin(ph) * 0.13 * Math.min(1, vv / 1.2) * L.legAmp;
      L.bend.set(L.wave, ph + 1.2, clamp(L.yawV * 0.9, -9, 9), 0);
      // the push-up: the forelegs straighten and lift the chest, the hind legs brace; the feet stay down. A signal, not
      // a pump: a deep one, a couple of shallow, a deep one, with a beat between
      const pp = L.push > 0 ? pushUp(1 - L.push) : 0;
      L.rig.position.y = 0.0045 * pp;
      L.rig.rotation.x = -0.24 * pp;
      if (pp > 0) for (const g of L.legs) g.rotation.z -= g.userData.side * (g.userData.front ? 0.8 : 0.2) * pp;
      L.hp = follow(L.hp, headP + 0.12 * pp, 0.05, dt); L.hr = follow(L.hr, tiltT, 0.05, dt);
      leadHead(L, L.heading, L.lookT, 0.75, 0.045, dt);
      // (nosing from side to side as it forages)
      L.head.set(L.hy - L.rig.rotation.y * 0.8 + (spec.forage && L.state === 'dash' ? 0.12 * Math.sin((t + L.beat) * 7) : 0), L.hp, L.hr, 0);
      // lie along the rock or ground underfoot: pitched from snout to tail base, rolled across the shoulders
      const sh = Math.sin(L.heading), ch = Math.cos(L.heading), k = spec.scale, rn = 0.09 * k, rt = 0.1 * k, w = 0.03 * k;
      easeTilt(L, (this.surfaceAt(L.x + sh * rn, L.z + ch * rn) - this.surfaceAt(L.x - sh * rt, L.z - ch * rt)) / (rn + rt),
        (this.surfaceAt(L.x + ch * w, L.z - sh * w) - this.surfaceAt(L.x - ch * w, L.z + sh * w)) / (2 * w), 0.6, dt, 10);
      L.grp.position.set(L.x, L.y, L.z);
      L.grp.rotation.set(-(L.tp + L.climb * 1.1), L.heading, L.tr);
      applyLod(L, this.sets, L.legAmp < 0.02 && pp === 0, spec.len);
    }
  }
  // come round toward headT without sweeping the tail into a trunk, or into a rock it would have to climb
  // first: then it climbs (the height to rise to is returned) and turns once up
  turn(L, rate, acc, dt) {
    const h = steerYaw(L, L.heading, L.headT, rate, acc, dt);
    if (h === L.heading) return -Infinity;
    if (!this.clearOfTrunks(L.x, L.z, h)) { L.yawV = 0; return -Infinity; }
    const need = this.bodyY(L.x, L.z, h, L.tp);
    if (need - L.y > 0.03) { L.yawV = 0; return need; }
    L.heading = h;
    return -Infinity;
  }
}

// ---------------- Frogs (and toads) ----------------
// Sitting up on the bank: the body tilted up at the front, the hind legs folded in a Z beside it, bulging eyes.
// scale: chorus frogs are tiny (~3 cm); these are brought down toward the other small animals' 1.5-2.5x (TR-030),
// a little larger for the frog so it can still be found on the bank
const FROG = { seed: 6161, label: 'Boreal Chorus Frog', guide: 'frog', call: 'chorusfrog', gap: [1.5, 6], scale: 1.1, toad: false };
export const TOAD = { seed: 6363, label: 'Woodhouse’s Toad', guide: 'toad', call: 'toad', gap: [6, 20], scale: 2.1, toad: true };
// leap 0: sat with the hind legs folded; 1: stretched out behind it, forelegs laid back, as it flies
function frogGeo(spec, leap = 0) {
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
  if (leap) [[0.014, 0.02, -0.03], [0.024, 0.02, -0.056], [0.021, 0.017, -0.084], [0.024, 0.013, -0.104], [0.026, 0.01, -0.122]].forEach((q, k) => { hind[k][0] = q[0] * W; hind[k][1] = q[1] + dy; hind[k][2] = -0.03 + (q[2] + 0.03) * legK; });
  parts.push(...pair(limb(hind, [0.0085, 0.0062, 0.0045, 0.0032, 0.0022].map((r) => r * lr), { color: legColor, rad: 10 })));
  const toes = (f, spread) => { for (const [dx, dz] of spread) parts.push(...pair(limb([f, [f[0] + dx, 0.0015, f[2] + dz]], [0.0018 * lr, 0.0012 * lr], { c: legC, rad: 5 }))); };
  toes(hind[4], leap ? [[0.004, -0.01], [0.0, -0.013], [-0.003, -0.011]] : [[0.009, 0.006], [0.005, 0.011], [0.0, 0.012]]);
  // forelegs: upper arm, forearm bent at the elbow, and a hand of splayed fingers
  const fore = [[0.016 * W, 0.025 + dy, 0.018], [0.025 * W, 0.016 + dy * 0.7, 0.016], [0.022 * W, 0.006, 0.027], [0.024 * W, 0.002, 0.034]];
  if (leap) [[0.016 * W, 0.025 + dy, 0.018], [0.023 * W, 0.017 + dy, 0.006], [0.022 * W, 0.014 + dy, -0.006], [0.021 * W, 0.012 + dy, -0.014]].forEach((q, k) => { fore[k] = q; });
  parts.push(...pair(limb(fore, [0.005, 0.0042, 0.0032, 0.0022].map((r) => r * lr), { color: legColor, rad: 9 })));
  toes(fore[3], leap ? [[0.003, -0.005], [0.0, -0.007], [-0.002, -0.005]] : [[0.006, 0.004], [0.002, 0.007], [-0.003, 0.006]]);
  // eyes: dark bronze, set on the sides of the head, with a dark horizontal pupil on the outer face
  const ex = (toad ? 0.016 : 0.0146) * W, ey = (toad ? 0.0425 : 0.0432) + dy;
  for (const s of [1, -1]) {
    parts.push({ p: [s * ex, ey, 0.034], s: [0.0056, 0.0054, 0.0058], c: toad ? [0.2, 0.15, 0.07] : [0.21, 0.16, 0.07], seg: 12 });
    parts.push({ p: [s * (ex + 0.0049), ey + 0.0004, 0.0352], s: [0.0009, 0.0019, 0.0034], r: [0, s * 0.35, 0], c: [0.01, 0.01, 0.01], seg: 10 });
    parts.push({ p: [s * (ex + 0.0036), ey + 0.0027, 0.0357], s: [0.0009, 0.0009, 0.0009], c: [0.42, 0.42, 0.4], seg: 6 }); // catch-light
  }
  // the toad's parotoid glands: long raised kidneys behind each eye, a touch paler than the skin
  if (toad) for (const s of [1, -1]) parts.push({ p: [s * 0.0165, 0.0415 + dy, 0.0145], s: [0.0062, 0.0042, 0.012], r: [0.12, s * 0.28, 0], c: [0.3, 0.23, 0.13], seg: 10 });
  // the throat (and vocal sac), its own part hung under the chin at throatAt: it pulses as the frog breathes and
  // swells to a bubble when it calls (TR-129); at rest it barely shows below the jaw
  const throat = build([{ p: [0, 0, 0], s: [0.0105 * W, 0.005, 0.011], c: toad ? [0.46, 0.42, 0.32] : [0.55, 0.5, 0.34], seg: 12 }]);
  return { body: build(parts), throat, throatAt: [0, 0.0265 + dy, 0.035] };
}

// each vertex's way from the sitting pose to the leaping one (the two are built alike, vertex for vertex)
function frogParts(spec) {
  const sat = frogGeo(spec), g = frogGeo(spec, 1).body;
  const way = (k) => { const a = sat.body.attributes[k].array, b = g.attributes[k].array, d = new Float32Array(a.length); for (let i = 0; i < d.length; i++) d[i] = b[i] - a[i]; return new THREE.BufferAttribute(d, 3); };
  sat.leap = way('position'); sat.leapN = way('normal');
  g.dispose();
  return sat;
}
const FROG_NECK = { uNeck: [9, 10, -2, -1], uNeck2: [0, 0, 1, 1], uTrunk: [0, 1, 0, 0] }; // (no neck to speak of)
export const FROG_ROOM = 0.6; // m: no two frogs or toads settle nearer than this

export class Frogs {
  constructor(scene, ctx, count = 7, spec = FROG) {
    this.ctx = ctx; this.list = []; this.spec = spec;
    const rng = this.rng = new RNG(spec.seed);
    indexWorld(ctx);
    // three levels of detail, each with the throat at rest merged into the body (the still and far mesh)
    const sets = this.sets = levels(() => frogParts(spec));
    for (const st of sets) {
      const root = new THREE.Group(), th = new THREE.Mesh(st.throat);
      th.position.set(...st.throatAt);
      root.add(new THREE.Mesh(st.body), th);
      st.whole = bake(root);
      st.body.setAttribute('aLeap', st.leap); st.body.setAttribute('aLeapN', st.leapN);
    }
    const { body: geo, throat: throatGeo, throatAt } = sets[0];
    const kin = this.kin = ctx.frogKin ||= []; kin.push(this.list);
    this.half = spec.toad ? 0.14 : 0.11;
    for (let i = 0; i < count; i++) {
      const { mat, limb, uFade, bend } = posedMaterial({ coat: 'skin', rough: spec.toad ? 0.75 : 0.35 }, FROG_NECK);
      const grp = new THREE.Group(), body = new THREE.Mesh(geo, mat), rig = new THREE.Group(); grp.add(rig); rig.add(body);
      const throat = new THREE.Mesh(throatGeo, limb); throat.position.set(...throatAt); throat.userData.noShadow = true; rig.add(throat);
      const whole = new THREE.Mesh(sets[0].whole, mat); whole.visible = false; rig.add(whole);
      grp.scale.setScalar(spec.scale);
      grp.rotation.order = 'YXZ';
      grp.traverse((o) => { o.castShadow = !o.userData.noShadow; });
      scene.add(grp);
      const f = gated({ grp, rig, throat, uFade, bend, parts: { whole, split: [[body, (st) => st.body, false], [throat, (st) => st.throat, false]] }, state: 'sit', timer: 0, croak: rng.range(2, 20), tp: 0, tr: 0, sac: 0, pump: 0, pumpT: rng.range(2, 12), pumping: false,
        ...temper(rng), placed: false, landing: false, lx: 0, lz: 0, x: 0, y: 0, z: 0, heading: 0, headT: 0, yawV: 0, crouch: 0, leap: 0, squash: 0, squashV: 0, pitch: 0, hopIn: rng.range(4, 25), delay: 0, hvx: 0, hvz: 0, hvy: 0, hush: 0,
        pick: { r: 0.3, label: spec.label, guide: spec.guide, kind: 'frog', sys: this } });
      f.pick.obj = f;
      this.place(f);
      f.placed = true;
      this.list.push(f);
    }
  }
  // A new spot on the bank, clear of the rocks and at least FROG_ROOM from every other frog and toad. fadeIn: it comes up
  // there out of the water's edge (no pop), near where it went in (within `near` m) if there is room.
  place(f, fadeIn = false) {
    const rng = this.rng, z0 = f.z;
    for (let k = 0; k < 400; k++) {
      const z = fadeIn && k < 120 ? clamp(z0 + rng.range(-4, 4), -BOUNDS + 5, BOUNDS - 5) : rng.range(-BOUNDS + 5, BOUNDS - 5);
      const hw = streamHalfW(z), side = rng.chance(0.5) ? 1 : -1;
      const lat = side * hw * rng.range(1.0, 1.25);
      const x = streamCenter(z) + lat * Math.sqrt(1 + streamSlope(z) ** 2);
      const g = groundAt(x, z), wl = waterLevel(z);
      if (g < wl + 0.02 || g > wl + 0.3) continue;
      const h = Math.atan2(streamCenter(z) - x, 0) + rng.range(-0.7, 0.7);
      if (hw > 7 || !inView(x, z, 4) || !roomFor(this.kin, x, z, FROG_ROOM, f) || !clearOfRocks(x, z, g, 0.15) || !bodyClear(x, z, h, this.half, 0.15)) continue;
      f.x = x; f.z = z; f.y = g;
      f.heading = f.headT = h; f.yawV = 0; f.leap = f.crouch = f.squash = f.squashV = f.pitch = 0; f.landing = false;
      f.state = 'sit';
      if (fadeIn) { f.fade = 0; f.lv = 'back'; }
      groundTilt(f, x, z, f.heading, 0.4, 1, 1); // settle straight onto the bank slope while unseen
      return true;
    }
    return false;
  }
  pickables() { return listPicks(this.list, this.picks ||= [], (f) => f.state === 'sit' && f.grp.visible && f.lv === 'out', (f) => f.y + 0.05); }
  scare(x, z, r) { for (const f of this.list) if (f.state === 'sit' && f.lv === 'out' && Math.hypot(f.x - x, f.z - z) < r) this.jump(f); }
  // a splash or a slap near by: they go quiet and crouch; right beside one, it is in the water
  notice(x, z, r, k = 0.5) {
    for (const f of this.list) {
      if (f.state !== 'sit' || f.lv !== 'out') continue;
      const d = Math.hypot(f.x - x, f.z - z) * f.bold;
      if (d > r) continue;
      f.hush = this.rng.range(3, 8); f.croak = Math.max(f.croak, f.hush);
      if (d < r * 0.3 * k) this.jump(f);
    }
  }
  // A leap toward the water, along an arc checked first: clear of any rock on the way and either into the water or
  // onto open ground (tried straight, then fanned out); with no clear way it sits tight.
  jump(f) {
    if (f.state !== 'sit') return false;
    const dir = Math.sign(streamCenter(f.z) - f.x) || 1, vz0 = (Math.random() - 0.5) * 0.6, far = this.spec.toad ? 1.25 : 1.6, up = this.spec.toad ? 1.9 : 2.2;
    for (let i = 0; i < FAN.length; i++) {
      const c = Math.cos(FAN[i]), s = Math.sin(FAN[i]), vx = dir * far * c - vz0 * s, vz = dir * far * s + vz0 * c;
      if (!this.arcClear(f, vx, vz, up)) continue;
      this.gather(f, vx, vz, up, 0.09 / f.brisk);
      this.ctx.audio && this.ctx.audio.play('frogeep', { x: f.x, y: f.y, z: f.z, gain: 0.5 });
      return true;
    }
    return false;
  }
  // a hop along the bank, for its own reasons: a short one, onto open ground with nobody else on it
  hop(f) {
    const toad = this.spec.toad, up = this.rng.range(1.0, 1.45) * (toad ? 0.95 : 1), out = this.rng.range(0.7, 1.1) * (toad ? 0.8 : 1), h0 = f.heading + this.rng.range(-0.9, 0.9);
    for (let i = 0; i < FAN.length; i++) {
      const h = h0 + FAN[i], vx = Math.sin(h) * out, vz = Math.cos(h) * out;
      if (!this.arcClear(f, vx, vz, up) || landed.wet || landed.y > waterLevel(landed.z) + 0.45 || !roomFor(this.kin, landed.x, landed.z, FROG_ROOM, f)) continue;
      this.gather(f, vx, vz, up, 0.22 / f.brisk);
      return true;
    }
    return false;
  }
  // down onto its haunches, coming round to face the way it means to go, and then off
  gather(f, vx, vz, vy, delay) {
    f.state = 'crouch'; f.hvx = vx; f.hvz = vz; f.hvy = vy; f.headT = Math.atan2(vx, vz); f.delay = delay; f.crouchT = delay;
    f.landing = !landed.wet; f.lx = landed.x; f.lz = landed.z;
  }
  // is the arc clear, and where does it come down (into `landed`)?
  arcClear(f, vx, vz, vy) {
    const h = Math.atan2(vx, vz), hx = Math.sin(h) * 0.1, hz = Math.cos(h) * 0.1, dt = 1 / 60;
    let x = f.x, y = f.y, z = f.z;
    for (let k = 0; k < 90; k++) {
      vy -= 9.8 * dt; x += vx * dt; z += vz * dt; y += vy * dt;
      if (Math.max(rockTop(x, z), rockTop(x + hx, z + hz), rockTop(x - hx, z - hz)) > y + 0.02 || trunkAt(x, z, 0.05)) return false;
      landed.x = x; landed.y = y; landed.z = z; landed.wet = isWater(x, z);
      if (vy < 0 && y < waterLevel(z) && landed.wet) return true;
      if (y < groundAt(x, z)) return !landed.wet && inView(x, z, 1) && bodyClear(x, z, h, this.half, 0.05) && roomFor(this.kin, x, z, FROG_ROOM, f);
    }
    return false;
  }
  update(dt, cursor) {
    const rng = this.rng, t = U.uTime.value;
    // frogs and toads go down into the mud for the winter: each in its own time it settles lower where it sits and
    // fades out, and comes back up the same way in spring (TR-136, TR-013)
    const out = U.uSeason.value < 1.6, lively = 0.45 + 1.2 * Math.max(smoothstep(0.1, 0.5, U.uNight.value), Math.min(1, U.uRain.value));
    for (const f of this.list) {
      if (f.state === 'gone') {
        f.timer -= dt; f.grp.visible = false;
        if (f.timer < 0 && out) { if (!this.place(f, true)) { f.timer = 2; continue; } } else continue;
      }
      if (f.state === 'crouch') {
        f.heading = steerYaw(f, f.heading, f.headT, 12, 160, dt);
        f.crouch = follow(f.crouch, 1, 0.05, dt);
        // (a frog facing the wrong way shuffles right round before it goes)
        if ((f.delay -= dt) < 0 && (Math.abs(wrapAngle(f.headT - f.heading)) < 0.5 || f.delay < -0.5)) { f.state = 'jump'; f.vx = f.hvx; f.vz = f.hvz; f.vy = f.hvy; f.peak = f.hvy; }
      } else if (f.state === 'jump') {
        f.heading = steerYaw(f, f.heading, f.headT, 10, 160, dt);
        f.crouch = follow(f.crouch, 0, 0.02, dt);
        // the hind legs snap straight as it goes, and are drawn up again under it to land
        f.leap = follow(f.leap, f.vy > -f.peak * 0.35 ? 1 : 0.12, f.vy > 0 ? 0.025 : 0.06, dt);
        f.pitch = follow(f.pitch, Math.atan2(f.vy, Math.hypot(f.hvx, f.hvz)) * 0.6, 0.04, dt);
        f.vy -= 9.8 * dt;
        f.x += f.vx * dt; f.z += f.vz * dt; f.y += f.vy * dt;
        // into the side of a rock: drop down its face instead of through it; onto its top: land there
        const hx = Math.sin(f.heading) * 0.1, hz = Math.cos(f.heading) * 0.1;
        if (Math.max(rockTop(f.x, f.z), rockTop(f.x + hx, f.z + hz), rockTop(f.x - hx, f.z - hz)) > f.y + 0.02) { f.x -= f.vx * dt; f.z -= f.vz * dt; f.vx = f.vz = 0; }
        const wl = waterLevel(f.z), floor = Math.max(groundAt(f.x, f.z), rockTop(f.x, f.z));
        if (f.vy < 0 && f.y < wl && isWater(f.x, f.z)) {
          splashFx(this.ctx.parts, f.x, wl, f.z, 0.3);
          this.ctx.water.disturb(f.x, f.z, 0.35, 0.05);
          this.ctx.audio && this.ctx.audio.play('plop', { x: f.x, y: wl, z: f.z, gain: 0.7 });
          f.landing = false; f.state = 'gone'; f.timer = 12 + Math.random() * 20; f.grp.visible = false;
          continue;
        } else if (f.y < floor) { f.y = floor; f.state = 'sit'; f.settle = 0.6; f.landing = false; f.squashV = -6 - 2 * Math.min(3, -f.vy); f.hopIn = rng.range(5, 26) * (rng.chance(0.3) ? 0.1 : 1); }
      } else {
        f.leap = follow(f.leap, 0, 0.04, dt); f.crouch = follow(f.crouch, f.hush > 0 ? 0.6 : 0, 0.12, dt); f.pitch = follow(f.pitch, 0, 0.05, dt);
        f.hush -= dt; f.hopIn -= dt * lively;
        const lv = gate(f, out, rng, dt);
        if (lv === 'home') f.lv = 'hide'; // nowhere to walk to: it settles into the mud where it sits
        if (lv === 'out' && cursor && cursor.active && Math.hypot(cursor.x - f.x, cursor.z - f.z) < 1.0) this.jump(f);
        // every so often it moves along the bank a little, mostly after dark or in the wet
        if (lv === 'out' && f.state === 'sit' && f.hopIn < 0 && f.hush <= 0) f.hopIn = this.hop(f) ? 9 : rng.range(4, 10);
        f.croak -= dt;
        if (lv === 'out' && U.uNight.value > 0.4 && f.croak < 0) {
          f.croak = this.spec.gap[0] + Math.random() * (this.spec.gap[1] - this.spec.gap[0]);
          this.ctx.audio && this.ctx.audio.play(this.spec.call, { x: f.x, y: f.y, z: f.z, gain: 0.6 });
          f.sac = 1;
        }
      }
      // the throat (TR-129, owner Q14: calm and rare): now and then a few seconds of slow breathing pulses, then
      // stillness again; a call swells it to a round sac for a moment
      f.pumpT -= dt;
      if (f.pumpT < 0) { f.pumping = !f.pumping; f.pumpT = f.pumping ? rng.range(2, 4) : rng.range(10, 24); }
      f.pump += ((f.pumping && f.state === 'sit' && f.lv === 'out' ? 1 : 0) - f.pump) * Math.min(1, dt * 2);
      const p = f.pump * (0.5 - 0.5 * Math.cos(t * Math.PI * 2 * 1.2 + f.croak)) * 0.4;
      f.sac = Math.max(0, f.sac - dt * 1.6);
      const q = Math.sin(Math.PI * f.sac);
      f.throat.scale.set(1 + p * 0.3 + q * 1.1, 1 + p * 1.4 + q * 2.4, 1 + p * 0.3 + q * 0.9);
      showFade(f);
      // just landed: settle onto the bank's slope (it doesn't change while the frog sits still)
      if (f.settle > 0) { f.settle -= dt; groundTilt(f, f.x, f.z, f.heading, 0.4, dt, 10); }
      // it lands on its front feet, sinks, and comes up again: one soft bounce
      f.squashV += (-f.squash * 420 - f.squashV * 26) * dt; f.squash += f.squashV * dt;
      const low = f.crouch * 0.18 - f.squash;
      f.rig.scale.set(1 + low * 0.35, 1 - clamp(low, -0.2, 0.4), 1 + low * 0.2);
      f.bend.w = f.leap;
      f.grp.position.set(f.x, f.y - 0.012 * (1 - f.fade), f.z);
      f.grp.rotation.set(-f.pitch - f.tp + 0.1 * f.crouch, f.heading, f.tr);
      // (the throat merged back into the body only once it has quite settled)
      applyLod(f, this.sets, f.pump < 0.004 && f.sac <= 0 && f.leap < 0.004 && f.state === 'sit', this.spec.toad ? 0.2 : 0.12);
    }
  }
}
const FAN = [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2], landed = { x: 0, y: 0, z: 0, wet: false };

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
    const mat = critterMaterial({ coat: 'shell' });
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
      h.turn = Math.atan2(h.vx, h.vz); h.rest = 0; h.fade = 1; h.pitch = 0.8; h.open = 0; h.going = false; h.buzz = Math.random() * 6; h.rate = 95 + Math.random() * 30;
      h.hops = 1 + Math.floor(Math.random() * 2);
    }
    this.ctx.audio && this.ctx.audio.play('hopper', { x, y: groundAt(x, z), z, gain: 0.6 });
  }
  update(dt) {
    for (const h of this.pool) {
      if (!h.active) continue;
      if (h.rest > 0) {
        // down in the grass a moment, then off again, or away into it
        h.rest -= dt;
        if (h.rest <= 0) { if (h.hops-- > 0) this.spring(h); else h.going = true; }
        if (h.going) { h.fade -= dt * 2.5; h.rest = 1; if (h.fade <= 0) { h.active = h.g.visible = false; continue; } }
      } else {
        // (the wings carry it: it hangs a little at the top, and flutters down)
        h.vy -= (h.vy < 0 ? 6.5 : 9.8) * dt;
        h.x += h.vx * dt; h.y += h.vy * dt; h.z += h.vz * dt;
        h.pitch = follow(h.pitch, Math.atan2(h.vy, Math.hypot(h.vx, h.vz)) * 0.6, 0.05, dt);
        h.open = follow(h.open, h.vy > -2 ? 1 : 0, 0.04, dt);
        h.buzz += dt * h.rate;
        const g = groundAt(h.x, h.z);
        if (h.y < g) {
          if (isWater(h.x, h.z)) { this.ctx.water.disturb(h.x, h.z, 0.2, 0.01); h.active = false; h.g.visible = false; continue; }
          h.y = g; h.rest = 0.35 + Math.random() * 0.9; h.pitch = 0.1; h.open = 0;
        }
      }
      h.w.visible = h.open > 0.05;
      h.w.scale.x = h.open * (1 + Math.sin(h.buzz) * 0.35); h.w.rotation.z = Math.sin(h.buzz * 0.5) * 0.25;
      h.g.position.set(h.x, h.y, h.z);
      h.g.rotation.set(-h.pitch, h.turn, 0, 'YXZ');
      h.g.scale.setScalar(1.6 * Math.max(0.01, smooth(h.fade)));
    }
  }
  spring(h) {
    h.turn += (Math.random() - 0.5) * 1.4; h.rest = 0;
    const s = 1 + Math.random() * 1.3;
    h.vx = Math.sin(h.turn) * s; h.vz = Math.cos(h.turn) * s; h.vy = 1.9 + Math.random() * 1.2;
  }
}

// The deer's parts, built at the current level of detail (kit.js withDetail): the barrel with its tail, the neck
// (rising from its pivot in the chest), the head, the ears on their pivots, and the upper and lower legs.
function deerModel() {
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
    ...eyes(0.052, 0.034, 0.062, 0.011, [0.02, 0.015, 0.012], [0.12, 0.1, 0.08], 1.3), // set into the head, not a proud bead
  ]);
  // the ears on their own pivots at the base, so one can flick now and then (TR-129)
  const ears = pivotPair(ear, [0.04, 0.07, -0.02]).map((e) => ({ ...e, geo: build([{ geo: e.geo }]) }));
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
  return { body, neck, head, ears, fUp, fLo, hUp, hLo };
}
// the legs' hips and shoulders on the barrel: x, y, z, front
const DEER_GEOM = [legGeom(-0.46, -0.11, -0.42, 0.105, -1), legGeom(-0.44, 0.005, -0.4, 0.05, 1)]; // hind, fore (see motion.js)
// a walk: hind, then the fore on the same side, each foot down for well over half the stride
const DEER_GAIT = { base: 0.52, gain: 0.36, reach: 0.52, duty: 0.63 }, DEER_FALL = [0.75, 0.25, 0.5, 0];
const DEER_LEGS = [[0.1, 0.84, 0.33, 1], [-0.1, 0.84, 0.33, 1], [0.11, 0.88, -0.38, 0], [-0.11, 0.88, -0.38, 0]];
// The neck bends along its length as it comes down (by uDip): its root stays set in the shoulders, instead of swinging
// round with the rest and standing up behind the withers
const NECK_GLSL = {
  vertexHead: `uniform float uDip;
vec3 dipBack(vec3 v, float y){ float a = -uDip * (1.0 - smoothstep(-0.12, 0.27, y)), c = cos(a), s = sin(a); return vec3(v.x, c * v.y - s * v.z, s * v.y + c * v.z); }`,
  vertex: { beginnormal_vertex: '$\n  objectNormal = dipBack(objectNormal, position.y);', begin_vertex: '$\n  transformed = dipBack(transformed, position.y);' },
};
// a leg's upper part on its hip or shoulder, and the cannon on its knee or hock
function deerLeg(st, x, y, z, front, mat) {
  const g = new THREE.Group(); g.position.set(x, y, z);
  const up = new THREE.Mesh(front ? st.fUp : st.hUp, mat); g.add(up);
  const j = new THREE.Group(); j.position.set(0, front ? -0.44 : -0.46, front ? 0.005 : -0.11);
  const lo = new THREE.Mesh(front ? st.fLo : st.hLo, mat); j.add(lo); g.add(j);
  g.userData.j = j; g.userData.front = !!front;
  return { g, up, lo };
}

// ---------------- Mule deer ----------------
// A few browse the meadows: heads down, then up to look about with those big ears; they amble on a few steps, now and
// then all the way down to the creek for a drink. Something moving near by brings the head up and both ears round; and
// anything that comes too close sends them off in stiff-legged bounds.
export class Deer {
  constructor(scene, ctx, count = 4) {
    this.ctx = ctx; this.list = [];
    const rng = this.rng = new RNG(8383);
    // three levels of detail; the merged mesh of each is the barrel with the four legs standing at rest
    const sets = this.sets = levels(deerModel);
    for (const st of sets) {
      const root = new THREE.Group();
      root.add(new THREE.Mesh(st.body));
      for (const [x, y, z, front] of DEER_LEGS) root.add(deerLeg(st, x, y, z, front).g);
      st.whole = bake(root);
    }
    const { body, neck, head, ears } = sets[0];
    const mat = critterMaterial({ rough: 0.9, coat: 'hide' });
    indexWorld(ctx);
    this.ok = (x, z, h) => this.okAt(x, z, h);
    this.pen = (x, z, h) => bodyPen(x, z, h, 0.6, 0.4, 0.2);
    const herd = findSpot(rng, ({ b, u }) => u > 5 && b.canyon < 0.4 && b.arid < 0.3 && b.forest < 0.85);
    // each deer keeps its own patch of the meadow, at least 6 m from the others'
    const homes = [];
    for (let i = 0; i < count; i++) {
      let h = null;
      for (let k = 0; k < 80 && !h; k++) {
        const a = rng.range(0, 6.28), r = rng.range(i ? 6 : 0, 11) * (k < 40 ? 1 : 1.6), x = herd.x + Math.sin(a) * r, z = herd.z + Math.cos(a) * r;
        if (isWater(x, z) || !inView(x, z, 6) || normalAt(x, z, _n).y < 0.85 || !bodyClear(x, z, a, 0.6, 0.5, 0.2)) continue;
        if (homes.every((o) => Math.hypot(o.x - x, o.z - z) >= 6)) h = { x, z };
      }
      homes.push(h || { x: herd.x + 6.5 * i, z: herd.z });
    }
    for (let i = 0; i < count; i++) {
      const grp = new THREE.Group(), rig = new THREE.Group();
      const bodyM = new THREE.Mesh(body, mat), uDip = { value: 0 }, neckM = new THREE.Mesh(neck, critterMaterial({ rough: 0.9, coat: 'hide', key: 'deer-neck', uniforms: { uDip }, ...NECK_GLSL })), headM = new THREE.Mesh(head, mat);
      rig.add(bodyM);
      const neckG = new THREE.Group(); neckG.position.set(0, 1.0, 0.44); neckG.add(neckM); rig.add(neckG);
      const headJ = new THREE.Group(); headJ.position.set(0, 0.34, 0.145); headJ.add(headM); neckG.add(headJ);
      // (the neck, head and ears always move on their own joints; the barrel and legs merge while it stands still)
      const split = [[bodyM, (st) => st.body, false], [neckM, (st) => st.neck, true], [headM, (st) => st.head, true]];
      const earJ = ears.map((e, k) => {
        const g = new THREE.Group(); g.position.set(...e.pivot);
        const m = new THREE.Mesh(e.geo, mat); g.add(m); split.push([m, (st) => st.ears[k].geo, true]);
        g.userData.side = e.side; headJ.add(g); return g;
      });
      const legs = DEER_LEGS.map(([x, y, z, front]) => {
        const { g, up, lo } = deerLeg(sets[0], x, y, z, front, mat);
        split.push([up, (st) => (front ? st.fUp : st.hUp), false], [lo, (st) => (front ? st.fLo : st.hLo), false]);
        rig.add(g); return g;
      });
      const whole = new THREE.Mesh(sets[0].whole, mat); whole.visible = false; rig.add(whole);
      grp.add(rig);
      grp.scale.setScalar(rng.range(0.85, 1.05));
      grp.rotation.order = 'YXZ';
      grp.traverse((o) => { o.castShadow = true; });
      scene.add(grp);
      const { x, z } = homes[i], heading = rng.range(0, 6.28);
      const d = { grp, rig, stuck: 0, dip: uDip, neck: neckG, headJ, legs, ears: earJ, parts: { whole, split }, x, z, home: { x, z }, heading, headT: heading, avoidT: 0, avoidH: heading, fleeH: heading, tp: 0, tr: 0, state: 'browse', timer: rng.range(2, 8), phase: rng.range(0, 6), head: 1.6, tx: x, tz: z, speed: 0,
        bound: false, stance: false, stanceT: 0, stanceN: 0, airS: 0, chew: 0, chewing: false, chewT: rng.range(1, 4), earT: rng.range(3, 10), earF: [0, 0],
          ...temper(rng), yawV: 0, amp: 0, crouch: 0, lookT: heading, lookIn: 0, hy: 0, hyN: 0, watch: 0, wx: 0, wz: 0, ears2: 0, bite: 1, biteT: 0, thirst: rng.range(25, 90), drink: false, tail: 0, ripT: 0, alarmed: 0,
        pick: { r: 0.9, label: 'Mule Deer', guide: 'deer', kind: 'deer', sys: this } };
      d.pick.obj = d;
      this.list.push(d);
    }
  }
  pickables() { return listPicks(this.list, this.picks ||= [], null, (d) => groundAt(d.x, d.z) + 1.0); }
  scare(x, z, r) {
    for (const d of this.list) {
      if (d.state === 'flee' || Math.hypot(d.x - x, d.z - z) > r + 6) continue;
      d.state = 'flee'; d.drink = false; d.watch = 0; d.timer = this.rng.range(3, 4.5); d.fleeH = d.headT = Math.atan2(d.x - x, d.z - z) + this.rng.range(-0.4, 0.4); d.avoidT = 0;
    }
  }
  // something near by, not near enough to run from: up comes the head, and both ears, and it stares till it is sure
  notice(x, z, r, k = 0.5) {
    for (const d of this.list) {
      const D = Math.hypot(d.x - x, d.z - z) * d.bold;
      if (d.state === 'flee' || D > r + 9) continue;
      if (D < 2 + 3 * k) { this.scare(x, z, 0); continue; }
      d.watch = Math.max(d.watch, this.rng.range(1.8, 3.6)); d.wx = x; d.wz = z;
    }
  }
  // the nearest place it can stand with its feet on dry bank and its muzzle over the creek, into d.tx, d.tz, d.drinkH
  waterhole(d) {
    let best = 34;
    for (let i = -4; i <= 4; i++) {
      const z = d.z + i * 3, c = streamCenter(z), side = Math.sign(d.x - c) || 1, hw = streamHalfW(z);
      if (Math.abs(z) > BOUNDS - 4) continue;
      for (let e = 0.6; e < 1.9; e += 0.15) {
        const x = c + side * hw * e, h = Math.atan2(-side, side * streamSlope(z)), far = Math.hypot(x - d.x, z - d.z);
        if (far >= best || groundAt(x, z) - waterLevel(z) > 0.45 || !this.okAt(x, z, h)) continue;
        const mx = x + Math.sin(h) * 1.05, mz = z + Math.cos(h) * 1.05;
        if (!isWater(mx, mz)) break;
        best = far; d.tx = x; d.tz = z; d.drinkH = h; break;
      }
    }
    return best < 34;
  }
  // somewhere a deer can stand: dry, gentle, in reach of the camera, its body (nose to rump) clear of rocks it can't
  // step over and of the trunks
  okAt(x, z, h) { return !isWater(x, z) && normalAt(x, z, _n).y >= 0.8 && inView(x, z, 2) && bodyClear(x, z, h, 0.6, 0.4, 0.2); }
  pathOK(d, h, look) {
    const sh = Math.sin(h), ch = Math.cos(h);
    for (const f of [0.35, 0.7, 1]) if (!this.okAt(d.x + sh * look * f, d.z + ch * look * f, h)) return false;
    return true;
  }
  // keep the deer from walking into one another: a soft push apart inside ~1.7 m, firm when nearly touching (never
  // into a rock or a trunk, and never shoving a hoof that is planted)
  separate(dt) {
    const L = this.list, min = 1.7;
    for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
      const a = L[i], b = L[j], dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz);
      if (d >= min) continue;
      const ux = d > 1e-4 ? dx / d : 1, uz = d > 1e-4 ? dz / d : 0;
      const push = Math.min((min - d) * 0.5, dt * (d < 1.0 ? 2.4 : (min - d) * 2.5)); // (a shove, never a jump)
      for (let s = -1; s < 2; s += 2) {
        const o = s < 0 ? a : b;
        if (o.stance) continue;
        const nx = o.x + ux * push * s, nz = o.z + uz * push * s;
        if (Math.abs(nx) < BOUNDS && Math.abs(nz) < BOUNDS && this.okAt(nx, nz, o.heading)) { o.x = nx; o.z = nz; }
      }
    }
  }
  update(dt, cursor, camPos) {
    const rng = this.rng, t = U.uTime.value;
    this.separate(dt);
    for (const d of this.list) {
      d.timer -= dt; d.avoidT -= dt; d.watch -= dt; d.lookIn -= dt; d.thirst -= dt;
      if (cursor && cursor.active && Math.hypot(cursor.x - d.x, cursor.z - d.z) < 4) this.scare(cursor.x, cursor.z, 0);
      if (camPos) {
        const D = Math.hypot(camPos.x - d.x, camPos.z - d.z);
        if (D < 7) this.scare(camPos.x, camPos.z, 0);
        // coming closer: it has seen you, and makes up its mind (and once used to you there, gets on with its meal)
        else if (D < 11 * d.bold) { if (d.alarmed <= 0) { d.watch = rng.range(2, 4); d.wx = camPos.x; d.wz = camPos.z; } d.alarmed = 12; }
      }
      d.alarmed -= dt;
      let headT = 0, speedT = 0, want = null, still = false;
      if (d.state === 'browse') {
        headT = 1.9;
        // a few mouthfuls here, then a half step on to the next, all without lifting its head much
        if ((d.biteT -= dt) < 0) { d.bite = rng.chance(0.3) ? 0 : 1; d.biteT = d.bite ? rng.range(1.5, 5) : rng.range(0.7, 1.6); if (!d.bite) d.headT = d.heading + rng.range(-0.5, 0.5); }
        if (!d.bite) { headT = 1.72; speedT = 0.3; want = d.headT; }
        if (d.lookIn < 0) { d.lookIn = rng.range(1.2, 3.5); d.lookT = d.heading + rng.range(-0.35, 0.35); }
        if (d.timer < 0) { d.state = 'look'; d.timer = rng.range(1.5, 4); d.lookIn = 0; }
      } else if (d.state === 'look') {
        headT = -0.1;
        // look one way, hold it, look another
        if (d.lookIn < 0) { d.lookIn = rng.range(0.9, 2.6) / d.brisk; d.lookT = d.heading + rng.range(-1.1, 1.1); }
        if (d.timer < 0) {
          if (d.thirst < 0 && this.waterhole(d)) { d.state = 'walk'; d.drink = true; d.timer = 75; d.thirst = rng.range(240, 480); }
          else if (rng.chance(0.4)) {
            d.state = 'walk'; d.timer = 14;
            const a = rng.range(0, 6.28), r = rng.range(2, 6);
            d.tx = d.home.x + Math.sin(a) * r; d.tz = d.home.z + Math.cos(a) * r;
          } else { d.state = 'browse'; d.timer = rng.range(4, 11); }
        }
      } else if (d.state === 'walk') {
        headT = 0.5; speedT = 0.78 * d.brisk;
        const dx = d.tx - d.x, dz = d.tz - d.z, left = Math.hypot(dx, dz);
        want = Math.atan2(dx, dz);
        speedT = stopSpeed(left, 0.6, speedT);
        if (left < 0.35 || d.timer < 0) {
          want = null; d.state = 'browse'; d.timer = rng.range(4, 11); d.bite = 1; d.biteT = 2;
          if (d.drink && left < 0.35) { d.state = 'drink'; d.timer = rng.range(7, 13); }
          else if (left > 14) this.rehome(d);
          d.drink = false;
        }
      } else if (d.state === 'drink') {
        // square on to the water, a last look, and down to it; up once in a while, water running off its chin
        d.headT = d.lookT = d.drinkH; still = true;
        const set = Math.abs(wrapAngle(d.drinkH - d.heading)) < 0.25;
        if (!set) want = d.drinkH;
        headT = set && Math.sin((d.timer + d.beat) * 0.9) > -0.75 ? 2.02 : 0.1;
        if (d.head > 1.85 && (d.ripT -= dt) < 0) {
          d.ripT = rng.range(0.5, 0.8);
          const r = 1.05 * d.grp.scale.x, mx = d.x + Math.sin(d.heading) * r, mz = d.z + Math.cos(d.heading) * r;
          if (isWater(mx, mz)) this.ctx.water && this.ctx.water.disturb(mx, mz, 0.12, 0.006);
        }
        if (d.timer < 0) { d.state = 'look'; d.timer = rng.range(2, 4); d.lookIn = 0; }
      } else if (d.state === 'flee') {
        headT = -0.25; want = d.fleeH;
        // the flight ends on a landing, hooves planted, never in mid-air
        if (d.timer < 0 && d.stance) { d.state = 'look'; d.timer = rng.range(3, 6); d.bound = false; d.stance = false; d.speed = 0; d.yawV = 0; d.headT = d.heading; want = null; d.watch = d.timer; d.wx = d.x - Math.sin(d.fleeH) * 9; d.wz = d.z - Math.cos(d.fleeH) * 9; this.rehome(d); }
      }
      // staring at something: whatever it was doing waits
      if (d.watch > 0 && d.state !== 'flee') { headT = -0.18; speedT = 0; want = null; d.lookT = Math.atan2(d.wx - d.x, d.wz - d.z); d.lookIn = 0.8; d.timer = Math.max(d.timer, 0.5); d.headT = d.heading; }
      else if (d.state === 'walk' || d.state === 'flee') d.lookT = d.headT;
      const fleeing = d.state === 'flee';
      // round boulders, trunks, water, steep banks and the valley's edge: the nearest clear line, held a moment
      if (want !== null) {
        if (d.avoidT > 0) d.headT = d.avoidH;
        else {
          const h = still ? want : steer(this, d, want, fleeing ? 3 : speedT < 0.4 ? 0.6 : 1.4);
          if (h === null) { if (fleeing) { d.avoidH = d.headT = d.heading + 1.3; d.avoidT = 0.8; } else { d.state = 'browse'; d.drink = false; d.bite = 1; d.biteT = 3; d.timer = rng.range(3, 9); } }
          else { d.headT = h; if (h !== want) { d.avoidH = h; d.avoidT = 0.6; } }
        }
      }
      // turn at a capped rate: an easy amble, a quick wheel when bolting; in a bound only mid-flight, never with the
      // hooves planted or near the ground
      const mid = fleeing || d.bound ? (d.bound && !d.stance ? sstep(0, 0.15, d.airS) * sstep(1, 0.85, d.airS) : 0) : 1;
      const h0 = d.heading;
      if (mid > 0) {
        // (walking, the turn comes as it steps: it goes round in a curve, never on the spot like a turntable)
        const h = steerYaw(d, d.heading, d.headT, fleeing ? 4.5 * mid : want === null ? 0.7 : 0.35 + 0.9 * Math.min(1, Math.max(d.speed, d.stuck) / 0.6), fleeing ? 40 : 2.6, dt);
        if (h !== d.heading) { if (this.pen(d.x, d.z, h) <= Math.max(0, this.pen(d.x, d.z, d.heading))) d.heading = h; else d.yawV = 0; }
      } else d.yawV = 0;
      let hop = 0;
      if (fleeing || d.bound) {
        // Stotting (TR-133): stiff-legged bounds. A push-off and a landing with all four hooves planted (at least
        // two frames, no slip, no turning), and the ground covered only in the air.
        const AIR = 0.62, STANCE = 0.1, H = 0.6, V = 6.5;
        if (!d.bound) { d.bound = true; d.stance = true; d.stanceT = 0; d.stanceN = 0; d.speed = 0; }
        if (d.stance) {
          d.stanceT += dt; d.stanceN++;
          if (fleeing && d.stanceT >= STANCE && d.stanceN >= 2 && d.timer >= 0) { d.stance = false; d.airS = 0; }
        } else {
          d.airS = Math.min(1, d.airS + dt / AIR);
          // (the ground is covered mid-flight: no sliding at the moment of take-off or touch-down)
          const v = V * 1.2 * sstep(0.04, 0.16, d.airS) * sstep(1, 0.88, d.airS), nx = d.x + Math.sin(d.heading) * v * dt, nz = d.z + Math.cos(d.heading) * v * dt;
          if (mayMove(this.ok, this.pen, d.x, d.z, d.heading, nx, nz, d.heading)) { d.x = nx; d.z = nz; } else d.avoidT = 0;
          if (d.airS >= 1) { d.stance = true; d.stanceT = 0; d.stanceN = 0; }
        }
        const s = d.stance ? 0 : d.airS;
        hop = 4 * H * s * (1 - s);
        // it gives as it lands and as it gathers itself, then straight legs to push off and to land, tucked under through
        // the middle of the flight; nose up as it rises, down as it comes in
        const give = d.stance ? 0.075 * Math.sin(Math.PI * Math.min(1, d.stanceT / STANCE)) : 0;
        d.crouch = give; d.buck = (d.stance ? 0 : 0.13 * Math.sin(2 * Math.PI * s) * sstep(0, 0.1, s) * sstep(1, 0.9, s));
        const tuck = sstep(0.04, 0.3, s) * sstep(0.96, 0.7, s);
        for (let i = 0; i < d.legs.length; i++) {
          const l = d.legs[i], front = l.userData.front;
          if (give > 0) { const g = DEER_GEOM[front ? 1 : 0]; kneeBend(g, g.ay + g.by + give, g.az + g.bz); l.rotation.x = legNow.hip; l.userData.j.rotation.x = legNow.knee; continue; }
          l.rotation.x = (front ? -1 : 1) * 0.3 * tuck;
          l.userData.j.rotation.x = (front ? 1 : -1) * 1.0 * tuck;
        }
        d.amp = 0;
      } else {
        d.buck = 0;
        d.speed = approach(d.speed, speedT, 0.9, 1.4, dt);
        let moved = 0;
        if (d.speed > 0.02) {
          const step = d.speed * dt, nx = d.x + Math.sin(d.heading) * step, nz = d.z + Math.cos(d.heading) * step;
          if (mayMove(this.ok, this.pen, d.x, d.z, d.heading, nx, nz, d.heading)) { d.x = nx; d.z = nz; moved = step; } else { d.speed *= 0.5; d.avoidT = 0; }
        }
        // no way through: it steps round to face elsewhere, and soon gives up and goes back to its grazing
        if (d.state === 'walk' && speedT > 0.1) {
          if (moved > 0.15 * dt) d.stuck = Math.max(0, d.stuck - dt);
          else if ((d.stuck += dt) > 1.5) { d.stuck = 0; d.state = 'browse'; d.drink = false; d.bite = 1; d.biteT = 2; d.timer = rng.range(4, 11); d.headT = d.heading; }
        } else d.stuck = 0;
        // the walk: each hoof set down ahead and left where it is while the body goes over it (motion.js), the knees and
        // hocks folding to reach it; it steps round, too, when it turns where it stands
        const k = d.grp.scale.x, round = Math.abs(wrapAngle(d.heading - h0)) * 0.4, v = (moved + round) / Math.max(dt, 1e-4) / k, G = strideOf(DEER_GAIT, v, gaitNow);
        d.phase += (moved + round) / k / G.stride; if (d.phase > 1e4) d.phase -= 1e4;
        d.amp = follow(d.amp, Math.min(1, v / 0.12), 0.12, dt);
        const A = d.amp, duty = G.duty, sweep = G.sweep;
        // (it stands a little lower to reach fore and aft, and rides up over each planted leg)
        d.crouch = A * (0.035 + 0.35 * sweep * sweep * (0.35 + 0.1 * Math.cos(d.phase * Math.PI * 4)));
        if (A > 0.003) for (let i = 0; i < d.legs.length; i++) {
          const l = d.legs[i], front = l.userData.front, g = DEER_GEOM[front ? 1 : 0];
          foot(d.phase + DEER_FALL[i], duty);
          kneeBend(g, g.ay + g.by + d.crouch + footNow.lift * A * (front ? 0.13 : 0.1), g.az + g.bz + footNow.x * sweep * A);
          l.rotation.x = legNow.hip; l.userData.j.rotation.x = legNow.knee;
        } else if (d.lodMode === 0 || A === 0) for (let i = 0; i < d.legs.length; i++) { d.legs[i].rotation.x = 0; d.legs[i].userData.j.rotation.x = 0; }
      }
      // (up fast when something stirs, down again in its own time)
      d.head = follow(d.head, headT, d.watch > 0 || fleeing ? 0.16 : headT < d.head ? 0.3 : 0.5, dt);
      // calm idles (TR-129, owner Q14: slow and rare): grazing, now and then a few seconds of slow chewing, the head
      // nodding a little with each bite and drifting side to side; and every several seconds one ear flicked
      d.chewT -= dt;
      if (d.chewT < 0) { d.chewing = !d.chewing; d.chewT = d.chewing ? rng.range(3, 6) : rng.range(3, 8); }
      d.chew += (((d.state === 'browse' && d.bite || d.state === 'drink') && d.head > 1.4 && (d.chewing || d.state === 'drink') ? 1 : 0) - d.chew) * Math.min(1, dt * 2);
      // the neck swings down to graze and up to look; the head stays nearer level, down to vertical when grazing
      // Neck and head both lead a turn, the head further; and as it walks the head nods once a step, holding level
      const step2 = d.amp * Math.sin(d.phase * Math.PI * 4 + 0.6);
      leadHead(d, d.heading, d.lookT, 1.3, d.watch > 0 ? 0.13 : 0.32, dt);
      d.hyN = follow(d.hyN, d.hy, 0.22, dt);
      const low = sstep(0.6, 1.5, d.head);
      d.neck.rotation.set(d.head * 1.1 + 0.035 * step2, d.hyN * lerp(0.5, 0.45, low), 0);
      d.dip.value = d.neck.rotation.x;
      d.headJ.rotation.set(-0.58 * d.head * 1.1 - 0.03 * step2 + Math.max(0, Math.sin((t + d.beat) * Math.PI * 2 * 1.1)) * 0.06 * d.chew, d.hy * lerp(0.6, 0.3, low), 0);
      // (one ear at a time, every several seconds per deer)
      d.earT -= dt;
      if (d.earT < 0 && !fleeing) { d.earF[rng.int(0, 1)] = 1; d.earT = rng.range(6, 15); }
      // (laid back in flight, cupped forward at whatever it is watching)
      d.ears2 = follow(d.ears2, fleeing ? 0.35 : d.watch > 0 ? -0.5 : 0, 0.12, dt);
      for (let i = 0; i < 2; i++) {
        d.earF[i] = Math.max(0, d.earF[i] - dt / 0.35);
        const e = d.ears[i], f = Math.sin(Math.PI * d.earF[i]) * 0.45;
        // a flick swivels the ear back and drops it a little; in flight both are laid back
        e.rotation.y = e.userData.side * (f + d.ears2);
        e.rotation.x = f * 0.25;
      }
      // (the body's lean and lie are held while the hooves are planted, so they can't slide)
      if (mid > 0) { d.rig.rotation.x = 0; groundTilt(d, d.x, d.z, d.heading, 0.22, dt, 4 * mid); }
      // in a bound, ride high enough that no hoof meets a slope (or a bank) before the rest: the ground under the fore
      // and hind hooves, allowing for the body's pitch; settled back down gently once standing
      const g = groundAt(d.x, d.z);
      if (d.bound) {
        const sp = Math.sin(d.tp), sh = Math.sin(d.heading), ch = Math.cos(d.heading);
        d.lift = Math.max(0, groundAt(d.x + sh * 0.36, d.z + ch * 0.36) - 0.36 * sp - g, groundAt(d.x - sh * 0.38, d.z - ch * 0.38) + 0.38 * sp - g);
      } else d.lift = (d.lift || 0) * Math.max(0, 1 - dt * 4);
      d.grp.position.set(d.x, g + hop + d.lift - d.crouch * d.grp.scale.x, d.z);
      d.grp.rotation.set(-d.tp - (d.buck || 0), d.heading, d.tr);
      // legs still (standing, not in a bound): the barrel and legs as one mesh. A deer is big, so even the far level
      // keeps its legs on their joints while it walks
      const px = screenPx(d.x, d.grp.position.y, d.z, 1.8), L = lodLevel(d, px), mode = !d.bound && d.amp < 0.004 ? 1 : 0;
      if (mode !== d.lodMode || L !== d.lodL) {
        d.lodMode = mode; d.lodL = L;
        const st = this.sets[L];
        d.parts.whole.visible = mode === 1; d.parts.whole.geometry = st.whole;
        for (const [m, geo, apart] of d.parts.split) { m.visible = mode === 0 || apart; m.geometry = geo(st); }
      }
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
    indexWorld(ctx);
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
    sn.reverse();
    // three levels of detail (TR-037): it is one mesh, its wave in the shader, so the level is only a swap of geometry
    const geos = this.geos = levels(() => build([{ geo: loft(sn, { rad: 40, sub: 5, color: snakeC, mottle: 0.1, mottleF: 300, cap: [0.6, 0.6] }) },
      ...eyes(0.0098, 0.0118, 0.322, 0.0022, [0.015, 0.012, 0.01], null, 1, 0.22)]));
    const geo = geos[0];
    for (let i = 0; i < count; i++) {
      const u = { uPhase: { value: rng.range(0, 6) }, uAmp: { value: 0.03 }, uCurve: { value: new THREE.Vector2() } };
      const { mat, uFade } = fadeMaterial({ key: 'snake-fade', coat: 'scales', rough: 0.4, uniforms: u, vertexHead: 'uniform float uPhase, uAmp; uniform vec2 uCurve;',
        vertex: { begin_vertex: '$\n  transformed.x += sin(position.z * 16.0 + uPhase) * uAmp * (0.3 + clamp(0.32 - position.z, 0.0, 0.7) * 1.5);\n  transformed.x += 0.5 * uCurve.x * position.z * position.z + uCurve.y * pow(max(0.0, position.z - 0.18), 2.0) * 9.0;' } });
      const grp = new THREE.Group(), mesh = new THREE.Mesh(geo, mat); grp.add(mesh);
      grp.scale.setScalar(1.3);
      grp.rotation.order = 'YXZ';
      grp.traverse((o) => { o.castShadow = true; });
      scene.add(grp);
      const s = gated({ grp, mesh, u, uFade, state: 'bask', timer: 0, speed: 0, tp: 0, tr: 0, y: 0, home: { x: 0, z: 0 }, swimCool: rng.range(10, 40), ripT: 0, wet: false,
        ...temper(rng), yawV: 0, curve: 0, look: 0, lookT: 0, lookIn: rng.range(1, 5), pause: 0, alert: 0,
        pick: { r: 0.3, label: 'Western Terrestrial Garter Snake', guide: 'gartersnake', kind: 'snake', sys: this } });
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
      const h = rng.range(0, 6.28);
      if (g < wl + 0.05 || g > wl + 0.6 || normalAt(x, z, _n).y < 0.88 || !inView(x, z, 4) || !clearOfRocks(x, z, g, 0.45) || trunkAt(x, z, 0.5) || !this.landOK(x, z, h)) continue;
      s.x = x; s.z = z; s.y = g; s.home.x = x; s.home.z = z; s.heading = s.headT = h; s.state = 'bask'; s.timer = rng.range(4, 12); s.wet = false;
      groundTilt(s, x, z, s.heading, 0.5, 1, 1);
      return;
    }
  }
  pickables() { return listPicks(this.list, this.picks ||= [], (s) => s.grp.visible && s.lv === 'out', (s) => s.y + 0.03); }
  scare(x, z, r) {
    for (const s of this.list) if (s.lv === 'out' && s.state !== 'gone' && s.state !== 'flee' && s.state !== 'swim' && Math.hypot(s.x - x, s.z - z) < r) {
      s.state = 'flee'; s.timer = this.rng.range(2, 3); s.headT = Math.atan2(s.x - x, s.z - z);
      this.ctx.audio && this.ctx.audio.play('rustle', { x: s.x, y: groundAt(s.x, s.z), z: s.z, gain: 0.25, size: 0.3 });
    }
  }
  // something near by: it stops where it is, head turned to it; very close, it goes
  notice(x, z, r, k = 0.5) {
    for (const s of this.list) {
      if (s.lv !== 'out' || (s.state !== 'bask' && s.state !== 'go')) continue;
      const d = Math.hypot(s.x - x, s.z - z) * s.bold;
      if (d < r * 0.3 * k) this.scare(x, z, r);
      else if (d < r * 0.8) { s.pause = this.rng.range(1.5, 3.5); s.lookT = clamp(wrapAngle(Math.atan2(x - s.x, z - s.z) - s.heading), -1, 1); s.lookIn = s.pause; }
    }
  }
  // the body (snout to tail, ~0.8 m) on land at (x, z): clear of rocks and trunks
  landOK(x, z, h) { return bodyClear(x, z, h, 0.4, 0.08); }
  // the body afloat at (x, z): no rock breaking the surface under it, no trunk
  swimOK(x, z, h) {
    const wl = waterLevel(z) - 0.03, sh = Math.sin(h) * 0.4, ch = Math.cos(h) * 0.4;
    for (let k = -1; k <= 1; k++) if (rockTop(x + sh * k, z + ch * k) > wl || trunkAt(x + sh * k, z + ch * k, 0.08)) return false;
    return true;
  }
  okAt(s, x, z, h) { return isWater(x, z) ? s.state === 'swim' && this.swimOK(x, z, h) : this.landOK(x, z, h); }
  // A way across the creek from here (TR-132): roughly square to the current, a short swim (under ~8 m) through
  // shallow water (under 0.7 m) with no rock breaking the surface on the line, out onto a clear bank. The heading,
  // or null.
  crossing(s) {
    const side = Math.sign(streamCenter(s.z) - s.x) || 1, sl = streamSlope(s.z);
    const h = Math.atan2(side, -side * sl) + this.rng.range(-0.25, 0.25), sh = Math.sin(h), ch = Math.cos(h);
    let wet = false;
    for (let d = 0.2; d < 9; d += 0.2) {
      const x = s.x + sh * d, z = s.z + ch * d;
      if (!inView(x, z, 1)) return null;
      if (isWater(x, z)) {
        wet = true;
        if (waterLevel(z) - groundAt(x, z) > 0.7 || !this.swimOK(x, z, h)) return null;
      } else if (wet) {
        const lx = x + sh * 0.5, lz = z + ch * 0.5;
        return !isWater(lx, lz) && inView(lx, lz, 1) && this.landOK(lx, lz, h) ? h : null;
      }
    }
    return null;
  }
  update(dt, cursor) {
    const rng = this.rng, warm = U.uNight.value < 0.5 && U.uSeason.value < 1.6 && U.uRain.value < 0.6;
    drainGrass(this.ctx);
    if (!this.thinned) { this.thinned = true; for (const s of this.list) grassQ.push([s.home.x, s.home.z, 1.3, 0.7]); }
    for (const s of this.list) {
      s.timer -= dt; s.swimCool -= dt;
      if (s.state === 'gone') {
        s.grp.visible = false;
        if (s.timer < 0 && warm) { this.place(s); s.fade = 0; s.lv = 'back'; } else continue;
      }
      // cold, dark or wet: it slides back to its own spot on the bank and fades into the grass there (a swim in
      // progress is finished first)
      const lv = gate(s, warm, rng, dt);
      if (lv === 'home' && (s.state === 'bask' || s.state === 'go')) { s.state = 'home'; s.timer = 8; }
      else if ((lv === 'hide' || lv === 'back') && (s.state === 'go' || s.state === 'home')) { s.state = 'bask'; s.timer = rng.range(5, 14); }
      if (lv === 'away' || lv === 'wake') { showFade(s); continue; }
      if (lv === 'out' && cursor && cursor.active && Math.hypot(cursor.x - s.x, cursor.z - s.z) < 0.9) this.scare(cursor.x, cursor.z, 1.5);
      let speedT = 0;
      if (s.state === 'bask') {
        if (s.timer < 0 && lv === 'out') {
          s.state = 'go'; s.timer = rng.range(1, 2.5);
          // wander, but back toward its own stretch of bank once more than ~6 m from it
          const hx = s.home.x - s.x, hz = s.home.z - s.z;
          s.headT = Math.hypot(hx, hz) > 6 ? Math.atan2(hx, hz) + rng.range(-0.5, 0.5) : s.heading + rng.range(-1, 1);
        }
      } else if (s.state === 'go') { speedT = 0.3; if (s.timer < 0) { s.state = 'bask'; s.timer = rng.range(5, 14); } }
      else if (s.state === 'home') {
        speedT = 0.3;
        const hx = s.home.x - s.x, hz = s.home.z - s.z;
        s.headT = Math.atan2(hx, hz);
        if (Math.hypot(hx, hz) < 0.4 || s.timer < 0) { s.lv = 'hide'; s.state = 'bask'; s.timer = rng.range(5, 14); }
      } else if (s.state === 'flee') {
        speedT = 1.1;
        // pouring away into the grass: it fades as it goes instead of winking out
        if (s.timer < 0 && (s.fade = Math.max(0, s.fade - dt)) === 0) { s.state = 'gone'; s.timer = rng.range(20, 45); }
      } else if (s.state === 'swim') {
        // a calm swim across: a slow, wide S at the surface, and out on the far bank
        speedT = 0.32;
        if (s.timer < 0) { s.swimH = Math.atan2(Math.sign(s.x - streamCenter(s.z)) || 1, 0); s.timer = 20; } // too long: make for the nearer bank
        s.headT = s.swimH;
      }
      // now and then it stops along the way, head up, then pours on
      s.pause -= dt;
      if (s.state === 'go' && s.pause < -1.2 && rng.next() < dt * 0.5) s.pause = rng.range(0.4, 1.4);
      if (s.pause > 0 && s.state === 'go') { speedT = 0; s.timer += dt; }
      // A snake can't turn where it lies: it goes round in a curve, the body following the head's own path, so the turn
      // comes only as fast as it is moving (without swinging the body into a rock or a trunk)
      const err0 = Math.abs(angleDiff(s.heading, s.headT)), nh = steerYaw(s, s.heading, s.headT, Math.min(s.state === 'flee' ? 5 : 2.5, 0.05 + s.speed * 3.2), 14, dt);
      if (nh !== s.heading) { if (this.okAt(s, s.x, s.z, nh) || (!this.okAt(s, s.x, s.z, s.heading) && !isWater(s.x, s.z) && bodyPen(s.x, s.z, nh, 0.4, 0.08) <= Math.max(0, bodyPen(s.x, s.z, s.heading, 0.4, 0.08)))) s.heading = nh; else s.yawV = 0; }
      const err = Math.abs(angleDiff(s.heading, s.headT));
      s.speed = approach(s.speed, speedT * (s.state === 'swim' ? Math.max(0, Math.cos(err)) ** 2 : err0 > 1.2 ? 0.6 : 1), s.state === 'flee' ? 3.5 : 0.5, 1.2, dt);
      const nx = s.x + Math.sin(s.heading) * s.speed * dt, nz = s.z + Math.cos(s.heading) * s.speed * dt;
      if (s.state === 'swim') {
        if (this.okAt(s, nx, nz, s.heading) && inView(nx, nz, 1)) { s.x = nx; s.z = nz; }
        else if (err < 0.2) s.swimH = s.heading + (s.side = s.side || 1) * 0.6; // a rock in the way: round it
        const wet = isWater(s.x, s.z);
        if (wet) s.wet = true;
        else if (s.wet && Math.hypot(s.x - s.landX, s.z - s.landZ) > 0.35) {
          // out on the far bank: this stretch is home now
          s.state = 'bask'; s.timer = rng.range(5, 14); s.wet = false; s.home.x = s.x; s.home.z = s.z; s.swimCool = rng.range(60, 120);
        }
        if (wet) { s.landX = s.x; s.landZ = s.z; }
      } else if (isWater(nx, nz, -0.02) && s.state === 'go' && lv === 'out' && err < 0.2 && s.swimCool <= 0) {
        // the water's edge: now and then it slips in and swims across, otherwise it turns along the bank
        const h = rng.chance(0.5) ? this.crossing(s) : null;
        if (h !== null) { s.state = 'swim'; s.swimH = s.headT = h; s.timer = 30; s.wet = false; s.landX = s.x; s.landZ = s.z; }
        else { s.headT = s.heading + 1.2; s.swimCool = 3; }
      } else if (isWater(nx, nz, -0.02) || !inView(nx, nz, 1) || !this.landOK(nx, nz, s.heading)) {
        // water, the valley's edge, or a rock or a trunk: slide round it instead of through
        if (err < 0.2) s.headT = s.heading + 1.2;
      } else { s.x = nx; s.z = nz; }
      // the wave stays put on the ground as the body slides through it; a little wider swimming
      s.u.uPhase.value += s.speed * 16 * dt / 1.3;
      if (s.u.uPhase.value > 1e4) s.u.uPhase.value %= Math.PI * 2;
      // the body lies along the curve it is on, and the head looks about on its own
      s.curve = follow(s.curve, clamp(1.3 * s.yawV / Math.max(0.12, s.speed), -4, 4) * Math.min(1, s.speed / 0.1), 0.18, dt);
      s.lookIn -= dt;
      if (s.lookIn < 0) { s.lookIn = rng.range(1.5, 6); s.lookT = s.state === 'bask' ? rng.range(-0.9, 0.9) : 0; }
      s.look = follow(s.look, s.speed > 0.05 ? clamp(angleDiff(s.heading, s.headT), -0.8, 0.8) : s.lookT, 0.25, dt);
      s.u.uCurve.value.set(s.curve, s.look * 0.45);
      const afloat = s.state === 'swim' && isWater(s.x, s.z);
      s.u.uAmp.value += ((afloat ? 0.045 : 0.03) - s.u.uAmp.value) * Math.min(1, dt * 2);
      if (afloat) {
        // riding at the surface, level, with a faint ring off the head now and then
        s.y += (waterLevel(s.z) - 0.015 - s.y) * Math.min(1, dt * 6);
        easeTilt(s, 0, 0, 0.5, dt, 4);
        if ((s.ripT -= dt) < 0 && s.speed > 0.1) { s.ripT = 0.5; this.ctx.water && this.ctx.water.disturb(s.x + Math.sin(s.heading) * 0.4, s.z + Math.cos(s.heading) * 0.4, 0.12, 0.006); }
      } else {
        s.y = groundAt(s.x, s.z);
        if (s.speed > 0.02) groundTilt(s, s.x, s.z, s.heading, 0.5, dt, 6);
      }
      // its level of detail (and, far past seeing, a dither away: folded into the fade from the next frame)
      const px = screenPx(s.x, s.y, s.z, 0.6), L = lodLevel(s, px);
      s.distK = farFade(px);
      if (s.mesh.geometry !== this.geos[L]) s.mesh.geometry = this.geos[L];
      showFade(s);
      s.grp.position.set(s.x, s.y, s.z);
      s.grp.rotation.set(-s.tp, s.heading, s.tr);
    }
  }
}
