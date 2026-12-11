// Tiny modeling kit: merge scaled/rotated primitives with vertex colours into one geometry.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { U, commonGLSL, patchMaterial } from '../core/env.js';

const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpE = new THREE.Euler();

function colorize(g, c) {
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c[0]; col[i * 3 + 1] = c[1]; col[i * 3 + 2] = c[2]; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

// ---- level of detail (TR-037) ----
// The same model code builds every level: withDetail() scales the resolution of what is built inside it. rad: the
// segments around a lofted body (keep it high while a coat's stripes still show), sub: the subdivisions along it,
// seg: the segments of the round primitives here. At 1 (the default) everything builds exactly as before.
const DETAIL = { rad: 1, sub: 1, seg: 1 };
export const detail = () => DETAIL;
export function withDetail(d, fn) {
  const old = { ...DETAIL };
  Object.assign(DETAIL, d);
  try { return fn(); } finally { Object.assign(DETAIL, old); }
}
// the detail of each level: 0 near (as modelled), 1 middle distance, 2 far (one merged mesh)
export const LOD_DETAIL = [{ rad: 1, sub: 1, seg: 1 }, { rad: 1, sub: 0.4, seg: 0.6 }, { rad: 0.34, sub: 0.25, seg: 0.4 }];

// parts: { type: 'sphere'|'cone'|'box'|'cyl'|custom geometry, p, s, r, c, seg }
export function build(parts) {
  const geos = parts.map((pt) => {
    let g;
    const seg = DETAIL.seg === 1 ? pt.seg || 12 : Math.max(pt.type === 'cyl' || pt.type === 'cone' ? 3 : 4, Math.round((pt.seg || 12) * DETAIL.seg));
    if (pt.geo) g = pt.geo.clone();
    else if (pt.type === 'cone') g = new THREE.ConeGeometry(1, 1, seg, 1);
    else if (pt.type === 'box') g = new THREE.BoxGeometry(1, 1, 1);
    else if (pt.type === 'cyl') g = new THREE.CylinderGeometry(pt.rt ?? 1, pt.rb ?? 1, 1, seg, 1);
    else g = new THREE.SphereGeometry(1, seg, Math.max(DETAIL.seg === 1 ? 6 : 3, seg * 0.75));
    g = g.index ? g.toNonIndexed() : g;
    const keepCol = !pt.c && g.attributes.color;
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal'].includes(k) && !(keepCol && k === 'color')) g.deleteAttribute(k);
    const s = pt.s || [1, 1, 1];
    tmpE.set(...(pt.r || [0, 0, 0]));
    tmpQ.setFromEuler(tmpE);
    tmpM.compose(new THREE.Vector3(...(pt.p || [0, 0, 0])), tmpQ, new THREE.Vector3(...s));
    g.applyMatrix4(tmpM);
    if (!keepCol) colorize(g, pt.c || [1, 1, 1]);
    return g;
  });
  const m = mergeGeometries(geos, false);
  m.computeBoundingSphere();
  return m;
}

// Bake a posed hierarchy into one geometry in root's own frame: every mesh under root that keep(mesh) accepts, with
// its transform relative to root applied (build() geometry: position, normal and colour, unindexed). The legs, tail
// and throat at rest go into one mesh with the body this way, for the still and far levels (one draw, not six).
const _inv = new THREE.Matrix4(), _rel = new THREE.Matrix4();
export function bake(root, keep = () => true) {
  root.updateMatrixWorld(true);
  _inv.copy(root.matrixWorld).invert();
  const geos = [];
  root.traverse((o) => {
    if (!o.isMesh || !keep(o)) return;
    const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    g.applyMatrix4(_rel.multiplyMatrices(_inv, o.matrixWorld));
    geos.push(g);
  });
  const m = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  m.computeBoundingSphere();
  return m;
}

// How big the camera sees something `size` metres long at (x, y, z): pixels on a 1080-line view, counted down on
// the Low tier (it renders fewer pixels, and is meant to be cheaper) so it falls to the cheaper levels sooner.
const TIER = { Low: 0.6, High: 1, Ultra: 1.25 };
export function screenPx(x, y, z, size) {
  const app = globalThis.__riffle, cam = app && app.camera;
  if (!cam) return Infinity;
  const p = cam.position, d = Math.max(0.05, Math.hypot(x - p.x, y - p.y, z - p.z));
  return size / d * 540 / Math.tan(cam.fov * Math.PI / 360) * (cam.zoom || 1) * (TIER[app.quality && app.quality.name] ?? 1);
}
// the Low tier: its shadow map is coarser, so a small animal at the far level casts nothing that would show in it
export const lowTier = () => (globalThis.__riffle && globalThis.__riffle.quality && globalThis.__riffle.quality.name) === 'Low';
// the level for something px pixels long: 0 (as modelled) from LOD_PX[0] up, 1 from LOD_PX[1], else 2. o.lod keeps
// the level; a step to the next one waits until px is 12% past the line, so nothing flickers on it
export const LOD_PX = [70, 20];
export function lodLevel(o, px) {
  let L = px >= LOD_PX[0] ? 0 : px >= LOD_PX[1] ? 1 : 2;
  const cur = o.lod;
  if (cur !== undefined && Math.abs(L - cur) === 1) {
    const th = LOD_PX[Math.min(L, cur)];
    if (L > cur ? px > th / 1.12 : px < th * 1.12) L = cur;
  }
  o.lod = L;
  return L;
}
// past seeing: 1 above hi pixels, 0 below lo, eased between (a few pixels across, so it thins away, never pops)
export function farFade(px, lo = 1.5, hi = 3) {
  const t = px <= lo ? 0 : px >= hi ? 1 : (px - lo) / (hi - lo);
  return t * t * (3 - 2 * t);
}

export function critterMaterial(opts = {}) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: opts.rough ?? 0.7, metalness: 0, side: opts.side || THREE.FrontSide, transparent: !!opts.transparent, opacity: opts.opacity ?? 1 });
  if (opts.snowFree !== false) {
    patchMaterial(mat, {
      fragmentHead: commonGLSL,
      fragment: opts.fragment || {},
      vertexHead: opts.vertexHead || '',
      vertex: opts.vertex || {},
      uniforms: opts.uniforms || {},
    }, opts.fragment || opts.vertex ? (opts.key || 'critter-x') : 'critter');
  }
  return mat;
}

// Flat wing / fin shape from 2D outline points (x,y), in XY plane
export function shapeGeo(points, holes = []) {
  const sh = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
  const g = new THREE.ShapeGeometry(sh);
  return g;
}

export function lerpAngle(a, b, t) {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}
export function angleDiff(a, b) {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}
