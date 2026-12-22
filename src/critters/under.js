// Life under stones: turn a rock over and something is usually there. On land a ground beetle
// sprints for cover, a millipede ambles off (and curls up if poked), or a tiger salamander waddles
// away; in the creek a sculpin darts to the next stone, a stonefly nymph clings to the bed and
// caddisfly larvae drag their pebble cases. Also leaves a damp, dark patch where the stone lay.
import * as THREE from 'three';
import { RNG, clamp, smoothstep } from '../noise.js';
import { groundAt, isWater, normalAt, lateral, streamHalfW, bioAt } from '../world/shape.js';
import { U } from '../core/env.js';
import { build, critterMaterial, screenPx, farFade, listPicks } from './kit.js';
import { approach, follow, steerYaw, wrapAngle } from './motion.js';

const SPECIES = {
  beetle:     { label: 'Ground Beetle', guide: 'beetle', r: 0.25 },
  millipede:  { label: 'Millipede', guide: 'millipede', r: 0.3 },
  salamander: { label: 'Western Tiger Salamander', guide: 'salamander', r: 0.4 },
  sculpin:    { label: 'Mottled Sculpin', guide: 'sculpin', r: 0.35 },
  stonefly:   { label: 'Stonefly Nymph', guide: 'stonefly', r: 0.25 },
  caddis:     { label: 'Caddisfly Larva', guide: 'caddis', r: 0.25 },
};

const _n = new THREE.Vector3();
// damp patches: a fixed pool, all in one geometry built at boot (no new geometry per stone, TR-087)
const PATCH_N = 8, PATCH_SEG = 28, PATCH_RINGS = 3, PATCH_V = 1 + PATCH_SEG * PATCH_RINGS;
// body scale over the model's own size: about 2-2.5x life size (owner Q7), so a 2 cm beetle is ~5 cm
const SIZE = { beetle: 1.15, millipede: 0.9, salamander: 1.5, sculpin: 1.75, stonefly: 1.7, caddis: 1.9 };
// each model's length (m, before SIZE), for its size on screen: far past seeing, it shrinks away (TR-037)
const LEN = { beetle: 0.05, millipede: 0.17, salamander: 0.21, sculpin: 0.11, stonefly: 0.07, caddis: 0.03 };
const MILLI_N = 16;

function legs(list, n, z0, z1, x, len, c, y = 0.004, splay = 0.45) {
  for (let i = 0; i < n; i++) {
    const z = n === 1 ? z0 : z0 + (z1 - z0) * i / (n - 1);
    for (const s of [1, -1]) list.push({ type: 'box', p: [s * (x + len * 0.45), y, z], s: [len, 0.0016, 0.0016], r: [0, s * (i - (n - 1) / 2) * splay, -s * 0.35], c });
  }
}

function makeGeos() {
  const G = {};
  {
    const shell = [0.05, 0.06, 0.065], sheen = [0.07, 0.1, 0.09], leg = [0.04, 0.04, 0.04];
    const p = [
      { p: [0, 0.009, -0.004], s: [0.011, 0.0072, 0.018], c: shell },
      { p: [0, 0.0105, -0.004], s: [0.008, 0.004, 0.015], c: sheen },
      { p: [0, 0.009, 0.013], s: [0.0085, 0.006, 0.007], c: shell },
      { p: [0, 0.008, 0.021], s: [0.0055, 0.004, 0.0055], c: shell },
      { type: 'box', p: [0.007, 0.009, 0.03], s: [0.0012, 0.0012, 0.016], r: [0, 0.35, 0], c: leg },
      { type: 'box', p: [-0.007, 0.009, 0.03], s: [0.0012, 0.0012, 0.016], r: [0, -0.35, 0], c: leg },
    ];
    legs(p, 3, -0.008, 0.012, 0.008, 0.016, leg);
    G.beetle = build(p);
  }
  {
    // tiger salamander: a broad, blunt head with big dark bulging eyes, a stout body, sturdy splayed legs
    // with four- and five-toed feet, and a deep tail flattened side to side like a paddle
    const dark = [0.1, 0.11, 0.07], yel = [0.72, 0.62, 0.18], belly = [0.55, 0.5, 0.22];
    const p = [
      { p: [0, 0.013, 0.072], s: [0.021, 0.0115, 0.023], c: dark },
      { p: [0, 0.009, 0.074], s: [0.019, 0.007, 0.021], c: belly },
      { p: [0, 0.0105, 0.093], s: [0.016, 0.0065, 0.006], c: dark },
      { p: [0, 0.015, 0.025], s: [0.0205, 0.0135, 0.05], c: dark },
      { p: [0, 0.0095, 0.025], s: [0.018, 0.0085, 0.046], c: belly },
      { p: [0, 0.0135, -0.025], s: [0.017, 0.0125, 0.03], c: dark },
      // tail: deep and thin, tapering to a point, with a low keel along the top
      { p: [0, 0.0135, -0.06], s: [0.009, 0.013, 0.022], c: dark },
      { type: 'cone', p: [0, 0.0125, -0.115], s: [0.0055, 0.1, 0.0135], r: [-Math.PI / 2, 0, 0], c: dark, seg: 10 },
      { type: 'cone', p: [0, 0.019, -0.11], s: [0.0016, 0.085, 0.006], r: [-Math.PI / 2, 0, 0], c: dark, seg: 6 },
    ];
    // eyes: dark, bulging, set high on the sides of the head, each with a tiny glint
    for (const s of [1, -1]) {
      p.push({ p: [s * 0.0135, 0.0185, 0.081], s: [0.0072, 0.0068, 0.0076], c: dark, seg: 8 });
      p.push({ p: [s * 0.0158, 0.021, 0.0825], s: [0.0062, 0.006, 0.0066], c: [0.05, 0.045, 0.03], seg: 8 });
      p.push({ p: [s * 0.0185, 0.0245, 0.085], s: [0.0016, 0.0016, 0.0016], c: [0.85, 0.82, 0.7], seg: 5 });
    }
    const rng = new RNG(71);
    for (let i = 0; i < 13; i++) {
      const z = rng.range(-0.13, 0.085), w = z > 0.05 ? 0.014 : z > -0.04 ? 0.015 : z > -0.08 ? 0.006 : 0.004;
      const y = z < -0.05 ? 0.013 + rng.range(-0.004, 0.005) : 0.021;
      const x = z < -0.05 ? (rng.chance(0.5) ? 1 : -1) * w : rng.range(-w, w); // on the tail: blotches on its flanks
      p.push({ p: [x, y, z], s: [rng.range(0.004, 0.007), 0.004, rng.range(0.005, 0.009)], c: yel, seg: 6 });
    }
    // legs: a thick upper limb, a forearm angled down to the ground, and a splayed foot with toes
    for (const [z, s] of [[0.048, 1], [0.048, -1], [-0.028, 1], [-0.028, -1]]) {
      const fr = z > 0 ? 1 : -1;
      p.push({ p: [s * 0.022, 0.011, z], s: [0.012, 0.0068, 0.0075], r: [0, s * fr * -0.35, -s * 0.25], c: dark, seg: 8 });
      p.push({ p: [s * 0.033, 0.0055, z + fr * 0.004], s: [0.0065, 0.0095, 0.0065], r: [0, 0, s * 0.45], c: dark, seg: 8 });
      p.push({ p: [s * 0.037, 0.0018, z + fr * 0.007], s: [0.008, 0.0022, 0.0075], c: dark, seg: 6 });
      const nt = z > 0 ? 4 : 5;
      for (let k = 0; k < nt; k++) {
        const f = (k - (nt - 1) / 2) * 0.42 + fr * 0.45, dx = s * Math.cos(f), dz = Math.sin(f);
        p.push({ p: [s * 0.037 + dx * 0.009, 0.0015, z + fr * 0.007 + dz * 0.009], s: [0.0045, 0.0014, 0.0016], r: [0, Math.atan2(-dz, dx), 0], c: dark, seg: 5 });
      }
    }
    G.salamander = build(p);
  }
  {
    const seg = [0.22, 0.09, 0.05], spot = [0.75, 0.55, 0.15], leg = [0.55, 0.45, 0.3];
    G.milliSeg = build([
      { p: [0, 0.0055, 0], s: [0.0058, 0.0048, 0.0062], c: seg, seg: 8 },
      { p: [0.0048, 0.0062, 0], s: [0.0016, 0.0016, 0.0022], c: spot, seg: 5 },
      { p: [-0.0048, 0.0062, 0], s: [0.0016, 0.0016, 0.0022], c: spot, seg: 5 },
      { type: 'box', p: [0.0062, 0.0015, 0], s: [0.004, 0.001, 0.001], r: [0, 0, -0.6], c: leg },
      { type: 'box', p: [-0.0062, 0.0015, 0], s: [0.004, 0.001, 0.001], r: [0, 0, 0.6], c: leg },
    ]);
    G.milliHead = build([
      { p: [0, 0.005, 0], s: [0.0055, 0.0045, 0.006], c: [0.12, 0.05, 0.03], seg: 8 },
      { type: 'box', p: [0.004, 0.007, 0.008], s: [0.001, 0.001, 0.01], r: [0.3, 0.5, 0], c: leg },
      { type: 'box', p: [-0.004, 0.007, 0.008], s: [0.001, 0.001, 0.01], r: [0.3, -0.5, 0], c: leg },
    ]);
  }
  {
    // mottled sculpin: a wide, flat head (the broadest part of the fish) with the eyes on top, a body tapering
    // to a slim tail, big fan-shaped pectoral fins spread on the gravel, two soft dorsal fins and a rounded tail
    // fin; mottled olive-brown with dark saddles, pale beneath
    const olive = [0.14, 0.125, 0.06], light = [0.25, 0.225, 0.12], dark = [0.045, 0.04, 0.024], pale = [0.42, 0.39, 0.28], fin = [0.2, 0.18, 0.1];
    const p = [
      { p: [0, 0.0085, 0.021], s: [0.0215, 0.008, 0.02], c: olive },
      { p: [0, 0.0055, 0.022], s: [0.02, 0.0045, 0.019], c: pale },
      { p: [0, 0.0072, 0.039], s: [0.0125, 0.0042, 0.006], c: olive },
      { p: [0, 0.0058, 0.043], s: [0.0105, 0.0013, 0.0022], c: dark },
      { p: [0, 0.009, -0.006], s: [0.0145, 0.0095, 0.026], c: olive },
      { p: [0, 0.0062, -0.006], s: [0.012, 0.005, 0.024], c: pale },
      { type: 'cone', p: [0, 0.0085, -0.043], s: [0.0074, 0.038, 0.0068], r: [-Math.PI / 2, 0, 0], c: olive, seg: 8 },
      // tail fin: a soft rounded fan growing straight out of the tail, barred
      { p: [0, 0.0088, -0.064], s: [0.0012, 0.0085, 0.0135], c: fin, seg: 10 },
      { p: [0, 0.0088, -0.066], s: [0.0014, 0.0072, 0.0022], c: dark, seg: 6 },
      // dorsal fins: a small spiny one over the shoulders, a long soft one behind
      { p: [0, 0.0165, 0.003], s: [0.0012, 0.005, 0.009], c: fin, seg: 8 },
      { p: [0, 0.0155, -0.025], s: [0.0012, 0.0055, 0.017], c: fin, seg: 8 },
      { p: [0, 0.0035, -0.03], s: [0.0012, 0.0035, 0.013], c: fin, seg: 8 },
      // eyes high on the head, gold with a dark pupil
      { p: [0.0068, 0.0155, 0.029], s: [0.0034, 0.003, 0.0034], c: [0.62, 0.52, 0.22], seg: 6 },
      { p: [-0.0068, 0.0155, 0.029], s: [0.0034, 0.003, 0.0034], c: [0.62, 0.52, 0.22], seg: 6 },
      { p: [0.0072, 0.0178, 0.0305], s: [0.0017, 0.0012, 0.0017], c: [0.03, 0.03, 0.02], seg: 5 },
      { p: [-0.0072, 0.0178, 0.0305], s: [0.0017, 0.0012, 0.0017], c: [0.03, 0.03, 0.02], seg: 5 },
    ];
    // pectoral fins: broad fans spread flat and slightly drooping, barred with dark rays
    for (const s of [1, -1]) {
      p.push({ p: [s * 0.024, 0.0045, 0.009], s: [0.017, 0.0012, 0.013], r: [0, s * 0.35, -s * 0.12], c: fin, seg: 10 });
      for (const k of [0.45, 0.8]) p.push({ p: [s * (0.012 + 0.022 * k), 0.0058, 0.009 - 0.008 * k], s: [0.0028, 0.0009, 0.011 * (1.15 - k * 0.35)], r: [0, s * 0.35, -s * 0.12], c: dark, seg: 6 });
      p.push({ p: [s * 0.012, 0.003, -0.006], s: [0.008, 0.0012, 0.006], r: [0, s * 0.5, 0], c: fin, seg: 6 });
    }
    // mottling: dark saddles across the back, blotches and paler freckles all over the upper side
    for (const z of [0.004, -0.02, -0.042]) p.push({ p: [0, 0.0158 - (z < -0.03 ? 0.003 : 0), z], s: [z < -0.03 ? 0.006 : 0.0105, 0.0024, 0.0055], c: dark, seg: 6 });
    const rng = new RNG(72);
    for (let i = 0; i < 16; i++) {
      const z = rng.range(-0.035, 0.036), w = z > 0.008 ? 0.016 : 0.009;
      p.push({ p: [rng.range(-w, w), z > 0.008 ? 0.014 : 0.016, z], s: [rng.range(0.0028, 0.0048), 0.0022, rng.range(0.003, 0.0055)], c: rng.chance(0.65) ? dark : light, seg: 5 });
    }
    G.sculpin = build(p);
  }
  {
    const body = [0.42, 0.33, 0.15], dark = [0.2, 0.15, 0.07];
    const p = [
      { p: [0, 0.004, 0.02], s: [0.0055, 0.0028, 0.0055], c: dark },
      { p: [0, 0.004, 0.011], s: [0.0068, 0.0026, 0.004], c: body },
      { p: [0, 0.004, 0.004], s: [0.0072, 0.0026, 0.004], c: dark },
      { p: [0, 0.004, -0.003], s: [0.007, 0.0026, 0.004], c: body },
      { p: [0, 0.0038, -0.017], s: [0.0055, 0.0024, 0.012], c: body },
      { type: 'box', p: [0.002, 0.004, -0.036], s: [0.0008, 0.0008, 0.014], r: [0, 0.12, 0], c: dark },
      { type: 'box', p: [-0.002, 0.004, -0.036], s: [0.0008, 0.0008, 0.014], r: [0, -0.12, 0], c: dark },
      { type: 'box', p: [0.004, 0.0045, 0.03], s: [0.0007, 0.0007, 0.014], r: [0, 0.3, 0], c: dark },
      { type: 'box', p: [-0.004, 0.0045, 0.03], s: [0.0007, 0.0007, 0.014], r: [0, -0.3, 0], c: dark },
    ];
    legs(p, 3, -0.003, 0.011, 0.006, 0.013, dark, 0.003, 0.6);
    G.stonefly = build(p);
  }
  {
    const rng = new RNG(73);
    const p = [
      { type: 'cyl', rt: 0.0042, rb: 0.0048, p: [0, 0.005, 0], s: [1, 0.026, 1], r: [Math.PI / 2, 0, 0], c: [0.2, 0.17, 0.12], seg: 8 },
      { p: [0, 0.005, 0.014], s: [0.0032, 0.003, 0.004], c: [0.15, 0.1, 0.05], seg: 6 },
    ];
    for (let i = 0; i < 14; i++) {
      const a = rng.range(0, 6.28), z = rng.range(-0.012, 0.012);
      const t = rng.range(0.13, 0.34); // sand grains and tiny pebbles: tans and browns
      p.push({ p: [Math.cos(a) * 0.0045, 0.005 + Math.sin(a) * 0.0045, z], s: [0.0022, 0.0018, 0.0024], c: [t, t * 0.92, t * 0.8], seg: 5 });
    }
    legs(p, 3, 0.012, 0.016, 0.003, 0.006, [0.2, 0.15, 0.08], 0.003, 0.3);
    G.caddis = build(p);
  }
  return G;
}

// how each gets about: turning (rad/s), getting going and stopping (m/s2), and how it swings from side to side as it
// goes (rad, and rad of swing per metre of ground at life size)
const GAIT = {
  beetle: { turn: 9, acc: 5, dec: 7, wag: 0, wave: 0 },
  millipede: { turn: 1.6, acc: 0.1, dec: 0.15, wag: 0, wave: 0 },
  salamander: { turn: 2.2, acc: 0.25, dec: 0.3, wag: 0.17, wave: 130 },
  sculpin: { turn: 13, acc: 14, dec: 3.2, wag: 0.2, wave: 45 },
  stonefly: { turn: 2, acc: 0.12, dec: 0.2, wag: 0.05, wave: 300 },
  caddis: { turn: 0.7, acc: 0.03, dec: 0.05, wag: 0, wave: 0 },
};

export class UnderRock {
  constructor(scene, ctx) {
    this.scene = scene; this.ctx = ctx;
    this.rng = new RNG(8282);
    this.geo = makeGeos();
    this.mat = critterMaterial({ coat: 'shell', rough: 0.55 });
    this.matShiny = critterMaterial({ coat: 'shell', rough: 0.22 });
    // the millipede's instanced body has a material of its own: one material drawn both instanced and not would
    // have three re-resolve its program on every draw (TR-038)
    this.matInst = critterMaterial({ coat: 'shell', rough: 0.55 });
    this.list = [];
    this.pending = [];
    this.patches = [];
    this.patchMat = new THREE.MeshStandardMaterial({ color: 0x1d150e, roughness: 0.55, transparent: true, depthWrite: false, vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2 });
    this.buildPatchPool();
    // one of everything that can turn up under a stone sits far below the world for the first frames, so its
    // shader is compiled with the rest at load and its geometry uploaded (no hitch on the first flip, TR-035)
    const warm = this.warm = new THREE.Group();
    warm.position.set(0, -400, 0);
    for (const [k, mat] of [['beetle', this.matShiny], ['salamander', this.mat], ['milliSeg', this.mat], ['milliHead', this.mat], ['sculpin', this.mat], ['stonefly', this.mat], ['caddis', this.mat]]) {
      const m = new THREE.Mesh(this.geo[k], mat);
      m.scale.setScalar(0.01); m.frustumCulled = false;
      warm.add(m);
    }
    // (and the millipede's instanced body, its own shader variant)
    const wi = new THREE.InstancedMesh(this.geo.milliSeg, this.matInst, 1);
    wi.setMatrixAt(0, new THREE.Matrix4().makeScale(0.01, 0.01, 0.01)); wi.frustumCulled = false;
    warm.add(wi);
    scene.add(warm);
    this.warmFrames = 0;
  }

  // every damp patch shares one mesh: PATCH_N slots of a ringed disc, draped over the ground when used
  buildPatchPool() {
    const nv = PATCH_N * PATCH_V;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nv * 3), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(nv * 4), 4));
    const idx = [];
    for (let s = 0; s < PATCH_N; s++) {
      const o = s * PATCH_V;
      for (let i = 0; i < PATCH_SEG; i++) idx.push(o, o + 1 + ((i + 1) % PATCH_SEG), o + 1 + i);
      for (let k = 1; k < PATCH_RINGS; k++) for (let i = 0; i < PATCH_SEG; i++) {
        const a = o + 1 + (k - 1) * PATCH_SEG + i, b = o + 1 + (k - 1) * PATCH_SEG + ((i + 1) % PATCH_SEG), c = a + PATCH_SEG, d = b + PATCH_SEG;
        idx.push(a, b, c, b, d, c);
      }
    }
    g.setIndex(idx);
    g.computeVertexNormals();
    this.patchGeo = g;
    this.patchSlot = Array.from({ length: PATCH_N }, () => null);
    // the base alpha of each vertex in a slot: dark in the middle, fading to nothing at the rim
    this.patchA = new Float32Array(PATCH_V);
    this.patchA[0] = 0.85;
    for (let k = 1; k <= PATCH_RINGS; k++) for (let i = 0; i < PATCH_SEG; i++) this.patchA[1 + (k - 1) * PATCH_SEG + i] = k === PATCH_RINGS ? 0 : 0.85 - k * 0.2;
    const m = this.patchMesh = new THREE.Mesh(g, this.patchMat);
    m.frustumCulled = false; // its slots are spread over the world; it is hidden when no patch is showing
    m.receiveShadow = true;
    this.scene.add(m);
  }

  // what tends to live under a stone here
  choose(x, z, wet) {
    const r = this.rng.next();
    if (wet) return r < 0.36 ? 'sculpin' : r < 0.7 ? 'stonefly' : 'caddis';
    const damp = Math.abs(lateral(x, z)) < streamHalfW(z) * 2.4 || bioAt(x, z).forest > 0.5;
    if (damp) return r < 0.42 ? 'beetle' : r < 0.7 ? 'millipede' : 'salamander';
    return r < 0.65 ? 'beetle' : 'millipede';
  }

  // a stone was lifted off x, z; reveal what was under it after `delay` seconds
  reveal(x, z, r, wet, delay = 0.3) {
    const kind = this.choose(x, z, wet);
    this.pending.push({ x, z, r, wet, kind, t: delay });
    if (!wet) this.addPatch(x, z, r);
    return SPECIES[kind];
  }

  // a damp, dark print where the stone lay: drape a free slot of the pool over the ground (or reuse the oldest)
  addPatch(x, z, r) {
    const rng = this.rng;
    let s = this.patchSlot.indexOf(null);
    if (s < 0) {
      let old = null;
      for (const p of this.patches) if (!old || p.t > old.t) old = p;
      s = old.slot; this.patches.splice(this.patches.indexOf(old), 1);
    }
    const pos = this.patchGeo.attributes.position, o = s * PATCH_V;
    pos.setXYZ(o, x, groundAt(x, z) + 0.012, z);
    const jit = this._jit || (this._jit = new Float32Array(PATCH_SEG));
    for (let i = 0; i < PATCH_SEG; i++) jit[i] = rng.range(0.75, 1.05);
    for (let k = 1; k <= PATCH_RINGS; k++) {
      for (let i = 0; i < PATCH_SEG; i++) {
        const a = i / PATCH_SEG * Math.PI * 2, rr = r * 0.85 * (k / PATCH_RINGS) * jit[i];
        const px = x + Math.cos(a) * rr, pz = z + Math.sin(a) * rr;
        pos.setXYZ(o + 1 + (k - 1) * PATCH_SEG + i, px, groundAt(px, pz) + 0.012, pz);
      }
    }
    pos.addUpdateRange(o * 3, PATCH_V * 3); pos.needsUpdate = true;
    this.patchGeo.computeVertexNormals();
    const p = { slot: s, t: 0, life: 45 };
    this.patchSlot[s] = p;
    this.patches.push(p);
    this.setPatchAlpha(p, 0);
  }

  setPatchAlpha(p, f) {
    const col = this.patchGeo.attributes.color, a = col.array, o = p.slot * PATCH_V, A = this.patchA;
    for (let i = 0; i < PATCH_V; i++) { const j = (o + i) * 4; a[j] = a[j + 1] = a[j + 2] = 1; a[j + 3] = A[i] * f; }
    col.addUpdateRange(o * 4, PATCH_V * 4); col.needsUpdate = true;
  }

  spawn(p) {
    const rng = this.rng;
    const sp = SPECIES[p.kind];
    const a = rng.range(0, 6.28), d = rng.range(0, p.r * 0.35);
    const c = {
      kind: p.kind, x: p.x + Math.cos(a) * d, z: p.z + Math.sin(a) * d, heading: rng.range(0, 6.28),
      state: 'go', want: 0, yawV: 0, v: 0, way: 0, bend: 0, t: 0, timer: 0, age: 0, scale: 0, grow: 1, speed: 0, turn: 0, darts: 0, wet: p.wet,
      pick: { r: sp.r, label: sp.label, guide: sp.guide, kind: 'under' },
    };
    c.pick.obj = c; c.want = c.heading;
    const grp = new THREE.Group();
    if (p.kind === 'millipede') {
      // the head, and the body segments as one instanced mesh (two draws, not sixteen); c.segs[k] is each segment's
      // pose (the head's is its mesh), copied into the instances once posed
      const head = new THREE.Mesh(this.geo.milliHead, this.mat);
      head.castShadow = true;
      this.scene.add(head);
      c.segs = [head];
      for (let i = 1; i < MILLI_N; i++) c.segs.push(new THREE.Object3D());
      const im = c.im = new THREE.InstancedMesh(this.geo.milliSeg, this.matInst, MILLI_N - 1);
      im.castShadow = true; im.frustumCulled = false; // it moves about a stone: one small draw, never stale bounds
      this.scene.add(im);
      c.trail = [];
      c.life = 30;
    } else {
      const m = new THREE.Mesh(this.geo[p.kind], p.kind === 'beetle' ? this.matShiny : this.mat);
      m.castShadow = true;
      grp.add(m);
      c.mesh = m;
      if (p.kind === 'caddis') {
        // a few larvae share the underside of a stone
        for (let i = 0; i < 2; i++) {
          const m2 = new THREE.Mesh(this.geo.caddis, this.mat);
          m2.position.set(rng.range(-0.08, 0.08), 0, rng.range(-0.08, 0.08)); m2.rotation.y = rng.range(0, 6.28);
          grp.add(m2);
        }
      }
    }
    c.grp = grp;
    c.size = SIZE[p.kind];
    c.life = c.life || { beetle: 4.5, salamander: 28, sculpin: 9, stonefly: 22, caddis: 35 }[p.kind];
    this.scene.add(grp);
    this.list.push(c);
    this.startMove(c, true);
  }

  startMove(c, first = false) {
    const rng = this.rng;
    switch (c.kind) {
      case 'beetle': c.state = 'go'; c.speed = rng.range(0.45, 0.7); c.timer = rng.range(0.4, 0.9); c.turn = rng.range(-3, 3); break;
      case 'millipede': c.state = 'go'; c.speed = 0.045; c.timer = rng.range(2, 5); c.turn = rng.range(-0.8, 0.8); break;
      case 'salamander': c.state = first ? 'pause' : 'go'; c.speed = 0.07; c.timer = first ? 1.2 : rng.range(1.2, 2.5); c.turn = rng.range(-0.6, 0.6); break;
      case 'sculpin': c.state = 'go'; c.speed = rng.range(0.8, 1.3); c.timer = rng.range(0.18, 0.32); c.turn = 0; c.want = c.heading + rng.range(-1.2, 1.2); c.darts++; break;
      case 'stonefly': c.state = 'go'; c.speed = 0.035; c.timer = rng.range(1, 3); c.turn = rng.range(-1, 1); break;
      case 'caddis': c.state = 'go'; c.speed = 0.008; c.timer = rng.range(3, 6); c.turn = rng.range(-0.3, 0.3); break;
      default: break;
    }
  }

  pickables() { return listPicks(this.list, this.picks ||= [], (c) => c.state !== 'hide', 0.04); }

  scare(x, z, r) {
    for (const c of this.list) {
      if (Math.hypot(c.x - x, c.z - z) > r || c.state === 'hide') continue;
      if (c.kind === 'beetle' || c.kind === 'sculpin') { this.startMove(c); c.want = Math.atan2(c.x - x, c.z - z); }
    }
  }

  poke(c) {
    const a = this.ctx.audio;
    if (c.kind === 'millipede') { c.state = 'curl'; c.timer = 4.5; c.curl = 0; a && a.play('tick', { x: c.x, y: c.y, z: c.z, gain: 0.25 }); return; }
    if (c.kind === 'salamander') { c.state = 'pause'; c.timer = 1.6; c.want = c.heading + Math.PI * 0.6; return; }
    if (c.kind === 'caddis') { c.state = 'pause'; c.timer = 4; return; }
    this.startMove(c);
    c.want = c.heading + Math.PI + this.rng.range(-0.6, 0.6);
  }

  surfaceY(c) {
    const g = groundAt(c.x, c.z);
    return g + (c.wet ? 0.004 : 0.002);
  }

  update(dt) {
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const p = this.pending[i];
      p.t -= dt;
      if (p.t <= 0) { this.spawn(p); this.pending.splice(i, 1); }
    }
    // the warm instances have been drawn (shaders linked, buffers uploaded): put them away
    if (this.warm.visible && ++this.warmFrames > 6) this.warm.visible = false;
    for (let i = this.patches.length - 1; i >= 0; i--) {
      const p = this.patches[i];
      p.t += dt;
      if (p.t > p.life) { this.setPatchAlpha(p, 0); this.patchSlot[p.slot] = null; this.patches.splice(i, 1); continue; }
      this.setPatchAlpha(p, smoothstep(0, 0.3, p.t) * (1 - smoothstep(p.life * 0.4, p.life, p.t)));
    }
    this.patchMat.opacity = 0.75 - U.uRain.value * 0.3;
    this.patchMesh.visible = this.patches.length > 0 || this.warm.visible;
    const t = U.uTime.value;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const c = this.list[i];
      c.age += dt;
      c.timer -= dt;
      if (c.age > c.life && c.state !== 'hide' && c.state !== 'curl') { c.state = 'hide'; c.timer = 0.7; }
      if (c.state === 'go') {
        c.want += c.turn * dt;
        const g = GAIT[c.kind];
        c.v = approach(c.v, c.speed, g.acc, g.acc, dt);
        if (c.timer < 0) {
          if (c.kind === 'beetle') this.startMove(c);
          else if (c.kind === 'sculpin') { c.state = 'pause'; c.timer = this.rng.range(0.8, 2.2); if (c.darts >= 4) c.age = c.life; }
          else { c.state = 'pause'; c.timer = this.rng.range(0.5, c.kind === 'caddis' ? 4 : 1.5); }
        }
      } else if (c.state === 'pause') {
        if (c.timer < 0) this.startMove(c);
      } else if (c.state === 'curl') {
        c.curl = Math.min(1, c.curl + dt * 2.5);
        if (c.timer < 0) { c.curl = Math.max(0, c.curl - dt * 4); if (c.curl <= 0) this.startMove(c); }
      } else if (c.state === 'hide') {
        if (c.timer < 0) { this.remove(c); this.list.splice(i, 1); continue; }
      }
      // It comes round to the way it wants to go rather than snapping to it, gets going and coasts to a stop, and
      // everything it wags or patters is timed by the ground it covers
      const g = GAIT[c.kind], h0 = c.heading;
      if (c.state !== 'go') c.v = approach(c.v, 0, g.acc, g.dec, dt);
      if (c.state !== 'curl') c.heading = steerYaw(c, c.heading, c.want, g.turn, g.turn * 8, dt);
      c.bend = follow(c.bend, clamp(wrapAngle(c.heading - h0) / Math.max(dt, 1e-3) * 0.05, -0.3, 0.3), 0.08, dt);
      if (c.v > 1e-4) {
        const nx = c.x + Math.sin(c.heading) * c.v * dt, nz = c.z + Math.cos(c.heading) * c.v * dt;
        // land animals keep out of the water, water animals stay in it
        if (isWater(nx, nz) === c.wet && normalAt(nx, nz, _n).y > 0.55) { c.x = nx; c.z = nz; c.way += c.v * dt / c.size; }
        else { c.v = 0; if (Math.abs(wrapAngle(c.want - c.heading)) < 0.3) c.want = c.heading + Math.PI * (0.5 + this.rng.next()); }
      }
      // appear / burrow away
      const target = c.state === 'hide' ? 0 : 1;
      c.scale += (target - c.scale) * Math.min(1, dt * (c.state === 'hide' ? 6 : 10));
      c.y = this.surfaceY(c);
      if (c.kind === 'millipede') this.poseMillipede(c, dt);
      else {
        let yaw = c.heading;
        if (g.wag) yaw += Math.sin(c.way * g.wave) * g.wag * Math.min(1, c.v / (c.speed * 0.5 + 1e-4)) + c.bend;
        if (c.kind === 'beetle') c.mesh.position.y = Math.abs(Math.sin(c.way * 90)) * 0.0015;
        if (c.kind === 'sculpin' && c.state === 'pause') c.mesh.rotation.z = Math.sin(t * 3 + c.x) * 0.02;
        c.grp.position.set(c.x, c.y, c.z);
        c.grp.rotation.set(0, yaw, 0);
        const k = farFade(screenPx(c.x, c.y, c.z, LEN[c.kind] * c.size));
        c.grp.scale.setScalar(c.size * Math.max(c.scale * k, 0.001));
        c.grp.visible = k > 0;
      }
    }
  }

  // body segments follow the head's trail; curled up they coil into a flat spiral
  poseMillipede(c, dt) {
    const S = c.size, L = 0.0105 * S, far = farFade(screenPx(c.x, c.y, c.z, LEN.millipede * S));
    c.segs[0].visible = c.im.visible = far > 0;
    const tr = c.trail;
    if (!tr.length || Math.hypot(tr[0].x - c.x, tr[0].z - c.z) > L * 0.25) tr.unshift({ x: c.x, z: c.z });
    if (tr.length > 200) tr.length = 200;
    let si = 0, acc = 0;
    let px = c.x, pz = c.z;
    for (let k = 0; k < c.segs.length; k++) {
      const m = c.segs[k];
      // walk back along the trail to arc-length k*L
      const want = k * L;
      while (si < tr.length - 1) {
        const a = tr[si], b = tr[si + 1];
        const d = Math.hypot(b.x - a.x, b.z - a.z);
        if (acc + d >= want) { const u = (want - acc) / Math.max(d, 1e-6); px = a.x + (b.x - a.x) * u; pz = a.z + (b.z - a.z) * u; break; }
        acc += d; si++;
      }
      if (si >= tr.length - 1) { px = tr[tr.length - 1].x - Math.sin(c.heading) * (want - acc); pz = tr[tr.length - 1].z - Math.cos(c.heading) * (want - acc); }
      if (c.curl > 0) {
        const ang = c.heading + k * 0.62, rad = (0.006 + k * 0.0016) * S;
        const cxp = c.x + Math.sin(ang) * rad, czp = c.z + Math.cos(ang) * rad;
        const e = c.curl * c.curl * (3 - 2 * c.curl);
        px += (cxp - px) * e; pz += (czp - pz) * e;
      }
      const prev = k === 0 ? null : c.segs[k - 1].position;
      m.position.set(px, groundAt(px, pz) + 0.002, pz);
      if (prev) m.rotation.set(0, Math.atan2(prev.x - px, prev.z - pz), 0); else m.rotation.set(0, c.heading, 0);
      m.scale.setScalar(S * Math.max(c.scale * far, 0.001));
      if (k > 0) { m.updateMatrix(); c.im.setMatrixAt(k - 1, m.matrix); }
    }
    c.im.instanceMatrix.needsUpdate = true;
  }

  remove(c) {
    if (c.segs) { this.scene.remove(c.segs[0], c.im); c.im.dispose(); }
    this.scene.remove(c.grp);
  }
}

export { SPECIES as UNDER_SPECIES };
