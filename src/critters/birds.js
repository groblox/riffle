// Birds: ravens and red-tailed hawks soaring over the canyon, American dippers and belted kingfishers on
// stream rocks, a great blue heron.
import * as THREE from 'three';
import { RNG, clamp, smoothstep, lerp } from '../noise.js';
import { groundAt, waterLevel, waterDepthAt, isWater, streamCenter, streamHalfW, streamSlope, BOUNDS, WF_Z } from '../world/shape.js';
import { U } from '../core/env.js';
import { build, critterMaterial, shapeGeo, angleDiff, listPicks } from './kit.js';
import { loft, limb, pair, eyes, mix3, sstep, band, wingGeo as featherWing } from './model.js';
import { approach, follow, steerYaw, bankTurn, turnBank, wingbeat, flapBouts, legGeom, kneeBend, legNow, temper, smooth, wrapAngle } from './motion.js';
import { posedMaterial } from './pose.js';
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

// ---------------- leaving and coming back (TR-136) ----------------
// Fade a critter in or out (a = 0..1), or darken it (tint < 1: the dipper seen through the water). Each mesh gets its
// own copy of its material the first time it needs one: transparent for a fade, opaque for a plain tint (it has to
// stay in the opaque pass the water refracts). At full strength and no tint it gets its shared material back.
function cloneMat(m0, transparent) {
  const ud = m0.userData; m0.userData = {}; // the compiled shader is kept there: don't deep-copy it
  const m = m0.clone(); m0.userData = ud;
  m.onBeforeCompile = m0.onBeforeCompile; m.customProgramCacheKey = m0.customProgramCacheKey;
  if (transparent) m.transparent = true;
  return m;
}
export function setFade(grp, a, tint = 1) {
  a = a < 0 ? 0 : a > 1 ? 1 : a;
  const ud = grp.userData;
  if (ud.fadeA === a && ud.fadeTint === tint) return;
  ud.fadeA = a; ud.fadeTint = tint;
  grp.visible = a > 0.004;
  if (!grp.visible) return;
  grp.traverse((o) => {
    if (!o.isMesh) return;
    const u = o.userData, m0 = u.mat0 || (u.mat0 = o.material);
    if (u.shadow0 === undefined) u.shadow0 = o.castShadow;
    if (a >= 1 && tint >= 1) { o.material = m0; o.castShadow = u.shadow0; return; }
    let m;
    if (a < 1) {
      m = u.matF || (u.matF = cloneMat(m0, true));
      m.opacity = m0.opacity * a;
      if (m0.alphaTest > 0) m.alphaTest = Math.max(0.02, m0.alphaTest * a);
    } else m = u.matT || (u.matT = cloneMat(m0, false));
    m.color.copy(m0.color).multiplyScalar(tint);
    o.material = m; o.castShadow = u.shadow0 && a > 0.5;
  });
}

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
// tumble: the chance per second of a playful roll (TR-135; owner Q14: rare and calm, about one every few minutes)
const RAVEN = { seed: 31337, label: 'Common Raven', guide: 'raven', call: 'raven', scale: 1.15, alt: [30, 55], speed: 8, dihedral: 0.06, flaps: 0.2, rough: 0.35, coat: 'raven', wingRough: 0.4, tumble: 1 / 150,
  body: [R(-0.24, 0, 0.03, 0.02, 0.018), R(-0.17, 0, 0.07, 0.06, 0.055), R(-0.06, 0, 0.092, 0.08, 0.075), R(0.06, 0, 0.088, 0.074, 0.08), R(0.15, 0.01, 0.058, 0.054, 0.062),
    R(0.205, 0.024, 0.064, 0.062, 0.056), R(0.255, 0.027, 0.054, 0.052, 0.046), R(0.292, 0.021, 0.03, 0.034, 0.031), R(0.345, 0.009, 0.015, 0.018, 0.016), R(0.385, -0.006, 0.004, 0.006, 0.004)],
  bodyC: (q) => (q.p.z > 0.29 ? [0.02, 0.02, 0.022] : mix3(black, [0.045, 0.045, 0.06], sstep(0.2, 0.9, q.cy) * 0.5)),
  tail: [R(-0.2, 0.0, 0.035, 0.009), R(-0.28, -0.004, 0.07, 0.008), R(-0.38, -0.008, 0.095, 0.007), R(-0.43, -0.01, 0.085, 0.006)], tailCap: 1.4,
  tailC: () => black, eye: [0.057, 0.036, 0.232, 0.008, [0.03, 0.025, 0.02]],
  arm: (u, v) => mix3(black, [0.06, 0.06, 0.07], sstep(0.45, 0.1, v) * (0.5 + 0.5 * Math.sin(u * 60))),
  hand: (u, v) => mix3(black, [0.06, 0.06, 0.07], sstep(0.6, 0.2, v) * 0.6),
  armUp: (u, v) => mix3([0.02, 0.02, 0.028], [0.035, 0.035, 0.045], sstep(0.5, 0.1, v) * 0.6),
  handUp: () => [0.02, 0.02, 0.026], fingers: 5, fingerLen: 0.13 };
export const HAWK = { seed: 7171, label: 'Red-tailed Hawk', guide: 'hawk', call: 'hawk', scale: 1.25, alt: [45, 80], speed: 9, dihedral: 0.15, flaps: 0.06, rough: 0.7, coat: 'plume',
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

const shown = (o) => o.grp.visible;

export class Ravens {
  constructor(scene, ctx, count = 3, spec = RAVEN) {
    this.ctx = ctx; this.list = []; this.spec = spec;
    const rng = this.rng = new RNG(spec.seed);
    const bodyGeo = build([
      { geo: loft(spec.body, { rad: 24, sub: 4, color: spec.bodyC, mottle: 0.08, mottleF: 40 }) },
      { geo: loft(spec.tail, { rad: 14, sub: 3, color: spec.tailC, cap: [0.5, spec.tailCap] }) },
      ...eyes(...spec.eye),
    ]);
    const mat = critterMaterial({ rough: spec.rough, coat: spec.coat });
    // arm 0.4 + hand 0.34 + the splayed primaries: a span of about 1.8 against a body of about 0.83
    const ARM = 0.4;
    const inner = twoToneWing({ len: ARM, le: (u) => 0.13 - 0.012 * u, te: (u) => -0.13 - 0.02 * Math.sin(Math.PI * u), nu: 24, nv: 6 }, spec.arm, spec.armUp);
    const outer = twoToneWing({ len: 0.34, le: (u) => 0.126 - 0.08 * Math.pow(u, 1.4), te: (u) => -0.15 + 0.165 * u, nu: 16, nv: 6,
      fingers: { n: spec.fingers, from: 0.5, len: spec.fingerLen, w: 0.015 } }, spec.hand, spec.handUp);
    const wmat = twoToneWingMaterial(spec.wingRough || 0.6);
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
      const cx = rng.range(20, 70), cz = rng.range(-80, 80), a = rng.range(0, 6.28), d = rng.range(5, 40);
      const r = {
        grp, wings, cx, cz, x: cx + Math.sin(a) * d, y: NaN, z: cz + Math.cos(a) * d, heading: rng.range(0, 6.28), v: spec.speed, vy: 0, bank: 0, bankT: 0, pitch: 0,
        // what it is about: 'circle' round in rising air, or 'glide' across country; turn: which way it circles
        way: 'circle', wayT: rng.range(8, 25), turn: rng.chance(0.5) ? 1 : -1, tight: rng.range(0.2, 0.34), alt: rng.range(...spec.alt), veer: 0, veerT: 0,
        flap: rng.range(0, 6), flapT: 0, wing: { t: rng.range(0, 1), on: false, k: 0 }, nextCall: rng.range(5, 30), ...temper(rng),
        pick: { r: 2.2, label: spec.label, guide: spec.guide, kind: 'raven', sys: this },
        // leave: 0 out soaring .. 1 gone to roost; tumbleT: -1, or 0..1 through a roll
        state: 'soar', leave: 0, leaveRate: rng.range(1 / 7, 1 / 5), tumbleT: -1, tumbleFull: false, tumbleDir: 1, roll: 0, drop: 0,
      };
      r.pick.obj = r;
      this.list.push(r);
    }
  }
  pickables() { return listPicks(this.list, this.picks ||= [], shown); }
  poke(r) { r.flapT = 2.5; r.turn *= -1; r.way = 'circle'; r.wayT = 9; r.tight = 0.42; this.ctx.audio && this.ctx.audio.play(this.spec.call, { x: r.x, y: r.y, z: r.z, gain: 1.4 }); r.nextCall = 6; }
  // TR-135: a roll on the wing. Mostly a half-roll onto the back and out again the same way, now and then the whole
  // way round; the heading never changes, it drops a metre or so and the wings tuck in a little
  tumble(r) {
    if (r.tumbleT >= 0) return;
    r.tumbleT = 0; r.tumbleFull = this.rng.chance(0.35); r.tumbleDir = this.rng.chance(0.5) ? 1 : -1; r.flapT = 0;
  }
  // the highest ground (or water) under it and just ahead
  floor(r) {
    let g = -Infinity;
    for (let k = 0; k <= 2; k++) { const x = r.x + Math.sin(r.heading) * k * 14, z = r.z + Math.cos(r.heading) * k * 14; g = Math.max(g, groundAt(x, z), waterLevel(z)); }
    return g;
  }
  // Flying, not going round on a string: it leans, and the lean brings it round (motion.js bankTurn). It finds rising
  // air and circles up in it, no two turns quite alike; then sets its wings and slides off across the canyon, losing
  // height, with a few strokes when it wants them; and so to the next.
  fly(r, dt, lv, tuck) {
    const rng = this.rng, spec = this.spec, g = this.floor(r);
    if (r.y !== r.y) r.y = g + r.alt;
    const h = r.y - g, away = Math.hypot(r.x - r.cx, r.z - r.cz), home = Math.atan2(r.cx - r.x, r.cz - r.z), lo = spec.alt[0], hi = spec.alt[1] + 6;
    r.wayT -= dt; r.veerT -= dt;
    if (r.veerT < 0) { r.veerT = rng.range(1.5, 5); r.veer = rng.range(-0.12, 0.12); if (r.way === 'circle') r.tight = clamp(r.tight + rng.range(-0.06, 0.06), 0.16, 0.36); }
    if (r.way === 'circle' ? (r.wayT < 0 && h > lo) || h > hi : r.wayT < 0 || h < lo * 0.8) {
      const up = r.way === 'glide';
      r.way = up ? 'circle' : 'glide'; r.wayT = up ? rng.range(14, 34) : rng.range(5, 12);
      if (up) { r.turn = r.bank < 0 ? 1 : -1; r.tight = rng.range(0.2, 0.34); }
    }
    // (heading comes round toward +x as it leans that way: bank < 0)
    let lean = r.way === 'circle' ? r.turn * r.tight : r.veer;
    if (lv > 0) lean = clamp(wrapAngle(home + Math.PI * (this.roosting ? 1 : 0) - r.heading) * 0.8, -0.35, 0.35);   // off to the roost, or back from it
    else if (away > 62) lean = clamp(wrapAngle(home - r.heading) * 0.9, -0.38, 0.38);
    r.bankT = follow(r.bankT, lean * (1 - tuck), 0.7, dt);
    r.bank = follow(r.bank, -r.bankT, 0.35, dt);
    r.heading = wrapAngle(r.heading + bankTurn(-r.bank, r.v) * dt);
    // rising in the thermal, sinking on the glide; down low, or setting off, it has to work
    const low = h < lo * 0.65, toil = r.flapT > 0 || low || (lv > 0 && this.roosting);
    const lift = low ? 3 : lv > 0 ? (this.roosting ? 3.5 : h > r.alt ? -3 : 0.3) : r.way === 'circle' ? 0.9 : -0.9;
    r.vy = follow(r.vy, clamp(lift + 0.35 * Math.sin((U.uTime.value + r.beat) * 0.7), -4, 4), 1.1, dt);
    r.v = follow(r.v, spec.speed * (r.way === 'glide' ? 1.15 : 0.92) - r.vy * 0.4, 1.2, dt);
    r.x += Math.sin(r.heading) * r.v * dt; r.z += Math.cos(r.heading) * r.v * dt; r.y += r.vy * dt;
    r.flapT -= dt;
    const k = tuck > 0 ? (r.wing.k = follow(r.wing.k, 0, 0.1, dt)) : flapBouts(r.wing, toil ? 1 : r.way === 'glide' ? spec.flaps * 2.2 : spec.flaps, rng, dt, 1.6);
    const ph0 = r.flap;
    r.flap += dt * (3 + 4.4 * k) * r.brisk * (k > 0.02 ? 1 : 0); if (r.flap > 1e4) r.flap -= Math.PI * 2 * 1591;
    const beat = wingbeat(r.flap), late = wingbeat(r.flap - 0.9), t = U.uTime.value + r.beat;
    // gliding, the wings are held up a little and never quite still: each gives on its own as the air shifts, the inner
    // one lower in a turn
    for (const w of r.wings) {
      const hold = spec.dihedral + 0.025 * Math.sin(t * 1.3 + w.side) + 0.02 * Math.sin(t * 2.9 * r.brisk + w.side * 2) - 0.3 * tuck;
      w.sh.rotation.set(0, (0.1 * k * -beat - 0.35 * tuck) * w.side, (lerp(hold, 0.08 + beat * 0.52, k)) * w.side);
      w.el.rotation.set(0, (0.25 * k * Math.max(0, beat - late) - 0.3 * tuck) * w.side, lerp(0.05 - 0.45 * tuck, late * 0.36 - 0.05, k) * w.side);
    }
    r.pitch = follow(r.pitch, Math.atan2(r.vy, r.v) * 0.6 + 0.04 * k, 0.5, dt);
    r.grp.position.set(r.x, r.y + r.drop - 0.05 * k * late, r.z);
    r.grp.rotation.set(-r.pitch, r.heading, r.bank + r.roll, 'YXZ');
    r.beats = ph0 < r.flap ? k * 5 : 0;
  }
  update(dt) {
    const t = U.uTime.value, night = U.uNight.value;
    // TR-136 / TR-046: at nightfall they climb away toward the roost on the canyon walls and fade from sight over the
    // last second and a half; at dawn they come back down the same way (hysteresis: no flicker at the threshold)
    if (this.roosting === undefined) {
      this.roosting = night > 0.55;
      for (const r of this.list) r.leave = this.roosting ? 1 : 0;
    } else if (this.roosting ? night < 0.45 : night > 0.55) this.roosting = !this.roosting;
    for (const r of this.list) {
      r.leave = clamp(r.leave + dt * r.leaveRate * (this.roosting ? 1 : -1), 0, 1);
      const lv = ease(r.leave);
      setFade(r.grp, 1 - smoothstep(0.75, 1, r.leave));
      r.state = r.leave >= 1 ? 'roost' : r.leave > 0 ? 'leave' : r.tumbleT >= 0 ? 'tumble' : 'soar';
      // the middle of its range wanders slowly up and down the canyon
      r.cx = clamp(r.cx + Math.sin(t * 0.05 + r.beat) * dt * 0.8, -60, 110); r.cz = clamp(r.cz + Math.cos(t * 0.04 + r.beat) * dt * 0.8, -110, 110);
      // unseen at the roost it just waits (away from the canyon, where it flew)
      if (r.leave >= 1 && this.roosting) { if (r.y !== r.y) r.y = this.floor(r) + r.alt + 30; continue; }
      // the tumble: rare, only out soaring in daylight with the wings still
      if (r.tumbleT < 0 && this.spec.tumble && r.leave === 0 && r.wing.k < 0.05 && Math.random() < dt * this.spec.tumble) this.tumble(r);
      if (r.tumbleT >= 0) {
        r.tumbleT += dt / (r.tumbleFull ? 1.5 : 1.3);
        const s = Math.min(1, r.tumbleT);
        r.roll = r.tumbleDir * (r.tumbleFull ? Math.PI * 2 * ease(s) : Math.PI * Math.sin(Math.PI * ease(s)));
        r.drop = -1.3 * Math.sin(Math.PI * s);
        if (s >= 1) { r.tumbleT = -1; r.roll = 0; r.drop = 0; }
      }
      const tuck = r.tumbleT >= 0 ? Math.sin(Math.PI * Math.min(1, r.tumbleT)) : 0;
      this.fly(r, dt, lv, tuck);
      r.nextCall -= dt;
      if (r.nextCall < 0) {
        r.nextCall = (12 + Math.random() * 40) / 0.7 / 0.6 / 0.5; // 30% fewer calls, 40% fewer again, then half
        if (U.uNight.value < 0.5 && r.leave < 0.5) this.ctx.audio && this.ctx.audio.play(this.spec.call, { x: r.x, y: r.y, z: r.z, gain: 1.0 });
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
const DIPPER = { seed: 4545, label: 'American Dipper', guide: 'dipper', scale: 2.1, under: [2, 4.5], wing: slate, rough: 0.6, wingLen: 0.115, beat: 62, bobs: true,
  neck: { uNeck: [0.036, 0.062, 0.088, 0.108], uNeck2: [0.106, 0.04, 0.06, 0], uTrunk: [0, 99, -0.05, 0], uFoot: [0.004, 0.06] },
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
// fisher: hunts by hovering over open water and plunging in (TR-122), not by walking in off a stone like the dipper
export const KINGFISHER = { seed: 9292, label: 'Belted Kingfisher', guide: 'kingfisher', call: 'rattle', scale: 2.3, under: [0.25, 0.5], fisher: true, wing: kb, rough: 0.85, wingLen: 0.15, beat: 34,
  neck: { uNeck: [0.034, 0.06, 0.092, 0.112], uNeck2: [0.108, 0.036, 0.07, 0], uTrunk: [0, 99, -0.055, 0], uFoot: [0.004, 0.055] },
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
// each vertex's way from standing to flying: the legs drawn up into the belly feathers, feet back (pose.js aLeap)
function tuckedLegs(g, top) {
  const p = g.attributes.position, d = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) { const y = p.getY(i), k = clamp((top - 0.008 - y) / 0.02, 0, 1) * (Math.abs(p.getX(i)) < 0.03 ? 1 : 0); if (k > 0 && y < 0.03 + 0.02 * (1 - k)) { d[i * 3 + 1] = (0.052 - y) * 0.9 * k; d[i * 3 + 2] = -0.022 * k; } }
  return new THREE.BufferAttribute(d, 3);
}
// how far along its line (0..1) a bird is, u = 0..1 through the flight's time: gathering speed over the first fifth, braking
// over the last third, and still moving a little as its feet touch
const RUN_A = 0.2, RUN_B = 0.34, RUN_END = 0.18, RUN_L = 1 - RUN_A / 2 - RUN_B * (1 - RUN_END) / 2;
export function runUp(u) {
  if (u < RUN_A) return u * u / (2 * RUN_A) / RUN_L;
  if (u < 1 - RUN_B) return (u - RUN_A / 2) / RUN_L;
  const q = u - (1 - RUN_B);
  return Math.min(1, (1 - RUN_B - RUN_A / 2 + q - (1 - RUN_END) * q * q / (2 * RUN_B)) / RUN_L);
}

export class Dippers {
  constructor(scene, ctx, rocks, count = 3, spec = DIPPER) {
    this.ctx = ctx; this.list = []; this.spec = spec;
    const rng = this.rng = new RNG(spec.seed);
    this.rockList = rocks;
    this._near = [];
    this.refreshPerches();
    const geo = spec.make();
    geo.setAttribute('aLeap', tuckedLegs(geo, spec.neck.uFoot[1]));
    const wingGeo = featherWing({ len: spec.wingLen, le: (u) => 0.034 - 0.022 * u * u, te: (u) => -0.036 + 0.036 * u * u, nu: 8, nv: 4, color: (u, v) => mix3(spec.wing, [0.06, 0.06, 0.07], sstep(0.5, 0.9, u) * 0.7) });
    const wmat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: spec.rough });
    for (let i = 0; i < count && this.perches.length; i++) {
      const grp = new THREE.Group();
      const skin = posedMaterial({ rough: spec.rough, coat: 'down' }, spec.neck), body = new THREE.Mesh(geo, skin.mat);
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
        grp, body, wings, x: 0, y: 0, z: 0, perch: null, claim: null, state: 'perch', timer: rng.range(2, 6), heading: rng.range(0, 6.28), headingT: 0, swim: 0,
        skin, ...temper(rng), yawV: 0, bank: 0, bow: 0, wait: 0, crouch: 0, dip: 0, bobs: 0, bobT: 0, hy: 0, hp: 0, hr: 0, lookT: 0, lookP: 0, lookR: 0, lookIn: rng.range(0, 1), tail: 0, tailV: 0, hopT: -1, hop0: 0, hopTo: 0, open: 0, legs: 0, wph: rng.range(0, 6), wing: { t: 0, on: true, k: 1 }, v: 0,
        from: null, to: null, t: 0, lift: new Float32Array(HOP_MAX + 1), hopN: 1, nextBob: rng.range(0.2, 2), nextCall: rng.range(4, 15),
        pitch: 0, fade: 1, planned: false, splashed: false, home: null, surf: null, tries: 0, hoverT: 0, roostAt: null,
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
  pickables() { return listPicks(this.list, this.picks ||= [], shown, 0.15); }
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
    this.plan(d, from, to);
    d.state = 'fly'; d.perch = null;
  }
  // the flight itself, to any point (a perch, the water, a hover spot, the roost): see hop()
  plan(d, from, to) {
    d.from = from; d.to = to; d.t = 0; d.planned = true; d.splashed = false; d.hopT = -1;
    // (it crouches and opens its wings before it goes; from the air or the water it is already going)
    d.wait = d.state === 'perch' ? 0.11 / d.brisk : 0;
    const dist = Math.hypot(to.x - from.x, to.z - from.z);
    const n = d.hopN = clamp(Math.ceil(dist / 0.3), 8, HOP_MAX), L = d.lift;
    // not quite the straight line: a shallow bend to one side
    const bow = d.bow = dist > 2 ? this.rng.range(0.04, 0.13) * Math.min(dist, 12) * (this.rng.chance(0.5) ? 1 : -1) : 0, bx = (to.z - from.z) / Math.max(dist, 1e-6) * bow, bz = -(to.x - from.x) / Math.max(dist, 1e-6) * bow;
    const near = rocksAlong(this.rockList, from.x, from.z, to.x, to.z, 0.2 + Math.abs(bow), this._near);
    for (let i = 0; i <= n; i++) L[i] = 0.35 * Math.sin((i / n) * Math.PI);
    for (let j = 1; j < n; j++) {
      const k = j / n, dEnd = Math.min(k, 1 - k) * dist;
      // the highest solid across this sample's stretch of the line (so a sharp rock between samples isn't missed)
      let solid = -Infinity;
      for (const o of [-0.34, 0, 0.34]) {
        const kk = k + o / n, side = Math.sin(Math.PI * clamp(kk, 0, 1)), x = lerp(from.x, to.x, kk) + bx * side, z = lerp(from.z, to.z, kk) + bz * side;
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
    }
    // (timed by the real length of the way, climbs and all, so it is never flung over a tall boulder)
    let way = 0;
    for (let i = 1, y0 = from.y + L[0]; i <= n; i++) { const y = lerp(from.y, to.y, ease(i / n)) + L[i]; way += Math.hypot(dist / n, (y - y0) * 1.4); y0 = y; }
    d.dur = Math.max(0.45, way / 6 + 0.25);
  }
  // the nearest point within 2 m of (x, z), leaning toward the perch p, that is water at least minDep deep with no
  // rock within 0.35 m
  openWater(x, z, p, minDep = 0.1) {
    const a0 = Math.atan2(p.x - x, p.z - z), clear = (px, pz) => {
      if (!isWater(px, pz, minDep)) return false;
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
  // something near by: it bobs harder and turns an eye on it; right beside it, it goes
  notice(x, z, r, k = 0.5) {
    for (const d of this.list) {
      if (d.state !== 'perch') continue;
      const D = Math.hypot(d.x - x, d.z - z) * d.bold;
      if (D > r) continue;
      if (D < r * 0.3 * k) { this.flyAway(d, true); continue; }
      d.lookT = clamp(wrapAngle(Math.atan2(x - d.x, z - d.z) - d.heading), -1.2, 1.2); d.lookP = 0; d.lookIn = this.rng.range(0.8, 2); d.bobs = Math.max(d.bobs, 2); d.tailV += 6;
      d.timer = Math.max(d.timer, 1);
    }
  }

  // ---- the dipper under water (TR-134) ----
  // where its feet are as it walks the bed: on the bottom, or (where the pool is deeper) swimming a hand's depth down
  underY(x, z) { return Math.max(groundAt(x, z), waterLevel(z) - 0.34); }
  // somewhere it can walk: under water, and with no stone standing up into its body (or its bill, ahead)
  underOk(x, z, h) {
    if (!isWater(x, z, 0.16)) return false;
    const y = this.underY(x, z), near = rocksAlong(this.rockList, x, z, x, z, 0.35, this._near);
    if (!near.length) return true;
    for (const [ox, oz] of [[0, 0], [0.12, 0], [-0.12, 0], [0, 0.12], [0, -0.12], [Math.sin(h) * 0.22, Math.cos(h) * 0.22]]) if (rockTop(near, x + ox, z + oz) > y - 0.02) return false;
    return true;
  }
  dive(d) {
    if (this.spec.fisher) return this.fishOut(d);
    // a short hop off the stone into open water beside it, ahead if it can, then under
    const spot = this.openWater(d.x, d.z, { x: d.x + Math.sin(d.heading) * 2, z: d.z + Math.cos(d.heading) * 2 }, 0.26);
    if (!spot || !this.underOk(spot.x, spot.z, d.heading)) return this.flyAway(d);
    this.release(d); d.perch = null;
    this.plan(d, { x: d.x, y: d.y, z: d.z }, { x: spot.x, y: this.underY(spot.x, spot.z), z: spot.z });
    d.dur = Math.max(d.dur, 0.55);
    d.state = 'dive';
  }

  // ---- the kingfisher's fishing (TR-122) ----
  // a plunge spot: open water deep enough to go into head first, no stone within reach of the dive
  plungeOk(x, z) {
    if (!isWater(x, z, 0.38)) return false;
    const wl = waterLevel(z), near = rocksAlong(this.rockList, x, z, x, z, 0.5, this._near);
    for (const [ox, oz] of [[0, 0], [0.45, 0], [-0.45, 0], [0, 0.45], [0, -0.45]]) {
      if (!isWater(x + ox, z + oz, 0.25) || rockTop(near, x + ox, z + oz) > wl - 0.45) return false;
    }
    return true;
  }
  // out from the perch over open water to hover; it keeps its claim on the stone and comes back to it
  fishOut(d) {
    const rng = this.rng;
    let spot = null;
    for (let k = 0; k < 18 && !spot; k++) {
      const a = d.heading + rng.range(-1.8, 1.8), rr = rng.range(2, 6);
      const x = d.x + Math.sin(a) * rr, z = d.z + Math.cos(a) * rr;
      if (Math.abs(z) < BOUNDS && this.plungeOk(x, z)) spot = { x, z };
    }
    if (!spot) return this.flyAway(d);
    d.home = d.perch; d.perch = null;
    this.plan(d, { x: d.x, y: d.y, z: d.z }, { x: spot.x, y: waterLevel(spot.z) + rng.range(1.6, 2.4), z: spot.z });
    d.state = 'out';
  }
  // back from the water: its own stone if it is still there, else the nearest free one, else off to roost
  homeward(d) {
    let to = d.home && this.perches.find((p) => p.rk === d.home.rk && this.free(p, d));
    if (!to) {
      let bd = 1e9;
      for (const p of this.perches) { if (!this.free(p, d)) continue; const dd = Math.hypot(p.x - d.x, p.z - d.z); if (dd < bd) { bd = dd; to = p; } }
    }
    d.home = null;
    if (to) this.hop(d, { x: d.x, y: d.y, z: d.z }, to);
    else this.toRoost(d);
  }
  splash(d, x, z, s, r, str, gain) {
    const wl = waterLevel(z);
    splashFx(this.ctx.parts, x, wl, z, s);
    this.ctx.water && this.ctx.water.disturb(x, z, r, str);
    if (gain) this.ctx.audio && this.ctx.audio.play('plop', { x, y: wl, z, gain });
  }

  // ---- roosting (TR-136) ----
  // off up or down the creek and over the bank into the streamside brush, fading as it goes (now: already there)
  toRoost(d, now = false) {
    const rng = this.rng;
    this.release(d); d.perch = null; d.home = null;
    const side = rng.chance(0.5) ? 1 : -1, z = clamp(d.z + rng.range(10, 18) * (rng.chance(0.5) ? 1 : -1), -BOUNDS + 5, BOUNDS - 5);
    const x = streamCenter(z) + side * (streamHalfW(z) + rng.range(3, 6));
    const near = rocksAlong(this.rockList, x, z, x, z, 0.3, this._near);
    const to = { x, z, y: Math.max(groundAt(x, z), rockTop(near, x, z), waterLevel(z)) + 2.2 };
    d.roostAt = to;
    if (now) { d.state = 'roost'; d.x = to.x; d.y = to.y; d.z = to.z; d.fade = 0; d.planned = false; return; }
    this.plan(d, { x: d.x, y: d.y, z: d.z }, to);
    d.state = 'leave';
  }

  update(dt) {
    const rng = this.rng, t = U.uTime.value, night = U.uNight.value, rain = U.uRain.value, fisher = !!this.spec.fisher;
    // TR-136: nightfall (and for the kingfisher, which hunts by sight, hard rain) sends them to roost; they come
    // back when it passes. Hysteresis, so a value sitting at the threshold doesn't send them back and forth.
    const want = this.roosting ? night > 0.5 || (fisher && rain > 0.35) : night > 0.6 || (fisher && rain > 0.5);
    if (this.roosting === undefined && want) for (const d of this.list) this.toRoost(d, true);
    this.roosting = want;
    for (const d of this.list) {
      d.timer -= dt;
      let pitchT = 0, pitchRate = 6, tint = 1, wingsOn = false, beat = this.spec.beat, beatA = 0.95, dipT = 0, tailT = 0, hopY = 0, bankT = 0, spread = 0, glide = false;
      // a scripted 'dive' (no flight planned yet): set one up from the perch
      if (d.state === 'dive' && !d.planned) { d.state = 'perch'; this.dive(d); }
      if (d.state === 'perch') {
        // The dipper's dip: down on bent legs and up again, feet planted, a few quick ones and then a pause. The
        // kingfisher only cocks its tail
        d.nextBob -= dt;
        if (d.nextBob < 0) {
          if (this.spec.bobs) { d.bobs = rng.int(1, 4); d.nextBob = rng.range(0.9, 3.4) + d.bobs * 0.3; } else d.nextBob = rng.range(1.5, 5);
          d.tailV += rng.range(5, 9);
        }
        if (d.bobs > 0) { d.bobT += dt / 0.27 * d.brisk; if (d.bobT >= 1) { d.bobT = 0; d.bobs--; } dipT = 0.021 * Math.sin(Math.PI * d.bobT) ** 2; } else d.bobT = 0;
        d.body.position.y = 0; d.body.rotation.x = 0;
        // the head goes in jerks, held dead still between: round, cocked over to one side, down at the water
        d.lookIn -= dt;
        if (d.lookIn < 0) {
          d.lookIn = rng.range(0.25, 1.8) * (fisher ? 1.5 : 1) / d.brisk;
          d.lookT = rng.range(-1.1, 1.1); d.lookR = rng.chance(0.3) ? rng.range(-0.5, 0.5) : 0; d.lookP = rng.chance(fisher ? 0.6 : 0.3) ? -0.4 : rng.range(-0.05, 0.15);
          // too far round to look comfortably: it hops round to face that way
          if (rng.chance(0.22) && d.hopT < 0) { d.hopT = 0; d.hop0 = d.heading; d.hopTo = d.heading + d.lookT * 1.2; d.lookT = 0; }
        }
        if (d.hopT >= 0) {
          d.hopT = Math.min(1, d.hopT + dt / 0.19);
          d.heading = lerp(d.hop0, d.hopTo, smooth(d.hopT)); d.headingT = d.heading;
          hopY = 0.045 * Math.sin(Math.PI * d.hopT);
          if (d.hopT >= 1) { d.hopT = -1; d.dip = 0.012; }
        }
        if (this.roosting) { if (rng.next() < dt * 0.6) this.toRoost(d); }
        else if (d.timer < 0) {
          d.timer = rng.range(3, 9);
          // dipper: dive in and forage under water (the perch is free for another bird meanwhile);
          // kingfisher: out over the water to hover and plunge
          if (rng.chance(fisher ? 0.3 : 0.35)) this.dive(d);
          else this.flyAway(d);
        }
      } else if (d.state === 'fly' || d.state === 'out' || d.state === 'dive' || d.state === 'leave') {
        if (d.wait > 0) {
          // down on its haunches, wings coming open, turning to face the way it will go
          d.wait -= dt; dipT = 0.03; wingsOn = true; beatA = 0.3; spread = 0.4;
          d.heading = steerYaw(d, d.heading, Math.atan2(d.to.x - d.from.x, d.to.z - d.from.z), 14, 200, dt);
        } else {
          d.t += dt / Math.max(d.dur, 0.2);
          // up to speed over the first part, and braked off over the last: along the line by k, k eased at both ends
          const u = Math.min(1, d.t), k = runUp(u), e = ease(k), D = Math.max(1e-6, Math.hypot(d.to.x - d.from.x, d.to.z - d.from.z)), sd = Math.sin(Math.PI * k) * d.bow / D;
          const x = lerp(d.from.x, d.to.x, k) + (d.to.z - d.from.z) * sd, z = lerp(d.from.z, d.to.z, k) - (d.to.x - d.from.x) * sd;
          const fi = k * d.hopN, i0 = Math.min(d.hopN - 1, Math.floor(fi));
          const y = lerp(d.from.y, d.to.y, e) + lerp(d.lift[i0], d.lift[i0 + 1], fi - i0);
          // it faces along its line, leaning into the bend of it
          const dx = x - d.x, dz = z - d.z, dh = Math.hypot(dx, dz), vy = (y - d.y) / Math.max(dt, 1e-4), h0 = d.heading;
          if (dh > 1e-4 && u < 0.97) d.headingT = Math.atan2(dx, dz);
          d.heading = steerYaw(d, d.heading, d.headingT, 12, 120, dt);
          d.v = follow(d.v, dh / Math.max(dt, 1e-4), 0.05, dt);
          bankT = -turnBank(wrapAngle(d.heading - h0) / Math.max(dt, 1e-4), Math.max(2.5, d.v), 0.6);
          d.x = x; d.y = y; d.z = z;
          wingsOn = true; spread = 1;
          // nose up as it springs off, along the slope of its flight, and reared right back, tail spread, to land
          const left = (1 - u) * d.dur, flare = d.state === 'fly' ? smoothstep(0.34, 0.08, left) : 0, spring = smoothstep(0.22, 0, d.t * d.dur);
          pitchT = -clamp(Math.atan2(vy, Math.max(1.5, d.v)) * 0.6, -0.5, 0.6) - 0.35 * spring - 0.75 * flare; pitchRate = 9;
          beatA = lerp(0.8, 1.1, Math.max(flare, spring)); tailT = 0.25 * flare;
          glide = fisher && d.dur > 1.1 && u > 0.15 && left > 0.5; // (a kingfisher rows along in uneven bursts)
        // the dipper's hop into the creek: the splash as it meets the water
          d.body.position.y = 0; d.body.rotation.x = 0;
        if (d.state === 'dive' && !d.splashed && y < waterLevel(z) + 0.03) { d.splashed = true; this.splash(d, x, z, 0.25, 0.3, 0.03, 0.5); }
        if (d.state === 'dive') pitchT = 0.7 * smoothstep(0.3, 0.8, u);
        if (u >= 1) {
          d.planned = false; d.x = d.to.x; d.y = d.to.y; d.z = d.to.z;
          if (d.state === 'fly') { d.state = 'perch'; d.perch = d.to; d.timer = rng.range(3, 8); d.dip = 0.032; d.nextBob = rng.range(0.15, 0.5); d.lookIn = 0.3; d.lookT = 0; d.v = 0; }
          else if (d.state === 'out') { d.state = 'hover'; d.t = 0; d.hoverT = rng.range(1, 2); d.from = { x: d.x, y: d.y, z: d.z }; }
          else if (d.state === 'leave') d.state = 'roost';
          else {
            if (!d.splashed) this.splash(d, d.x, d.z, 0.25, 0.3, 0.03, 0.5);
            d.state = 'under'; d.t = 0; d.timer = rng.range(...this.spec.under); d.swim = d.heading; d.surf = null; d.tries = 0;
          }
        }
        }
      } else if (d.state === 'hover') {
        // TR-122: held over the water on a blur of wings, body tipped up, bill down, watching
        d.t += dt;
        // (its body shifts about under it on the air; its head hardly does)
        const hw = t + d.beat;
        d.x = d.from.x + 0.03 * Math.sin(hw * 2.3); d.z = d.from.z + 0.03 * Math.sin(hw * 1.7 + 1); d.y = d.from.y + 0.03 * Math.sin(hw * 3.1) + 0.02 * Math.sin(hw * 7.7);
        spread = 1; d.lookT = 0.12 * Math.sin(hw * 1.1); d.lookP = -0.55; d.lookR = 0;
        pitchT = -0.75 + 0.06 * Math.sin(hw * 2.9); wingsOn = true; beat = 58; beatA = 1.05;
        d.body.position.y = 0; d.body.rotation.x = 0;
        if (d.t >= d.hoverT) { d.state = 'plunge'; d.t = 0; d.from = { x: d.x, y: d.y, z: d.z }; d.splashed = false; }
      } else if (d.state === 'plunge') {
        // folds its wings and drops head first, steeply, gathering speed, into a splash and a ring
        d.t += dt / 0.45;
        const k = Math.min(1, d.t), wl = waterLevel(d.from.z);
        d.y = lerp(d.from.y, wl - 0.08, k * k);
        d.x = d.from.x + Math.sin(d.heading) * 0.25 * k; d.z = d.from.z + Math.cos(d.heading) * 0.25 * k;
        pitchT = 1.35; pitchRate = 12; d.lookP = 0; wingsOn = d.t < 0.5; spread = 0.25; beatA = 0;
        d.body.position.y = 0; d.body.rotation.x = 0;
        if (!d.splashed && d.y < wl + 0.2) { d.splashed = true; this.splash(d, d.x, d.z, 0.4, 0.4, 0.045, 0.6); }
        if (k >= 1) { d.state = 'under'; d.t = 0; d.timer = rng.range(...this.spec.under); }
      } else if (d.state === 'under' && fisher) {
        // a moment under, then up and out with a shake of spray
        pitchT = 1.35; tint = 0.7;
        if (d.timer < 0) { d.state = 'emerge'; d.t = 0; d.from = { x: d.x, y: d.y, z: d.z }; this.splash(d, d.x, d.z, 0.18, 0.3, 0.02, 0); }
      } else if (d.state === 'emerge') {
        d.t += dt / 0.4;
        const k = Math.min(1, d.t);
        d.y = lerp(d.from.y, waterLevel(d.z) + 0.5, ease(k));
        pitchT = -0.45; pitchRate = 9; wingsOn = true; spread = 1; beat = 60;
        if (k >= 1) this.homeward(d);
      } else if (d.state === 'under') {
        // TR-134: the dipper walks the bed a hand's depth under the surface, head down, turning stones, and can be
        // seen through the water (a little darker); it surfaces in open water and flies up to a perch
        tint = 0.62;
        if (d.surf) d.swim = Math.atan2(d.surf.x - d.x, d.surf.z - d.z);
        d.heading = steerYaw(d, d.heading, d.swim, 2.6, 14, dt);
        // (a few steps, and a stop to turn something over)
        const sp = (d.surf || Math.sin((t + d.beat) * 2.1) > -0.35 ? 0.5 : 0.06) * Math.max(0, Math.cos(angleDiff(d.heading, d.swim)));
        const nx = d.x + Math.sin(d.heading) * dt * sp, nz = d.z + Math.cos(d.heading) * dt * sp;
        if (sp > 0) {
          if (this.underOk(nx, nz, d.heading)) { d.x = nx; d.z = nz; }
          else if (d.surf) { d.surf = null; d.timer = 0.4; d.tries++; d.swim = d.heading + (rng.chance(0.5) ? 1 : -1) * rng.range(1.2, 2.2); }
          else d.swim = d.heading + (rng.chance(0.5) ? 1 : -1) * rng.range(1.2, 2.2);
        }
        // up a rising bed at once (never into it), easing down into a deeper pool
        const yU = this.underY(d.x, d.z);
        d.y = yU > d.y ? yU : d.y + (yU - d.y) * Math.min(1, dt * 5);
        d.body.position.y = 0; d.body.rotation.x = 0.35 + Math.sin((t + d.beat) * 7) * 0.05; d.lookP = -0.35 - 0.35 * Math.max(0, Math.sin((t + d.beat) * 6.1)); d.lookT = 0.5 * Math.sin((t + d.beat) * 1.3); d.lookR = 0;
        if (rng.next() < dt * 2.5) this.ctx.water.disturb(d.x + Math.sin(d.heading) * 0.15, d.z + Math.cos(d.heading) * 0.15, 0.22, 0.006);
        const up = d.surf && Math.hypot(d.surf.x - d.x, d.surf.z - d.z) < 0.08;
        if (!d.surf && d.timer < 0) {
          // time to come up: walk to open water on the way to the nearest free perch
          let best = null, bd = 1e9;
          for (const p of this.perches) { if (!this.free(p, d)) continue; const dd = Math.hypot(p.x - d.x, p.z - d.z); if (dd < bd) { bd = dd; best = p; } }
          if (!best) d.timer = 0.5;
          else if (d.tries > 3 && isWater(d.x, d.z, 0.1)) d.surf = { x: d.x, z: d.z, p: best }; // blocked again and again: up here
          else {
            const spot = this.openWater(d.x, d.z, best, 0.16);
            if (spot) d.surf = { ...spot, p: best }; else { d.timer = 0.4; d.tries++; }
          }
        }
        if (up) {
          const wl = waterLevel(d.z);
          let p = d.surf.p;
          this.splash(d, d.x, d.z, 0.2, 0.3, 0.02, 0);
          d.surf = null;
          // its stone was taken while it was under: the nearest free one instead (only with none left, off to roost)
          if (!this.free(p, d)) {
            let bd = 1e9; p = null;
            for (const q of this.perches) { if (!this.free(q, d)) continue; const dd = Math.hypot(q.x - d.x, q.z - d.z); if (dd < bd) { bd = dd; p = q; } }
          }
          if (p && !this.roosting) {
            this.hop(d, { x: d.x, y: wl, z: d.z }, p);
            d.dur = Math.max(d.dur, Math.max(0.4, Math.hypot(p.x - d.x, p.z - d.z) / 5));
          } else { d.y = wl; this.toRoost(d); }
        }
      } else if (d.state === 'roost') {
        // waiting out the night (or the rain) in the brush, unseen; then back to a free perch near by
        if (!this.roosting && rng.next() < dt * 0.5) {
          let best = null, bd = 1e9;
          for (const p of this.perches) { if (!this.free(p, d)) continue; const dd = Math.hypot(p.x - d.x, p.z - d.z); if (dd < bd) { bd = dd; best = p; } }
          if (best) this.hop(d, { x: d.x, y: d.y, z: d.z }, best);
        }
      }
      // the wings open from the shoulder and fold away again, each bird beating to its own time
      d.open = follow(d.open, wingsOn ? spread : 0, 0.035, dt);
      const flapK = glide ? flapBouts(d.wing, 0.62, rng, dt, 0.35) : (d.wing.k = follow(d.wing.k, 1, 0.05, dt));
      d.wph += dt * beat * d.brisk * (0.25 + 0.75 * flapK); if (d.wph > 1e4) d.wph -= Math.PI * 2 * 1591;
      const wb = wingbeat(d.wph), wl = wingbeat(d.wph - 0.9), out = d.open > 0.06;
      for (const w of d.wings) {
        w.p.visible = out;
        if (!out) continue;
        w.p.rotation.set(-0.35 * wl * flapK * beatA, (-0.9 * (1 - d.open) - 0.25 * wb * flapK) * w.side * -1, (0.08 + lerp(0.12, wb * beatA, flapK) * d.open) * w.side);
        w.p.scale.set(0.35 + 0.65 * d.open, 1, 0.6 + 0.4 * d.open);
      }
      // the tail on its spring, the head on its quick, exact turns
      d.tailV += ((tailT - d.tail) * 220 - d.tailV * 15) * dt; d.tail += d.tailV * dt;
      const flying = d.state !== 'perch' && d.state !== 'under' && d.state !== 'hover';
      d.hy = follow(d.hy, flying ? clamp(wrapAngle(d.headingT - d.heading), -0.8, 0.8) : d.lookT, 0.03, dt); d.hr = follow(d.hr, flying ? -d.bank * 0.8 : d.lookR, 0.035, dt);
      d.hp = follow(d.hp, flying ? clamp(d.pitch, -1, 0.6) * 0.7 : d.state === 'hover' ? d.pitch * 0.7 + d.lookP : d.lookP, 0.04, dt);
      d.dip = follow(d.dip, dipT, dipT > d.dip ? 0.03 : 0.05, dt);
      d.skin.head.set(d.hy, d.hp, d.hr, -d.dip); d.skin.tail.value = d.tail;
      // legs drawn up under it once it is away, and reached down again to land
      d.legs = follow(d.legs, wingsOn && d.wait <= 0 && d.state !== 'under' && !((d.state === 'fly' || d.state === 'dive') && (1 - d.t) * d.dur < 0.3) || d.state === 'plunge' ? 1 : 0, 0.07, dt); d.skin.bend.w = d.legs;
      d.bank = follow(d.bank, bankT, 0.09, dt);
      d.pitch += clamp(pitchT - d.pitch, -pitchRate * dt, pitchRate * dt);
      // fade out over the last 1.3 s of the flight to roost, in over the first 1.3 s back
      const fadeT = d.state === 'roost' || (d.state === 'leave' && (1 - d.t) * d.dur < 1.3) ? 0 : 1;
      d.fade += clamp(fadeT - d.fade, -dt / 1.3, dt / 1.3);
      setFade(d.grp, d.fade, tint);
      d.grp.position.set(d.x, d.y + hopY, d.z);
      d.grp.rotation.set(d.pitch, d.heading, d.bank, 'YXZ');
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
    // TR-123: each leg in two parts so it can step: the thigh and tibia swing from the hip, the shank and toes fold
    // at the ankle (the backward "knee"); the lower part is built about the ankle, its pivot
    const oneLeg = (x) => {
      const pts = [[x, 0.06, 0], [x, -0.12, -0.02], [x, -0.33, -0.05], [x, -0.745, 0.0]], a = pts[2], f = pts[3];
      const upper = build([{ geo: limb(pts.slice(0, 3), [0.032, 0.014, 0.011], { color: legC, rad: 8 }) }]);
      const low = [{ geo: limb([a, f], [0.011, 0.0085], { color: legC, rad: 8 }) }];
      for (const [tx, tz] of [[0.035, 0.08], [0.0, 0.1], [-0.035, 0.08], [0.0, -0.06]]) low.push({ geo: limb([f, [f[0] + tx, f[1] - 0.01, f[2] + tz]], [0.006, 0.0035], { c: leg, rad: 5 }) });
      return { upper, lower: build(low).translate(-a[0], -a[1], -a[2]), ankle: a };
    };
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
    const mat = critterMaterial({ rough: 0.75, coat: 'plume' });
    this.grp = new THREE.Group();
    this.rig = new THREE.Group(); this.rig.position.y = 0.86;
    this.body = new THREE.Mesh(body, mat); this.body.position.y = -0.86;
    this.folded = new THREE.Mesh(folded, mat); this.folded.position.y = -0.86;
    this.hip = new THREE.Group(); this.hip.position.set(0, 0.76 - 0.86, -0.02);
    // the right leg straight under it, the left set a little back (rest: its thigh angle standing)
    this.legRig = [[0.05, 0], [-0.05, 0.15]].map(([x, rest]) => {
      const L = oneLeg(x), thigh = new THREE.Group(), ankle = new THREE.Group();
      ankle.position.set(...L.ankle); ankle.add(new THREE.Mesh(L.lower, mat));
      thigh.add(new THREE.Mesh(L.upper, mat), ankle); thigh.rotation.x = rest;
      this.hip.add(thigh);
      return { thigh, ankle, rest, x };
    });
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
    this.kin = ctx.heronKin ||= []; this.kin.push(this); // (the other one: they never come down side by side)
    this.rocks = (ctx.water && ctx.water.rocks) || [];
    this.near = [];
    this._p0 = new THREE.Vector3(); this._p1 = new THREE.Vector3(); this._p2 = new THREE.Vector3();
    // wading spots: the shallows along both edges, never on (or right beside) a rock slab
    this.here = { x: 1e9, z: 1e9, t: 0, rocks: [] };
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
    this.heading = Math.PI * 0.7; this.headingT = this.heading; this.state = 'stand'; this.timer = 5; this.step = 0;
    this.phase = 0; this.amp = 0; this.bank = 0; this.gait = 0; this.gaitPh = 0;
    Object.assign(this, temper(rng), { yawV: 0, v2: 0, open: 0, pitch: 0, hipX: 0, nx: 0, ny: 0, lookT: 0, lookIn: 2, tuck: 0, squat: 0, wing: { t: 1, on: true, k: 1 }, strikeT: -1 });
    // (for a crouch with the feet left where they are: hip to ankle, ankle to foot)
    this.legFold = legGeom(-0.33, -0.05, -0.415, 0.05, 1);
    this.pick = { r: 1.0, label: 'Great Blue Heron', guide: 'heron', kind: 'heron', obj: this };
  }
  pickables() { this.pick.x = this.x; this.pick.y = this.y + (this.state === 'fly' ? 0.86 : 0.8); this.pick.z = this.z; return this.picks ||= [this.pick]; }
  // TR-118: what its feet stand on: the bed or bank, or the top of a rock there
  surface(x, z) {
    // (the rocks within reach, looked up again when it has gone a step or two, or every half second in case one has moved)
    const N = this.here, t = U.uTime.value;
    if (Math.abs(x - N.x) > 0.5 || Math.abs(z - N.z) > 0.5 || Math.abs(t - N.t) > 0.5) { N.x = x; N.z = z; N.t = t; rocksAlong(this.rocks, x, z, x, z, 0.8, N.rocks); }
    return Math.max(groundAt(x, z), rockTop(N.rocks, x, z));
  }

  takeOff() {
    if (this.state === 'fly') return;
    const rng = this.rng;
    let to = null;
    for (let k = 0; k < 40; k++) { const s = this.spots[rng.int(0, this.spots.length - 1)]; const d = Math.abs(s.z - this.z); if (d > 30 && d < 100 && this.kin.every((o) => o === this || Math.hypot((o.flight && o.state === 'fly' ? o.toX : o.x) - s.x, (o.flight && o.state === 'fly' ? o.toZ : o.z) - s.z) > 9)) { to = s; break; } }
    if (!to) return;
    this.toX = to.x; this.toZ = to.z;
    // the flight line follows the creek, a little off to one side, rising to cruise height and back down
    const N = 64, path = [];
    const lat0 = this.x - streamCenter(this.z), lat1 = to.x - streamCenter(to.z);
    const y0 = this.surface(this.x, this.z), y1 = this.surface(to.x, to.z);
    for (let i = 0; i <= N; i++) {
      const k = i / N, z = lerp(this.z, to.z, k);
      const x = streamCenter(z) + lerp(lat0, lat1, k) + Math.sin(k * Math.PI) * 1.5;
      const u = Math.min(1, k / 0.3), alt = 6.5 * u * (1 + u - u * u) * (1 - smoothstep(0.66, 1, k)); // (climbing from the first beat)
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
    this.flight = { path, acc, L, s: 0, v: 1.4 }; // (off its legs already moving)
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
  // something near by: it stops in mid-step, neck up, and watches; very near, it leaves
  notice(x, z, r, k = 0.5) {
    if (this.state !== 'stand' && this.state !== 'walk') return;
    const D = Math.hypot(this.x - x, this.z - z) * this.bold;
    if (D < r * 0.3 * k) { this.takeOff(); return; }
    if (D > r * 1.2) return;
    this.state = 'stand'; this.timer = Math.max(this.timer, this.rng.range(2.5, 5)); this.strikeT = -1;
    this.lookT = clamp(wrapAngle(Math.atan2(x - this.x, z - this.z) - this.heading), -1.3, 1.3); this.lookIn = 2.5;
  }
  // both legs folded by c (m), the feet left where they stand
  crouch(c) {
    const g = this.legFold;
    for (const L of this.legRig) { kneeBend(g, g.ay + g.by + c, g.az + g.bz); L.thigh.rotation.x = legNow.hip; L.ankle.rotation.x = legNow.knee; }
  }

  // wings: arm and hand beat together, the hand lagging and sweeping back on the upstroke
  flap(dt, freq, amp) {
    this.phase += dt * Math.PI * 2 * freq;
    this.amp += (amp - this.amp) * Math.min(1, dt * 3);
    const A = this.amp, ph = this.phase, sn = Math.sin(ph), cs = Math.cos(ph);
    for (const w of this.wings) {
      // (opened out from the shoulder, or folding away: see update)
      const o = this.open;
      w.sh.visible = o > 0.05; w.sh.scale.set(0.3 + 0.7 * o, 1, 0.55 + 0.45 * o);
      w.sh.rotation.set(0, w.side * (A * 0.12 * -sn + 1.1 * (1 - o)), w.side * (0.2 + A * 0.55 * sn - (1 - A) * 0.24) * o);
      w.el.rotation.set(0, w.side * (A * 0.42 * Math.max(0, cs) + 1.5 * (1 - o)), w.side * (-0.1 + A * 0.28 * Math.sin(ph - 0.9) - (1 - A) * 0.12) * o);
    }
    return sn;
  }

  // TR-123 / TR-132: a slow, poised stride, its phase running on with the distance walked (a step is 0.32 m, about
  // 1.3 s): each leg in turn folds at the ankle, lifting the foot, and reaches forward, while the other, planted,
  // sweeps back under the body. Each foot set down in the water (or lifted out of it) sends out a small ring, and
  // the water ripples now and then round legs standing in the current.
  stride(dt, moved) {
    const SW = 0.2, ph0 = this.gaitPh;
    this.gait += ((moved > 0 ? 1 : 0) - this.gait) * Math.min(1, dt * 4);
    this.gaitPh = (this.gaitPh + moved / 0.32) % 2;
    const h = this.heading, sh = Math.sin(h), ch = Math.cos(h);
    for (let i = 0; i < 2; i++) {
      const L = this.legRig[i], s = (this.gaitPh + i) % 2, s0 = (ph0 + i) % 2;
      let th, an = 0;
      if (s < 1) { th = lerp(SW, -SW, ease(s)); an = Math.sin(Math.PI * s) * 1.1; } else th = lerp(-SW, SW, s - 1);
      L.thigh.rotation.x = lerp(L.rest, th, this.gait);
      L.ankle.rotation.x = an * this.gait;
      const down = s0 < 1 && s >= 1, up = s0 > s;
      if ((down || up) && this.ctx.water) {
        const fwd = down ? 0.16 : -0.16, fx = this.x + sh * fwd + ch * L.x, fz = this.z + ch * fwd - sh * L.x;
        if (waterDepthAt(fx, fz) > 0.03) this.ctx.water.disturb(fx, fz, down ? 0.22 : 0.16, down ? 0.012 : 0.006);
      }
    }
    this.rig.position.y = 0.86 + Math.abs(Math.sin(Math.PI * this.gaitPh)) * 0.012 * this.gait;
    // the head waits while the body comes up under it, then is thrust on ahead
    this.nod = -0.07 * Math.sin(Math.PI * 2 * this.gaitPh) * this.gait;
    if (moved === 0 && this.ctx.water && this.rng.next() < dt * 0.25 && waterDepthAt(this.x, this.z) > 0.05) this.ctx.water.disturb(this.x, this.z, 0.18, 0.004);
  }

  update(dt, camPos) {
    const rng = this.rng;
    this.timer -= dt;
    if (this.state === 'stand' || this.state === 'walk') {
      // just down: the body settles level, the wings fold away in a last half beat, the neck comes up out of its S
      this.open = follow(this.open, 0, 0.13, dt); this.pitch = follow(this.pitch, 0, 0.22, dt); this.bank = follow(this.bank, 0, 0.2, dt); this.hipX = follow(this.hipX, 0, 0.12, dt);
      this.tuck = follow(this.tuck, 0, 0.2, dt);
      if (this.open > 0.05) this.flap(dt, 1.6, 0.3); else for (const w of this.wings) w.sh.visible = false;
      this.folded.visible = this.open < 0.45; this.hip.rotation.x = this.hipX;
      this.rig.rotation.set(this.pitch, 0, this.bank, 'YXZ');
      // it looks about now and then, slowly; and turns slowly and deliberately
      this.lookIn -= dt;
      if (this.lookIn < 0) { this.lookIn = rng.range(2, 7); this.lookT = this.state === 'walk' ? 0 : rng.range(-0.8, 0.8); }
      const dh = angleDiff(this.heading, this.headingT);
      this.heading = steerYaw(this, this.heading, this.headingT, 0.9, 2, dt);
      // too close? leave
      if (camPos && Math.hypot(camPos.x - this.x, camPos.z - this.z) < 2.2 && camPos.y - this.y < 3) this.takeOff();
      let moved = 0;
      if (this.state === 'walk') {
        // it steps on once (roughly) facing the new way, and turns in place when the way is blocked
        // (each step a push and then a pause, one foot hung in the air)
        const go = Math.abs(dh) < 0.35 ? 0.27 * this.brisk * (0.55 + 0.45 * Math.cos(Math.PI * 2 * (this.gaitPh - 0.5))) : 0;
        this.v2 = approach(this.v2, this.timer > 0.4 ? go : 0.06, 0.6, 0.6, dt);
        if (Math.abs(dh) < 0.35) {
          this.step += dt;
          const nx = this.x + Math.sin(this.heading) * dt * this.v2, nz = this.z + Math.cos(this.heading) * dt * this.v2;
          const dep = waterDepthAt(nx, nz), sN = this.surface(nx, nz);
          if (dep < 0.4 && sN < waterLevel(nz) + 0.15 && Math.abs(sN - this.y) < 0.12) { this.x = nx; this.z = nz; moved = dt * this.v2; }
          else if (Math.abs(dh) < 0.05) this.headingT = this.heading + 1.2;
        }
        if (this.timer < 0) { this.state = 'stand'; this.timer = rng.range(4, 12); this.v2 = 0; }
      } else if (this.timer < 0) {
        const r = rng.next();
        if (r < 0.4) { this.state = 'walk'; this.timer = rng.range(2, 5); this.headingT = this.heading + rng.range(-0.8, 0.8); }
        else if (r < 0.65) { this.strikeT = 0; this.lookT = 0; this.lookIn = 4; this.timer = rng.range(5, 12); }
        else this.timer = rng.range(3, 8);
      }
      this.y = this.surface(this.x, this.z);
      this.stride(dt, moved);
      // the strike: a long slow lean, drawn back like a bow; the jab, gone in a blink; then up, and a swallow
      let nx = this.nod || 0, tau = 0.12;
      if (this.strikeT >= 0) {
        const s0 = this.strikeT, s = this.strikeT += dt;
        if (s < 1.1) { nx = 0.22 * smooth(s / 0.8) - 0.3 * smooth((s - 0.75) / 0.35); tau = 0.1; }
        else if (s < 1.36) { nx = 1.3; tau = 0.028; }
        else if (s < 2.1) { nx = -0.22; tau = 0.2; }
        else { nx = -0.22 + 0.1 * Math.sin((s - 2.1) * 14); if (s > 2.7) this.strikeT = -1; }
        if (s0 < 1.17 && s >= 1.17) {
          const bx = this.x + Math.sin(this.heading) * 0.6, bz = this.z + Math.cos(this.heading) * 0.6;
          this.ctx.water && this.ctx.water.disturb(bx, bz, 0.3, 0.04);
          splashFx(this.ctx.parts, bx, waterLevel(bz), bz, 0.2);
          this.ctx.audio && this.ctx.audio.play('plop', { x: bx, y: this.y, z: bz, gain: 0.4 });
        }
      }
      this.nx = follow(this.nx, nx, tau, dt); this.ny = follow(this.ny, clamp(this.lookT + (this.state === 'walk' ? dh * 0.8 : 0), -1.3, 1.3), 0.3, dt);
      this.poseNeck();
    } else if (this.state === 'fly') {
      const f = this.flight;
      this.t += dt;
      // down into a crouch, wings lifting, and then the leap
      if (this.t < 0.32) {
        this.squat = 0.17 * Math.sin(Math.PI * Math.min(1, this.t / 0.34)) ** 0.8; this.open = follow(this.open, 1, 0.09, dt); this.folded.visible = this.open < 0.4;
        this.heading = steerYaw(this, this.heading, Math.atan2(f.path[4].x - this.x, f.path[4].z - this.z), 3, 20, dt);
        this.crouch(this.squat); this.rig.position.y = 0.86 - this.squat; this.pitch = follow(this.pitch, 0.12, 0.1, dt); this.rig.rotation.set(this.pitch, 0, 0, 'YXZ');
        this.phase = Math.PI / 2; this.flap(dt, 0, 0.9); this.nx = follow(this.nx, 0.2, 0.1, dt); this.ny = follow(this.ny, 0, 0.1, dt); this.poseNeck();
        this.grp.position.set(this.x, this.y - 0.05, this.z); this.grp.rotation.set(0, this.heading, 0);
        return;
      }
      this.open = follow(this.open, 1, 0.08, dt);
      // legs straight out behind (the hip swings them), not mid-stride
      this.gait = 0;
      for (const L of this.legRig) { L.thigh.rotation.x = L.rest; L.ankle.rotation.x = 0; }
      const prev = this.pointAt(f.s, this._p0);
      // speed: a laboured start, an easy 7 m/s along the creek, braking into the landing. TR-138: stepped in small
      // fixed slices with an exact exponential approach, so how far it has flown after a given time doesn't depend
      // on the frame rate
      for (let rem = dt; rem > 1e-7;) {
        const h = Math.min(rem, 1 / 240), k = f.s / f.L;
        rem -= h;
        const vT = k < 0.12 ? lerp(2.8, 6.5, smoothstep(0, 0.12, k)) : k > 0.8 ? lerp(7, 1.2, smoothstep(0.8, 1, k)) : 7;
        f.v = vT + (f.v - vT) * Math.exp(-2.5 * h);
        f.s = Math.min(f.L, f.s + Math.max(0.6, f.v) * h);
      }
      const p = this.pointAt(f.s, this._p1);
      const ahead = this.pointAt(Math.min(f.L, f.s + 2.5), this._p2);
      const k2 = f.s / f.L;
      // a hop off the water to start
      const hop = Math.sin(clamp((this.t - 0.32) / 0.5, 0, 1) * Math.PI) * 0.25 * (k2 < 0.1 ? 1 : 0);
      this.x = p.x; this.z = p.z; this.y = p.y + hop - 0.86 * smoothstep(0.0, 0.08, k2) * (1 - smoothstep(0.93, 1, k2)) + 0.0;
      const hd = Math.atan2(ahead.x - p.x, ahead.z - p.z);
      const dh = angleDiff(this.heading, hd);
      const h0 = this.heading;
      this.heading = steerYaw(this, this.heading, hd, 1.6, 2.4, dt);
      // leaning into the bends of the creek as hard as the bend asks
      this.bank = follow(this.bank, -turnBank(wrapAngle(this.heading - h0) / Math.max(dt, 1e-4), Math.max(3, f.v), 0.5) * 1.15 - 0.15 * clamp(dh, -1, 1), 0.35, dt);
      const vy = (p.y - prev.y) / Math.max(1e-4, dt), vh = Math.max(0.5, Math.hypot(p.x - prev.x, p.z - prev.z) / Math.max(1e-4, dt));
      // wing beat: hard and fast taking off and landing, slow and deep cruising, short glides now and then
      const landing = smoothstep(0.86, 0.97, k2), taking = 1 - smoothstep(0.04, 0.2, k2);
      const work = Math.max(landing, taking), glide = 1 - (work > 0.02 ? (this.wing.k = follow(this.wing.k, 1, 0.2, dt)) : flapBouts(this.wing, vy > 0.4 ? 0.95 : 0.7, rng, dt, 2.2));
      const freq = lerp(1.8, 2.6, work) * (1 - 0.4 * glide) * this.brisk;
      const amp = lerp(lerp(0.78, 1.0, work), 0.1, glide);
      const sn = this.flap(dt, freq, amp);
      // the body: level in cruise, a touch nose-up climbing, rearing up into the flare
      const pitch = this.pitch = follow(this.pitch, -clamp(Math.atan2(vy, vh) * 0.45, -0.25, 0.3) - 0.55 * landing - 0.35 * taking + 0.04, 0.12, dt);
      this.rig.rotation.set(pitch, 0, this.bank, 'YXZ');
      this.rig.position.y = 0.86 - sn * this.amp * 0.035;
      // legs trail behind, then swing down for the landing; the neck folds back into its S once airborne
      this.hip.rotation.x = this.hipX = follow(this.hipX, lerp(0.15, 1.42, smoothstep(0.02, 0.12, k2)) * (1 - landing) + 0.35 * landing, 0.15, dt);
      const tuck = k2 > 0.04 && k2 < 0.95;
      this.tuck = follow(this.tuck, tuck ? 1 : 0, 0.22, dt);
      this.nx = follow(this.nx, -pitch * (this.tuck > 0.5 ? 0.85 : 0.95), 0.1, dt); // (the bill kept level)
      this.ny = follow(this.ny, clamp(dh * 0.5, -0.3, 0.3), 0.2, dt);
      this.poseNeck();
      this.folded.visible = false;
      if (f.s >= f.L - 1e-3) {
        this.state = 'stand'; this.timer = 6; this.headingT = this.heading; this.v2 = 0; this.yawV = 0; this.strikeT = -1; this.lookIn = 1.5; this.lookT = 0;
        this.y = this.surface(this.x, this.z);
        splashFx(this.ctx.parts, this.x, waterLevel(this.z), this.z, 0.2);
        this.ctx.water && this.ctx.water.disturb(this.x, this.z, 0.5, 0.03);
      }
    }
    this.grp.position.set(this.x, this.y - 0.05, this.z);
    this.grp.rotation.set(0, this.heading, 0);
  }

  // The neck, long and up or drawn back into its S for flight: two models, so it is drawn down small and back over the
  // shoulders before the one is changed for the other
  poseNeck() {
    const k = this.tuck, s = k > 0.5;
    this.neck.visible = !s; this.flyNeck.visible = s;
    this.neck.scale.set(1, 1 - 0.9 * k, 1 - 0.3 * k); this.flyNeck.scale.setScalar(0.8 + 0.2 * smooth(k * 2 - 1));
    this.neckPivot.rotation.set(this.nx - (s ? 0 : 0.6 * k), this.ny, 0);
  }
}
