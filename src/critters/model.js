// Organic modelling for the critters: lofted bodies and feathered wings, so an animal is one continuous,
// painted skin instead of a cluster of beads. The results go through kit.js build() like any other part.
import * as THREE from 'three';
import { Simplex } from '../noise.js';
import { detail } from './kit.js';

const noiseK = new Simplex(9091);
const cr = (a, b, c, d, t) => { const t2 = t * t, t3 = t2 * t; return 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3); };

export const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
export const band = (x, c, w) => Math.exp(-(((x - c) / w) ** 2));

// A smooth body swept along a spine.
// rings: [{ p: [x, y, z], w, h, hu?, hd?, sq? }]: half-width, half-height (hu / hd override the upper and lower
// halves), sq the section's squareness (2 = ellipse, higher is boxier). Spine and radii are Catmull-Rom
// interpolated. opts:
//   rad, sub      segments around, subdivisions per span
//   side          the ring's "right" ([1, 0, 0] suits spines in the YZ plane; [0, 0, 1] limbs splayed along x)
//   color(q)      q = { u (0..1 along), cx, cy (-1..1 across the section; cy = 1 on top), p (position), a (angle from the top) }
//   c             a flat colour instead
//   cap           [start, end] rounding of the ends, as a fraction of the end radius
//   mottle, mottleF  amplitude and frequency of a faint colour noise (fur, scales)
//   bump(q)       optional relief: a fraction to swell the section by at that point (warts, ridges); colour(q) then
//                 sees it as q.bump, so raised spots can be painted too
//   (built inside kit.js withDetail(), rad and sub are scaled down for the cheaper levels of detail)
export function loft(rings, opts = {}) {
  const D = detail(), n = rings.length;
  const rad = D.rad === 1 ? opts.rad || 14 : Math.max(6, Math.round((opts.rad || 14) * D.rad) & ~1);
  const sub = D.sub === 1 ? opts.sub || 4 : Math.max(1, Math.round((opts.sub || 4) * D.sub));
  const R = (i) => rings[Math.max(0, Math.min(n - 1, i))];
  const val = (r, k) => (k === 'hu' ? (r.hu ?? r.h) : k === 'hd' ? (r.hd ?? r.h) : k === 'sq' ? (r.sq ?? 2) : r[k]);
  const S = [];
  for (let i = 0; i < n - 1; i++) {
    for (let k = 0; k < sub; k++) {
      const t = k / sub, q = {};
      const a = R(i - 1), b = R(i), c = R(i + 1), d = R(i + 2);
      q.p = new THREE.Vector3(cr(a.p[0], b.p[0], c.p[0], d.p[0], t), cr(a.p[1], b.p[1], c.p[1], d.p[1], t), cr(a.p[2], b.p[2], c.p[2], d.p[2], t));
      for (const key of ['w', 'hu', 'hd', 'sq']) q[key] = Math.max(key === 'sq' ? 1 : 0.0002, cr(val(a, key), val(b, key), val(c, key), val(d, key), t));
      S.push(q);
    }
  }
  { const e = R(n - 1); S.push({ p: new THREE.Vector3(...e.p), w: Math.max(0.0002, e.w), hu: Math.max(0.0002, val(e, 'hu')), hd: Math.max(0.0002, val(e, 'hd')), sq: val(e, 'sq') }); }
  const m = S.length;
  let L = 0;
  S[0].s = 0;
  for (let i = 1; i < m; i++) { L += S[i].p.distanceTo(S[i - 1].p); S[i].s = L; }
  const side0 = new THREE.Vector3(...(opts.side || [1, 0, 0]));
  const T = new THREE.Vector3(), N = new THREE.Vector3(), Sd = new THREE.Vector3(), prevN = new THREE.Vector3(0, 1, 0);
  const pos = [], col = [], idx = [];
  const colorAt = (q) => {
    let c = opts.color ? opts.color(q) : (opts.c || [1, 1, 1]);
    if (opts.mottle) {
      const f = opts.mottleF || 60, P = q.p;
      const k = 1 + opts.mottle * (noiseK.noise3(P.x * f, P.y * f, P.z * f) * 0.7 + noiseK.noise3(P.x * f * 2.7, P.y * f * 2.7, P.z * f * 2.7) * 0.3);
      c = [c[0] * k, c[1] * k, c[2] * k];
    }
    return c;
  };
  const frames = [];
  for (let i = 0; i < m; i++) {
    const a = S[Math.max(0, i - 1)].p, b = S[Math.min(m - 1, i + 1)].p;
    T.subVectors(b, a).normalize();
    N.crossVectors(T, side0);
    if (N.lengthSq() < 1e-8) N.copy(prevN); else N.normalize();
    prevN.copy(N);
    Sd.crossVectors(N, T).normalize();
    frames.push({ T: T.clone(), N: N.clone(), S: Sd.clone() });
    const q = S[i], e = 2 / q.sq;
    for (let j = 0; j < rad; j++) {
      const ang = (j / rad) * Math.PI * 2, c = Math.cos(ang), s = Math.sin(ang);
      const cx = Math.sign(c) * Math.pow(Math.abs(c), e), cy = Math.sign(s) * Math.pow(Math.abs(s), e);
      const P = q.p.clone().addScaledVector(Sd, cx * q.w).addScaledVector(N, cy * (cy > 0 ? q.hu : q.hd));
      const qq = { u: L > 0 ? q.s / L : 0, cx, cy, p: P, a: Math.atan2(c, s), bump: 0 };
      if (opts.bump) {
        qq.bump = opts.bump(qq);
        if (qq.bump) P.copy(q.p).addScaledVector(Sd, cx * q.w * (1 + qq.bump)).addScaledVector(N, cy * (cy > 0 ? q.hu : q.hd) * (1 + qq.bump));
      }
      pos.push(P.x, P.y, P.z);
      col.push(...colorAt(qq));
    }
  }
  for (let i = 0; i < m - 1; i++) for (let j = 0; j < rad; j++) {
    const a = i * rad + j, b = i * rad + (j + 1) % rad, c = a + rad, d = b + rad;
    idx.push(a, b, c, b, d, c);
  }
  const cap = opts.cap || [0.6, 0.6];
  for (const end of [0, 1]) {
    const i = end ? m - 1 : 0, q = S[i], f = frames[i];
    const r = Math.min(q.w, (q.hu + q.hd) / 2);
    const P = q.p.clone().addScaledVector(f.T, (end ? 1 : -1) * r * cap[end]);
    const ai = pos.length / 3;
    pos.push(P.x, P.y, P.z);
    col.push(...colorAt({ u: end, cx: 0, cy: 0, p: P, a: 0, cap: true }));
    for (let j = 0; j < rad; j++) {
      const a = i * rad + j, b = i * rad + (j + 1) % rad;
      if (end) idx.push(ai, a, b); else idx.push(ai, b, a);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// mirror a geometry across x (the other side's limb), keeping its faces outward
export function mirrorX(g) {
  const m = g.clone();
  m.applyMatrix4(new THREE.Matrix4().makeScale(-1, 1, 1));
  if (m.index) { const a = m.index.array; for (let i = 0; i < a.length; i += 3) { const t = a[i + 1]; a[i + 1] = a[i + 2]; a[i + 2] = t; } }
  m.computeVertexNormals();
  return m;
}
// the same part on both sides, as build() entries
export const pair = (g) => [{ geo: g }, { geo: mirrorX(g) }];

// A feathered wing panel in the XZ plane (x out from the shoulder, z forward), meshed as a grid so it can carry
// colour along the feathers, with a little camber. le(u) / te(u): leading / trailing edge z at span u (0..1).
// color(u, v) with v = 0 at the trailing edge, 1 at the leading edge. fingers: { n, from, len, w } adds the
// separated primaries of a soaring bird's hand, splayed past the tip.
export function wingGeo({ len, le, te, nu = 12, nv = 6, camber = 0.06, color, fingers }) {
  const pos = [], col = [], idx = [];
  const C = (u, v) => (color ? color(u, v) : [0.1, 0.1, 0.1]);
  for (let i = 0; i <= nu; i++) {
    const u = i / nu, x = u * len, zl = le(u), zt = te(u), ch = zl - zt;
    for (let j = 0; j <= nv; j++) {
      const v = j / nv, z = zt + ch * v;
      const y = camber * ch * Math.sin(Math.PI * Math.pow(v, 0.7)) * (1 - 0.6 * u);
      pos.push(x, y, z); col.push(...C(u, v));
    }
  }
  const W = nv + 1;
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const a = i * W + j, b = a + 1, c = a + W, d = c + 1; idx.push(a, b, c, b, d, c); }
  if (fingers) {
    const { n, from = 0.72, len: fl, w } = fingers;
    for (let f = 0; f < n; f++) {
      const k = n > 1 ? f / (n - 1) : 0.5; // 0 = the leading (outermost) primary
      const u0 = from + (1 - from) * 0.3 * (1 - k);
      const zl = le(u0), zt = te(u0);
      const bx = u0 * len, bz = zl - (zl - zt) * (0.1 + 0.8 * k);
      // the primaries fan from pointing out-and-forward to out-and-back; the middle ones are the longest
      const ang = 0.22 - k * 0.8, L = fl * (0.8 + 0.35 * Math.sin(Math.PI * (0.3 + 0.55 * k))) + (len - bx);
      const dx = Math.cos(ang), dz = Math.sin(ang);
      const base = pos.length / 3, segs = 5;
      for (let s = 0; s <= segs; s++) {
        const t = s / segs, wd = w * (1 - 0.5 * t * t) * (s === segs ? 0.3 : 1);
        const px = bx + dx * L * t, pz = bz + dz * L * t, py = 0.002 + 0.003 * f / n;
        pos.push(px - dz * wd, py, pz + dx * wd, px + dz * wd, py, pz - dx * wd);
        const cc = C(Math.min(1, px / len), 0.5);
        col.push(...cc, ...cc);
      }
      for (let s = 0; s < segs; s++) { const a = base + s * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// eyes: a dark glossy ball each side, optionally set in a ring (eye-ring or lid) -- parts for build()
// x is the eye's centre on the head surface. The ring is sunk into the head and the iris pushed out past it, so the
// dark eye always shows as a disc framed by a rim of the ring colour (a ring of the same centre and a bigger radius
// would swallow the iris whole). glint adds a tiny, soft catch-light up and forward on each eye, as a fraction of r
// (default: on for ringed eyes, off for bare ones such as a heron's iris + pupil pair; 0 for none).
export function eyes(x, y, z, r, iris = [0.015, 0.013, 0.012], ring = null, ringK = 1.35, glint = null) {
  const out = [];
  if (glint === null) glint = ring ? 0.2 : 0;
  // centre-to-centre gap between ring and iris: the iris clears the ring's outer face by about 0.45 r
  const gap = ring ? r * Math.max(0.5, ringK - 0.55) : 0;
  const ringX = x - gap * 0.6, irisX = x + gap * 0.4;
  for (const s of [1, -1]) {
    if (ring) out.push({ p: [s * ringX, y, z], s: [r * ringK, r * ringK, r * ringK], c: ring, seg: 12 });
    out.push({ p: [s * irisX, y, z], s: [r, r, r], c: iris, seg: 12 });
    if (glint > 0) {
      // on the iris surface, out, up and a little forward (toward +z, where every head here faces)
      const gr = r * glint, k = r * 0.93 - gr * 0.35;
      out.push({ p: [s * (irisX + 0.78 * k), y + 0.5 * k, z + 0.38 * k], s: [gr, gr, gr], c: [0.42, 0.42, 0.4], seg: 6 });
    }
  }
  return out;
}

// Ease a heading toward a target by at most maxStep radians, along the shorter way round (no single-frame snaps).
// Use as: h = turnToward(h, target, rate * dt), rate about 4 rad/s for ordinary turns, about 10 when fleeing.
const TAU = Math.PI * 2;
export function turnToward(cur, target, maxStep) {
  let d = (target - cur) % TAU;
  if (d > Math.PI) d -= TAU; else if (d < -Math.PI) d += TAU;
  return cur + (d > maxStep ? maxStep : d < -maxStep ? -maxStep : d);
}
// signed shortest difference target - cur, in -pi..pi
export function angleDiff(cur, target) {
  let d = (target - cur) % TAU;
  if (d > Math.PI) d -= TAU; else if (d < -Math.PI) d += TAU;
  return d;
}

// a limb or appendage along a list of joints, tapering by the given radii (round section)
export function limb(pts, radii, opts = {}) {
  return loft(pts.map((p, i) => ({ p, w: radii[i] * (opts.flat ? 1.0 : 1), h: radii[i] * (opts.flat || 1) })), { rad: Math.max(10, opts.rad || 10), sub: opts.sub || 5, side: opts.side, c: opts.c, color: opts.color, cap: opts.cap || [0.8, 0.8], mottle: opts.mottle, mottleF: opts.mottleF });
}

// ---- legs on their own pivots (TR-123) ----
// A part re-centred on its joint, for the right side (+x) and mirrored for the left: [{ geo, pivot, side }, ...].
// Put each in a Group at `pivot` (a child of the body's frame) and rotate the group; the static body is built
// without them, so a later LOD pass can merge the body into one geometry and keep these pivots animated.
export function pivotPair(geo, pivot) {
  const g = geo.clone().translate(-pivot[0], -pivot[1], -pivot[2]);
  return [{ geo: g, pivot: [pivot[0], pivot[1], pivot[2]], side: 1 }, { geo: mirrorX(g), pivot: [-pivot[0], pivot[1], pivot[2]], side: -1 }];
}
// a leg (see limb) hinged at its first joint, the hip or shoulder, on both sides
export function legPair(pts, radii, opts = {}) { return pivotPair(limb(pts, radii, opts), pts[0]); }

// Swing leg pivots through a gait. Each pivot's userData.gait = { off, axis, k, side, lift, liftAxis }:
//   off    phase offset of this leg (radians; the gait's footfall pattern)
//   axis   'x' swings fore and aft under the body (a rodent, a deer); 'y' sweeps the foot fore and aft out at the
//          side (a lizard's sprawl), signed by side so both sides step the same way
//   k      amplitude for this leg (radians at amp = 1)
//   lift, liftAxis  raise the foot while it swings forward (the half of the cycle the foot is off the ground)
// phase: the gait's phase, advanced by the distance travelled (2 pi per stride) so the feet keep pace with the
// ground instead of skating; amp: 0 at rest (the legs settle to their built pose) to 1 at full stride.
export function swingLegs(pivots, phase, amp) {
  for (const p of pivots) {
    const g = p.userData.gait, ph = phase + g.off, s = g.axis === 'y' ? g.side || 1 : 1;
    p.rotation[g.axis] = Math.cos(ph) * g.k * amp * s;
    // cos(ph) falls while sin(ph) > 0: that half of the cycle the foot comes forward, in the air
    if (g.lift) p.rotation[g.liftAxis || 'z'] = Math.max(0, Math.sin(ph)) * g.lift * amp * (g.side || 1);
  }
}
