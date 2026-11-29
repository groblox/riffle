// Birds: ravens and red-tailed hawks soaring over the canyon, American dippers and belted kingfishers on
// stream rocks, a great blue heron.
import * as THREE from 'three';
import { RNG, clamp, smoothstep, lerp } from '../noise.js';
import { groundAt, waterLevel, waterDepthAt, isWater, streamCenter, streamHalfW, streamSlope, BOUNDS, WF_Z } from '../world/shape.js';
import { U } from '../core/env.js';
import { build, critterMaterial, shapeGeo, lerpAngle, angleDiff } from './kit.js';
import { loft, limb, pair, eyes, mix3, sstep, band, wingGeo as featherWing } from './model.js';
const R = (z, y, w, hu, hd = hu) => ({ p: [0, y, z], w, hu, hd });
import { splashFx } from '../fx/particles.js';
import { rockTopAt } from '../world/rocks.js';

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
// fan of a tail.
const black = [0.025, 0.025, 0.035];
const RAVEN = { seed: 31337, label: 'Common Raven', guide: 'raven', call: 'raven', scale: 1.25, alt: [30, 55], flaps: 0.05, rough: 0.35,
  body: [R(-0.24, 0, 0.03, 0.02, 0.018), R(-0.17, 0, 0.07, 0.06, 0.055), R(-0.06, 0, 0.092, 0.08, 0.075), R(0.06, 0, 0.09, 0.075, 0.08), R(0.16, 0.012, 0.062, 0.058, 0.07),
    R(0.23, 0.025, 0.058, 0.055, 0.055), R(0.28, 0.024, 0.045, 0.045, 0.04), R(0.31, 0.018, 0.027, 0.031, 0.029), R(0.36, 0.008, 0.014, 0.017, 0.015), R(0.395, -0.006, 0.004, 0.006, 0.004)],
  bodyC: (q) => (q.p.z > 0.3 ? [0.02, 0.02, 0.022] : mix3(black, [0.045, 0.045, 0.06], sstep(0.2, 0.9, q.cy) * 0.5)),
  tail: [R(-0.2, 0.0, 0.035, 0.009), R(-0.28, -0.004, 0.07, 0.008), R(-0.38, -0.008, 0.095, 0.007), R(-0.43, -0.01, 0.085, 0.006)], tailCap: 1.4,
  tailC: () => black, eye: [0.035, 0.035, 0.255, 0.008, [0.03, 0.025, 0.02]],
  arm: (u, v) => mix3(black, [0.06, 0.06, 0.07], sstep(0.45, 0.1, v) * (0.5 + 0.5 * Math.sin(u * 60))),
  hand: (u, v) => mix3(black, [0.06, 0.06, 0.07], sstep(0.6, 0.2, v) * 0.6), fingers: 5, fingerLen: 0.11 };
export const HAWK = { seed: 7171, label: 'Red-tailed Hawk', guide: 'hawk', call: 'hawk', scale: 1.4, alt: [45, 80], flaps: 0.02, rough: 0.7,
  body: [R(-0.22, 0, 0.03, 0.02, 0.018), R(-0.15, 0, 0.075, 0.065, 0.06), R(-0.04, 0, 0.095, 0.08, 0.085), R(0.07, 0, 0.09, 0.075, 0.085), R(0.16, 0.012, 0.065, 0.06, 0.062),
    R(0.22, 0.02, 0.058, 0.055, 0.052), R(0.265, 0.02, 0.045, 0.042, 0.04), R(0.29, 0.012, 0.022, 0.024, 0.022), R(0.315, 0.0, 0.012, 0.014, 0.012), R(0.33, -0.016, 0.004, 0.005, 0.004)],
  bodyC: (q) => {
    const z = q.p.z, A = Math.abs(q.a);
    let c = mix3([0.3, 0.2, 0.12], [0.68, 0.6, 0.48], sstep(1.2, 2.0, A));                 // brown above, pale below
    c = mix3(c, [0.2, 0.13, 0.08], sstep(1.9, 2.3, A) * band(z, -0.03, 0.035) * sstep(0.3, 0.7, 0.5 + 0.5 * Math.sin(z * 180 + A * 9))); // streaked belly band
    c = mix3(c, [0.32, 0.22, 0.14], sstep(0.17, 0.2, z) * sstep(2.5, 1.5, A));            // brown head
    c = mix3(c, [0.62, 0.5, 0.16], band(z, 0.29, 0.012));                                   // yellow cere
    return mix3(c, [0.08, 0.07, 0.06], sstep(0.3, 0.315, z));
  },
  tail: [R(-0.2, 0.0, 0.04, 0.009), R(-0.3, -0.004, 0.08, 0.008), R(-0.39, -0.008, 0.115, 0.007), R(-0.43, -0.01, 0.1, 0.006), R(-0.448, -0.01, 0.045, 0.005)], tailCap: 0.4,
  tailC: (q) => mix3(mix3([0.6, 0.28, 0.12], [0.72, 0.52, 0.4], sstep(0.2, -0.4, q.cy) * 0.6), [0.15, 0.08, 0.05], band(q.p.z, -0.405, 0.012) * 0.8),
  eye: [0.034, 0.03, 0.245, 0.009, [0.12, 0.06, 0.03], [0.4, 0.3, 0.2], 1.2],
  arm: (u, v) => {
    let c = mix3([0.7, 0.63, 0.53], [0.25, 0.17, 0.11], sstep(0.82, 0.92, v) * sstep(0.05, 0.25, u)); // the dark patagial bar
    return mix3(c, [0.45, 0.4, 0.35], sstep(0.35, 0.05, v) * (0.5 + 0.5 * Math.sin(u * 90)) * 0.4);   // barred flight feathers
  },
  hand: (u, v) => {
    let c = mix3([0.7, 0.63, 0.53], [0.18, 0.12, 0.08], band(u, 0.05, 0.07) * sstep(0.5, 0.85, v)); // the dark comma at the wrist
    c = mix3(c, [0.45, 0.4, 0.35], sstep(0.35, 0.05, v) * (0.5 + 0.5 * Math.sin(u * 90)) * 0.4);
    return mix3(c, [0.1, 0.08, 0.06], sstep(0.55, 0.85, u));                                       // dark tips
  }, fingers: 5, fingerLen: 0.06 };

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
    const inner = featherWing({ len: 0.32, le: (u) => 0.13 - 0.012 * u, te: (u) => -0.13 - 0.018 * Math.sin(Math.PI * u), nu: 24, nv: 6, color: spec.arm });
    const outer = featherWing({ len: 0.28, le: (u) => 0.126 - 0.078 * Math.pow(u, 1.4), te: (u) => -0.14 + 0.155 * u, nu: 16, nv: 6, color: spec.hand,
      fingers: { n: spec.fingers, from: 0.5, len: spec.fingerLen, w: 0.014 } });
    const wmat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.6 });
    for (let i = 0; i < count; i++) {
      const grp = new THREE.Group();
      grp.add(new THREE.Mesh(bodyGeo, mat));
      const wings = [];
      for (const side of [1, -1]) {
        const sh = new THREE.Group(); sh.position.set(0.06 * side, 0.02, 0.03);
        const m1 = new THREE.Mesh(inner, wmat); m1.scale.x = side;
        const el = new THREE.Group(); el.position.x = 0.312 * side;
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
  pickables() { return this.list.map((r) => { r.pick.x = r.x; r.pick.y = r.y; r.pick.z = r.z; return r.pick; }); }
  poke(r) { r.flapT = 3; r.angV *= -1; this.ctx.audio && this.ctx.audio.play(this.spec.call, { x: r.x, y: r.y, z: r.z, gain: 1.4 }); r.nextCall = 6; }
  update(dt) {
    const t = U.uTime.value;
    for (const r of this.list) {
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
  if (o.crest) parts.push({ geo: loft(o.crest, { rad: 10, sub: 3, c: o.tailC }) });
  for (const leg of [o.leg]) {
    parts.push(...pair(limb(leg.pts, leg.r, { c: leg.c, rad: 7 })));
    const f = leg.pts[leg.pts.length - 1];
    for (const [dx, dz] of [[0.006, 0.016], [0.0, 0.019], [-0.006, 0.015], [0.0, -0.013]]) parts.push(...pair(limb([f, [f[0] + dx, 0.001, f[2] + dz]], [0.0022, 0.0014], { c: leg.c, rad: 5 })));
  }
  return build(parts);
}
// a plump, short-tailed slate-grey bird, the head a shade browner, pale legs
const DIPPER = { seed: 4545, label: 'American Dipper', guide: 'dipper', scale: 2.1, under: [2, 4.5], wing: slate,
  make: () => perchBird({
    body: [R(-0.068, 0.09, 0.018, 0.011), R(-0.048, 0.084, 0.038, 0.034, 0.032), R(-0.012, 0.077, 0.047, 0.044, 0.046), R(0.024, 0.088, 0.044, 0.041, 0.044), R(0.046, 0.108, 0.032, 0.031),
      R(0.06, 0.124, 0.035, 0.033, 0.03), R(0.078, 0.128, 0.025, 0.022, 0.02), R(0.09, 0.126, 0.008, 0.008, 0.007), R(0.112, 0.122, 0.0015, 0.0015)],
    color: (q) => {
      let c = mix3(slate, [0.27, 0.24, 0.21], sstep(0.045, 0.06, q.p.z));
      c = mix3(c, [0.15, 0.16, 0.18], sstep(0.55, 0.8, Math.abs(q.cx)) * sstep(-0.3, 0.2, q.cy) * sstep(0.035, 0.015, q.p.z)); // folded wings
      return mix3(c, [0.04, 0.035, 0.03], sstep(0.088, 0.092, q.p.z));
    },
    tail: [R(-0.056, 0.09, 0.018, 0.005), R(-0.082, 0.108, 0.017, 0.004), R(-0.1, 0.12, 0.012, 0.003)], tailC: [0.15, 0.16, 0.18],
    eye: [0.0255, 0.129, 0.07, 0.0048, [0.02, 0.016, 0.014], [0.45, 0.44, 0.43], 1.18],
    leg: { pts: [[0.016, 0.05, 0.0], [0.017, 0.025, 0.004], [0.018, 0.003, 0.01]], r: [0.0055, 0.0036, 0.003], c: [0.6, 0.47, 0.43] },
  }) };
// a big shaggy-crested head and a dagger bill; blue-grey above, a white collar, a blue-grey band across the white breast
const kb = [0.15, 0.21, 0.29], kw = [0.8, 0.8, 0.76], kd = [0.05, 0.05, 0.06];
export const KINGFISHER = { seed: 9292, label: 'Belted Kingfisher', guide: 'kingfisher', call: 'rattle', scale: 2.3, under: [0.25, 0.5], wing: kb,
  make: () => perchBird({
    body: [R(-0.07, 0.09, 0.018, 0.012), R(-0.05, 0.083, 0.038, 0.034), R(-0.015, 0.074, 0.048, 0.046, 0.048), R(0.022, 0.088, 0.047, 0.044, 0.046), R(0.045, 0.112, 0.038, 0.036),
      R(0.062, 0.13, 0.044, 0.044, 0.036), R(0.082, 0.132, 0.034, 0.032, 0.026), R(0.097, 0.128, 0.012, 0.011), R(0.13, 0.124, 0.006, 0.006), R(0.155, 0.12, 0.0012, 0.0012)],
    color: (q) => {
      const z = q.p.z, A = Math.abs(q.a);
      let c = mix3(kb, kw, sstep(1.45, 1.9, A) * sstep(0.07, 0.05, z));                       // white underparts
      c = mix3(c, kw, band(z, 0.044, 0.009) * sstep(0.25, 0.6, A));                            // the white collar
      c = mix3(c, kb, sstep(1.5, 1.9, A) * band(z, 0.012, 0.011));                             // the breast band
      c = mix3(c, kw, band(z, 0.084, 0.006) * band(A, 1.25, 0.25));                            // a white spot before the eye
      c = mix3(c, [0.1, 0.13, 0.18], sstep(0.55, 0.8, Math.abs(q.cx)) * sstep(-0.3, 0.2, q.cy) * sstep(0.03, 0.01, z)); // folded wings
      return mix3(c, kd, sstep(0.095, 0.1, z));
    },
    tail: [R(-0.064, 0.09, 0.016, 0.004), R(-0.09, 0.096, 0.017, 0.004), R(-0.115, 0.1, 0.014, 0.003)], tailC: kb,
    crest: [R(0.07, 0.168, 0.008, 0.006), R(0.05, 0.178, 0.013, 0.012), R(0.03, 0.172, 0.011, 0.014), R(0.016, 0.155, 0.006, 0.008)],
    eye: [0.031, 0.138, 0.078, 0.0048, [0.02, 0.016, 0.014]],
    leg: { pts: [[0.014, 0.05, 0.0], [0.016, 0.02, 0.006], [0.016, 0.003, 0.012]], r: [0.0045, 0.0032, 0.0026], c: kd },
  }) };

export class Dippers {
  constructor(scene, ctx, rocks, count = 3, spec = DIPPER) {
    this.ctx = ctx; this.list = []; this.spec = spec;
    const rng = this.rng = new RNG(spec.seed);
    this.rockList = rocks;
    this.refreshPerches();
    const geo = spec.make();
    const mat = critterMaterial({ key: 'dipper', rough: 0.6 });
    const wingGeo = featherWing({ len: 0.1, le: (u) => 0.032 - 0.02 * u * u, te: (u) => -0.03 + 0.03 * u, nu: 8, nv: 4, color: (u, v) => mix3(spec.wing, [0.06, 0.06, 0.07], sstep(0.5, 0.9, u) * 0.7) });
    const wmat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.6 });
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
      const perch = this.perches[rng.int(0, this.perches.length - 1)];
      const d = {
        grp, body, wings, x: perch.x, y: perch.y, z: perch.z, perch, state: 'perch', timer: rng.range(2, 6), bob: 0, heading: rng.range(0, 6.28),
        from: null, to: null, t: 0, nextBob: 0.5, nextCall: rng.range(4, 15),
        pick: { r: 0.45, label: spec.label, guide: spec.guide, kind: 'dipper', sys: this },
      };
      d.pick.obj = d;
      this.list.push(d);
    }
  }
  // emergent stream rocks; re-run when rocks are moved about
  refreshPerches() {
    const old = this.perches || [];
    this.perches = this.rockList.filter((rk) => rk.stream && rk.y + rk.h > waterLevel(rk.z) + 0.06 && Math.abs(rk.z) < BOUNDS)
      .map((rk) => {
        const y = rockTopAt(rk, rk.cx ?? rk.x, rk.cz ?? rk.z);
        return { x: rk.cx ?? rk.x, z: rk.cz ?? rk.z, y: y > -Infinity ? y : rk.y + rk.h * 0.96, r: rk.r, rk };
      })
      .filter((p) => p.y > waterLevel(p.z) + 0.04);
    for (const d of this.list || []) {
      if (d.perch && !this.perches.find((p) => p.rk === d.perch.rk)) {
        const p = this.perches.find((q) => q.rk === d.perch.rk);
        if (!p && d.state === 'perch') this.flyAway(d, true);
      } else if (d.perch) d.perch = this.perches.find((p) => p.rk === d.perch.rk);
    }
    return old;
  }
  pickables() { return this.list.filter((d) => d.grp.visible).map((d) => { d.pick.x = d.x; d.pick.y = d.y + 0.15; d.pick.z = d.z; return d.pick; }); }
  flyAway(d, far = false) {
    const rng = this.rng;
    let best = null;
    for (let k = 0; k < 30; k++) {
      const p = this.perches[rng.int(0, this.perches.length - 1)];
      const dist = Math.hypot(p.x - d.x, p.z - d.z);
      if (dist > (far ? 12 : 3) && dist < (far ? 45 : 22)) { best = p; break; }
    }
    if (!best) return;
    d.state = 'fly'; d.from = { x: d.x, y: d.y, z: d.z }; d.to = best; d.t = 0;
    d.dur = Math.hypot(best.x - d.x, best.z - d.z) / 5.5;
    if (this.spec.call && Math.random() < 0.18) this.ctx.audio && this.ctx.audio.play(this.spec.call, { x: d.x, y: d.y, z: d.z, gain: 0.8 });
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
        if (rng.next() < dt * 0.4) d.heading += rng.range(-1.2, 1.2);
        if (d.timer < 0) {
          d.timer = rng.range(3, 9);
          if (rng.chance(0.35)) {
            // dive in and forage under water
            d.state = 'dive'; d.t = 0; d.from = { x: d.x, y: d.y, z: d.z };
          } else this.flyAway(d);
        }
        for (const w of d.wings) w.p.visible = false;
      } else if (d.state === 'fly') {
        d.t += dt / Math.max(d.dur, 0.2);
        const k = Math.min(1, d.t);
        const e = k * k * (3 - 2 * k);
        const x = lerp(d.from.x, d.to.x, k), z = lerp(d.from.z, d.to.z, k);
        const base = lerp(d.from.y, d.to.y, e);
        const y = Math.max(base + Math.sin(k * Math.PI) * 0.35, waterLevel(z) + 0.25);
        d.heading = Math.atan2(d.to.x - d.from.x, d.to.z - d.from.z);
        d.x = x; d.y = y; d.z = z;
        for (const w of d.wings) { w.p.visible = true; w.p.rotation.z = Math.sin(t * 45) * 0.9 * w.side; }
        d.body.position.y = 0; d.body.rotation.x = -0.1;
        if (k >= 1) { d.state = 'perch'; d.perch = d.to; d.timer = rng.range(3, 8); d.y = d.to.y; }
      } else if (d.state === 'dive') {
        d.t += dt;
        const wl = waterLevel(d.z);
        d.x += Math.sin(d.heading) * dt * 0.5; d.z += Math.cos(d.heading) * dt * 0.5;
        d.y -= dt * 0.8;
        if (d.y < wl) {
          d.state = 'under'; d.t = 0; d.timer = rng.range(...this.spec.under);
          splashFx(this.ctx.parts, d.x, wl, d.z, 0.25); this.ctx.water.disturb(d.x, d.z, 0.3, 0.03);
          this.ctx.audio && this.ctx.audio.play('plop', { x: d.x, y: wl, z: d.z, gain: 0.5 });
        }
      } else if (d.state === 'under') {
        d.x += Math.sin(d.heading) * dt * 0.6; d.z += Math.cos(d.heading) * dt * 0.6;
        if (rng.next() < dt * 3) this.ctx.water.disturb(d.x, d.z, 0.2, 0.004);
        if (!isWater(d.x, d.z, 0.1)) d.heading += Math.PI * 0.6;
        if (d.timer < 0) {
          // pop up onto the nearest perch
          let best = null, bd = 1e9;
          for (const p of this.perches) { const dd = Math.hypot(p.x - d.x, p.z - d.z); if (dd < bd) { bd = dd; best = p; } }
          const wl = waterLevel(d.z);
          splashFx(this.ctx.parts, d.x, wl, d.z, 0.2); this.ctx.water.disturb(d.x, d.z, 0.3, 0.02);
          d.state = 'fly'; d.from = { x: d.x, y: wl, z: d.z }; d.to = best; d.t = 0; d.dur = Math.max(0.4, bd / 5);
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
    color: (u, v) => mix3(mix3(armCol, [0.2, 0.23, 0.28], sstep(0.35, 0.05, v) * (0.75 + 0.25 * Math.sin(u * 70))), edgeCol, sstep(0.82, 0.95, v)) });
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
      c = mix3(c, [0.55, 0.6, 0.66], sstep(2.2, 2.8, A) * sstep(0.0, -0.03, z));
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
    const blue = [0.32, 0.38, 0.46], light = [0.62, 0.66, 0.7], white = [0.85, 0.86, 0.84], yellow = [0.85, 0.65, 0.2], dark = [0.08, 0.08, 0.1];
    const leg = [0.35, 0.28, 0.2];
    // body (origin at the feet; the rig pivots it about its middle)
    const body = build([
      { geo: loft([R(-0.38, 0.77, 0.03, 0.015), R(-0.31, 0.79, 0.08, 0.05), R(-0.18, 0.83, 0.125, 0.1), R(-0.02, 0.87, 0.135, 0.12, 0.13), R(0.12, 0.91, 0.12, 0.11, 0.14),
        R(0.2, 0.94, 0.085, 0.08, 0.1), R(0.24, 0.95, 0.045, 0.05)], { rad: 24, sub: 4, mottle: 0.06, mottleF: 30, color: (q) => {
        const z = q.p.z, A = Math.abs(q.a);
        let c = mix3(blue, [0.5, 0.53, 0.56], sstep(1.8, 2.4, A));
        c = mix3(c, [0.06, 0.06, 0.08], band(z, 0.13, 0.05) * band(A, 1.5, 0.3) * 0.8);    // the black shoulder patch
        return mix3(c, [0.42, 0.24, 0.15], band(z, -0.04, 0.06) * sstep(2.0, 2.5, A) * 0.6); // chestnut thighs
      } }) },
      // shaggy plumes hanging off the breast
      { geo: loft([R(0.2, 0.9, 0.05, 0.03), R(0.17, 0.82, 0.055, 0.025), R(0.15, 0.74, 0.035, 0.012), R(0.14, 0.69, 0.006, 0.004)].map((r) => ({ ...r })),
        { rad: 12, sub: 3, color: (q) => mix3([0.72, 0.73, 0.72], [0.12, 0.12, 0.14], sstep(0.4, 0.8, Math.sin(q.p.x * 260)) * 0.5) }) },
    ]);
    // the folded wings along the flanks, dark primaries crossed over the tail
    const folded = build(pair(loft([{ p: [0.1, 0.93, 0.15], w: 0.02, h: 0.05 }, { p: [0.12, 0.9, 0.0], w: 0.03, h: 0.09 }, { p: [0.1, 0.84, -0.2], w: 0.02, h: 0.07 }, { p: [0.05, 0.79, -0.36], w: 0.008, h: 0.03 }],
      { rad: 14, sub: 3, color: (q) => mix3(mix3([0.3, 0.35, 0.42], [0.55, 0.58, 0.6], sstep(0.4, 0.9, q.cy) * sstep(0.3, 0.1, q.u)), [0.1, 0.11, 0.14], sstep(0.6, 0.8, q.u)) })));
    // legs hang from the hip (y = 0.76), so they can swing back in flight: feathered chestnut tibia, a bare
    // backward "knee" (the ankle), long dark shanks and long toes
    const legC = (q) => mix3([0.42, 0.25, 0.15], leg, sstep(-0.05, -0.15, q.p.y));
    const oneLeg = (x, dz, tilt) => {
      const pts = [[x, 0.06, 0], [x, -0.12, -0.02], [x, -0.33, -0.05], [x, -0.745, 0.0]].map(([a, b, c]) => [a, b * Math.cos(tilt) - c * Math.sin(tilt), b * Math.sin(tilt) + c * Math.cos(tilt) + dz]);
      const f = pts[3], out = [{ geo: limb(pts, [0.032, 0.014, 0.011, 0.0085], { color: legC, rad: 8 }) }];
      for (const [tx, tz] of [[0.035, 0.08], [0.0, 0.1], [-0.035, 0.08], [0.0, -0.06]]) out.push({ geo: limb([f, [f[0] + tx, f[1] - 0.01, f[2] + tz]], [0.006, 0.0035], { c: leg, rad: 5 }) });
      return out;
    };
    const legs = build([...oneLeg(0.05, 0, 0), ...oneLeg(-0.05, 0.0, 0.15)]);
    const V = THREE.Vector3;
    const hd = heronHead();
    const neckC = (q) => mix3([0.62, 0.66, 0.7], mix3(white, [0.05, 0.05, 0.06], sstep(0.3, 0.7, Math.sin(q.p.y * 120)) * sstep(2.85, 3.05, Math.abs(q.a)) * 0.8), sstep(2.3, 2.7, Math.abs(q.a)));
    const neck = build([
      { geo: loft([{ p: [0, -0.02, -0.02], w: 0.055, h: 0.06 }, { p: [0, 0.12, 0.09], w: 0.032, h: 0.036 }, { p: [0, 0.25, 0.03], w: 0.023, h: 0.026 }, { p: [0, 0.36, 0.06], w: 0.022, h: 0.024 }, { p: [0, 0.405, 0.125], w: 0.026, h: 0.027 }],
        { rad: 14, sub: 6, color: neckC }) },
      { geo: hd, p: [0, 0.415, 0.15] },
    ]);
    // in flight the neck folds down into a deep S, a pouch hanging under the chin, head back on the shoulders
    const flyNeck = build([
      { geo: loft([{ p: [0, 0, -0.02], w: 0.05, h: 0.05 }, { p: [0, -0.05, 0.07], w: 0.04, h: 0.045 }, { p: [0, -0.1, 0.15], w: 0.04, h: 0.055 }, { p: [0, -0.06, 0.22], w: 0.032, h: 0.036 }, { p: [0, 0.0, 0.25], w: 0.026, h: 0.028 }, { p: [0, 0.03, 0.28], w: 0.026, h: 0.026 }],
        { rad: 14, sub: 5, color: neckC }) },
      { geo: hd, p: [0, 0.035, 0.3] },
    ]);
    const mat = critterMaterial({ key: 'heron', rough: 0.7 });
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
    const W = heronWing(0.42, 0.52, [0.36, 0.42, 0.5], [0.6, 0.62, 0.64], [0.1, 0.11, 0.14]);
    const wmat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.75 });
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
    this.spots = [];
    for (let z = -BOUNDS; z < BOUNDS; z += 1.5) {
      for (const s of [-1, 1]) {
        const hw = streamHalfW(z);
        const x = streamCenter(z) + s * hw * 0.88 * Math.sqrt(1 + streamSlope(z) ** 2);
        const dep = waterDepthAt(x, z);
        if (dep > 0.08 && dep < 0.32 && Math.abs(z - WF_Z) > 8) this.spots.push({ x, z, s });
      }
    }
    const s = this.spots.reduce((a, b) => (Math.abs(b.z - startZ) < Math.abs(a.z - startZ) ? b : a), this.spots[0]);
    this.x = s.x; this.z = s.z; this.y = groundAt(s.x, s.z);
    this.heading = Math.PI * 0.7; this.state = 'stand'; this.timer = 5; this.strike = 0; this.step = 0;
    this.phase = 0; this.amp = 0; this.bank = 0;
    this.pick = { r: 1.0, label: 'Great Blue Heron', guide: 'heron', kind: 'heron', obj: this };
  }
  pickables() { this.pick.x = this.x; this.pick.y = this.y + (this.state === 'fly' ? 0.86 : 0.8); this.pick.z = this.z; return [this.pick]; }

  takeOff() {
    if (this.state === 'fly') return;
    const rng = this.rng;
    let to = null;
    for (let k = 0; k < 40; k++) { const s = this.spots[rng.int(0, this.spots.length - 1)]; const d = Math.abs(s.z - this.z); if (d > 30 && d < 100) { to = s; break; } }
    if (!to) return;
    // the flight line follows the creek, a little off to one side, rising to cruise height and back down
    const N = 64, path = [];
    const lat0 = this.x - streamCenter(this.z), lat1 = to.x - streamCenter(to.z);
    const y0 = groundAt(this.x, this.z), y1 = groundAt(to.x, to.z);
    for (let i = 0; i <= N; i++) {
      const k = i / N, z = lerp(this.z, to.z, k);
      const x = streamCenter(z) + lerp(lat0, lat1, k) + Math.sin(k * Math.PI) * 1.5;
      const alt = 6.5 * smoothstep(0, 0.3, k) * (1 - smoothstep(0.66, 1, k));
      path.push(new THREE.Vector3(x, Math.max(lerp(y0, y1, k), waterLevel(z)) + alt, z));
    }
    path[0].set(this.x, y0, this.z); path[N].set(to.x, y1, to.z);
    let L = 0; const acc = [0];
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
      // too close? leave
      if (camPos && Math.hypot(camPos.x - this.x, camPos.z - this.z) < 2.2 && camPos.y - this.y < 3) this.takeOff();
      if (this.state === 'walk') {
        this.step += dt;
        const nx = this.x + Math.sin(this.heading) * dt * 0.25, nz = this.z + Math.cos(this.heading) * dt * 0.25;
        const dep = waterDepthAt(nx, nz);
        if (dep < 0.4 && groundAt(nx, nz) < waterLevel(nz) + 0.15) { this.x = nx; this.z = nz; } else this.heading += 1.2;
        this.y = groundAt(this.x, this.z);
        this.rig.position.y = 0.86 + Math.abs(Math.sin(this.step * 3)) * 0.015;
        if (this.timer < 0) { this.state = 'stand'; this.timer = rng.range(4, 12); }
      } else if (this.timer < 0) {
        const r = rng.next();
        if (r < 0.4) { this.state = 'walk'; this.timer = rng.range(2, 5); this.heading += rng.range(-0.8, 0.8); }
        else if (r < 0.65) { this.strike = 1; this.timer = rng.range(5, 12); }
        else this.timer = rng.range(3, 8);
      }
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
      const f = this.flight, k = f.s / f.L;
      this.t += dt;
      // speed: a laboured start, an easy 7 m/s along the creek, braking into the landing
      const vT = k < 0.12 ? lerp(1.5, 6, smoothstep(0, 0.12, k)) : k > 0.8 ? lerp(7, 1.2, smoothstep(0.8, 1, k)) : 7;
      f.v += (vT - f.v) * Math.min(1, dt * 2.5);
      const prev = this.pointAt(f.s, this._p0 || (this._p0 = new THREE.Vector3())).clone();
      f.s = Math.min(f.L, f.s + Math.max(0.6, f.v) * dt);
      const p = this.pointAt(f.s, this._p1 || (this._p1 = new THREE.Vector3()));
      const ahead = this.pointAt(Math.min(f.L, f.s + 2.5), this._p2 || (this._p2 = new THREE.Vector3()));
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
      // legs trail behind, then swing down for the landing; neck folds once airborne
      this.hip.rotation.x = lerp(0.15, 1.42, smoothstep(0.02, 0.12, k2)) * (1 - landing) + 0.35 * landing;
      const tuck = k2 > 0.05 && k2 < 0.95;
      this.neck.visible = !tuck; this.flyNeck.visible = tuck;
      this.neckPivot.rotation.x = tuck ? -pitch * 0.6 : -0.4;
      this.folded.visible = false;
      if (f.s >= f.L - 1e-3) {
        this.state = 'stand'; this.timer = 6;
        this.y = groundAt(this.x, this.z);
        splashFx(this.ctx.parts, this.x, waterLevel(this.z), this.z, 0.2);
        this.ctx.water && this.ctx.water.disturb(this.x, this.z, 0.5, 0.03);
      }
    }
    this.grp.position.set(this.x, this.y - 0.05, this.z);
    this.grp.rotation.set(0, this.heading, 0);
  }
}
