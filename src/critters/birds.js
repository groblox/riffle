// Birds: ravens and red-tailed hawks soaring over the canyon, American dippers and belted kingfishers on
// stream rocks, a great blue heron.
import * as THREE from 'three';
import { RNG, clamp, smoothstep, lerp } from '../noise.js';
import { groundAt, waterLevel, waterDepthAt, isWater, streamCenter, streamHalfW, streamSlope, BOUNDS, WF_Z } from '../world/shape.js';
import { U } from '../core/env.js';
import { build, critterMaterial, shapeGeo, lerpAngle, angleDiff } from './kit.js';
import { loft, limb, pair, eyes, mix3, sstep, band, wingGeo as featherWing, turnToward } from './model.js';
const R = (z, y, w, hu, hd = hu) => ({ p: [0, y, z], w, hu, hd });
import { splashFx } from '../fx/particles.js';
import { rockTopAt } from '../world/rocks.js';

// ---------------- solid ground under a bird: terrain, rock tops, the water surface ----------------
const rcx = (rk) => rk.cx ?? rk.x, rcz = (rk) => rk.cz ?? rk.z;
// rocks whose footprint comes within pad of the segment (x0, z0)-(x1, z1), into out
function rocksAlong(list, x0, z0, x1, z1, pad, out) {
  out.length = 0;
  const dx = x1 - x0, dz = z1 - z0, L2 = dx * dx + dz * dz || 1e-9;
  for (const rk of list) {
    const cx = rcx(rk), cz = rcz(rk), t = clamp(((cx - x0) * dx + (cz - z0) * dz) / L2, 0, 1);
    const ex = x0 + dx * t - cx, ez = z0 + dz * t - cz, rr = rk.r * 1.3 + pad;
    if (ex * ex + ez * ez < rr * rr) out.push(rk);
  }
  return out;
}
// the highest rock top at x, z among rocks (-Infinity if none covers it)
function rockTop(rocks, x, z) {
  let y = -Infinity;
  for (const rk of rocks) {
    const ex = x - rcx(rk), ez = z - rcz(rk), rr = rk.r * 1.3;
    if (ex * ex + ez * ez > rr * rr) continue;
    const t = rockTopAt(rk, x, z);
    if (t > y) y = t;
  }
  return y;
}
const ease = (t) => t * t * (3 - 2 * t);

function wingPanel(len, chord, fingers = 0, tipTaper = 0.6) {
  // outline in XZ: x outward, z forward (leading edge at +z)
  const pts = [[0, chord * 0.5], [len, chord * 0.5 * tipTaper + chord * 0.05], [len, -chord * 0.4 * tipTaper], [0, -chord * 0.5]];
  if (fingers) {
    const out = [[0, chord * 0.5], [len * 0.75, chord * 0.42]];
    for (let i = 0; i < fingers; i++) {
      const z = chord * 0.4 - i * (chord * 0.8 / fingers);
      out.push([len, z], [len * 0.88, z - chord * 0.08]);
    }
    out.push([len * 0.7, -chord * 0.45], [0, -chord * 0.5]);
    return shapeGeo(out).rotateX(Math.PI / 2);
  }
  return shapeGeo(pts).rotateX(Math.PI / 2);
}

function colorGeo(g, c) {
  const n = g.attributes.position.count; const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set(c, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}

// ---------------- Ravens (and hawks: the same soaring bird in other colours) ----------------
// Seen mostly from below: the raven all black with a heavy bill, a wedge tail and long fingered primaries;
// the red-tail pale underneath with a dark belly band and dark bars on the leading edge of the wing, a rusty
// fan of a tail, and warm brown on top. Both carry long, broad wings (span about 2.1x the body length) and a
// rounded head set off from the neck.
const black = [0.025, 0.025, 0.035];
const RAVEN = { seed: 31337, label: 'Common Raven', guide: 'raven', call: 'raven', scale: 1.15, alt: [30, 55], flaps: 0.05, rough: 0.35,
  body: [R(-0.24, 0, 0.03, 0.02, 0.018), R(-0.17, 0, 0.07, 0.06, 0.055), R(-0.06, 0, 0.092, 0.08, 0.075), R(0.06, 0, 0.088, 0.074, 0.08), R(0.15, 0.01, 0.058, 0.054, 0.062),
    R(0.205, 0.024, 0.064, 0.062, 0.056), R(0.255, 0.027, 0.054, 0.052, 0.046), R(0.292, 0.021, 0.03, 0.034, 0.031), R(0.345, 0.009, 0.015, 0.018, 0.016), R(0.385, -0.006, 0.004, 0.006, 0.004)],
  bodyC: (q) => (q.p.z > 0.29 ? [0.02, 0.02, 0.022] : mix3(black, [0.045, 0.045, 0.06], sstep(0.2, 0.9, q.cy) * 0.5)),
  tail: [R(-0.2, 0.0, 0.035, 0.009), R(-0.28, -0.004, 0.07, 0.008), R(-0.38, -0.008, 0.095, 0.007), R(-0.43, -0.01, 0.085, 0.006)], tailCap: 1.4,
  tailC: () => black, eye: [0.057, 0.036, 0.232, 0.008, [0.03, 0.025, 0.02]],
  arm: (u, v) => mix3(black, [0.06, 0.06, 0.07], sstep(0.45, 0.1, v) * (0.5 + 0.5 * Math.sin(u * 60))),
  hand: (u, v) => mix3(black, [0.06, 0.06, 0.07], sstep(0.6, 0.2, v) * 0.6),
  armUp: (u, v) => mix3([0.02, 0.02, 0.028], [0.035, 0.035, 0.045], sstep(0.5, 0.1, v) * 0.6),
  handUp: () => [0.02, 0.02, 0.026], fingers: 5, fingerLen: 0.13 };
export const HAWK = { seed: 7171, label: 'Red-tailed Hawk', guide: 'hawk', call: 'hawk', scale: 1.25, alt: [45, 80], flaps: 0.02, rough: 0.7,
  body: [R(-0.22, 0, 0.03, 0.02, 0.018), R(-0.15, 0, 0.075, 0.065, 0.06), R(-0.04, 0, 0.095, 0.08, 0.085), R(0.07, 0, 0.088, 0.074, 0.084), R(0.15, 0.01, 0.06, 0.056, 0.06),
    R(0.2, 0.02, 0.064, 0.06, 0.054), R(0.245, 0.022, 0.054, 0.05, 0.044), R(0.278, 0.016, 0.03, 0.03, 0.028), R(0.3, 0.004, 0.014, 0.015, 0.013), R(0.318, -0.014, 0.004, 0.005, 0.004)],
  bodyC: (q) => {
    const z = q.p.z, A = Math.abs(q.a);
    let c = mix3([0.3, 0.2, 0.12], [0.68, 0.6, 0.48], sstep(1.2, 2.0, A));                 // brown above, pale below
    c = mix3(c, [0.2, 0.13, 0.08], sstep(1.9, 2.3, A) * band(z, -0.03, 0.035) * sstep(0.3, 0.7, 0.5 + 0.5 * Math.sin(z * 180 + A * 9))); // streaked belly band
    c = mix3(c, [0.32, 0.22, 0.14], sstep(0.16, 0.19, z) * sstep(2.5, 1.5, A));            // brown head
    c = mix3(c, [0.62, 0.5, 0.16], band(z, 0.281, 0.01));                                  // yellow cere
    return mix3(c, [0.08, 0.07, 0.06], sstep(0.29, 0.305, z));
  },
  tail: [R(-0.2, 0.0, 0.04, 0.009), R(-0.3, -0.004, 0.08, 0.008), R(-0.39, -0.008, 0.115, 0.007), R(-0.43, -0.01, 0.1, 0.006), R(-0.448, -0.01, 0.045, 0.005)], tailCap: 0.4,
  tailC: (q) => mix3(mix3([0.6, 0.28, 0.12], [0.72, 0.52, 0.4], sstep(0.2, -0.4, q.cy) * 0.6), [0.15, 0.08, 0.05], band(q.p.z, -0.405, 0.012) * 0.8),
  eye: [0.058, 0.032, 0.226, 0.009, [0.12, 0.06, 0.03], [0.4, 0.3, 0.2], 1.2],
  // the underside: pale, the dark patagial bar along the leading edge, barred flight feathers
  arm: (u, v) => {
    let c = mix3([0.7, 0.63, 0.53], [0.25, 0.17, 0.11], sstep(0.82, 0.92, v) * sstep(0.05, 0.25, u)); // the dark patagial bar
    return mix3(c, [0.45, 0.4, 0.35], sstep(0.35, 0.05, v) * (0.5 + 0.5 * Math.sin(u * 90)) * 0.4);   // barred flight feathers
  },
  hand: (u, v) => {
    let c = mix3([0.7, 0.63, 0.53], [0.18, 0.12, 0.08], band(u, 0.05, 0.07) * sstep(0.5, 0.85, v)); // the dark comma at the wrist
    c = mix3(c, [0.45, 0.4, 0.35], sstep(0.35, 0.05, v) * (0.5 + 0.5 * Math.sin(u * 90)) * 0.4);
    return mix3(c, [0.1, 0.08, 0.06], sstep(0.55, 0.85, u));                                       // dark tips
  },
  // the upper side: warm brown, the coverts paler and mottled, the flight feathers darker toward the tips
  armUp: (u, v) => {
    const m = 0.5 + 0.5 * Math.sin(u * 47 + v * 13) * Math.sin(v * 29 - u * 11);
    let c = mix3([0.22, 0.14, 0.085], [0.34, 0.23, 0.14], sstep(0.45, 0.75, v) * m);
    return mix3(c, [0.16, 0.11, 0.07], sstep(0.35, 0.05, v) * (0.6 + 0.4 * Math.sin(u * 90)));
  },
  handUp: (u, v) => mix3(mix3([0.22, 0.145, 0.09], [0.3, 0.2, 0.12], sstep(0.6, 0.9, v) * 0.6), [0.08, 0.065, 0.05], sstep(0.4, 0.85, u)),
  fingers: 5, fingerLen: 0.08 };

// A feathered wing whose upper side (the front face: the panels face +y) is painted with colorUp and its underside
// with the vertex colours. Both panels come from the same featherWing() call, so their vertices line up.
function twoToneWing(params, under, upper) {
  const g = featherWing({ ...params, color: under });
  const up = featherWing({ ...params, color: upper || under });
  g.setAttribute('colorUp', up.getAttribute('color'));
  up.dispose();
  return g;
}
function twoToneWingMaterial(rough) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: rough });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 colorUp;\nvarying vec3 vColorUp;')
      .replace('#include <color_vertex>', '#include <color_vertex>\nvColorUp = colorUp;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vColorUp;')
      .replace('#include <color_fragment>', 'diffuseColor.rgb *= gl_FrontFacing ? vColorUp : vColor.rgb;');
  };
  m.customProgramCacheKey = () => 'bird-wing-2tone';
  return m;
}

export class Ravens {
  constructor(scene, ctx, count = 3, spec = RAVEN) {
    this.ctx = ctx; this.list = []; this.spec = spec;
    const rng = this.rng = new RNG(spec.seed);
    const bodyGeo = build([
      { geo: loft(spec.body, { rad: 24, sub: 4, color: spec.bodyC, mottle: 0.08, mottleF: 40 }) },
      { geo: loft(spec.tail, { rad: 14, sub: 3, color: spec.tailC, cap: [0.5, spec.tailCap] }) },
      ...eyes(...spec.eye),
    ]);
    const mat = critterMaterial({ key: 'raven', rough: spec.rough });
    // arm 0.4 + hand 0.34 + the splayed primaries: a span of about 1.8 against a body of about 0.83
    const ARM = 0.4;
    const inner = twoToneWing({ len: ARM, le: (u) => 0.13 - 0.012 * u, te: (u) => -0.13 - 0.02 * Math.sin(Math.PI * u), nu: 24, nv: 6 }, spec.arm, spec.armUp);
    const outer = twoToneWing({ len: 0.34, le: (u) => 0.126 - 0.08 * Math.pow(u, 1.4), te: (u) => -0.15 + 0.165 * u, nu: 16, nv: 6,
      fingers: { n: spec.fingers, from: 0.5, len: spec.fingerLen, w: 0.015 } }, spec.hand, spec.handUp);
    const wmat = twoToneWingMaterial(0.6);
    for (let i = 0; i < count; i++) {
      const grp = new THREE.Group();
      grp.add(new THREE.Mesh(bodyGeo, mat));
      const wings = [];
      for (const side of [1, -1]) {
        const sh = new THREE.Group(); sh.position.set(0.06 * side, 0.02, 0.03);
        const m1 = new THREE.Mesh(inner, wmat); m1.scale.x = side;
        const el = new THREE.Group(); el.position.x = (ARM - 0.008) * side;
        const m2 = new THREE.Mesh(outer, wmat); m2.scale.x = side;
        el.add(m2); sh.add(m1, el); grp.add(sh);
        wings.push({ sh, el, side });
      }
      grp.traverse((o) => { o.castShadow = true; });
      grp.scale.setScalar(spec.scale);
      scene.add(grp);
      const r = {
        grp, wings, cx: rng.range(20, 70), cz: rng.range(-80, 80), R: rng.range(25, 55), ang: rng.range(0, 6.28), angV: rng.range(0.12, 0.22) * (rng.chance(0.5) ? 1 : -1),
        alt: rng.range(...spec.alt), flap: 0, flapT: 0, bank: 0, heading: 0, nextCall: rng.range(5, 30),
        pick: { r: 2.2, label: spec.label, guide: spec.guide, kind: 'raven', sys: this }, x: 0, y: 0, z: 0,
      };
      r.pick.obj = r;
      this.list.push(r);
    }
  }
  pickables() { return this.list.filter((r) => r.grp.visible).map((r) => { r.pick.x = r.x; r.pick.y = r.y; r.pick.z = r.z; return r.pick; }); }
  poke(r) { r.flapT = 3; r.angV *= -1; this.ctx.audio && this.ctx.audio.play(this.spec.call, { x: r.x, y: r.y, z: r.z, gain: 1.4 }); r.nextCall = 6; }
  update(dt) {
    const t = U.uTime.value;
    // gone to roost at night (WP-20b turns this gate into a fly-off and return)
    const roost = U.uNight.value > 0.55;
    for (const r of this.list) {
      r.grp.visible = !roost;
      r.ang += r.angV * dt;
      // slowly wander the circle centre
      r.cx += Math.sin(t * 0.05 + r.R) * dt * 0.8; r.cz += Math.cos(t * 0.04 + r.R) * dt * 0.8;
      r.cx = clamp(r.cx, -60, 110); r.cz = clamp(r.cz, -110, 110);
      const x = r.cx + Math.cos(r.ang) * r.R, z = r.cz + Math.sin(r.ang) * r.R;
      const g = Math.max(groundAt(x, z), waterLevel(z));
      const y = g + r.alt + Math.sin(t * 0.3 + r.R) * 4;
      const vx = x - r.x, vz = z - r.z;
      const hd = Math.atan2(vx, vz);
      if (r.x !== 0) r.heading = lerpAngle(r.heading, hd, Math.min(1, dt * 3));
      r.x = x; r.y = lerp(r.y || y, y, Math.min(1, dt)); r.z = z;
      r.bank = lerp(r.bank, -Math.sign(r.angV) * 0.35, dt);
      r.flapT -= dt;
      if (Math.random() < dt * this.spec.flaps) r.flapT = 1.5 + Math.random() * 2;
      const flapping = r.flapT > 0;
      r.flap += dt * (flapping ? 7 : 0);
      for (const w of r.wings) {
        const a = flapping ? Math.sin(r.flap) * 0.55 : 0.12 + Math.sin(t * 1.3) * 0.03;
        w.sh.rotation.z = a * w.side;
        w.el.rotation.z = (flapping ? Math.sin(r.flap - 0.8) * 0.4 : 0.05) * w.side;
      }
      r.grp.position.set(r.x, r.y, r.z);
      r.grp.rotation.set(0, r.heading, r.bank, 'YXZ');
      r.nextCall -= dt;
      if (r.nextCall < 0) {
        r.nextCall = (12 + Math.random() * 40) / 0.7 / 0.6 / 0.5; // 30% fewer calls, 40% fewer again, then half
        if (U.uNight.value < 0.5) this.ctx.audio && this.ctx.audio.play(this.spec.call, { x: r.x, y: r.y, z: r.z, gain: 1.0 });
      }
    }
  }
}

// ---------------- American Dipper (and the belted kingfisher, which hunts from the same rocks) ----------------
const slate = [0.2, 0.215, 0.235];
function perchBird(o) {
  const parts = [{ geo: loft(o.body, { rad: 32, sub: 4, color: o.color, mottle: 0.08, mottleF: 200 }) },
    { geo: loft(o.tail, { rad: 10, sub: 3, c: o.tailC, cap: [0.5, 0.5] }) },
    ...eyes(...o.eye)];
  for (const lobe of o.crest || []) parts.push({ geo: loft(lobe, { rad: 8, sub: 3, c: o.crestC || o.tailC, cap: [0.6, 0.3] }) });
  for (const leg of [o.leg]) {
    parts.push(...pair(limb(leg.pts, leg.r, { c: leg.c, rad: 7 })));
    const f = leg.pts[leg.pts.length - 1];
    for (const [dx, dz] of [[0.006, 0.016], [0.0, 0.019], [-0.006, 0.015], [0.0, -0.013]]) parts.push(...pair(limb([f, [f[0] + dx, 0.001, f[2] + dz]], [0.0022, 0.0014], { c: leg.c, rad: 5 })));
  }
  return build(parts);
}
// a plump, short-tailed slate-grey bird, the head a shade browner, pale legs; the neck runs smoothly into the head
const DIPPER = { seed: 4545, label: 'American Dipper', guide: 'dipper', scale: 2.1, under: [2, 4.5], wing: slate, rough: 0.6,
  make: () => perchBird({
    body: [R(-0.068, 0.09, 0.018, 0.011), R(-0.048, 0.084, 0.038, 0.034, 0.032), R(-0.012, 0.077, 0.047, 0.044, 0.046), R(0.024, 0.088, 0.044, 0.041, 0.044), R(0.046, 0.108, 0.038, 0.036, 0.037),
      R(0.062, 0.123, 0.035, 0.033, 0.03), R(0.078, 0.128, 0.025, 0.022, 0.02), R(0.09, 0.126, 0.008, 0.008, 0.007), R(0.112, 0.122, 0.0015, 0.0015)],
    color: (q) => {
      let c = mix3(slate, [0.27, 0.24, 0.21], sstep(0.045, 0.06, q.p.z));
      c = mix3(c, [0.15, 0.16, 0.18], sstep(0.55, 0.8, Math.abs(q.cx)) * sstep(-0.3, 0.2, q.cy) * sstep(0.035, 0.015, q.p.z)); // folded wings
      return mix3(c, [0.04, 0.035, 0.03], sstep(0.088, 0.092, q.p.z));
    },
    tail: [R(-0.056, 0.09, 0.018, 0.005), R(-0.082, 0.108, 0.017, 0.004), R(-0.1, 0.12, 0.012, 0.003)], tailC: [0.15, 0.16, 0.18],
    eye: [0.03, 0.129, 0.07, 0.0048, [0.02, 0.016, 0.014], [0.45, 0.44, 0.43], 1.18],
    leg: { pts: [[0.016, 0.05, 0.0], [0.017, 0.025, 0.004], [0.018, 0.003, 0.01]], r: [0.0055, 0.0036, 0.003], c: [0.6, 0.47, 0.43] },
  }) };
// a big head with a ragged, shaggy crest of two or three tufts and a dagger bill; matte slate-blue above, a white
// collar, a slate-blue band across the white breast
const kb = [0.15, 0.19, 0.24], kw = [0.8, 0.8, 0.76], kd = [0.05, 0.05, 0.06];
const tuft = (pts, w, h) => pts.map((p, i) => { const k = i / (pts.length - 1); return { p, w: Math.max(0.0008, w * (1 - k * 0.9)), hu: Math.max(0.0008, h * (1 - k * 0.9)), hd: Math.max(0.0008, h * (1 - k * 0.9)) }; });
export const KINGFISHER = { seed: 9292, label: 'Belted Kingfisher', guide: 'kingfisher', call: 'rattle', scale: 2.3, under: [0.25, 0.5], wing: kb, rough: 0.85,
  make: () => perchBird({
    body: [R(-0.07, 0.09, 0.018, 0.012), R(-0.05, 0.083, 0.038, 0.034), R(-0.015, 0.074, 0.048, 0.046, 0.048), R(0.022, 0.088, 0.047, 0.044, 0.046), R(0.045, 0.112, 0.038, 0.036),
      R(0.062, 0.13, 0.044, 0.044, 0.036), R(0.082, 0.132, 0.034, 0.032, 0.026), R(0.097, 0.128, 0.012, 0.011), R(0.13, 0.124, 0.006, 0.006), R(0.155, 0.12, 0.0012, 0.0012)],
    color: (q) => {
      const z = q.p.z, A = Math.abs(q.a);
      let c = mix3(kb, kw, sstep(1.45, 1.9, A) * sstep(0.07, 0.05, z));                       // white underparts
      c = mix3(c, kw, band(z, 0.044, 0.009) * sstep(0.25, 0.6, A));                            // the white collar
      c = mix3(c, kb, sstep(1.5, 1.9, A) * band(z, 0.012, 0.011));                             // the breast band
      c = mix3(c, kw, band(z, 0.084, 0.006) * band(A, 1.25, 0.25));                            // a white spot before the eye
      c = mix3(c, [0.11, 0.135, 0.17], sstep(0.55, 0.8, Math.abs(q.cx)) * sstep(-0.3, 0.2, q.cy) * sstep(0.03, 0.01, z)); // folded wings
      return mix3(c, kd, sstep(0.095, 0.1, z));
    },
    tail: [R(-0.064, 0.09, 0.016, 0.004), R(-0.09, 0.096, 0.017, 0.004), R(-0.115, 0.1, 0.014, 0.003)], tailC: kb,
    // three offset tufts swept back off the crown and over the nape, each a thin, tapering lobe
    crest: [
      tuft([[0.003, 0.167, 0.08], [0.005, 0.18, 0.063], [0.007, 0.184, 0.043]], 0.008, 0.012),
      tuft([[-0.004, 0.168, 0.067], [-0.006, 0.177, 0.047], [-0.008, 0.175, 0.028]], 0.008, 0.012),
      tuft([[0.002, 0.162, 0.055], [0.004, 0.166, 0.038], [0.006, 0.16, 0.022]], 0.007, 0.01),
    ], crestC: [0.13, 0.165, 0.21],
    eye: [0.0355, 0.138, 0.078, 0.0048, [0.02, 0.016, 0.014]],
    leg: { pts: [[0.014, 0.05, 0.0], [0.016, 0.02, 0.006], [0.016, 0.003, 0.012]], r: [0.0045, 0.0032, 0.0026], c: kd },
  }) };

// rock -> the dipper or kingfisher sitting on it or flying to it (shared by both species, so no two birds share a perch)
const perchTaken = new WeakMap();
const HOP_MAX = 160;

export class Dippers {
  constructor(scene, ctx, rocks, count = 3, spec = DIPPER) {
    this.ctx = ctx; this.list = []; this.spec = spec;
    const rng = this.rng = new RNG(spec.seed);
    this.rockList = rocks;
    this._near = [];
    this.refreshPerches();
    const geo = spec.make();
    const mat = critterMaterial({ key: 'dipper', rough: spec.rough });
    const wingGeo = featherWing({ len: 0.1, le: (u) => 0.032 - 0.02 * u * u, te: (u) => -0.03 + 0.03 * u, nu: 8, nv: 4, color: (u, v) => mix3(spec.wing, [0.06, 0.06, 0.07], sstep(0.5, 0.9, u) * 0.7) });
    const wmat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: spec.rough });
    for (let i = 0; i < count && this.perches.length; i++) {
      const grp = new THREE.Group();
      const body = new THREE.Mesh(geo, mat);
      grp.add(body);
      const wings = [];
      for (const side of [1, -1]) {
        const p = new THREE.Group(); p.position.set(0.04 * side, 0.09, 0.0);
        const m = new THREE.Mesh(wingGeo, wmat); m.scale.x = side; p.add(m); p.visible = false;
        grp.add(p); wings.push({ p, side });
      }
      grp.scale.setScalar(spec.scale);
      grp.traverse((o) => { o.castShadow = true; });
      scene.add(grp);
      const d = {
        grp, body, wings, x: 0, y: 0, z: 0, perch: null, claim: null, state: 'perch', timer: rng.range(2, 6), bob: 0, heading: rng.range(0, 6.28), headingT: 0, swim: 0,
        from: null, to: null, t: 0, lift: new Float32Array(HOP_MAX + 1), hopN: 1, nextBob: 0.5, nextCall: rng.range(4, 15),
        pick: { r: 0.45, label: spec.label, guide: spec.guide, kind: 'dipper', sys: this },
      };
      d.headingT = d.heading;
      // a free perch: a few random tries, then the first free one
      let perch = null;
      for (let k = 0; k < 20 && !perch; k++) { const p = this.perches[rng.int(0, this.perches.length - 1)]; if (this.free(p, d)) perch = p; }
      perch = perch || this.perches.find((p) => this.free(p, d));
      if (!perch) { scene.remove(grp); continue; }
      this.take(d, perch);
      d.perch = perch; d.x = perch.x; d.y = perch.y; d.z = perch.z;
      d.pick.obj = d;
      this.list.push(d);
    }
  }
  free(p, d) { const o = perchTaken.get(p.rk); return !o || o === d; }
  take(d, p) { this.release(d); perchTaken.set(p.rk, d); d.claim = p.rk; }
  release(d) { if (d.claim && perchTaken.get(d.claim) === d) perchTaken.delete(d.claim); d.claim = null; }
  // emergent stream rocks; re-run when rocks are moved about
  refreshPerches() {
    const old = this.perches || [];
    this.perches = this.rockList.filter((rk) => rk.stream && rk.y + rk.h > waterLevel(rk.z) + 0.06 && Math.abs(rk.z) < BOUNDS)
      .map((rk) => {
        // perch on the local summit: boulders crowd together and overlap, and their tops are lumpy, so the highest
        // point within a short step of the centre (on this rock or a neighbour) is where a bird stands clear
        const cx = rcx(rk), cz = rcz(rk), own = rockTopAt(rk, cx, cz), near = rocksAlong(this.rockList, cx, cz, cx, cz, 0.9, this._near);
        let x = cx, z = cz, y = Math.max(own > -Infinity ? own : rk.y + rk.h * 0.96, rockTop(near, cx, cz));
        for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) {
          if (a * a + b * b > 9) continue;
          const t = rockTop(near, cx + a * 0.12, cz + b * 0.12);
          if (t > y + 0.005) { y = t; x = cx + a * 0.12; z = cz + b * 0.12; }
        }
        // a stone wedged against the flank of a taller boulder is no perch (the boulder is one in its own right)
        let flank = false;
        for (let i = 0; i < 8 && !flank; i++) for (const rr of [0.15, 0.3, 0.5]) if (rockTop(near, x + Math.cos(i * 0.785) * rr, z + Math.sin(i * 0.785) * rr) > y + 0.03) flank = true;
        return { x, z, y, r: rk.r, rk, flank };
      })
      .filter((p) => !p.flank && p.y > waterLevel(p.z) + 0.04)
      // neighbouring stones can share one summit: keep a single perch there
      .filter((p, i, all) => !all.some((q, j) => j < i && !q.flank && q.y > waterLevel(q.z) + 0.04 && Math.hypot(q.x - p.x, q.z - p.z) < 0.5));
    for (const d of this.list || []) {
      if (d.state === 'perch' && d.perch) {
        // the stone it sat on was taken away or moved: off it goes
        const p = this.perches.find((q) => q.rk === d.perch.rk);
        if (!p || Math.hypot(p.x - d.perch.x, p.y - d.perch.y, p.z - d.perch.z) > 0.05) this.flyAway(d, true);
        else d.perch = p;
      } else if (d.state === 'fly' && d.to) {
        const p = this.perches.find((q) => q.rk === d.to.rk);
        if (p && Math.hypot(p.x - d.to.x, p.y - d.to.y, p.z - d.to.z) < 0.05) d.to = p;
        else this.flyAway(d, false); // re-plan from where it is now
      }
    }
    return old;
  }
  pickables() { return this.list.filter((d) => d.grp.visible).map((d) => { d.pick.x = d.x; d.pick.y = d.y + 0.15; d.pick.z = d.z; return d.pick; }); }
  flyAway(d, far = false) {
    const rng = this.rng;
    let best = null;
    for (let k = 0; k < 30; k++) {
      const p = this.perches[rng.int(0, this.perches.length - 1)];
      if (!p || !this.free(p, d) || p === d.perch) continue;
      const dist = Math.hypot(p.x - d.x, p.z - d.z);
      if (dist > (far ? 12 : 3) && dist < (far ? 45 : 22)) { best = p; break; }
    }
    if (!best) return false;
    this.hop(d, { x: d.x, y: d.y, z: d.z }, best);
    if (this.spec.call && Math.random() < 0.18) this.ctx.audio && this.ctx.audio.play(this.spec.call, { x: d.x, y: d.y, z: d.z, gain: 0.8 });
    return true;
  }
  // TR-117: a hop from `from` to the perch `to`, its arc lifted over whatever lies under the line (the bank,
  // boulders, the water) with 0.3 m to spare. Each obstacle's shortfall is eased in from the take-off and out to
  // the landing, so the bird rises ahead of it and settles after; the lift profile is kept for update().
  hop(d, from, to) {
    this.take(d, to);
    d.state = 'fly'; d.from = from; d.to = to; d.t = 0; d.perch = null;
    const dist = Math.hypot(to.x - from.x, to.z - from.z);
    const n = d.hopN = clamp(Math.ceil(dist / 0.3), 8, HOP_MAX), L = d.lift;
    const near = rocksAlong(this.rockList, from.x, from.z, to.x, to.z, 0.2, this._near);
    for (let i = 0; i <= n; i++) L[i] = 0.35 * Math.sin((i / n) * Math.PI);
    let top = 0;
    for (let j = 1; j < n; j++) {
      const k = j / n, dEnd = Math.min(k, 1 - k) * dist;
      // the highest solid across this sample's stretch of the line (so a sharp rock between samples isn't missed)
      let solid = -Infinity;
      for (const o of [-0.34, 0, 0.34]) {
        const kk = k + o / n, x = lerp(from.x, to.x, kk), z = lerp(from.z, to.z, kk);
        solid = Math.max(solid, groundAt(x, z), rockTop(near, x, z));
      }
      // the full margin once clear of the perches themselves; the water a little closer
      const z = lerp(from.z, to.z, k);
      const need = Math.max(solid + 0.3, waterLevel(z) + 0.25) - (0.3 - 0.3 * smoothstep(0, 0.5, dEnd));
      const short = need - lerp(from.y, to.y, ease(k));
      if (short <= 0) continue;
      for (let i = 1; i < n; i++) {
        const u = i / n, w = u <= k ? ease(u / k) : ease((1 - u) / (1 - k));
        if (short * w > L[i]) L[i] = short * w;
      }
      top = Math.max(top, short);
    }
    d.dur = Math.max(0.4, (dist + top * 1.5) / 5.5);
  }
  // the nearest point within 2 m of (x, z), leaning toward the perch p, that is water with no rock within 0.35 m
  openWater(x, z, p) {
    const a0 = Math.atan2(p.x - x, p.z - z), clear = (px, pz) => {
      if (!isWater(px, pz, 0.1)) return false;
      const wl = waterLevel(pz), near = rocksAlong(this.rockList, px, pz, px, pz, 0.4, this._near);
      for (const [ox, oz] of [[0, 0], [0.35, 0], [-0.35, 0], [0, 0.35], [0, -0.35]]) if (rockTop(near, px + ox, pz + oz) > wl - 0.05) return false;
      return true;
    };
    for (const rr of [0, 0.5, 1, 1.5, 2]) for (const da of rr ? [0, 0.6, -0.6, 1.3, -1.3, 2.2, -2.2, Math.PI] : [0]) {
      const px = x + Math.sin(a0 + da) * rr, pz = z + Math.cos(a0 + da) * rr;
      if (clear(px, pz)) return { x: px, z: pz };
    }
    return null;
  }
  scare(x, z, r) { for (const d of this.list) if (d.state === 'perch' && Math.hypot(d.x - x, d.z - z) < r) this.flyAway(d, true); }
  update(dt) {
    const rng = this.rng, t = U.uTime.value;
    for (const d of this.list) {
      d.grp.visible = U.uNight.value < 0.6 && d.state !== 'under';
      d.timer -= dt;
      if (d.state === 'perch') {
        d.nextBob -= dt;
        if (d.nextBob < 0) { d.bob = 1; d.nextBob = rng.range(0.4, 1.3); }
        d.bob = Math.max(0, d.bob - dt * 4);
        const dip = Math.sin(d.bob * Math.PI) * 0.035;
        d.body.position.y = -dip; d.body.rotation.x = dip * 2;
        // looks about: a new way to face now and then, turned to briskly rather than in one frame
        if (rng.next() < dt * 0.4) d.headingT = d.heading + rng.range(-1.2, 1.2);
        d.heading = turnToward(d.heading, d.headingT, 5 * dt);
        if (d.timer < 0) {
          d.timer = rng.range(3, 9);
          if (rng.chance(0.35)) {
            // dive in and forage under water; the perch is free for another bird meanwhile
            d.state = 'dive'; d.t = 0; d.from = { x: d.x, y: d.y, z: d.z };
            this.release(d); d.perch = null;
          } else this.flyAway(d);
        }
        for (const w of d.wings) w.p.visible = false;
      } else if (d.state === 'fly') {
        d.t += dt / Math.max(d.dur, 0.2);
        const k = Math.min(1, d.t);
        const e = ease(k);
        const x = lerp(d.from.x, d.to.x, k), z = lerp(d.from.z, d.to.z, k);
        const fi = k * d.hopN, i0 = Math.min(d.hopN - 1, Math.floor(fi));
        const y = lerp(d.from.y, d.to.y, e) + lerp(d.lift[i0], d.lift[i0 + 1], fi - i0);
        // turn to the line of flight quickly, but over a few frames
        d.headingT = Math.atan2(d.to.x - d.from.x, d.to.z - d.from.z);
        d.heading = turnToward(d.heading, d.headingT, 9 * dt);
        d.x = x; d.y = y; d.z = z;
        for (const w of d.wings) { w.p.visible = true; w.p.rotation.z = Math.sin(t * 45) * 0.9 * w.side; }
        d.body.position.y = 0; d.body.rotation.x = -0.1;
        if (k >= 1) { d.state = 'perch'; d.perch = d.to; d.timer = rng.range(3, 8); d.x = d.to.x; d.y = d.to.y; d.z = d.to.z; }
      } else if (d.state === 'dive') {
        d.t += dt;
        const wl = waterLevel(d.z);
        d.x += Math.sin(d.heading) * dt * 0.5; d.z += Math.cos(d.heading) * dt * 0.5;
        d.y -= dt * 0.8;
        if (d.y < wl) {
          d.state = 'under'; d.t = 0; d.timer = rng.range(...this.spec.under); d.swim = d.heading;
          splashFx(this.ctx.parts, d.x, wl, d.z, 0.25); this.ctx.water.disturb(d.x, d.z, 0.3, 0.03);
          this.ctx.audio && this.ctx.audio.play('plop', { x: d.x, y: wl, z: d.z, gain: 0.5 });
        }
      } else if (d.state === 'under') {
        // out of sight: it forages along the bed in its own swim direction (the body's heading is left alone)
        d.x += Math.sin(d.swim) * dt * 0.6; d.z += Math.cos(d.swim) * dt * 0.6;
        if (rng.next() < dt * 3) this.ctx.water.disturb(d.x, d.z, 0.2, 0.004);
        if (!isWater(d.x, d.z, 0.1)) d.swim += Math.PI * 0.6;
        if (d.timer < 0) {
          // pop up onto the nearest free perch (or forage a little longer)
          let best = null, bd = 1e9;
          for (const p of this.perches) { if (!this.free(p, d)) continue; const dd = Math.hypot(p.x - d.x, p.z - d.z); if (dd < bd) { bd = dd; best = p; } }
          // it comes up in open water, not from under a rock: out of sight, it may still slip up to 2 m toward the perch
          const spot = best && this.openWater(d.x, d.z, best);
          if (!spot) d.timer = 0.3;
          else {
            d.x = spot.x; d.z = spot.z;
            const wl = waterLevel(d.z);
            splashFx(this.ctx.parts, d.x, wl, d.z, 0.2); this.ctx.water.disturb(d.x, d.z, 0.3, 0.02);
            d.y = wl;
            this.hop(d, { x: d.x, y: wl, z: d.z }, best);
            d.dur = Math.max(d.dur, Math.max(0.4, bd / 5));
          }
        }
      }
      d.grp.position.set(d.x, d.y, d.z);
      d.grp.rotation.set(0, d.heading, 0);
    }
  }
}

// ---------------- Great Blue Heron ----------------
// Standing: hunched in the shallows, walking, striking. Flying: the neck drawn back
// into an S with the bill level, legs trailing straight out behind, and deep, slow beats of long bowed
// wings (arm and hand articulate: the hand lags the arm and sweeps back on the upstroke), with glides.
// It lifts off with a few hard strokes, follows the creek a few metres up, then flares and lands.
function heronWing(arm, hand, armCol, edgeCol, tipCol) {
  const inner = featherWing({ len: arm, le: (u) => 0.21 - 0.01 * u, te: (u) => -0.21 - 0.025 * Math.sin(Math.PI * u), nu: 20, nv: 7,
    color: (u, v) => mix3(mix3(armCol, [0.13, 0.15, 0.19], sstep(0.35, 0.05, v) * (0.75 + 0.25 * Math.sin(u * 70))), edgeCol, sstep(0.82, 0.95, v)) });
  const outer = featherWing({ len: hand, le: (u) => 0.19 - 0.06 * u * u, te: (u) => -0.19 + 0.2 * u, nu: 16, nv: 7,
    color: (u, v) => mix3(mix3(armCol, tipCol, sstep(0.05, 0.35, u)), edgeCol, sstep(0.85, 0.97, v) * (1 - u) * 0.6),
    fingers: { n: 6, from: 0.55, len: 0.13, w: 0.024 } });
  return { inner, outer };
}
// the head about the crown: white face, a black stripe over the eye running back into a plume, a yellow dagger
function heronHead() {
  const white = [0.85, 0.86, 0.84], black = [0.04, 0.04, 0.05], yellow = [0.8, 0.6, 0.18];
  return build([
    { geo: loft([R(-0.045, -0.012, 0.028, 0.026), R(-0.012, 0.0, 0.036, 0.032, 0.03), R(0.022, -0.003, 0.026, 0.023, 0.021), R(0.05, -0.006, 0.014, 0.013, 0.012),
      R(0.12, -0.011, 0.008, 0.008), R(0.19, -0.016, 0.001, 0.001)], { rad: 20, sub: 4, color: (q) => {
      const z = q.p.z, A = Math.abs(q.a);
      let c = mix3(white, black, band(A, 0.75, 0.22) * sstep(0.03, 0.01, z));
      c = mix3(c, [0.4, 0.44, 0.5], sstep(2.2, 2.8, A) * sstep(0.0, -0.03, z));
      return mix3(c, mix3(yellow, [0.3, 0.27, 0.2], sstep(0.6, 0.2, A) * 0.6), sstep(0.044, 0.05, z));
    } }) },
    { geo: loft([R(-0.02, 0.022, 0.008, 0.006), R(-0.07, 0.016, 0.006, 0.004), R(-0.13, -0.004, 0.003, 0.002), R(-0.17, -0.02, 0.001, 0.001)], { rad: 6, sub: 3, c: black }) },
    ...eyes(0.026, 0.006, 0.018, 0.006, [0.85, 0.7, 0.15]),
    ...eyes(0.0305, 0.006, 0.019, 0.0028, [0.01, 0.01, 0.01]),
  ]);
}

export class Heron {
  constructor(scene, ctx, seed = 2468, startZ = 66) {
    this.ctx = ctx;
    const rng = this.rng = new RNG(seed);
    // a dark blue-grey bird: black shoulder band at the bend of the wing, chestnut thighs, grey neck, white face
    const blue = [0.19, 0.23, 0.29], under = [0.3, 0.32, 0.36], white = [0.85, 0.86, 0.84];
    const leg = [0.35, 0.28, 0.2];
    // body (origin at the feet; the rig pivots it about its middle)
    const body = build([
      { geo: loft([R(-0.38, 0.77, 0.03, 0.015), R(-0.31, 0.79, 0.08, 0.05), R(-0.18, 0.83, 0.125, 0.1), R(-0.02, 0.87, 0.135, 0.12, 0.13), R(0.12, 0.91, 0.12, 0.11, 0.14),
        R(0.2, 0.94, 0.085, 0.08, 0.1), R(0.24, 0.95, 0.045, 0.05)], { rad: 24, sub: 4, mottle: 0.06, mottleF: 30, color: (q) => {
        const z = q.p.z, A = Math.abs(q.a);
        let c = mix3(blue, under, sstep(1.8, 2.4, A));
        c = mix3(c, [0.12, 0.13, 0.15], sstep(2.4, 2.9, A) * (0.5 + 0.5 * Math.sin(z * 90)) * 0.5);  // dark streaks down the belly
        c = mix3(c, [0.035, 0.035, 0.045], band(z, 0.165, 0.045) * band(A, 1.85, 0.4));          // the black shoulder band, below the wing's bend
        return mix3(c, [0.4, 0.2, 0.1], band(z, -0.03, 0.07) * sstep(1.75, 2.25, A) * 0.9);       // chestnut thighs
      } }) },
      // shaggy grey plumes hanging off the breast
      { geo: loft([R(0.2, 0.9, 0.04, 0.03), R(0.17, 0.82, 0.042, 0.025), R(0.15, 0.75, 0.028, 0.012), R(0.145, 0.71, 0.005, 0.004)].map((r) => ({ ...r })),
        { rad: 12, sub: 3, color: (q) => mix3([0.5, 0.52, 0.55], [0.1, 0.1, 0.12], sstep(0.4, 0.8, Math.sin(q.p.x * 260)) * 0.5) }) },
    ]);
    // the folded wings along the flanks, dark primaries crossed over the tail; slim at the shoulder so they rise out
    // of the body rather than sit on it, and blue-grey where they meet it
    const folded = build(pair(loft([{ p: [0.07, 0.93, 0.16], w: 0.012, h: 0.035 }, { p: [0.105, 0.91, 0.04], w: 0.025, h: 0.08 }, { p: [0.11, 0.88, -0.08], w: 0.028, h: 0.085 },
      { p: [0.09, 0.84, -0.2], w: 0.02, h: 0.065 }, { p: [0.05, 0.79, -0.36], w: 0.008, h: 0.03 }],
      { rad: 14, sub: 3, color: (q) => mix3(mix3(blue, [0.36, 0.39, 0.43], sstep(0.4, 0.9, q.cy) * sstep(0.3, 0.12, q.u) * sstep(0.08, 0.2, q.u)), [0.06, 0.065, 0.08], sstep(0.6, 0.8, q.u)) })));
    // legs hang from the hip (y = 0.76), so they can swing back in flight: feathered chestnut tibia, a bare
    // backward "knee" (the ankle), long dark shanks and long toes
    const legC = (q) => mix3([0.4, 0.21, 0.11], leg, sstep(-0.05, -0.15, q.p.y));
    const oneLeg = (x, dz, tilt) => {
      const pts = [[x, 0.06, 0], [x, -0.12, -0.02], [x, -0.33, -0.05], [x, -0.745, 0.0]].map(([a, b, c]) => [a, b * Math.cos(tilt) - c * Math.sin(tilt), b * Math.sin(tilt) + c * Math.cos(tilt) + dz]);
      const f = pts[3], out = [{ geo: limb(pts, [0.032, 0.014, 0.011, 0.0085], { color: legC, rad: 8 }) }];
      for (const [tx, tz] of [[0.035, 0.08], [0.0, 0.1], [-0.035, 0.08], [0.0, -0.06]]) out.push({ geo: limb([f, [f[0] + tx, f[1] - 0.01, f[2] + tz]], [0.006, 0.0035], { c: leg, rad: 5 }) });
      return out;
    };
    const legs = build([...oneLeg(0.05, 0, 0), ...oneLeg(-0.05, 0.0, 0.15)]);
    const hd = heronHead();
    // grey neck, the white throat streaked black down the front
    const neckC = (q) => mix3([0.42, 0.45, 0.5], mix3(white, [0.05, 0.05, 0.06], sstep(0.3, 0.7, Math.sin(q.p.y * 120)) * sstep(2.85, 3.05, Math.abs(q.a)) * 0.8), sstep(2.3, 2.7, Math.abs(q.a)));
    const neck = build([
      { geo: loft([{ p: [0, -0.02, -0.02], w: 0.055, h: 0.06 }, { p: [0, 0.12, 0.09], w: 0.032, h: 0.036 }, { p: [0, 0.25, 0.03], w: 0.023, h: 0.026 }, { p: [0, 0.36, 0.06], w: 0.022, h: 0.024 }, { p: [0, 0.405, 0.125], w: 0.026, h: 0.027 }],
        { rad: 14, sub: 6, color: neckC }) },
      { geo: hd, p: [0, 0.415, 0.15] },
    ]);
    // in flight the neck is drawn right back: a tight S whose lower bend hangs as a pouch under the breast, the
    // head resting just ahead of the shoulders with the bill level
    const flyNeck = build([
      { geo: loft([{ p: [0, 0, -0.03], w: 0.05, h: 0.05 }, { p: [0, -0.06, 0.03], w: 0.045, h: 0.05 }, { p: [0, -0.115, 0.085], w: 0.045, h: 0.058 }, { p: [0, -0.085, 0.14], w: 0.034, h: 0.038 },
        { p: [0, -0.025, 0.15], w: 0.027, h: 0.029 }, { p: [0, 0.015, 0.16], w: 0.026, h: 0.026 }],
        { rad: 14, sub: 5, color: neckC }) },
      { geo: hd, p: [0, 0.025, 0.19] },
    ]);
    const mat = critterMaterial({ key: 'heron', rough: 0.75 });
    this.grp = new THREE.Group();
    this.rig = new THREE.Group(); this.rig.position.y = 0.86;
    this.body = new THREE.Mesh(body, mat); this.body.position.y = -0.86;
    this.folded = new THREE.Mesh(folded, mat); this.folded.position.y = -0.86;
    this.legs = new THREE.Mesh(legs, mat);
    this.hip = new THREE.Group(); this.hip.position.set(0, 0.76 - 0.86, -0.02); this.hip.add(this.legs);
    this.neck = new THREE.Mesh(neck, mat);
    this.flyNeck = new THREE.Mesh(flyNeck, mat); this.flyNeck.visible = false;
    this.neckPivot = new THREE.Group(); this.neckPivot.position.set(0, 0.93 - 0.86, 0.22); this.neckPivot.add(this.neck, this.flyNeck);
    this.rig.add(this.body, this.folded, this.hip, this.neckPivot);
    this.grp.add(this.rig);
    const W = heronWing(0.42, 0.52, [0.24, 0.28, 0.34], [0.42, 0.45, 0.49], [0.05, 0.055, 0.07]);
    const wmat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.8 });
    this.wings = [];
    for (const side of [1, -1]) {
      const sh = new THREE.Group(); sh.position.set(0.1 * side, 0.05, 0.06);
      const arm = new THREE.Mesh(W.inner, wmat); arm.scale.x = side;
      const el = new THREE.Group(); el.position.set(0.41 * side, 0, 0);
      const hand = new THREE.Mesh(W.outer, wmat); hand.scale.x = side;
      el.add(hand); sh.add(arm, el); sh.visible = false;
      this.rig.add(sh); this.wings.push({ sh, el, side });
    }
    this.grp.traverse((o) => { o.castShadow = true; });
    scene.add(this.grp);
    // rocks (the live list, so stones the player moves count), and a scratch list for those near a point
    this.rocks = (ctx.water && ctx.water.rocks) || [];
    this.near = [];
    this._p0 = new THREE.Vector3(); this._p1 = new THREE.Vector3(); this._p2 = new THREE.Vector3();
    // wading spots: the shallows along both edges, never on (or right beside) a rock slab
    this.spots = [];
    const ring = [[0, 0], [0.45, 0], [-0.45, 0], [0, 0.45], [0, -0.45]];
    for (let z = -BOUNDS; z < BOUNDS; z += 1.5) {
      for (const s of [-1, 1]) {
        const hw = streamHalfW(z);
        const x = streamCenter(z) + s * hw * 0.88 * Math.sqrt(1 + streamSlope(z) ** 2);
        const dep = waterDepthAt(x, z);
        if (!(dep > 0.08 && dep < 0.32 && Math.abs(z - WF_Z) > 8)) continue;
        const near = rocksAlong(this.rocks, x, z, x, z, 0.5, this.near);
        if (near.length && ring.some(([ox, oz]) => rockTop(near, x + ox, z + oz) > groundAt(x + ox, z + oz) + 0.03)) continue;
        this.spots.push({ x, z, s });
      }
    }
    const s = this.spots.reduce((a, b) => (Math.abs(b.z - startZ) < Math.abs(a.z - startZ) ? b : a), this.spots[0]);
    this.x = s.x; this.z = s.z; this.y = this.surface(s.x, s.z);
    this.heading = Math.PI * 0.7; this.headingT = this.heading; this.state = 'stand'; this.timer = 5; this.strike = 0; this.step = 0;
    this.phase = 0; this.amp = 0; this.bank = 0;
    this.pick = { r: 1.0, label: 'Great Blue Heron', guide: 'heron', kind: 'heron', obj: this };
  }
  pickables() { this.pick.x = this.x; this.pick.y = this.y + (this.state === 'fly' ? 0.86 : 0.8); this.pick.z = this.z; return [this.pick]; }
  // TR-118: what its feet stand on: the bed or bank, or the top of a rock there
  surface(x, z) {
    return Math.max(groundAt(x, z), rockTop(rocksAlong(this.rocks, x, z, x, z, 0, this.near), x, z));
  }

  takeOff() {
    if (this.state === 'fly') return;
    const rng = this.rng;
    let to = null;
    for (let k = 0; k < 40; k++) { const s = this.spots[rng.int(0, this.spots.length - 1)]; const d = Math.abs(s.z - this.z); if (d > 30 && d < 100) { to = s; break; } }
    if (!to) return;
    // the flight line follows the creek, a little off to one side, rising to cruise height and back down
    const N = 64, path = [];
    const lat0 = this.x - streamCenter(this.z), lat1 = to.x - streamCenter(to.z);
    const y0 = this.surface(this.x, this.z), y1 = this.surface(to.x, to.z);
    for (let i = 0; i <= N; i++) {
      const k = i / N, z = lerp(this.z, to.z, k);
      const x = streamCenter(z) + lerp(lat0, lat1, k) + Math.sin(k * Math.PI) * 1.5;
      const alt = 6.5 * smoothstep(0, 0.3, k) * (1 - smoothstep(0.66, 1, k));
      path.push(new THREE.Vector3(x, Math.max(lerp(y0, y1, k), waterLevel(z)) + alt, z));
    }
    // keep the body (and the down-stroke of the wings) clear of banks and boulders under the line: whatever it falls
    // short of, eased in ahead and out behind so the climb is smooth
    const near = [], lift = new Float32Array(N + 1);
    let L = 0; const acc = [0];
    for (let i = 1; i <= N; i++) { L += path[i].distanceTo(path[i - 1]); acc.push(L); }
    for (let j = 1; j < N; j++) {
      const p = path[j], dEnd = Math.min(acc[j], L - acc[j]);
      rocksAlong(this.rocks, p.x, p.z, p.x, p.z, 0.8, near);
      const short = Math.max(groundAt(p.x, p.z), rockTop(near, p.x, p.z)) + 0.9 * smoothstep(0.3, 3, dEnd) - p.y;
      if (short <= 0) continue;
      const k = j / N;
      for (let i = 1; i < N; i++) { const u = i / N, w = u <= k ? ease(u / k) : ease((1 - u) / (1 - k)); if (short * w > lift[i]) lift[i] = short * w; }
    }
    for (let i = 1; i < N; i++) path[i].y += lift[i];
    path[0].set(this.x, y0, this.z); path[N].set(to.x, y1, to.z);
    L = 0; acc.length = 1;
    for (let i = 1; i <= N; i++) { L += path[i].distanceTo(path[i - 1]); acc.push(L); }
    this.flight = { path, acc, L, s: 0, v: 0 };
    this.state = 'fly'; this.t = 0;
    this.ctx.audio && this.ctx.audio.play('heron', { x: this.x, y: this.y, z: this.z, gain: 1.0 });
    splashFx(this.ctx.parts, this.x, waterLevel(this.z), this.z, 0.35);
    this.ctx.water && this.ctx.water.disturb(this.x, this.z, 0.6, 0.05);
  }
  pointAt(s, out) {
    const f = this.flight, A = f.acc;
    let i = 1; while (i < A.length - 1 && A[i] < s) i++;
    const u = clamp((s - A[i - 1]) / Math.max(1e-6, A[i] - A[i - 1]), 0, 1);
    return out.lerpVectors(f.path[i - 1], f.path[i], u);
  }
  scare(x, z, r) { if (Math.hypot(this.x - x, this.z - z) < r * 1.5) this.takeOff(); }

  // wings: arm and hand beat together, the hand lagging and sweeping back on the upstroke
  flap(dt, freq, amp) {
    this.phase += dt * Math.PI * 2 * freq;
    this.amp += (amp - this.amp) * Math.min(1, dt * 3);
    const A = this.amp, ph = this.phase, sn = Math.sin(ph), cs = Math.cos(ph);
    for (const w of this.wings) {
      w.sh.visible = true;
      w.sh.rotation.set(0, w.side * A * 0.12 * -sn, w.side * (0.2 + A * 0.55 * sn - (1 - A) * 0.24));
      w.el.rotation.set(0, w.side * A * 0.42 * Math.max(0, cs), w.side * (-0.1 + A * 0.28 * Math.sin(ph - 0.9) - (1 - A) * 0.12));
    }
    return sn;
  }

  update(dt, camPos) {
    const rng = this.rng;
    this.timer -= dt;
    if (this.state === 'stand' || this.state === 'walk') {
      for (const w of this.wings) w.sh.visible = false;
      this.folded.visible = true; this.neck.visible = true; this.flyNeck.visible = false;
      this.hip.rotation.x = 0; this.rig.rotation.set(0, 0, 0); this.rig.position.y = 0.86;
      this.neckPivot.rotation.x = 0;
      // a heron turns slowly and deliberately
      const dh = angleDiff(this.heading, this.headingT);
      this.heading = turnToward(this.heading, this.headingT, 1.6 * dt);
      // too close? leave
      if (camPos && Math.hypot(camPos.x - this.x, camPos.z - this.z) < 2.2 && camPos.y - this.y < 3) this.takeOff();
      if (this.state === 'walk') {
        // it steps on once (roughly) facing the new way, and turns in place when the way is blocked
        if (Math.abs(dh) < 0.35) {
          this.step += dt;
          const nx = this.x + Math.sin(this.heading) * dt * 0.25, nz = this.z + Math.cos(this.heading) * dt * 0.25;
          const dep = waterDepthAt(nx, nz), sN = this.surface(nx, nz);
          if (dep < 0.4 && sN < waterLevel(nz) + 0.15 && Math.abs(sN - this.y) < 0.12) { this.x = nx; this.z = nz; }
          else if (Math.abs(dh) < 0.05) this.headingT = this.heading + 1.2;
          this.rig.position.y = 0.86 + Math.abs(Math.sin(this.step * 3)) * 0.015;
        }
        if (this.timer < 0) { this.state = 'stand'; this.timer = rng.range(4, 12); }
      } else if (this.timer < 0) {
        const r = rng.next();
        if (r < 0.4) { this.state = 'walk'; this.timer = rng.range(2, 5); this.headingT = this.heading + rng.range(-0.8, 0.8); }
        else if (r < 0.65) { this.strike = 1; this.timer = rng.range(5, 12); }
        else this.timer = rng.range(3, 8);
      }
      this.y = this.surface(this.x, this.z);
      if (this.strike > 0) {
        this.strike -= dt * 1.6;
        const s = Math.sin(Math.max(0, this.strike) * Math.PI);
        this.neckPivot.rotation.x = s * 1.25;
        if (this.strike < 0.5 && this.strike + dt * 1.6 >= 0.5) {
          const bx = this.x + Math.sin(this.heading) * 0.6, bz = this.z + Math.cos(this.heading) * 0.6;
          this.ctx.water.disturb(bx, bz, 0.3, 0.04);
          splashFx(this.ctx.parts, bx, waterLevel(bz), bz, 0.2);
          this.ctx.audio && this.ctx.audio.play('plop', { x: bx, y: this.y, z: bz, gain: 0.4 });
        }
      }
    } else if (this.state === 'fly') {
      const f = this.flight;
      this.t += dt;
      const prev = this.pointAt(f.s, this._p0);
      // speed: a laboured start, an easy 7 m/s along the creek, braking into the landing. TR-138: stepped in small
      // fixed slices with an exact exponential approach, so how far it has flown after a given time doesn't depend
      // on the frame rate
      for (let rem = dt; rem > 1e-7;) {
        const h = Math.min(rem, 1 / 240), k = f.s / f.L;
        rem -= h;
        const vT = k < 0.12 ? lerp(1.5, 6, smoothstep(0, 0.12, k)) : k > 0.8 ? lerp(7, 1.2, smoothstep(0.8, 1, k)) : 7;
        f.v = vT + (f.v - vT) * Math.exp(-2.5 * h);
        f.s = Math.min(f.L, f.s + Math.max(0.6, f.v) * h);
      }
      const p = this.pointAt(f.s, this._p1);
      const ahead = this.pointAt(Math.min(f.L, f.s + 2.5), this._p2);
      const k2 = f.s / f.L;
      // a hop off the water to start
      const hop = Math.sin(clamp(this.t / 0.5, 0, 1) * Math.PI) * 0.25 * (k2 < 0.1 ? 1 : 0);
      this.x = p.x; this.z = p.z; this.y = p.y + hop - 0.86 * smoothstep(0.0, 0.08, k2) * (1 - smoothstep(0.93, 1, k2)) + 0.0;
      const hd = Math.atan2(ahead.x - p.x, ahead.z - p.z);
      const dh = angleDiff(this.heading, hd);
      this.heading = lerpAngle(this.heading, hd, Math.min(1, dt * 2.5));
      this.bank += (clamp(-dh * 1.2, -0.45, 0.45) - this.bank) * Math.min(1, dt * 2);
      const vy = (p.y - prev.y) / Math.max(1e-4, dt), vh = Math.max(0.5, Math.hypot(p.x - prev.x, p.z - prev.z) / Math.max(1e-4, dt));
      // wing beat: hard and fast taking off and landing, slow and deep cruising, short glides now and then
      const landing = smoothstep(0.86, 0.97, k2), taking = 1 - smoothstep(0.04, 0.2, k2);
      const glide = k2 > 0.3 && k2 < 0.8 && Math.sin(this.t * 0.55 + 1.3) > 0.55 ? 1 : 0;
      const freq = lerp(1.8, 2.6, Math.max(landing, taking));
      const amp = glide ? 0.12 : lerp(0.78, 1.0, Math.max(landing, taking));
      const sn = this.flap(dt, freq, amp);
      // the body: level in cruise, a touch nose-up climbing, rearing up into the flare
      const pitch = -clamp(Math.atan2(vy, vh) * 0.45, -0.25, 0.3) - 0.55 * landing - 0.35 * taking + 0.04;
      this.rig.rotation.set(pitch, 0, this.bank, 'YXZ');
      this.rig.position.y = 0.86 - sn * this.amp * 0.035;
      // legs trail behind, then swing down for the landing; the neck folds back into its S once airborne
      this.hip.rotation.x = lerp(0.15, 1.42, smoothstep(0.02, 0.12, k2)) * (1 - landing) + 0.35 * landing;
      const tuck = k2 > 0.04 && k2 < 0.95;
      this.neck.visible = !tuck; this.flyNeck.visible = tuck;
      this.neckPivot.rotation.x = tuck ? -pitch * 0.85 : -0.4;
      this.folded.visible = false;
      if (f.s >= f.L - 1e-3) {
        this.state = 'stand'; this.timer = 6; this.headingT = this.heading;
        this.y = this.surface(this.x, this.z);
        splashFx(this.ctx.parts, this.x, waterLevel(this.z), this.z, 0.2);
        this.ctx.water && this.ctx.water.disturb(this.x, this.z, 0.5, 0.03);
      }
    }
    this.grp.position.set(this.x, this.y - 0.05, this.z);
    this.grp.rotation.set(0, this.heading, 0);
  }
}
