// Leaf boats: a cupped leaf with a twig for a mast and an aspen leaf for a sail. Set one down (B, or the boat in the
// touch tray) and it sails off down the creek, round the stones, over the falls and on (core/sailing.js has the
// going). Click one to ride along with it; steering, or any flight elsewhere, lets it go on alone.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { U } from '../core/env.js';
import { newBoat, stepBoat } from '../core/sailing.js';
import { logBest } from '../core/creeklog.js';
import { splashFx } from '../fx/particles.js';
import { flowAt, waterLevel, groundAt, streamCenter, inLake, LAKE, VIEW, WF_Z, WF_LEN } from './shape.js';
import { clamp } from '../noise.js';

const MAX = 6, LIFE = 900, SIZE = 0.4;
const nearTarn = (x, z) => Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE.r + 6;
// hull and sail tints by season: green, gold, and the russet of a leaf kept from autumn
const TINT = [[[0.46, 0.62, 0.2], [0.62, 0.78, 0.26]], [[0.86, 0.5, 0.12], [1.0, 0.74, 0.16]], [[0.55, 0.3, 0.14], [0.8, 0.52, 0.24]]];

function boatGeometry() {
  const paint = (g, c, sail) => {
    const n = g.attributes.position.count, col = new Float32Array(n * 3), s = new Float32Array(n).fill(sail);
    for (let i = 0; i < n; i++) { const k = typeof c === 'function' ? c(i) : c; col[i * 3] = k[0]; col[i * 3 + 1] = k[1]; col[i * 3 + 2] = k[2]; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.setAttribute('aSail', new THREE.BufferAttribute(s, 1));
    g.deleteAttribute('uv');
    return g;
  };
  // a leaf laid in the xz plane, stem aft, its edges and ends curled up into a hull
  const hull = new THREE.PlaneGeometry(2, 1, 12, 24).rotateX(-Math.PI / 2), P = hull.attributes.position, hv = [];
  for (let i = 0; i < P.count; i++) {
    const u = P.getX(i), v = P.getZ(i) * 2, w = 0.215 * Math.max(0, 1 - Math.abs(v) ** 2.3) ** 0.8 * (1 - v * 0.14);
    P.setXYZ(i, u * w, 0.1 * u * u * (1 - v * v * 0.5) + 0.12 * v ** 4 + 0.05 * Math.max(0, v) ** 3 - 0.035, v * 0.5);
    const vein = Math.abs(u) < 0.1 || Math.abs(((Math.abs(u) * 0.9 - v * 3.2) % 1 + 1) % 1 - 0.5) < 0.1 ? 0.72 : 1;
    hv.push(vein * (0.85 + 0.15 * Math.abs(u)));
  }
  hull.computeVertexNormals();
  const stem = new THREE.CylinderGeometry(0.008, 0.012, 0.16, 5).rotateX(1.15).translate(0, 0.12, -0.56);
  const mast = new THREE.CylinderGeometry(0.008, 0.012, 0.66, 6).translate(0, 0.28, 0.05);
  // the sail: a round aspen leaf held up by the mast through its middle, bellied forward
  const sail = new THREE.CircleGeometry(1, 28), S = sail.attributes.position, sv = [];
  for (let i = 0; i < S.count; i++) {
    const x = S.getX(i), y = S.getY(i), r = Math.hypot(x, y), a = Math.atan2(y, x), edge = 1 + 0.035 * Math.sin(a * 13), top = Math.max(0, Math.sin(a)) ** 8 * 0.22;
    S.setXYZ(i, x * 0.2 * edge, y * 0.195 * edge + top * 0.2 + 0.36, 0.075 + 0.05 * (1 - r * r) - Math.abs(x) * 0.02);
    sv.push(r < 0.01 ? 0.75 : 1);
  }
  sail.computeVertexNormals();
  const g = mergeGeometries([paint(hull.toNonIndexed(), (i) => { const k = hv[hull.index.getX(i)]; return [k, k, k]; }, 0), paint(stem.toNonIndexed(), [0.4, 0.28, 0.2], 0),
    paint(mast.toNonIndexed(), [0.36, 0.25, 0.18], 0.5), paint(sail.toNonIndexed(), (i) => { const k = sv[sail.index.getX(i)]; return [k, k, k]; }, 1)]);
  return g;
}

export class Boats {
  constructor(scene, app) {
    this.app = app;
    this.list = [];
    this.riding = null; this.rideT = 0;
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.6 });
    // two tints on one boat (hull, sail), and the sun comes through the sail
    mat.onBeforeCompile = (s) => {
      s.uniforms.uSunColorB = U.uSunColor; s.uniforms.uSunIntB = U.uSunIntensity;
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float aSail; attribute vec3 aHull; attribute vec3 aLeaf; varying vec3 vTint; varying float vSail;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTint = abs(aSail - 0.5) < 0.1 ? vec3(1.0) : mix(aHull, aLeaf, aSail); vSail = step(0.9, aSail);');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vTint; varying float vSail; uniform vec3 uSunColorB; uniform float uSunIntB;')
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= vTint;')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * uSunColorB * uSunIntB * 0.07 * vSail;');
    };
    mat.customProgramCacheKey = () => 'leafboat';
    const geo = boatGeometry();
    const m = this.mesh = new THREE.InstancedMesh(geo, mat, MAX);
    this.aHull = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3); this.aLeaf = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
    geo.setAttribute('aHull', this.aHull); geo.setAttribute('aLeaf', this.aLeaf);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; m.count = 0; m.name = 'boats';
    scene.add(m);
    this.picks = [];
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._e = new THREE.Euler(0, 0, 0, 'YXZ'); this._p = new THREE.Vector3(); this._s = new THREE.Vector3();
    const wind = { x: 0, z: 0 };
    this.env = {
      wind, lip: WF_Z, foot: WF_Z + WF_LEN + 0.15, end: VIEW.z + 26,
      flow: flowAt, still: nearTarn, center: streamCenter,
      level: (x, z) => (nearTarn(x, z) ? LAKE.y : waterLevel(z)),
      wave: (x, z) => (nearTarn(x, z) ? 0 : app.water.surfaceOffset(x, z)),
      top: (x, z) => app.rocks.supportAt(x, z),
    };
  }

  // set one down at (x, z) on the water; false on dry land
  launch(x, z) {
    const E = this.env, y = E.level(x, z);
    if (E.top(x, z) > y - 0.05 || !(nearTarn(x, z) ? inLake(x, z) : groundAt(x, z) < y)) return false;
    if (this.list.length >= MAX) { const i = this.list.findIndex((b) => b !== this.riding); this.drop(this.list[i], i); }
    const cam = this.app.camera.position, b = newBoat(x, y + 0.3, z, Math.atan2(x - cam.x, z - cam.z));
    const s = U.uSeason.value, T = TINT[s < 0.5 ? 0 : s < 1.6 ? 1 : 2], v = 0.88 + Math.random() * 0.24;
    b.hull = T[0].map((c) => c * v); b.leaf = T[1].map((c) => c * (1.9 - v));
    b.fade = 0; b.from = { x, z };
    b.pick = { x, y, z, r: 0.45, label: 'Leaf boat', hint: 'click to ride along', kind: 'boat', obj: b, sys: this };
    this.list.push(b);
    this.app.audio.play('leafset', { x, y, z, gain: 0.5 });
    return true;
  }
  drop(b, i) { if (this.riding === b) this.letGo(); this.list.splice(i, 1); }
  pickables() {
    const L = this.picks; L.length = 0;
    for (const b of this.list) if (b.mode === 'sail' && b !== this.riding) { const p = b.pick; p.x = b.x; p.y = b.y + 0.12; p.z = b.z; L.push(p); }
    return L;
  }

  // ---- riding along: the view keeps to the boat until you steer ----
  ride(b) {
    const c = this.app.controls;
    if (c.seat || !this.list.includes(b)) return;
    if (this.app.interact.tool) this.app.interact.setTool(null);
    this.riding = b; this.rideT = 0; this.steerT = 0;
    c.flight = null;
    c.distT = clamp(c.distT, 4, 6);
    const yaw = Math.atan2(-b.vx, -b.vz) + 0.45;   // from behind, and a little to one side
    c.yawT = c.yaw + Math.atan2(Math.sin(yaw - c.yaw), Math.cos(yaw - c.yaw));
    c.pitchOffsetT = 0.12;
    this.app.ui.toast(`<div class="t-n">Riding along</div><div class="t-l">${c.touch ? 'drag the land' : 'W A S D'} to step ashore</div>`, 'small', 2600);
  }
  letGo() { this.riding = null; }
  follow(dt) {
    const c = this.app.controls, b = this.riding, k = c.keys;
    if (c.seat || c.flight || c.panning || !c.enabled || this.app.interact.tool || k.has('KeyW') || k.has('KeyA') || k.has('KeyS') || k.has('KeyD') || k.has('ArrowUp') || k.has('ArrowDown') || k.has('ArrowLeft') || k.has('ArrowRight')) { this.letGo(); return; }
    this.rideT += dt;
    const e = 1 - Math.exp(-dt * Math.min(9, 1.5 + this.rideT * 3));
    c.target.x += (b.x - c.target.x) * e; c.target.z += (b.z - c.target.z) * e;
    c.velocity.set(0, 0, 0);
    // round the bends the view comes round too, slowly, unless you have just turned it yourself
    if (k.has('KeyQ') || k.has('KeyE') || c.touches.size > 1 || (c.dragging && c.dragButton !== 0)) this.steerT = 5; else this.steerT -= dt;
    if (this.steerT <= 0 && Math.hypot(b.vx, b.vz) > 0.25 && b.mode === 'sail') { const d = Math.atan2(-b.vx, -b.vz) + 0.45 - c.yawT; c.yawT += Math.atan2(Math.sin(d), Math.cos(d)) * Math.min(1, dt * 0.25); }
  }

  update(dt) {
    const a = this.app, w = U.uWind.value, E = this.env, cam = a.camera.position, L = this.list;
    if (this.riding) this.follow(dt);
    E.wind.x = w.x * w.z; E.wind.z = w.y * w.z;
    for (let i = L.length - 1; i >= 0; i--) {
      const b = L[i], ev = stepBoat(b, E, dt);
      if (ev) this.happened(b, ev);
      if (b.mode === 'sail' && Math.random() < dt * 1.3) a.interact.disturb(b.x, b.z, 0.16, 0.003);
      // (it slips by: those on the bank look up as it passes)
      if (b.mode === 'sail' && Math.random() < dt * 0.8) a.interact.noticeAll(b.x, b.z, 2.4, 0.1);
      const ending = b.mode === 'gone' || b.mode === 'aground' || b.age > LIFE;
      if (ending && !b.told) { b.told = true; this.journey(b); }
      b.fade = clamp(b.fade + (ending && (b.mode !== 'aground' || b.t > 12) ? -dt / 2.5 : dt / 0.25), 0, 1);
      if (ending && b.fade <= 0) this.drop(b, i);
    }
    const M = this.mesh;
    M.count = L.length; M.visible = L.length > 0;
    if (!L.length) return;
    for (let i = 0; i < L.length; i++) {
      const b = L[i], d = Math.hypot(b.x - cam.x, b.y - cam.y, b.z - cam.z);
      this._q.setFromEuler(this._e.set(-b.pitch, b.heading, b.roll));
      this._m.compose(this._p.set(b.x, b.y, b.z), this._q, this._s.setScalar(Math.max(SIZE, d * 0.016) * b.fade)).toArray(M.instanceMatrix.array, i * 16);
      this.aHull.setXYZ(i, b.hull[0], b.hull[1], b.hull[2]); this.aLeaf.setXYZ(i, b.leaf[0], b.leaf[1], b.leaf[2]);
    }
    M.instanceMatrix.needsUpdate = true; this.aHull.needsUpdate = true; this.aLeaf.needsUpdate = true;
  }

  happened(b, ev) {
    const a = this.app, I = a.interact, at = { x: b.x, y: b.y, z: b.z };
    if (ev === 'afloat') { I.disturb(b.x, b.z, 0.3, 0.02); I.ripple(b.x, b.z, 0.26, 0.04, this.env.level(b.x, b.z)); a.audio.play('flylay', { ...at, gain: 0.6, size: 1.4 }); }
    else if (ev === 'knock') a.audio.play('leafknock', { ...at, gain: 0.35 });
    else if (ev === 'over') a.audio.play('leafset', { ...at, gain: 0.4 });
    else if (ev === 'plunge') { splashFx(a.parts, b.x, b.y, b.z, 0.55); I.disturb(b.x, b.z, 0.5, 0.07); a.audio.play('splash', { ...at, gain: 0.6, size: 0.45 }); }
    else if (ev === 'up') {
      const wl = this.env.level(b.x, b.z);
      splashFx(a.parts, b.x, wl, b.z, 0.16); I.disturb(b.x, b.z, 0.35, 0.04); I.ripple(b.x, b.z, 0.3, 0.05, wl);
      a.audio.play('plop', { ...at, gain: 0.5 });
      if (Math.hypot(b.x - a.controls.smoothTarget.x, b.z - a.controls.smoothTarget.z) < 25) a.ui.toast('<div class="t-n">Over the falls</div><div class="t-l">and up again, still afloat</div>', 'small', 2800);
    }
  }
  // the end of a voyage worth mentioning (it sailed out of the valley, or came to rest)
  journey(b) {
    const m = Math.round(b.dist), was = logBest('boat', m);
    if (m < 40) return;
    const how = b.mode === 'gone' ? 'away round the bend' : 'came ashore', more = was > 0 && m > was ? 'your furthest yet' : '';
    this.app.ui.toast(`<div class="t-n">Your leaf boat sailed ${m} m</div><div class="t-l">${[b.falls ? 'over the falls' : '', how, more].filter(Boolean).join(' · ')}</div>`, 'small', 3600);
  }
}
