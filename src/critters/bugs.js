// Butterflies (swallowtail, mourning cloak, painted lady) and dragonflies.
import * as THREE from 'three';
import { RNG, clamp, smoothstep, fract } from '../noise.js';
import { groundAt, waterLevel, streamCenter, streamHalfW, BOUNDS } from '../world/shape.js';
import { rockTopAt } from '../world/rocks.js';
import { U } from '../core/env.js';
import { canvasTexture } from '../gfx/textures.js';
import { build, bake, critterMaterial, withDetail, detail, LOD_DETAIL, screenPx, lodLevel, farFade } from './kit.js';
import { turnToward, angleDiff, loft } from './model.js';
import { setFade } from './birds.js';

// ---------------- which flowers are in bloom ----------------
// The flower meshes go over with the season in their vertex shader (vegetation.js, makeFlowerMaterial): each plant
// at its own moment, the summer flowers before autumn, the asters and hand-planted ones into it. The same sum here
// (with the shader's hash12), so a butterfly only goes to a flower still standing in bloom, never to a wilted one.
function hash12(x, y) {
  let a = fract(x * 0.1031), b = fract(y * 0.1031), c = a;
  const d = a * (b + 33.33) + b * (c + 33.33) + c * (a + 33.33);
  a += d; b += d; c += d;
  return fract((a + b) * c);
}
export function flowerWilt(f, season) {
  const late = typeof f.grow === 'number' || f.type === 2; // planted by hand (it has a grow-in), or an aster
  const th = (late ? 1.55 : 0.72) + hash12(f.x * 0.37 + 0.5, f.z * 0.37 + 0.5) * 0.32;
  return smoothstep(th - 0.3, th, season);
}
const BLOOM = 0.15; // wilt below this: still upright and in colour

// ---------------- keeping fliers out of the rocks ----------------
// A coarse grid of every stone (the house-sized erratic included) so a flier can ask "what is the highest solid
// surface under me?" cheaply each frame. Stones the player turns over or carries off are re-filed a few per frame.
const FCELL = 4;
const fkey = (i, j) => (i + 4096) * 8192 + (j + 4096);
class FlyRocks {
  constructor() { this.grid = new Map(); this.at = new Map(); this.list = null; this.mov = []; this.rr = 0; this.hit = null; }
  index(rocks) {
    if (!rocks || this.list === rocks) return;
    this.list = rocks; this.grid.clear(); this.at.clear(); this.mov.length = 0;
    for (const rk of rocks) {
      if (!(rk.r > 0.06)) continue;
      this.add(rk);
      if (!rk.fixed && !rk.big) this.mov.push(rk);
    }
  }
  add(rk) {
    const x = rk.cx ?? rk.x, z = rk.cz ?? rk.z, R = Math.max(rk.r, rk.r * (rk.zs || 1)) * 1.15 + 0.3;
    const e = { x, z, i0: Math.floor((x - R) / FCELL), i1: Math.floor((x + R) / FCELL), j0: Math.floor((z - R) / FCELL), j1: Math.floor((z + R) / FCELL) };
    this.at.set(rk, e);
    for (let i = e.i0; i <= e.i1; i++) for (let j = e.j0; j <= e.j1; j++) {
      const k = fkey(i, j); let L = this.grid.get(k);
      if (!L) this.grid.set(k, (L = []));
      L.push(rk);
    }
  }
  remove(rk) {
    const e = this.at.get(rk);
    if (!e) return;
    for (let i = e.i0; i <= e.i1; i++) for (let j = e.j0; j <= e.j1; j++) {
      const L = this.grid.get(fkey(i, j)); if (!L) continue;
      const n = L.indexOf(rk); if (n >= 0) L.splice(n, 1);
    }
    this.at.delete(rk);
  }
  // follow the stones the player has moved, a few per frame
  sync(n = 48) {
    const m = this.mov;
    if (!m.length) return;
    for (let k = 0; k < n && k < m.length; k++) {
      const rk = m[this.rr = (this.rr + 1) % m.length];
      if (rk.moving) continue;
      const e = this.at.get(rk), x = rk.cx ?? rk.x, z = rk.cz ?? rk.z;
      if (!e || Math.abs(e.x - x) > 0.25 || Math.abs(e.z - z) > 0.25) { this.remove(rk); this.add(rk); }
    }
  }
  // the highest rock top over x, z (-Infinity if none); this.hit is that rock
  top(x, z) {
    let y = -Infinity; this.hit = null;
    const L = this.grid.get(fkey(Math.floor(x / FCELL), Math.floor(z / FCELL)));
    if (!L) return y;
    for (let i = 0; i < L.length; i++) {
      const rk = L[i];
      if (rk.moving) continue;
      const cx = rk.cx ?? rk.x, cz = rk.cz ?? rk.z, R = Math.max(rk.r, rk.r * (rk.zs || 1)) * 1.15;
      const dx = x - cx, dz = z - cz;
      if (dx * dx + dz * dz > R * R) continue;
      const t = rockTopAt(rk, x, z);
      if (t > y) { y = t; this.hit = rk; }
    }
    return y;
  }
  // highest solid surface: the ground, or a rock standing on it
  floor(x, z) { const g = groundAt(x, z), t = this.top(x, z); return t > g ? t : g; }
}
const flyRocks = new FlyRocks();

// Keep a flier (o.x, o.y, o.z, o.vx, o.vy, o.vz) clear of the ground and the rocks after it has moved from (px, pz).
// A low stone is climbed over; a wall (the erratic, a big boulder) turns it back the way it came.
function keepClear(o, px, pz, margin) {
  const g = groundAt(o.x, o.z), t = flyRocks.top(o.x, o.z), rk = flyRocks.hit;
  const fl = (t > g ? t : g) + margin;
  if (o.y >= fl) return false;
  // a boulder towering over the flier is a wall, however gently its flank rises: don't creep up it
  const tall = t > g && rk && rk.y + rk.h > o.y + 2.5;
  // a small step up, or no step at all (it sank, or it was already this low where it came from): lift it
  const fp = flyRocks.floor(px, pz) + margin;
  if ((!tall && fl - o.y < 0.12) || fp >= fl - 0.02) { o.y = fl; if (o.vy < 0) o.vy = 0; return true; }
  // too steep to step up: stay outside it and slide away from the rock
  o.x = px; o.z = pz;
  if (rk) {
    let ax = px - (rk.cx ?? rk.x), az = pz - (rk.cz ?? rk.z);
    const l = Math.hypot(ax, az) || 1; ax /= l; az /= l;
    const into = o.vx * -ax + o.vz * -az;
    if (into > 0) { o.vx += ax * into * 1.2; o.vz += az * into * 1.2; }
  }
  const f0 = flyRocks.floor(o.x, o.z) + margin;
  if (o.y < f0) { o.y = f0; if (o.vy < 0) o.vy = 0; }
  return true;
}

// Look ahead along the flight: rise over a low stone in the way, veer round a tall one. Returns true when the
// way ahead is walled off (the caller should pick somewhere else to go).
function steerClear(o, ahead, margin, dt) {
  const lx = o.x + o.vx * ahead, lz = o.z + o.vz * ahead;
  const fl = flyRocks.floor(lx, lz) + margin;
  if (fl <= o.y) return false;
  const rise = fl - o.y, rk = flyRocks.hit;
  // a stone not much taller than the flier is hopped over; a boulder towering over it (the erratic) is flown round
  if (!rk || (rise < 1 && rk.y + rk.h < o.y + 2.5)) { o.vy += Math.min(rise, 1) * 7 * dt; return false; }
  let ax = o.x - (rk.cx ?? rk.x), az = o.z - (rk.cz ?? rk.z);
  const l = Math.hypot(ax, az) || 1; ax /= l; az /= l;
  // turn along the face: push off it and slide sideways (whichever way the flier is already drifting)
  const side = o.vx * az - o.vz * ax >= 0 ? 1 : -1;
  o.vx += (ax * 2.5 + az * side * 2) * dt * 2; o.vz += (az * 2.5 - ax * side * 2) * dt * 2;
  return true;
}

// ---------------- Butterflies ----------------
// Wings painted soft, the way they look in the field: no inked outline, markings with blurred edges, a fine
// scale texture. Body at x = 0, y = 64; the forewing above, the hindwing below (the swallowtail's tail at the
// bottom right).
function wingTexture(kind) {
  return canvasTexture(128, 128, (g) => {
    g.clearRect(0, 0, 128, 128);
    const fore = new Path2D();
    fore.moveTo(2, 60); fore.bezierCurveTo(30, 10, 90, 2, 124, 8); fore.bezierCurveTo(118, 40, 90, 62, 2, 66); fore.closePath();
    const hind = new Path2D();
    hind.moveTo(2, 64);
    if (kind === 0) {
      // swallowtail: a scalloped hindwing drawn out into a long, spoon-tipped tail
      hind.bezierCurveTo(56, 58, 92, 74, 86, 98);
      hind.bezierCurveTo(90, 108, 96, 118, 95, 125); hind.bezierCurveTo(92, 128, 86, 126, 85, 121);
      hind.bezierCurveTo(83, 114, 80, 108, 74, 106);
      hind.bezierCurveTo(62, 112, 50, 108, 42, 104); hind.bezierCurveTo(26, 100, 12, 90, 2, 70);
    } else if (kind === 1) {
      hind.bezierCurveTo(60, 60, 96, 80, 86, 102); hind.bezierCurveTo(84, 110, 78, 112, 76, 108); hind.bezierCurveTo(58, 120, 14, 100, 2, 70);
    } else { hind.bezierCurveTo(60, 60, 96, 80, 84, 104); hind.bezierCurveTo(60, 120, 14, 100, 2, 70); }
    hind.closePath();
    const soft = (blur, col) => { g.shadowBlur = blur; g.shadowColor = col; };
    const dot = (x, y, r) => { g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); };
    const base = kind === 0 ? '#f4cf48' : kind === 1 ? '#4c2320' : '#e9842e';
    g.fillStyle = base; g.fill(fore); g.fill(hind);
    for (const p of [fore, hind]) {
      g.save(); g.clip(p);
      if (kind === 0) {
        // tiger stripes on the forewing, a soft dark margin all round with yellow lunules inside it
        g.fillStyle = 'rgba(28,22,16,0.88)'; soft(5, 'rgba(28,22,16,0.9)');
        if (p === fore) for (let i = 0; i < 4; i++) { g.beginPath(); g.moveTo(22 + i * 24, 0); g.lineTo(31 + i * 24, 0); g.lineTo(19 + i * 17, 68); g.lineTo(11 + i * 17, 68); g.fill(); }
        g.lineWidth = p === fore ? 10 : 14; g.strokeStyle = 'rgba(34,27,20,0.78)'; g.stroke(p);
        soft(3, 'rgba(250,215,90,0.8)'); g.fillStyle = 'rgba(250,220,100,0.9)';
        if (p === fore) for (let i = 0; i < 6; i++) dot(70 + i * 9, 10 + i * 5.5, 2);
        else {
          for (let i = 0; i < 5; i++) dot(26 + i * 12, 98 - i * 3, 2.2);
          soft(3, 'rgba(70,110,220,0.8)'); g.fillStyle = 'rgba(70,110,220,0.8)'; for (let i = 0; i < 4; i++) dot(30 + i * 12, 92 - i * 3, 2.4);
          soft(3, 'rgba(235,120,40,0.9)'); g.fillStyle = 'rgba(235,125,40,0.9)'; dot(74, 100, 3.6);
        }
      } else if (kind === 1) {
        // mourning cloak: velvet maroon-brown, a ragged cream border, a row of blue spots inside it
        const gr = g.createRadialGradient(0, 64, 10, 0, 64, 110); gr.addColorStop(0, 'rgba(40,18,16,0.6)'); gr.addColorStop(1, 'rgba(110,50,40,0.25)');
        g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
        soft(4, 'rgba(240,220,160,0.9)'); g.lineWidth = 13; g.strokeStyle = 'rgba(238,218,158,0.95)'; g.stroke(p);
        soft(4, 'rgba(40,20,14,0.6)'); g.lineWidth = 3; g.strokeStyle = 'rgba(40,20,14,0.35)'; g.stroke(p);
        soft(3, 'rgba(90,130,230,0.8)'); g.fillStyle = 'rgba(95,135,230,0.9)';
        if (p === fore) for (let i = 0; i < 6; i++) dot(44 + i * 13, 18 + i * 4, 2.4);
        else for (let i = 0; i < 6; i++) dot(20 + i * 11, 96 - i * 2.5, 2.4);
      } else {
        // painted lady: orange, a dark tip with white spots, a row of small dark eyespots on the hindwing
        const gr = g.createLinearGradient(0, 0, 50, 0); gr.addColorStop(0, 'rgba(90,50,30,0.55)'); gr.addColorStop(1, 'rgba(90,50,30,0)');
        g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
        g.fillStyle = 'rgba(30,20,14,0.9)'; soft(6, 'rgba(30,20,14,0.9)');
        if (p === fore) {
          g.beginPath(); g.moveTo(72, 0); g.lineTo(128, 0); g.lineTo(128, 42); g.bezierCurveTo(108, 44, 92, 50, 80, 50); g.bezierCurveTo(88, 36, 82, 20, 72, 0); g.fill();
          dot(56, 40, 6);
          soft(3, 'rgba(245,240,230,0.9)'); g.fillStyle = 'rgba(248,244,234,0.95)';
          for (const [x, y, r] of [[100, 12, 3.5], [113, 22, 3], [92, 27, 3.5], [108, 33, 2.4]]) dot(x, y, r);
        } else {
          for (let i = 0; i < 4; i++) dot(30 + i * 13, 98 - i * 2, 3.4);
          soft(2, 'rgba(90,120,210,0.7)'); g.fillStyle = 'rgba(100,130,210,0.75)'; for (let i = 0; i < 4; i++) dot(30 + i * 13, 98 - i * 2, 1.4);
          soft(4, 'rgba(60,40,26,0.6)'); g.lineWidth = 5; g.strokeStyle = 'rgba(60,40,26,0.45)'; g.stroke(p);
        }
      }
      g.restore();
    }
    // a fine scale texture, then the hairy dusk at the wing roots
    g.save(); g.globalCompositeOperation = 'source-atop';
    const rng = new RNG(31 + kind);
    for (let i = 0; i < 700; i++) { g.fillStyle = rng.chance(0.5) ? 'rgba(255,250,235,0.06)' : 'rgba(20,12,8,0.06)'; g.fillRect(rng.range(0, 128), rng.range(0, 128), 2, 1.5); }
    const gr = g.createLinearGradient(0, 0, 30, 0);
    gr.addColorStop(0, 'rgba(30,20,15,0.55)'); gr.addColorStop(1, 'rgba(30,20,15,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 30, 128);
    g.restore();
  });
}

// span: half the wingspan (one wing) in metres. About 2.3x life size (owner Q7: small animals at 1.5-2.5x) so
// they still read at a comfortable distance: swallowtail ~8.5 cm, mourning cloak ~7 cm, painted lady ~6 cm.
const BUTTERFLIES = [
  { id: 'swallowtail', label: 'Western Tiger Swallowtail', span: 0.1 },
  { id: 'mourningcloak', label: 'Mourning Cloak', span: 0.085 },
  { id: 'paintedlady', label: 'Painted Lady', span: 0.075 },
];
const B_CLEAR = 0.2, B_ROCK = 0.3; // over the ground, over a stone

export class Butterflies {
  constructor(scene, ctx, flowers, count = 16) {
    this.ctx = ctx; this.flowers = flowers; this.list = [];
    this.near = []; this.nearAt = { x: Infinity, z: Infinity, n: -1, t: 0 };
    flyRocks.index(ctx && ctx.water && ctx.water.rocks);
    const rng = this.rng = new RNG(99);
    const texs = [0, 1, 2].map(wingTexture);
    // the texture's top (the forewing) toward the head (+z), the hindwing and the swallowtail's tail behind
    const wingGeo = new THREE.PlaneGeometry(1, 1).translate(0.5, 0, 0).rotateX(Math.PI / 2);
    // a slim body: a tapering abdomen, a furry thorax, a small head with clubbed antennae
    const dk = [0.11, 0.09, 0.07], fur = [0.2, 0.16, 0.11];
    const bodyGeo = build([
      { p: [0, 0, -0.012], s: [0.0055, 0.0055, 0.026], c: dk, seg: 8 },
      { p: [0, 0.001, 0.011], s: [0.0075, 0.0075, 0.011], c: fur, seg: 8 },
      { p: [0, 0.002, 0.024], s: [0.005, 0.005, 0.005], c: dk, seg: 6 },
      { type: 'box', p: [0.004, 0.007, 0.039], s: [0.0008, 0.0008, 0.026], r: [-0.45, 0.3, 0], c: dk },
      { type: 'box', p: [-0.004, 0.007, 0.039], s: [0.0008, 0.0008, 0.026], r: [-0.45, -0.3, 0], c: dk },
      { p: [0.0078, 0.013, 0.05], s: [0.0016, 0.0016, 0.0026], c: dk, seg: 5 },
      { p: [-0.0078, 0.013, 0.05], s: [0.0016, 0.0016, 0.0026], c: dk, seg: 5 },
    ]);
    const bodyMat = critterMaterial({ key: 'bfly-body' });
    const mats = texs.map((map) => new THREE.MeshStandardMaterial({ map, side: THREE.DoubleSide, alphaTest: 0.5, roughness: 0.8 }));
    for (let i = 0; i < count; i++) {
      const kind = i % 3;
      const mat = mats[kind];
      const grp = new THREE.Group();
      const body = new THREE.Mesh(bodyGeo, bodyMat);
      const wR = new THREE.Mesh(wingGeo, mat), wL = new THREE.Mesh(wingGeo, mat);
      const span = BUTTERFLIES[kind].span;
      wR.scale.set(span, 1, span * 1.1); wL.scale.set(-span, 1, span * 1.1);
      const pR = new THREE.Group(), pL = new THREE.Group();
      pR.add(wR); pL.add(wL);
      grp.add(body, pR, pL);
      grp.traverse((o) => { o.castShadow = true; });
      scene.add(grp);
      const f = flowers[rng.int(0, flowers.length - 1)] || { x: 0, z: 0, y: 0 };
      const b = {
        grp, body, pR, pL, kind, x: f.x + rng.range(-5, 5), z: f.z + rng.range(-5, 5), y: 0, vx: 0, vy: 0, vz: 0,
        state: 'fly', timer: rng.range(2, 8), target: null, flap: rng.range(0, 6), heading: 0, seed: rng.range(0, 100),
        wing: 0.35, glide: 0, glideCool: rng.range(3, 12), fade: 1, settling: false, settleT: 0,
        pick: { r: 0.45, label: BUTTERFLIES[kind].label, guide: BUTTERFLIES[kind].id, kind: 'butterfly' },
      };
      b.y = flyRocks.floor(b.x, b.z) + 1;
      b.pick.obj = b;
      this.pickTarget(b);
      this.list.push(b);
    }
  }

  // where a butterfly sits on the flower f: on the head, which droops a little as the plant goes over
  flowerTarget(f, wilt) { return { x: f.x, z: f.z, y: f.y + f.h * 0.85 * (1 - 0.6 * wilt), flower: f }; }
  // a spot to fly to: a flower in reach and in bloom (not one a stone has buried, nor one wilted with the season),
  // or a patch of air over open ground
  pickTarget(b) {
    const rng = this.rng, season = U.uSeason.value;
    if (this.flowers.length && rng.chance(0.75)) {
      let best = null;
      for (let k = 0; k < 10; k++) {
        const f = this.flowers[rng.int(0, this.flowers.length - 1)];
        const d = Math.hypot(f.x - b.x, f.z - b.z);
        if (d < 30 && (!best || d < best.d) && flyRocks.floor(f.x, f.z) < f.y + f.h * 0.6) {
          const w = flowerWilt(f, season);
          if (w < BLOOM) best = { f, d, w };
        }
      }
      if (best) { b.target = this.flowerTarget(best.f, best.w); return; }
    }
    let x = b.x, z = b.z, fl = 0;
    for (let k = 0; k < 6; k++) {
      x = b.x + rng.range(-10, 10); z = b.z + rng.range(-10, 10);
      fl = flyRocks.floor(x, z);
      if (fl < groundAt(x, z) + 1.2) break; // not over the top of a big boulder
    }
    b.target = { x, z, y: fl + (fl > groundAt(x, z) + 0.05 ? B_ROCK : 0) + rng.range(0.6, 2.5), flower: null };
  }

  scare(x, z, r) {
    for (const b of this.list) {
      if (Math.hypot(b.x - x, b.z - z) < r) {
        b.state = 'fly'; b.vy = 1.8; b.timer = 2; b.glide = 0;
        b.target = { x: b.x + (b.x - x) * 3, z: b.z + (b.z - z) * 3, y: b.y + 2.5, flower: null };
      }
    }
  }

  pickables() { return this.list.filter((b) => b.grp.visible).map((b) => { b.pick.x = b.x; b.pick.y = b.y; b.pick.z = b.z; return b.pick; }); }

  // Level of detail (TR-037): the slim body goes once the butterfly is a few pixels across (its wings hide it anyway),
  // and too far off to see it shrinks away to nothing over a few pixels, never a pop (about 70 m on High, 40 on Low)
  lod(b) {
    const px = screenPx(b.x, b.y, b.z, BUTTERFLIES[b.kind].span * 2), k = farFade(px);
    b.grp.scale.setScalar(Math.max(k, 1e-3));
    b.grp.visible = k > 0;
    b.body.visible = px > 10;
  }

  // flowers within reach of the player, worked out once per move of the focus (not every frame)
  nearFlowers(focus) {
    const c = this.nearAt, fl = this.flowers;
    if (Math.hypot(focus.x - c.x, focus.z - c.z) > 8 || fl.length !== c.n) {
      c.x = focus.x; c.z = focus.z; c.n = fl.length;
      const out = this.near; out.length = 0;
      for (let i = 0; i < fl.length; i++) { const f = fl[i]; const dx = f.x - focus.x, dz = f.z - focus.z; if (dx * dx + dz * dz < 45 * 45) out.push(f); }
    }
    return this.near;
  }

  // dusk, rain or winter: somewhere close by to settle for the night, a flower in bloom or else down in the grass (or
  // on a stone) just below; null over the water, where there is nowhere to land
  settleTarget(b) {
    const season = U.uSeason.value;
    let best = null, bd = 12;
    for (const f of this.flowers) {
      const d = Math.hypot(f.x - b.x, f.z - b.z);
      if (d >= bd || flyRocks.floor(f.x, f.z) >= f.y + f.h * 0.6 || flowerWilt(f, season) >= BLOOM) continue;
      best = f; bd = d;
    }
    if (best) return this.flowerTarget(best, flowerWilt(best, season));
    const g = groundAt(b.x, b.z), fl = flyRocks.floor(b.x, b.z);
    if (fl <= g + 0.05 && g < waterLevel(b.z)) return null;
    return { x: b.x, z: b.z, y: fl + (fl > g + 0.05 ? B_ROCK : B_CLEAR) + 0.02, flower: null, rest: true };
  }

  update(dt, focus) {
    const night = U.uNight.value;
    const t = U.uTime.value;
    const rain = U.uRain.value, season = U.uSeason.value;
    flyRocks.sync(32);
    // TR-136: dusk, rain or winter puts them down: each settles on a flower in bloom near by (or in the grass), closes
    // its wings and fades out over about a second and a half; they come back the same way. Hysteresis, so a value
    // sitting at the threshold doesn't flicker them.
    const want = this.sleeping ? night > 0.42 || rain > 0.4 || season > 1.55 : night > 0.5 || rain > 0.5 || season > 1.6;
    if (this.sleeping === undefined && want) for (const b of this.list) { b.fade = 0; b.settling = true; b.settleT = 0; }
    this.sleeping = want;
    for (const b of this.list) {
      // keep butterflies around the player: quietly relocate stragglers to flowers nearby
      if (focus && Math.hypot(b.x - focus.x, b.z - focus.z) > 70) {
        const near = this.nearFlowers(focus);
        if (near.length) {
          const f = near[Math.floor(Math.random() * near.length)];
          b.x = f.x + (Math.random() - 0.5) * 6; b.z = f.z + (Math.random() - 0.5) * 6;
          const fl = flyRocks.floor(b.x, b.z);
          b.y = fl + (fl > groundAt(b.x, b.z) + 0.05 ? B_ROCK : 0) + 1.5;
          b.state = 'fly'; b.glide = 0; this.pickTarget(b);
        }
      }
      if (want) {
        if (!b.settling) {
          b.settling = true; b.settleT = 8; b.glide = 0;
          if (b.state === 'fly') { const tg = this.settleTarget(b); if (tg) b.target = tg; else b.settleT = 0; }
        }
        b.settleT -= dt;
      } else if (b.settling) {
        b.settling = false;
        if (b.state === 'perch') b.timer = Math.min(b.timer, this.rng.range(0.6, 3));
      }
      // out once it has settled (or straight away if it found nowhere within 8 s), in again on waking
      const fadeT = want && (b.state === 'perch' || b.settleT <= 0) ? 0 : 1;
      b.fade += clamp(fadeT - b.fade, -dt / 1.4, dt / 1.4);
      setFade(b.grp, b.fade);
      if (b.fade <= 0) continue;
      this.lod(b);
      b.timer -= dt;
      if (b.state === 'fly') {
        const tg = b.target;
        const dx = tg.x - b.x, dy = tg.y - b.y, dz = tg.z - b.z;
        const d = Math.hypot(dx, dy, dz);
        const sp = 1.4;
        // now and then a short, calm glide on open wings (TR-126)
        b.glideCool -= dt;
        if (!b.settling && b.glide <= 0 && b.glideCool < 0 && d > 1.5 && b.vy > -0.4 && b.y > flyRocks.floor(b.x, b.z) + 0.6 && this.rng.chance(dt * 0.2)) {
          b.glide = this.rng.range(0.3, 0.8); b.glideCool = this.rng.range(8, 20);
        }
        const gliding = b.glide > 0;
        const wob = gliding ? 0.15 : 1;
        const ax = dx / (d + 0.01) * sp - b.vx + Math.sin(t * 4.1 + b.seed) * 1.6 * wob;
        const az = dz / (d + 0.01) * sp - b.vz + Math.cos(t * 3.7 + b.seed) * 1.6 * wob;
        const ay = gliding ? (-0.18 - b.vy) : dy / (d + 0.01) * sp - b.vy + Math.sin(t * 6.3 + b.seed * 2) * 2.2;
        const k = gliding ? 0.8 : 2;
        b.vx += ax * dt * k; b.vy += ay * dt * k; b.vz += az * dt * k;
        if (steerClear(b, 0.7, B_ROCK, dt) && !b.settling && tg && !tg.flower && flyRocks.floor(tg.x, tg.z) > groundAt(tg.x, tg.z) + 1) this.pickTarget(b);
        const px = b.x, pz = b.z;
        b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
        const g = groundAt(b.x, b.z);
        if (b.y < g + B_CLEAR) { b.y = g + B_CLEAR; b.vy = Math.abs(b.vy); }
        keepClear(b, px, pz, flyRocks.top(b.x, b.z) > g ? B_ROCK : B_CLEAR);
        if (gliding) {
          // wings held open, nearly flat; the flap picks up again from where they are
          b.glide -= dt;
          b.wing += (0.12 - b.wing) * Math.min(1, dt * 14);
          if (b.glide <= 0) b.flap = Math.PI - Math.asin(clamp((b.wing - 0.35) / 0.575, -1, 1));
        } else {
          b.flap += dt * 11;
          b.wing = Math.sin(b.flap) * 0.575 + 0.35;
        }
        b.pR.rotation.z = b.wing; b.pL.rotation.z = -b.wing;
        const hd = Math.atan2(b.vx, b.vz);
        b.heading = turnToward(b.heading, hd, Math.min(Math.abs(angleDiff(b.heading, hd)) * dt * 5, 8 * dt));
        if (d < 0.25 && (tg.flower || tg.rest)) { b.state = 'perch'; b.glide = 0; b.timer = 3 + Math.random() * 8; b.x = tg.x; b.z = tg.z; b.y = tg.y; }
        else if (d < 0.6 || b.timer < 0) {
          b.timer = 4 + Math.random() * 6;
          if (!b.settling) this.pickTarget(b);
          else if (b.settleT > 0) { const tg2 = this.settleTarget(b); if (tg2) b.target = tg2; else b.settleT = 0; }
        }
      } else {
        // perched: wings slowly open & close, basking; folded shut over its back for the night
        b.flap += dt * 1.4;
        const target = b.settling ? 1.45 : (Math.sin(b.flap) * 0.5 + 0.5) * 1.3;
        b.wing += (target - b.wing) * Math.min(1, dt * (b.settling ? 3 : 8));
        b.pR.rotation.z = b.wing; b.pL.rotation.z = -b.wing;
        b.vx = b.vy = b.vz = 0;
        if (b.settling) b.timer = Math.max(b.timer, 1);
        // the flower it sits on has gone over with the season: off to another
        else if (b.target && b.target.flower && flowerWilt(b.target.flower, season) > 0.5) b.timer = Math.min(b.timer, 0);
        if (b.timer < 0) { b.state = 'fly'; b.vy = 1; this.pickTarget(b); b.timer = 6; b.flap = Math.PI - Math.asin(clamp((b.wing - 0.35) / 0.575, -1, 1)); }
      }
      b.grp.position.set(b.x, b.y, b.z);
      b.grp.rotation.set(0, b.heading, 0);
    }
  }
}

// ---------------- Dragonflies ----------------
// Built to the real plan: two huge compound eyes meeting on top of the head, a stout thorax slanted back,
// a ten-segment abdomen (the meadowhawk's scarlet with dark joints and side marks, the darner's brown with
// paired sky-blue spots), and four separately hinged veined wings with a dark pterostigma near each tip.
// They patrol the edge of the creek in darts and hovers and settle on dry reed stalks at the water's edge:
// the meadowhawk on the very tip, wings swept forward and down; the darner hanging off the side.
const DRAGONS = [
  { id: 'meadowhawk', label: 'Variegated Meadowhawk', scale: 1.2, eye: [0.5, 0.16, 0.08], thorax: [0.42, 0.24, 0.12], abd: [0.72, 0.16, 0.06], mark: [0.18, 0.05, 0.03], spot: [0.95, 0.85, 0.35], amber: 'rgba(205,130,40,0.5)', tint: '236,222,192' },
  { id: 'darner', label: 'Blue-eyed Darner', scale: 1.45, eye: [0.2, 0.5, 0.95], thorax: [0.3, 0.22, 0.14], abd: [0.16, 0.11, 0.08], mark: [0.08, 0.06, 0.05], spot: [0.25, 0.6, 1.0], amber: null, tint: '204,222,238' },
];

// Wings that read from above: a faint tint and sheen over the whole membrane (TR-057), the veins drawn a little
// darker, the amber flush at the meadowhawk's wing roots stronger.
function dragonWingTexture(hind, amber, tint) {
  return canvasTexture(256, 64, (g) => {
    g.clearRect(0, 0, 256, 64);
    // outline: leading edge along the bottom (it faces forward on the model), base at the left
    const p = new Path2D();
    if (hind) { p.moveTo(2, 58); p.lineTo(236, 56); p.bezierCurveTo(254, 54, 254, 36, 236, 32); p.bezierCurveTo(170, 22, 80, 6, 30, 4); p.bezierCurveTo(10, 4, 2, 20, 2, 40); }
    else { p.moveTo(2, 58); p.lineTo(238, 56); p.bezierCurveTo(254, 54, 254, 38, 238, 34); p.bezierCurveTo(170, 28, 80, 26, 20, 40); p.bezierCurveTo(8, 44, 2, 50, 2, 54); }
    p.closePath();
    g.save(); g.clip(p);
    g.fillStyle = `rgba(${tint},0.5)`; g.fillRect(0, 0, 256, 64);
    const sh = g.createLinearGradient(0, 64, 0, 0); sh.addColorStop(0, 'rgba(255,255,255,0.22)'); sh.addColorStop(0.5, 'rgba(255,255,255,0.05)'); sh.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = sh; g.fillRect(0, 0, 256, 64);
    if (amber) { const gr = g.createLinearGradient(0, 0, hind ? 70 : 40, 0); gr.addColorStop(0, amber); gr.addColorStop(1, 'rgba(205,130,40,0)'); g.fillStyle = gr; g.fillRect(0, 0, 90, 64); }
    // long veins, then a lattice of cross-veins
    g.strokeStyle = 'rgba(30,26,22,0.85)'; g.lineWidth = 1.7;
    for (const y of [56, 52, 47]) { g.beginPath(); g.moveTo(0, y); g.lineTo(250, y - (56 - y) * 0.2); g.stroke(); }
    g.lineWidth = 1;
    for (const [y0, y1] of [[44, 40], [40, 30], [36, 20], [30, 10]]) { if (!hind && y1 < 28) continue; g.beginPath(); g.moveTo(4, y0); g.bezierCurveTo(80, y0 - 2, 160, y1 + 8, 244, y1 + 14); g.stroke(); }
    g.strokeStyle = 'rgba(30,26,22,0.5)'; g.lineWidth = 0.8;
    for (let x = 6; x < 250; x += 5 + Math.sin(x) * 1.5) { g.beginPath(); g.moveTo(x, 57); g.lineTo(x + 2, hind ? 4 : 26); g.stroke(); }
    for (let i = 0; i < 70; i++) { const x = 10 + (i * 37) % 230, y = 10 + (i * 23) % 44; g.beginPath(); g.moveTo(x, y); g.lineTo(x + 4, y + 3); g.stroke(); }
    // nodus and the pterostigma
    g.fillStyle = 'rgba(25,18,12,0.95)'; g.fillRect(118, 50, 4, 8);
    g.fillStyle = 'rgba(40,24,14,0.92)'; g.fillRect(212, 49, 16, 7);
    g.restore();
    g.strokeStyle = 'rgba(30,26,22,0.8)'; g.lineWidth = 1.2; g.stroke(p);
  });
}

function dragonBody(sp) {
  // the far level (a few pixels): eyes, thorax and abdomen only, the abdomen without its joint bands
  const parts = [], far = detail().seg < 0.5;
  // head: two big eyes meeting on top, the face below them
  for (const s of [-1, 1]) parts.push({ p: [0.0042 * s, 0.0018, 0.0262], s: [0.0052, 0.0058, 0.0056], c: sp.eye, seg: 10 });
  parts.push({ p: [0, -0.0018, 0.0298], s: [0.0034, 0.0028, 0.0022], c: [0.8, 0.72, 0.42], seg: 8 });
  // thorax, slanted back, with pale side stripes
  parts.push({ p: [0, 0, 0.0145], s: [0.0052, 0.0064, 0.0088], r: [-0.45, 0, 0], c: sp.thorax, seg: 10 });
  if (!far) for (const s of [-1, 1]) parts.push({ p: [0.0046 * s, 0.0004, 0.0145], s: [0.0012, 0.0052, 0.0022], r: [-0.45, 0, 0], c: sp.spot, seg: 6 });
  // legs folded up under the thorax
  if (!far) for (let i = 0; i < 3; i++) for (const s of [-1, 1]) parts.push({ type: 'cyl', p: [0.0026 * s, -0.0062, 0.019 - i * 0.003], s: [0.0006, 0.006, 0.0006], r: [0.9 - i * 0.25, 0, -0.5 * s], c: [0.1, 0.08, 0.06], seg: 4 });
  // abdomen: ten segments, swollen at the base, slender, a slight club at the tip. One skin (it was twenty beads and
  // rings, FA-076-1): the dark ring at the back of each segment painted on, crisp, from a ring of vertices on the
  // joint with one close on either side
  const ab = [], joints = [];
  let z = 0.0085;
  for (let k = 0; k < 10; k++) {
    const len = k < 2 ? 0.0045 : k < 8 ? 0.0064 : 0.0042;
    const r = (k === 0 ? 0.0033 : k === 1 ? 0.0029 : k < 7 ? 0.0021 : 0.00235) * 1.15;
    const z0 = z;
    z -= len;
    if (k === 0) ab.push({ p: [0, 0, z0 + 0.0012], w: r * 0.5, h: r * 0.48 });
    else if (!far) ab.push({ p: [0, 0, z0 - 0.0005], w: r * 0.88, h: r * 0.84 });
    ab.push({ p: [0, 0, z0 - len / 2], w: r, h: r * 0.95 });
    if (!far) ab.push({ p: [0, 0, z + 0.0005], w: r * 0.88, h: r * 0.84 });
    // (the joint itself a little proud, a dark lip, as the ring it replaces)
    ab.push({ p: [0, 0, z], w: r * (k === 9 ? 0.7 : far ? 0.9 : 1.0), h: r * (k === 9 ? 0.66 : far ? 0.86 : 0.95) });
    joints.push(z);
  }
  ab.push({ p: [0, 0, z - 0.0005], w: 0.0012, h: 0.0011 });
  parts.push({ geo: loft(ab, { rad: 10, sub: 1, cap: [0.6, 0.8], color: (q) => (!far && joints.some((j) => Math.abs(q.p.z - j) < 0.0002) ? sp.mark : sp.abd) }) });
  for (let k = 0, z1 = 0.0085; k < 10; k++) {
    const len = k < 2 ? 0.0045 : k < 8 ? 0.0064 : 0.0042;
    const r = (k === 0 ? 0.0033 : k === 1 ? 0.0029 : k < 7 ? 0.0021 : 0.00235) * 1.15;
    const z = z1 -= len;
    if (k >= 2 && k < 9 && !far) {
      if (sp.id === 'darner') for (const s of [-1, 1]) parts.push({ p: [0.0011 * s, r * 0.75, z + len * 0.62], s: [0.0011, 0.0006, 0.0015], c: sp.spot, seg: 6 });
      else for (const s of [-1, 1]) parts.push({ p: [r * 0.82 * s, -r * 0.1, z + len * 0.4], s: [0.0006, 0.0012, 0.0016], c: sp.mark, seg: 6 });
    }
  }
  if (!far) for (const s of [-1, 1]) parts.push({ type: 'cone', p: [0.0007 * s, 0, z - 0.0016], s: [0.0006, 0.0032, 0.0006], r: [-Math.PI / 2, 0, 0], c: sp.mark, seg: 4 });
  return build(parts);
}

const D_CLEAR = 0.12, D_ROCK = 0.18; // over the ground, over a stone

export class Dragonflies {
  constructor(scene, ctx, count = 9) {
    this.ctx = ctx; this.list = [];
    flyRocks.index(ctx && ctx.water && ctx.water.rocks);
    const rng = this.rng = new RNG(1212);
    const wingGeo = new THREE.PlaneGeometry(1, 1).translate(0.5, 0, 0).rotateX(-Math.PI / 2);
    const mats = DRAGONS.map((sp) => [false, true].map((hind) => new THREE.MeshStandardMaterial({
      map: dragonWingTexture(hind, sp.amber, sp.tint), transparent: true, side: THREE.DoubleSide, roughness: 0.18, metalness: 0.15, depthWrite: false,
      // a wing is one flat quad, so three's back-then-front double pass draws exactly what one pass does, but it flips
      // material.side with needsUpdate on every draw and re-resolves the program each time (TR-038)
      forceSinglePass: true,
    })));
    const bodyMat = critterMaterial({ key: 'dfly', rough: 0.35 });
    // each body at the three levels of detail (TR-037)
    const bodies = this.bodies = DRAGONS.map((sp) => LOD_DETAIL.map((dd) => withDetail(dd, () => dragonBody(sp))));
    // dry reed stalks along the banks to perch on
    const stalkGeo = build([{ type: 'cyl', p: [0, 0.45, 0], s: [0.0028, 0.9, 0.0028], c: [0.3, 0.22, 0.12], seg: 5 }, { type: 'cyl', p: [0.012, 0.8, 0], s: [0.002, 0.12, 0.002], r: [0, 0, -0.35], c: [0.26, 0.19, 0.1], seg: 4 }]);
    const stalkMat = critterMaterial({ key: 'dfly-stalk', rough: 0.9 });
    // (they never move: all of them are merged into one mesh below, one draw instead of one each, TR-037)
    const stalks = new THREE.Group();
    for (let i = 0; i < count; i++) {
      const si = i % 2, sp = DRAGONS[si];
      const grp = new THREE.Group();
      const body = new THREE.Mesh(bodies[si][0], bodyMat);
      grp.add(body);
      const wings = [];
      for (const [z, side, len, chord, hind] of [[0.017, 1, 0.043, 0.0088, 0], [0.017, -1, 0.043, 0.0088, 0], [0.0095, 1, 0.041, 0.0118, 1], [0.0095, -1, 0.041, 0.0118, 1]]) {
        const w = new THREE.Mesh(wingGeo, mats[si][hind]);
        w.scale.set(len * side, 1, chord);
        w.position.z = -chord * 0.42;
        const p = new THREE.Group(); p.position.set(0.0022 * side, 0.0052, z); p.add(w);
        grp.add(p); wings.push({ p, side, hind });
      }
      grp.scale.setScalar(sp.scale);
      grp.traverse((o) => { o.castShadow = true; });
      scene.add(grp);
      const z = rng.range(-BOUNDS + 10, BOUNDS - 10);
      const x = streamCenter(z) + rng.range(-1, 1) * streamHalfW(z);
      // the perch: a dead reed stalk standing at the edge of the water near home
      const ps = rng.chance(0.5) ? 1 : -1;
      let px = streamCenter(z) + ps * streamHalfW(z), pz = z;
      for (let k = 0; k < 20 && groundAt(px, pz) < waterLevel(pz) - 0.05; k++) px += ps * 0.2;
      // ...and not inside (or under the lip of) a stone: walk it along the bank until it stands clear
      const inRock = (x0, z0) => { for (const [ox, oz] of [[0, 0], [0.25, 0], [-0.25, 0], [0, 0.25], [0, -0.25]]) if (flyRocks.top(x0 + ox, z0 + oz) > Math.max(groundAt(x0 + ox, z0 + oz), waterLevel(z0)) - 0.15) return true; return false; };
      for (let k = 1; k < 24 && inRock(px, pz); k++) {
        pz = z + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.4;
        px = streamCenter(pz) + ps * streamHalfW(pz);
        for (let j = 0; j < 20 && groundAt(px, pz) < waterLevel(pz) - 0.05; j++) px += ps * 0.2;
      }
      const stalk = new THREE.Mesh(stalkGeo, stalkMat);
      const sh = rng.range(0.75, 1.1);
      stalk.position.set(px, Math.max(groundAt(px, pz), waterLevel(pz) - 0.1) - 0.02, pz);
      stalk.scale.set(1, sh, 1); stalk.rotation.set(rng.range(-0.08, 0.08), rng.range(0, 6.28), rng.range(-0.08, 0.08));
      stalks.add(stalk);
      stalk.updateMatrixWorld();
      const tip = new THREE.Vector3(0, 0.9, 0).applyMatrix4(stalk.matrixWorld);
      const d = {
        sp, grp, body, wings, x, z, y: waterLevel(z) + 0.6, vx: 0, vy: 0, vz: 0, home: { x, z }, target: { x, z, y: waterLevel(z) + 0.6 },
        timer: rng.range(0.5, 2), heading: 0, pitch: 0, seed: rng.range(0, 100), state: 'fly', perch: { tip, side: stalk.rotation.y }, toPerch: rng.range(6, 20), stalk,
        fade: 1, sleepT: 0,
        pick: { r: 0.4, label: sp.label, guide: sp.id, kind: 'dragonfly' },
      };
      d.pick.obj = d;
      this.list.push(d);
    }
    const reeds = this.reeds = new THREE.Mesh(bake(stalks), stalkMat);
    reeds.castShadow = true;
    scene.add(reeds);
  }
  // Level of detail (TR-037): the body at three levels by its size on screen; the faint wings shrink away once the
  // whole span is a few pixels across (they are mostly see-through by then); and past seeing the whole insect
  // shrinks away over a few pixels, never a pop (about 60 m on High, 35 on Low)
  lod(d) {
    const sc = d.sp.scale, px = screenPx(d.x, d.y, d.z, 0.07 * sc), k = farFade(px);
    d.grp.scale.setScalar(sc * Math.max(k, 1e-3));
    d.grp.visible = k > 0;
    const geo = this.bodies[DRAGONS.indexOf(d.sp)][lodLevel(d, px)];
    if (d.body.geometry !== geo) d.body.geometry = geo;
    const kw = farFade(px * 1.25, 4, 7);
    for (const w of d.wings) { w.p.visible = kw > 0; if (kw > 0) w.p.scale.setScalar(kw); }
  }
  scare(x, z, r) { for (const d of this.list) if (Math.hypot(d.x - x, d.z - z) < r) { d.timer = 0; d.flee = 1; if (d.state !== 'fly') { d.state = 'fly'; d.vy = 1.2; } d.toPerch = 8 + Math.random() * 8; } }
  pickables() { return this.list.filter((d) => d.grp.visible).map((d) => { d.pick.x = d.x; d.pick.y = d.y; d.pick.z = d.z; return d.pick; }); }
  // the landing spot on its stalk: meadowhawks sit on the tip; darners hang off the side of it, a little below
  perchSpot(d) {
    const darner = d.sp.id === 'darner', o = darner ? 0.006 * d.sp.scale : 0, hd = d.heading, back = darner ? 0 : 0.017 * d.sp.scale;
    return { x: d.perch.tip.x + Math.cos(d.perch.side) * o - Math.sin(hd) * back, y: d.perch.tip.y + (darner ? -0.02 : 0.0075 * d.sp.scale), z: d.perch.tip.z + Math.sin(d.perch.side) * o - Math.cos(hd) * back };
  }
  update(dt) {
    const t = U.uTime.value, night = U.uNight.value, rain = U.uRain.value, season = U.uSeason.value;
    // TR-136: dusk, rain or the end of the season sends each back to its reed stalk, where it settles and fades out
    // over about a second and a half; it comes back the same way. Hysteresis, so no flicker at the threshold.
    const want = this.sleeping ? night > 0.33 || rain > 0.4 || season > 1.45 : night > 0.4 || rain > 0.5 || season > 1.5;
    if (this.sleeping === undefined && want) {
      for (const d of this.list) {
        d.state = 'perch'; d.fade = 0; d.vx = d.vy = d.vz = 0;
        d.heading = d.sp.id === 'darner' ? d.perch.side + Math.PI / 2 : d.heading; d.pitch = d.sp.id === 'darner' ? -1.35 : -0.08;
        const p = this.perchSpot(d); d.x = p.x; d.y = p.y; d.z = p.z; d.target = p;
      }
    }
    this.sleeping = want;
    flyRocks.sync(16);
    for (const d of this.list) {
      if (want) {
        d.sleepT += dt;
        if (d.state === 'fly') { d.toPerch = -1; d.flee = 0; }
        if (d.state === 'perch') d.timer = Math.max(d.timer, 1);
      } else if (d.sleepT > 0) {
        d.sleepT = 0;
        if (d.state === 'perch') d.timer = Math.min(d.timer, this.rng.range(0.6, 4));
      }
      // out once on the stalk (or after 8 s on the way, if it hasn't made it), in again on waking
      const fadeT = want && (d.state === 'perch' || d.sleepT > 8) ? 0 : 1;
      d.fade += clamp(fadeT - d.fade, -dt / 1.4, dt / 1.4);
      setFade(d.grp, d.fade);
      if (d.fade <= 0) continue;
      this.lod(d);
      d.timer -= dt; d.toPerch -= dt;
      const darner = d.sp.id === 'darner';
      if (d.state === 'fly' && d.toPerch < 0) {
        d.state = 'land';
        d.target = this.perchSpot(d);
      }
      if (d.state === 'fly' && d.timer < 0) {
        const r = d.flee ? 10 : 6;
        const z = clamp(d.home.z + this.rng.range(-r, r), -BOUNDS, BOUNDS);
        const hw = streamHalfW(z);
        const x = streamCenter(z) + this.rng.range(-1.1, 1.1) * hw;
        // over the water, the bank or a stream boulder, never down inside one
        const g = Math.max(waterLevel(z), groundAt(x, z)), top = flyRocks.top(x, z);
        const base = top > g ? top + D_ROCK : g;
        d.target = top > g + 1.2 ? d.target : { x, z, y: base + this.rng.range(0.25, 1.3) };
        d.timer = this.rng.range(0.6, 2.8);
        d.flee = 0;
      }
      if (d.state === 'perch') {
        // perched: still, the odd twitch of the head and wings
        d.vx = d.vy = d.vz = 0;
        if (d.timer < 0) { d.state = 'fly'; d.timer = 0; d.toPerch = this.rng.range(10, 26); d.vy = 0.8; }
      } else {
        const landing = d.state === 'land';
        // the meadowhawk sits with its thorax over the tip: keep its landing spot behind the tip as it turns
        if (landing && !darner) { const back = 0.017 * d.sp.scale; d.target.x = d.perch.tip.x - Math.sin(d.heading) * back; d.target.z = d.perch.tip.z - Math.cos(d.heading) * back; }
        const dx = d.target.x - d.x, dy = d.target.y - d.y, dz = d.target.z - d.z;
        const dist = Math.hypot(dx, dy, dz);
        // critically damped spring toward target -> darting then hovering
        const k = landing ? 5 : 9, c = 2 * Math.sqrt(k);
        d.vx += (dx * k - d.vx * c) * dt; d.vy += (dy * k - d.vy * c) * dt; d.vz += (dz * k - d.vz * c) * dt;
        // the last few centimetres onto the stalk are exact; everywhere else, keep clear of the stones (TR-116)
        if (!landing || dist > 0.3) {
          if (steerClear(d, 0.35, D_ROCK, dt) && !landing) d.timer = Math.min(d.timer, 0.15);
        }
        const px = d.x, pz = d.z;
        d.x += d.vx * dt; d.y += d.vy * dt; d.z += d.vz * dt;
        if (!landing || dist > 0.3) keepClear(d, px, pz, flyRocks.top(d.x, d.z) > groundAt(d.x, d.z) ? D_ROCK : D_CLEAR);
        if (landing && dist < 0.012) {
          d.state = 'perch'; d.timer = this.rng.range(5, 14);
          d.x = d.target.x; d.y = d.target.y; d.z = d.target.z;
        }
      }
      const perched = d.state === 'perch';
      const sp = Math.hypot(d.vx, d.vz);
      // turn at a bounded rate (no single-frame snaps, TR-125); the darner swings round to hang along its stalk
      // as it comes in, and finishes the turn if it lands before it is square
      const hang = darner && (perched || (d.state === 'land' && Math.hypot(d.target.x - d.x, d.target.z - d.z) < 0.5));
      if (hang) d.heading = turnToward(d.heading, d.perch.side + Math.PI / 2, 5 * dt);
      else if (sp > 0.3) d.heading = turnToward(d.heading, Math.atan2(d.vx, d.vz), 7 * dt);
      const hover = perched ? 0 : Math.sin(t * 3 + d.seed) * 0.02;
      d.grp.position.set(d.x, d.y + hover, d.z);
      // flying: body level, nose dipping into a dart; perched: the darner hangs nearly vertical (eased into)
      const pitchT = perched ? (darner ? -1.35 : -0.08) : -clamp(sp * 0.08, 0, 0.4);
      d.pitch += clamp(pitchT - d.pitch, -3.5 * dt, 3.5 * dt);
      d.grp.rotation.set(d.pitch, d.heading, 0, 'YXZ');
      if (perched) {
        // wings at rest: the meadowhawk sweeps them forward and down, the darner holds them flat out
        const tw = Math.sin(t * 0.9 + d.seed) > 0.97 ? Math.sin(t * 40) * 0.08 : 0;
        for (const w of d.wings) {
          w.p.rotation.set(0, darner ? 0 : w.side * (w.hind ? 0.1 : 0.32), w.side * ((darner ? -0.02 : -0.22) + tw));
        }
      } else {
        // a blur of wingbeats; fore and hind pairs out of phase
        for (const w of d.wings) {
          const ph = t * 2 * Math.PI * 27 + d.seed + (w.hind ? Math.PI / 2 : 0);
          w.p.rotation.set(0, 0, w.side * Math.sin(ph) * 0.6);
        }
      }
    }
  }
}
