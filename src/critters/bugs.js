// Butterflies (swallowtail, mourning cloak, painted lady) and dragonflies.
import * as THREE from 'three';
import { RNG, clamp, smoothstep, lerp, fract } from '../noise.js';
import { groundAt, waterLevel, streamCenter, streamHalfW, BOUNDS } from '../world/shape.js';
import { rockTopAt } from '../world/rocks.js';
import { U, commonGLSL, patchMaterial } from '../core/env.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { canvasTexture } from '../gfx/textures.js';
import { build, bake, critterMaterial, withDetail, detail, LOD_DETAIL, screenPx, lodLevel, farFade, listPicks } from './kit.js';
import { loft } from './model.js';
import { follow, smooth, steerYaw, temper, wingbeat, wrapAngle } from './motion.js';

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

// ---------------- drawing the insects ----------------
// Every insect used to be a small tree of meshes (a body and two or four hinged wings), dozens of draws for a few
// dozen pixels. Now each kind of part is one instanced mesh: the pose goes in the instance's matrix, the beat of the
// wings in an attribute, and the hinge itself is worked out in the vertex shader. A fade is a dither.
const DITHER = 'fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))';
function instanced(geo, mat, count, attrs, scene) {
  const im = new THREE.InstancedMesh(geo, mat, count);
  im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  for (const [k, size] of Object.entries(attrs)) {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(count * size), size);
    a.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute(k, a);
  }
  im.frustumCulled = false; im.matrixAutoUpdate = false; // (they are few, and all about the player)
  im.receiveShadow = true;
  im.count = 0;
  scene.add(im);
  return im;
}
// hand the instances written this frame to the GPU (n = 0: nothing drawn at all)
function flush(im, n) {
  im.count = n; im.visible = n > 0;
  if (!n) return;
  im.instanceMatrix.needsUpdate = true;
  for (const k in im.geometry.attributes) { const a = im.geometry.attributes[k]; if (a.isInstancedBufferAttribute) a.needsUpdate = true; }
}
// Sunlight through a wing: lit from behind it glows with its own colour (the light here is already shadowed)
const wingLight = /* glsl */`$
void RE_Direct_Wing( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
  RE_Direct_Physical( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
  float through = clamp(dot(-geometryNormal, directLight.direction), 0.0, 1.0);
  reflectedLight.directDiffuse += material.diffuseColor * directLight.color * through * 0.26 * vWing;
}
#undef RE_Direct
#define RE_Direct RE_Direct_Wing
`;
// the thin-film colours of a wing's membrane or scales at this angle, 0..1
const filmGLSL = /* glsl */`
vec3 wingFilm(float nv, float d){ return 0.5 + 0.5 * cos(6.2832 * (d + nv * 1.7 + vec3(0.0, 0.33, 0.67))); }
`;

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

const B_CELL = 168; // the wing atlas: a 128-px cell for each kind, this far apart

// span: half the wingspan (one wing) in metres. About 2.3x life size (owner Q7: small animals at 1.5-2.5x) so
// they still read at a comfortable distance: swallowtail ~8.5 cm, mourning cloak ~7 cm, painted lady ~6 cm.
// beat: strokes a second; glides: how readily it sails between them (the big ones often, the small one hardly ever).
const BUTTERFLIES = [
  { id: 'swallowtail', label: 'Western Tiger Swallowtail', span: 0.1, beat: 5.2, glides: 2.2 },
  { id: 'mourningcloak', label: 'Mourning Cloak', span: 0.085, beat: 6, glides: 1.6 },
  { id: 'paintedlady', label: 'Painted Lady', span: 0.075, beat: 7.4, glides: 0.6 },
];
const B_CLEAR = 0.2, B_ROCK = 0.3; // over the ground, over a stone

// aBug: the wings' angle, the kind, the fade, whether the body shows. aWing: which side this vertex's wing is on (0: body)
const bflyVertHead = /* glsl */`
attribute vec4 aBug; attribute float aWing;
varying vec2 vWuv; varying float vWing; varying float vFade; varying float vKind;
vec3 bflyPose(vec3 p){
  if (aWing == 0.0) return p * aBug.w;
  float span = aBug.y < 0.5 ? 0.1 : aBug.y < 1.5 ? 0.085 : 0.075;
  // the membrane is supple: the outer wing trails the root, cupping as it opens
  float a = aBug.x - 0.22 * p.x * p.x * cos(aBug.x * 1.7) - 0.1 * abs(p.z) * p.x;
  return vec3(p.x * span * aWing * cos(a), p.x * span * sin(a), p.z * span * 1.1);
}
`;
function bflyMaterials(map) {
  const mat = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.78, vertexColors: true });
  patchMaterial(mat, {
    uniforms: { tWings: { value: map } },
    vertexHead: bflyVertHead,
    fragmentHead: `${commonGLSL}\nuniform sampler2D tWings; varying vec2 vWuv; varying float vWing; varying float vFade; varying float vKind;\n${filmGLSL}`,
    vertex: {
      beginnormal_vertex: `$
        if (aWing != 0.0) objectNormal = normalize(vec3(-sin(aBug.x) * aWing, cos(aBug.x), 0.0));`,
      begin_vertex: `vec3 transformed = bflyPose(position);
        vWing = abs(aWing); vFade = aBug.z; vKind = aBug.y;
        vWuv = vec2((${B_CELL.toFixed(1)} * aBug.y + 8.0 + uv.x * 128.0) / 512.0, uv.y);`,
    },
    fragment: {
      map_fragment: /* glsl */`
        if (vFade < 0.999 && ${DITHER} >= vFade) discard;
        if (vWing > 0.5) {
          vec4 tw = texture2D(tWings, vWuv);
          if (tw.a < 0.5) discard;
          diffuseColor.rgb = tw.rgb;
        }`,
      lights_physical_pars_fragment: wingLight,
      // scales: a faint structural sheen (violet on the mourning cloak, gold on the others) at a glancing angle
      aomap_fragment: /* glsl */`
        if (vWing > 0.5) {
          float nv = clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0);
          vec3 sheen = mix(vec3(1.0, 0.82, 0.5), vec3(0.42, 0.36, 1.0), step(0.5, vKind) * step(vKind, 1.5)) * mix(vec3(1.0), wingFilm(nv, 0.2), 0.35);
          float sk = pow(1.0 - nv, 2.5) * 0.2;
          reflectedLight.directDiffuse += sheen * sk * uSunColor * uSunIntensity * 0.12 * smoothstep(0.0, 0.2, uSunDir.y);
          reflectedLight.indirectDiffuse += sheen * sk * reflectedLight.indirectDiffuse;
        }`,
    },
  }, 'bfly');
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
  patchMaterial(depth, {
    uniforms: { tWings: { value: map } },
    vertexHead: bflyVertHead,
    fragmentHead: 'uniform sampler2D tWings; varying vec2 vWuv; varying float vWing; varying float vFade;',
    vertex: { begin_vertex: `vec3 transformed = bflyPose(position);
        vWing = abs(aWing); vFade = aBug.z; vKind = aBug.y;
        vWuv = vec2((${B_CELL.toFixed(1)} * aBug.y + 8.0 + uv.x * 128.0) / 512.0, uv.y);` },
    fragment: { map_fragment: 'if (vFade < 0.5 || (vWing > 0.5 && texture2D(tWings, vWuv).a < 0.5)) discard;' },
  }, 'bfly-depth');
  return { mat, depth };
}

const shown = (o) => o.grp.visible;

export class Butterflies {
  constructor(scene, ctx, flowers, count = 16) {
    this.ctx = ctx; this.flowers = flowers; this.list = [];
    this.near = []; this.nearAt = { x: Infinity, z: Infinity, n: -1, t: 0 };
    flyRocks.index(ctx && ctx.water && ctx.water.rocks);
    const rng = this.rng = new RNG(99);
    // the three kinds' wings side by side in one texture
    const cells = [0, 1, 2].map(wingTexture);
    const atlas = canvasTexture(512, 128, (g) => { g.clearRect(0, 0, 512, 128); cells.forEach((t, k) => { g.drawImage(t.image, B_CELL * k + 8, 0); t.dispose(); }); });
    // the texture's top (the forewing) toward the head (+z), the hindwing and the swallowtail's tail behind
    const wingGeo = new THREE.PlaneGeometry(1, 1, 4, 2).translate(0.5, 0, 0).rotateX(Math.PI / 2).toNonIndexed();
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
    // body and both wings in one geometry; aWing says which is which
    const parts = [[bodyGeo, 0], [wingGeo, 1], [wingGeo, -1]], total = parts.reduce((n, [g]) => n + g.attributes.position.count, 0);
    const geo = new THREE.BufferGeometry();
    const at = { position: new Float32Array(total * 3), normal: new Float32Array(total * 3), color: new Float32Array(total * 3).fill(1), uv: new Float32Array(total * 2), aWing: new Float32Array(total) };
    let o = 0;
    for (const [g, side] of parts) {
      const n = g.attributes.position.count;
      at.position.set(g.attributes.position.array, o * 3); at.normal.set(g.attributes.normal.array, o * 3);
      if (g.attributes.color) at.color.set(g.attributes.color.array, o * 3);
      if (g.attributes.uv) at.uv.set(g.attributes.uv.array, o * 2);
      at.aWing.fill(side, o, o + n);
      o += n;
    }
    for (const [k, arr] of Object.entries(at)) geo.setAttribute(k, new THREE.BufferAttribute(arr, arr.length / total));
    const { mat, depth } = bflyMaterials(atlas);
    this.mesh = instanced(geo, mat, count, { aBug: 4 }, scene);
    this.mesh.customDepthMaterial = depth; this.mesh.castShadow = true; this.mesh.name = 'butterflies';
    this.mesh.count = 1; // (so the boot's shader warm-up has something to compile)
    this.picks = [];
    for (let i = 0; i < count; i++) {
      const kind = i % 3;
      const grp = new THREE.Object3D(); // its pose only (never in the scene): see draw()
      const f = flowers[rng.int(0, flowers.length - 1)] || { x: 0, z: 0, y: 0 };
      const b = {
        grp, kind, body: 1, x: f.x + rng.range(-5, 5), z: f.z + rng.range(-5, 5), y: 0, vx: 0, vy: 0, vz: 0,
        state: 'fly', timer: rng.range(2, 8), target: null, flap: rng.range(0, 6), heading: 0, seed: rng.range(0, 100),
        wing: 0.35, glide: 0, glideCool: rng.range(3, 12), fade: 1, settling: false, settleT: 0,
        ...temper(rng), yawV: 0, roll: 0, pitch: 0, veer: 0, dip: 0, kickT: 0, pace: 1.3, soft: 1, bask: 1, baskT: 0, sit: 0,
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
    // now and then a rest in the sun, flat on a warm stone or the damp gravel by the creek
    if (rng.chance(0.4)) for (let k = 0; k < 8; k++) {
      const x = b.x + rng.range(-7, 7), z = b.z + rng.range(-7, 7), g = groundAt(x, z), fl = flyRocks.floor(x, z), wl = waterLevel(z);
      if (fl < wl + 0.03 || fl > b.y + 1 || (fl < g + 0.05 && g > wl + 0.5)) continue; // (not in the water, not up a cliff, not lost in the grass)
      b.target = { x, z, y: fl + 0.012, flower: null, rest: true };
      return;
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
        b.state = 'fly'; b.vy = 1.6; b.timer = 2; b.glide = 0; b.soft = 0; b.flap = 0; b.kickT = 0.1; b.dip = 1; b.veer = 0;
        b.target = { x: b.x + (b.x - x) * 3, z: b.z + (b.z - z) * 3, y: b.y + 2.5, flower: null };
      }
    }
  }

  // a splash, a slap of line, a boat going by: one sitting close is up and away; further off it only shuts its wings
  notice(x, z, r, k = 0.5) {
    for (const b of this.list) {
      if (b.state !== 'perch' || b.settling) continue;
      const d = Math.hypot(b.x - x, b.z - z) * b.bold;
      if (d < r * 0.4 * k) b.timer = Math.min(b.timer, this.rng.range(0, 0.25)); else if (d < r * 0.7) { b.bask = 0; b.baskT = this.rng.range(1, 2.5); }
    }
  }

  pickables() { return listPicks(this.list, this.picks, shown); }

  // Level of detail (TR-037): the slim body goes once the butterfly is a few pixels across (its wings hide it anyway),
  // and too far off to see it shrinks away to nothing over a few pixels, never a pop (about 70 m on High, 40 on Low)
  lod(b) {
    const px = screenPx(b.x, b.y, b.z, BUTTERFLIES[b.kind].span * 2), k = farFade(px);
    b.grp.scale.setScalar(Math.max(k, 1e-3));
    b.grp.visible = k > 0;
    b.body = px > 10 ? 1 : 0;
  }

  draw() {
    const im = this.mesh, M = im.instanceMatrix.array, A = im.geometry.attributes.aBug.array;
    let n = 0;
    for (const b of this.list) {
      if (!b.grp.visible) continue;
      b.grp.updateMatrix();
      b.grp.matrix.toArray(M, n * 16);
      A[n * 4] = b.wing; A[n * 4 + 1] = b.kind; A[n * 4 + 2] = b.fade; A[n * 4 + 3] = b.body;
      n++;
    }
    flush(im, n);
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
    return { x: b.x, z: b.z, y: fl + (fl > g + 0.05 ? 0.012 : B_CLEAR * 0.6), flower: null, rest: true };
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
      b.grp.visible = b.fade > 0.004;
      if (b.fade <= 0) continue;
      this.lod(b);
      b.timer -= dt;
      if (b.state === 'fly') {
        const tg = b.target;
        const dx = tg.x - b.x, dy = tg.y - b.y, dz = tg.z - b.z;
        const d = Math.hypot(dx, dy, dz);
        const kind = BUTTERFLIES[b.kind], rng = this.rng, near = (tg.flower || tg.rest) && d < 1.1 ? smooth((d - 0.15) / 0.95) : 1;
        // now and then a calm glide on open wings (TR-126); the big ones sail between nearly every few strokes
        b.glideCool -= dt * kind.glides;
        if (!b.settling && b.glide <= 0 && b.glideCool < 0 && d > 1.5 && b.vy > -0.4 && b.y > flyRocks.floor(b.x, b.z) + 0.6) {
          b.glide = rng.range(0.25, 0.75); b.glideCool = rng.range(2, 9);
        }
        const gliding = b.glide > 0;
        // It never flies straight at anything: every stroke or two throws it off to a new side, up or down, and it
        // makes its way along by correcting that (the same thing that makes it so hard to catch)
        b.kickT -= dt;
        if (b.kickT < 0) {
          b.kickT = rng.range(0.12, 0.42) / b.brisk;
          b.veer = rng.range(-1.35, 1.35); b.dip = rng.range(-0.75, 0.85); b.pace = rng.range(0.7, 2.0) * b.brisk;
        }
        const wander = near * (gliding ? 0.1 : 1), dir = Math.atan2(dx, dz) + b.veer * wander, flat = Math.hypot(dx, dz);
        const pace = (gliding ? 1.5 : b.pace) * Math.min(1, 0.12 + flat * 1.3), k = gliding ? 1.2 : 4.5;
        // the beat: each downstroke throws it up, and it falls back as the wings come up again
        const w0 = wingbeat(b.flap), down = !gliding && wingbeat(b.flap + 0.05) < w0 ? 1 : 0;
        const vyT = gliding ? -0.22 : clamp(dy * 1.4, -0.8, 0.8) + b.dip * wander;
        b.vx += (Math.sin(dir) * pace - b.vx) * Math.min(1, dt * k); b.vz += (Math.cos(dir) * pace - b.vz) * Math.min(1, dt * k);
        b.vy += (vyT - b.vy) * Math.min(1, dt * k) + (gliding ? 0 : (down ? 5.5 : -7.6) * (0.35 + 0.65 * near) * dt);
        const landing = near < 0.45;
        if (!landing && steerClear(b, 0.7, B_ROCK, dt) && !b.settling && tg && !tg.flower && flyRocks.floor(tg.x, tg.z) > groundAt(tg.x, tg.z) + 1) this.pickTarget(b);
        const px = b.x, pz = b.z;
        b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
        if (landing) { const fl = flyRocks.floor(b.x, b.z) + 0.01; if (b.y < fl) { b.y = fl; b.vy = Math.abs(b.vy) * 0.4; } } // (the last of the way down is exact)
        else {
          const g = groundAt(b.x, b.z);
          if (b.y < g + B_CLEAR) { b.y = g + B_CLEAR; b.vy = Math.abs(b.vy); }
          keepClear(b, px, pz, flyRocks.top(b.x, b.z) > g ? B_ROCK : B_CLEAR);
        }
        if (gliding) {
          // wings held open, a little up; the flap picks up again from the top of the stroke
          b.glide -= dt;
          b.wing = follow(b.wing, 0.24, 0.05, dt);
          b.flap = 0; b.soft = 0;
        } else {
          b.soft = Math.min(1, b.soft + dt * 9); // (eased in after a glide, or on taking off)
          b.flap += dt * Math.PI * 2 * kind.beat * b.brisk * (0.85 + 0.3 * smooth(b.vy + 0.5)); if (b.flap > 1e4) b.flap -= Math.PI * 2 * 1591;
          b.wing += (wingbeat(b.flap) * 0.72 + 0.42 - b.wing) * (0.25 + 0.75 * b.soft);
        }
        const h0 = b.heading;
        if (Math.hypot(b.vx, b.vz) > 0.12) b.heading = steerYaw(b, b.heading, Math.atan2(b.vx, b.vz), 7, 60, dt);
        b.roll = follow(b.roll, clamp(-wrapAngle(b.heading - h0) / Math.max(dt, 1e-4) * 0.09, -0.6, 0.6), 0.09, dt);
        if (d < 0.07 && (tg.flower || tg.rest)) { b.state = 'perch'; b.glide = 0; b.timer = 3 + Math.random() * 9; b.sit = 0; b.bask = 0; b.baskT = 0.4 + Math.random(); b.yawV = 0; }
        else if ((d < 0.6 && !tg.flower && !tg.rest) || b.timer < 0) {
          b.timer = 4 + Math.random() * 6;
          if (!b.settling) this.pickTarget(b);
          else if (b.settleT > 0) { const tg2 = this.settleTarget(b); if (tg2) b.target = tg2; else b.settleT = 0; }
        }
      } else {
        // perched: it closes up as it lands; then opens to the sun and lies there, shuts, half opens, each for as long
        // as it likes, and creeps round to put its back to the light; folded shut for the night
        b.sit += dt;
        b.x = follow(b.x, b.target.x, 0.05, dt); b.y = follow(b.y, b.target.y, 0.05, dt); b.z = follow(b.z, b.target.z, 0.05, dt);
        if ((b.baskT -= dt) < 0) {
          const q = Math.random();
          b.bask = q < 0.5 ? 1 : q < 0.72 ? 0 : 0.35 + Math.random() * 0.4; b.baskT = 0.6 + Math.random() * (b.bask === 1 ? 3.6 : 1.4);
          b.faceT = Math.random() < 0.35 ? Math.atan2(-U.uSunDir.value.x, -U.uSunDir.value.z) + (Math.random() - 0.5) : b.heading + (Math.random() - 0.5) * 0.5;
        }
        if (b.faceT !== undefined && !b.settling) b.heading = steerYaw(b, b.heading, b.faceT, 1.2, 6, dt);
        const target = b.settling ? 1.45 : 1.42 - 1.3 * b.bask;
        // (shut in a snap, opened slowly)
        b.wing = follow(b.wing, target, b.settling ? 0.3 : target > b.wing ? 0.07 : 0.32, dt); b.roll = follow(b.roll, 0, 0.08, dt);
        b.vx = b.vy = b.vz = 0;
        if (b.settling) b.timer = Math.max(b.timer, 1);
        // the flower it sits on has gone over with the season: off to another
        else if (b.target && b.target.flower && flowerWilt(b.target.flower, season) > 0.5) b.timer = Math.min(b.timer, 0);
        if (b.timer < 0) { b.state = 'fly'; b.vy = 1.1; this.pickTarget(b); b.timer = 9; b.flap = 0; b.soft = 0; b.kickT = 0.15; b.veer = 0; b.dip = 0.8; }
      }
      // the body rocks against the beat, and leans into the way it is going
      const fly = b.state === 'fly', beat = fly && b.glide <= 0 ? wingbeat(b.flap) * b.soft : 0;
      b.pitch = follow(b.pitch, fly ? clamp(b.vy * 0.28, -0.45, 0.55) + 0.18 : 0, 0.07, dt);
      b.grp.position.set(b.x, b.y - beat * 0.008, b.z);
      b.grp.rotation.set(-b.pitch + beat * 0.14, b.heading, b.roll, 'YXZ');
    }
    this.draw();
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

// The four wings are one geometry, hinged in the vertex shader. aHinge: the root of this vertex's wing, and whether it
// is a hind one (0/1); aSide: left or right. aBeat: the angle of the fore pair, of the hind pair, how far they are
// swept forward at rest, and the fade; aKind: the species, and the size (they shrink away before the body does).
const dflyVertHead = /* glsl */`
attribute vec4 aHinge; attribute float aSide; attribute vec4 aBeat; attribute vec2 aKind;
varying vec2 vWuv; varying float vFade; varying float vWing;
vec3 dflyTurn(vec3 q){
  float hind = aHinge.w, a = mix(aBeat.x, aBeat.y, hind), y = aBeat.z * mix(0.32, 0.1, hind);
  q = vec3(q.x * cos(a), q.y + q.x * sin(a), q.z); // hinged up and down (the left wing is this mirrored)
  return vec3(q.x * cos(y) + q.z * sin(y), q.y, q.z * cos(y) - q.x * sin(y));
}
vec3 dflyPose(vec3 p){
  // the blade twists along its length as it beats, the trailing edge lagging
  p.y += p.z * p.x * 18.0 * mix(aBeat.x, aBeat.y, aHinge.w) * (1.0 - aBeat.z);
  vec3 q = dflyTurn(p) * aKind.y;
  q.x *= aSide;
  return q + aHinge.xyz;
}
`;
const dflyUv = 'vWuv = vec2(uv.x, (uv.y + 3.0 - (aKind.x * 2.0 + aHinge.w)) / 4.0); vFade = aBeat.w; vWing = 1.0;';
function dragonWings(count, scene) {
  const geos = [];
  const hinge = [], side = [];
  for (const [z, s, len, chord, hind] of [[0.017, 1, 0.043, 0.0088, 0], [0.017, -1, 0.043, 0.0088, 0], [0.0095, 1, 0.041, 0.0118, 1], [0.0095, -1, 0.041, 0.0118, 1]]) {
    const g = new THREE.PlaneGeometry(1, 1, 4, 1).translate(0.5, 0, 0).rotateX(-Math.PI / 2).scale(len, 1, chord).translate(0, 0, -chord * 0.42);
    for (let i = 0; i < g.attributes.position.count; i++) { hinge.push(0.0022 * s, 0.0052, z, hind); side.push(s); }
    geos.push(g);
  }
  const geo = mergeGeometries(geos);
  geo.setAttribute('aHinge', new THREE.Float32BufferAttribute(hinge, 4));
  geo.setAttribute('aSide', new THREE.Float32BufferAttribute(side, 1));
  // both species' fore and hind wings, one above the other in one texture
  const map = canvasTexture(256, 256, (g) => { g.clearRect(0, 0, 256, 256); DRAGONS.forEach((sp, k) => { for (const h of [0, 1]) { const t = dragonWingTexture(!!h, sp.amber, sp.tint); g.drawImage(t.image, 0, (k * 2 + h) * 64); t.dispose(); } }); });
  // They do write depth: without it the water, drawn later, ran right over them.
  // (every wing is a flat blade, so one pass draws what three's back-then-front pair would: TR-038)
  const mat = new THREE.MeshStandardMaterial({ transparent: true, side: THREE.DoubleSide, roughness: 0.18, metalness: 0.15, forceSinglePass: true });
  patchMaterial(mat, {
    uniforms: { tWings: { value: map } },
    vertexHead: dflyVertHead,
    fragmentHead: `${commonGLSL}\nuniform sampler2D tWings; varying vec2 vWuv; varying float vFade; varying float vWing;\n${filmGLSL}`,
    vertex: {
      beginnormal_vertex: `$
        { vec3 up = dflyTurn(vec3(0.0, 1.0, 0.0)) ; vec3 out1 = dflyTurn(vec3(1.0, 0.0, 0.0)); vec3 fwd = dflyTurn(vec3(0.0, 0.0, 1.0)); up = normalize(cross(fwd, out1)); up.x *= aSide; objectNormal = up; }`,
      begin_vertex: `vec3 transformed = dflyPose(position); ${dflyUv}`,
    },
    fragment: {
      map_fragment: 'diffuseColor *= texture2D(tWings, vWuv); diffuseColor.a *= vFade; if (diffuseColor.a < 0.01) discard;',
      lights_physical_pars_fragment: wingLight,
      // a membrane a wavelength or two thick: greens and magentas slide over it as it tilts, strongest edge-on and
      // where it throws the sun back
      aomap_fragment: /* glsl */`{
        float nv = clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0);
        vec3 film = wingFilm(nv, 0.35 * vWuv.x + 0.1 * sin(vWuv.x * 40.0) * vWuv.y);
        float fr = 0.12 + 0.88 * pow(1.0 - nv, 3.0);
        reflectedLight.directDiffuse *= mix(vec3(0.8), film * 1.25, 0.4);
        reflectedLight.directSpecular *= mix(vec3(1.0), film * 1.8, 0.7);
        reflectedLight.indirectSpecular += film * fr * reflectedLight.indirectDiffuse * 0.9;
        diffuseColor.a = min(1.0, diffuseColor.a * (1.0 + fr * 0.6));
      }`,
    },
  }, 'dfly-wing');
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
  patchMaterial(depth, {
    uniforms: { tWings: { value: map } },
    vertexHead: dflyVertHead,
    fragmentHead: 'uniform sampler2D tWings; varying vec2 vWuv; varying float vFade;',
    vertex: { begin_vertex: `vec3 transformed = dflyPose(position); ${dflyUv}` },
    // (mostly see-through: a thin shadow, not a solid one)
    fragment: { map_fragment: `if (texture2D(tWings, vWuv).a * vFade * 0.6 < ${DITHER}) discard;` },
  }, 'dfly-wing-depth');
  const im = instanced(geo, mat, count, { aBeat: 4, aKind: 2 }, scene);
  im.customDepthMaterial = depth; im.castShadow = true; im.name = 'dragonfly-wings'; im.count = 1;
  return im;
}
// the bodies: one instanced mesh for each species at each level of detail, fading by the same dither
function dragonBodies(count, scene) {
  const mat = critterMaterial({
    key: 'dfly', rough: 0.35, coat: 'shell',
    vertexHead: 'attribute float aFade; varying float vFade;', vertex: { begin_vertex: '$ vFade = aFade;' },
    fragment: { common: '$\nvarying float vFade;', clipping_planes_fragment: `$ if (vFade < 0.999 && ${DITHER} >= vFade) discard;` },
  });
  return DRAGONS.map((sp) => LOD_DETAIL.map((dd) => {
    const im = instanced(withDetail(dd, () => dragonBody(sp)), mat, count, { aFade: 1 }, scene);
    im.castShadow = true; im.count = 1; im.name = 'dragonfly-bodies';
    return im;
  }));
}

const D_CLEAR = 0.12, D_ROCK = 0.18; // over the ground, over a stone

export class Dragonflies {
  constructor(scene, ctx, count = 9) {
    this.ctx = ctx; this.list = [];
    flyRocks.index(ctx && ctx.water && ctx.water.rocks);
    const rng = this.rng = new RNG(1212);
    // each body at the three levels of detail (TR-037), and all the wings in one mesh
    this.bodies = dragonBodies(count, scene);
    this.wings = dragonWings(count, scene);
    this.picks = [];
    // dry reed stalks along the banks to perch on
    const stalkGeo = build([{ type: 'cyl', p: [0, 0.45, 0], s: [0.0028, 0.9, 0.0028], c: [0.3, 0.22, 0.12], seg: 5 }, { type: 'cyl', p: [0.012, 0.8, 0], s: [0.002, 0.12, 0.002], r: [0, 0, -0.35], c: [0.26, 0.19, 0.1], seg: 4 }]);
    const stalkMat = critterMaterial({ rough: 0.9, coat: 'hide' });
    // (they never move: all of them are merged into one mesh below, one draw instead of one each, TR-037)
    const stalks = new THREE.Group();
    for (let i = 0; i < count; i++) {
      const si = i % 2, sp = DRAGONS[si];
      const grp = new THREE.Object3D(); // its pose only (never in the scene): see draw()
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
        sp, si, grp, wing: 1, fore: 0, hind: 0, sweep: 0, x, z, y: waterLevel(z) + 0.6, vx: 0, vy: 0, vz: 0, home: { x, z }, target: { x, z, y: waterLevel(z) + 0.6 },
        timer: rng.range(0.5, 2), heading: 0, pitch: 0, seed: rng.range(0, 100), state: 'fly', perch: { tip, side: stalk.rotation.y }, toPerch: rng.range(6, 20), stalk, reed: null, face: rng.range(0, 6.28), faceT: 0, yawV: 0, ax: 0, dir: rng.chance(0.5) ? 1 : -1, lead: 0, sat: 0, ph: rng.range(0, 6), ...temper(rng),
        fade: 1, sleepT: 0, vh: 0, roll: 0,
        pick: { r: 0.4, label: sp.label, guide: sp.id, kind: 'dragonfly' },
      };
      d.reed = d.perch;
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
    lodLevel(d, px); // (sets d.lod)
    d.wing = farFade(px * 1.25, 4, 7);
  }
  draw() {
    const W = this.wings, WM = W.instanceMatrix.array, WB = W.geometry.attributes.aBeat.array, WK = W.geometry.attributes.aKind.array;
    let w = 0;
    for (const lods of this.bodies) for (const im of lods) im.count = 0;
    for (const d of this.list) {
      if (!d.grp.visible) continue;
      d.grp.updateMatrix();
      const im = this.bodies[d.si][d.lod || 0], n = im.count++;
      d.grp.matrix.toArray(im.instanceMatrix.array, n * 16);
      im.geometry.attributes.aFade.array[n] = d.fade;
      if (d.wing <= 0) continue;
      d.grp.matrix.toArray(WM, w * 16);
      WB[w * 4] = d.fore; WB[w * 4 + 1] = d.hind; WB[w * 4 + 2] = d.sweep; WB[w * 4 + 3] = d.fade;
      WK[w * 2] = d.si; WK[w * 2 + 1] = d.wing;
      w++;
    }
    for (const lods of this.bodies) for (const im of lods) flush(im, im.count);
    flush(W, w);
  }
  scare(x, z, r) { for (const d of this.list) if (Math.hypot(d.x - x, d.z - z) < r) { d.timer = 0; d.flee = 1; if (d.state !== 'fly') { d.state = 'fly'; d.vy = 1.2; } d.toPerch = 8 + Math.random() * 8; } }
  pickables() { return listPicks(this.list, this.picks, shown); }
  notice(x, z, r, k = 0.5) { for (const d of this.list) if (d.state === 'perch' && d.sleepT <= 0 && Math.hypot(d.x - x, d.z - z) * d.bold < r * 0.6 * k) d.timer = Math.min(d.timer, this.rng.range(0, 0.2)); }
  // where to sit this time: mostly its own reed; sometimes a sunny stone close to home, standing clear of the water
  choosePerch(d) {
    const L = flyRocks.list;
    d.perch = d.reed;
    if (!L || !this.rng.chance(0.35)) return;
    for (let k = 0; k < 40; k++) {
      const rk = L[this.rng.int(0, L.length - 1)];
      if (!rk.stream || rk.r < 0.15 || rk.moving) continue;
      const x = rk.cx ?? rk.x, z = rk.cz ?? rk.z;
      if (Math.hypot(x - d.home.x, z - d.home.z) > 9) continue;
      const y = flyRocks.top(x, z);
      if (y < waterLevel(z) + 0.05 || y > waterLevel(z) + 1.4 || this.list.some((o) => o !== d && Math.hypot(o.perch.tip.x - x, o.perch.tip.z - z) < 0.25)) continue;
      d.perch = { tip: { x, y, z }, side: 0, flat: true };
      return;
    }
  }
  // the landing spot on its stalk: meadowhawks sit on the tip; darners hang off the side of it, a little below
  perchSpot(d) {
    if (d.perch.flat) return { x: d.perch.tip.x, y: d.perch.tip.y + 0.0075 * d.sp.scale, z: d.perch.tip.z };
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
      d.grp.visible = d.fade > 0.004;
      if (d.fade <= 0) continue;
      this.lod(d);
      d.timer -= dt; d.toPerch -= dt;
      const darner = d.sp.id === 'darner';
      if (d.state === 'fly' && d.toPerch < 0) {
        d.state = 'land';
        if (want) d.perch = d.reed; else this.choosePerch(d);
        d.target = this.perchSpot(d);
      }
      if (d.state === 'fly' && d.timer < 0) {
        // on along its beat, a dart at a time, and back again at the end of it
        const r = d.flee ? 10 : 6;
        if (Math.abs(d.z - d.home.z) > r * 0.8) d.dir = Math.sign(d.home.z - d.z); else if (this.rng.chance(0.25)) d.dir = -d.dir;
        const z = clamp(d.z + d.dir * this.rng.range(0.6, d.flee ? 6 : 3.6), -BOUNDS, BOUNDS);
        const hw = streamHalfW(z);
        const x = streamCenter(z) + this.rng.range(-1.1, 1.1) * hw;
        // over the water, the bank or a stream boulder, never down inside one
        const g = Math.max(waterLevel(z), groundAt(x, z)), top = flyRocks.top(x, z);
        const base = top > g ? top + D_ROCK : g;
        d.target = top > g + 1.2 ? d.target : { x, z, y: base + this.rng.range(0.25, 1.3) };
        // (short stops mostly, and a long look now and then); it swings to face the way first, and is gone
        d.timer = this.rng.chance(0.3) ? this.rng.range(1.6, 3.4) : this.rng.range(0.55, 1.4);
        d.lead = 0.07; d.face = Math.atan2(d.target.x - d.x, d.target.z - d.z); d.faceT = this.rng.range(0.7, 1.2);
        d.flee = 0;
      }
      if (d.state === 'perch') {
        // perched: still, the odd twitch of the head and wings
        d.ax = 0; d.sat += dt; d.vx = d.vy = d.vz = 0;
        if (d.timer < 0) { d.state = 'fly'; d.timer = 0; d.toPerch = this.rng.chance(0.45) ? this.rng.range(1.2, 2.6) : this.rng.range(8, 24); d.vy = 0.9; } // (often just out after something, and straight back)
        // (a stone turned over under it)
        else if (d.perch.flat && Math.abs(flyRocks.top(d.x, d.z) - d.perch.tip.y) > 0.06) d.timer = 0;
      } else {
        const landing = d.state === 'land';
        // the meadowhawk sits with its thorax over the tip: keep its landing spot behind the tip as it turns
        if (landing && !darner && !d.perch.flat) { const back = 0.017 * d.sp.scale; d.target.x = d.perch.tip.x - Math.sin(d.heading) * back; d.target.z = d.perch.tip.z - Math.cos(d.heading) * back; }
        const dx = d.target.x - d.x, dy = d.target.y - d.y, dz = d.target.z - d.z;
        const dist = Math.hypot(dx, dy, dz);
        // critically damped spring toward target -> darting then hovering
        const k = landing ? 7 : 30, c = 2 * Math.sqrt(k), go = (d.lead -= dt) > 0 ? 0 : 1;
        let ax = dx * k * go - d.vx * c, ay = dy * k * go - d.vy * c, az = dz * k * go - d.vz * c;
        // it can only pull so hard: away like a shot, flat out across the middle, stopped dead at the far end
        const pull = Math.hypot(ax, ay, az), most = 24 * d.brisk, kk = pull > most ? most / pull : 1;
        ax *= kk; ay *= kk; az *= kk;
        const v = Math.hypot(d.vx, d.vz), vmax = 5.5; if (v > vmax) { ax -= d.vx * 6 * (1 - vmax / v); az -= d.vz * 6 * (1 - vmax / v); }
        d.vx += ax * dt; d.vy += ay * dt; d.vz += az * dt;
        d.ax = follow(d.ax, ax * Math.sin(d.heading) + az * Math.cos(d.heading), 0.05, dt); // (how hard it is pulling ahead)
        // the last few centimetres onto the stalk are exact; everywhere else, keep clear of the stones (TR-116)
        if (!landing || dist > 0.3) {
          if (steerClear(d, 0.35, D_ROCK, dt) && !landing) d.timer = Math.min(d.timer, 0.15);
        }
        const px = d.x, pz = d.z;
        d.x += d.vx * dt; d.y += d.vy * dt; d.z += d.vz * dt;
        if (!landing || dist > 0.3) keepClear(d, px, pz, flyRocks.top(d.x, d.z) > groundAt(d.x, d.z) ? D_ROCK : D_CLEAR);
        if (landing && dist < 0.012) {
          d.state = 'perch'; d.timer = this.rng.range(4, 14); d.sat = 0;
          d.x = d.target.x; d.y = d.target.y; d.z = d.target.z;
        }
      }
      const perched = d.state === 'perch';
      const sp = Math.hypot(d.vx, d.vz);
      // turn at a bounded rate (no single-frame snaps, TR-125); the darner swings round to hang along its stalk
      // as it comes in, and finishes the turn if it lands before it is square
      const hang = darner && !d.perch.flat && (perched || (d.state === 'land' && Math.hypot(d.target.x - d.x, d.target.z - d.z) < 0.5));
      if (hang) d.heading = steerYaw(d, d.heading, d.perch.side + Math.PI / 2, 5, 50, dt);
      else if (!perched) {
        // hanging in the air it holds its aim, then flicks round to a new one; on the move it looks where it goes
        d.faceT -= dt;
        if (sp > 0.9) d.face = Math.atan2(d.vx, d.vz);
        else if (d.faceT < 0 && d.state === 'fly') { d.faceT = this.rng.range(0.35, 1.5); d.face = d.heading + this.rng.range(-1.3, 1.3); }
        d.heading = steerYaw(d, d.heading, d.face, 13, 260, dt);
      }
      // the air moves it about a little as it hovers, each differently
      const q = t + d.beat, hov = perched ? 0 : smooth(1 - sp) * (d.state === 'land' ? clamp(Math.hypot(d.target.x - d.x, d.target.z - d.z) * 2, 0, 1) : 1);
      d.grp.position.set(d.x + hov * 0.018 * Math.sin(q * 2.3), d.y + hov * (0.016 * Math.sin(q * 3.7 * d.brisk) + 0.008 * Math.sin(q * 9.1)), d.z + hov * 0.018 * Math.sin(q * 1.9 + 2));
      // nose down as it pulls away, up as it brakes; perched on a reed the darner hangs nearly vertical (eased into)
      const pitchT = perched ? (hang ? -1.35 : -0.08) : clamp(d.ax * 0.028, -0.45, 0.5);
      d.pitch = perched || d.state === 'land' ? d.pitch + clamp(pitchT - d.pitch, -3.5 * dt, 3.5 * dt) : follow(d.pitch, pitchT, 0.05, dt);
      // it banks into a turn, and rolls back level as it comes out
      const turn = perched || !(dt > 0) ? 0 : clamp(wrapAngle(d.heading - d.vh) / dt * -0.12, -0.8, 0.8);
      d.vh = d.heading; d.roll = follow(d.roll, turn, 0.07, dt);
      d.grp.rotation.set(d.pitch, d.heading, d.roll, 'YXZ');
      if (perched) {
        // wings at rest: the meadowhawk sweeps them forward and down, the darner holds them flat out
        // (not all at once: held flat as it lands, then let down in a notch or two)
        const tw = Math.sin(t * 0.9 + d.seed) > 0.97 ? Math.sin(t * 40) * 0.08 : 0, n = darner ? 0 : smooth((d.sat - 0.5) / 0.15) * 0.5 + smooth((d.sat - 1.7) / 0.15) * 0.5;
        d.fore = d.hind = lerp(-0.02, -0.22, n) + tw; d.sweep = n;
      } else {
        // a blur of wingbeats; fore and hind pairs out of phase
        const ph = d.ph = (d.ph + dt * 2 * Math.PI * 27 * d.brisk) % (Math.PI * 2);
        d.fore = Math.sin(ph) * 0.6; d.hind = Math.sin(ph + Math.PI / 2) * 0.6; d.sweep = 0;
      }
    }
    this.draw();
  }
}
