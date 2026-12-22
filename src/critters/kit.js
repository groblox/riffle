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

// The pick records of a system's animals for the pointer, set to where they are now (raised by `up`), refilled into the
// same array every time: the pointer asks on every frame. `ok` leaves out the ones that can't be picked just now.
export function listPicks(list, out, ok = null, up = 0) {
  let n = 0;
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (ok && !ok(o)) continue;
    o.pick.x = o.x; o.pick.y = typeof up === 'function' ? up(o) : o.y + up; o.pick.z = o.z;
    out[n++] = o.pick;
  }
  out.length = n;
  return out;
}

// ---- coats ----
// What an animal wears, as light meets it. Fur and down are a soft pile, not a hard skin: the light creeps a little
// round past the terminator (wrap), a low sun behind stands in the guard hairs along the outline (rim), and the coat
// is streaked along the body, nose to tail, by hairs or feather edges (grain: a streak's width in the model's metres,
// and how strong). Scales and skins get a tighter grain and no pile. film: the oily blue-violet of a raven's back.
// Eyes and noses (the near-black parts) stay wet and take a highlight, unless the animal is black all over (wet: 0).
export const COATS = {
  fur: { wrap: 0.32, rim: 0.55, grain: 0.0032, streak: 0.3, stretch: 7 },
  hide: { wrap: 0.26, rim: 0.6, grain: 0.011, streak: 0.2, stretch: 5 },
  down: { wrap: 0.28, rim: 0.4, grain: 0.0055, streak: 0.24, stretch: 2.4 },
  plume: { wrap: 0.28, rim: 0.4, grain: 0.012, streak: 0.18, stretch: 5 },
  raven: { wrap: 0.12, rim: 0.3, grain: 0.02, streak: 0.4, stretch: 3, film: 1, wet: 0 },
  scales: { wrap: 0.08, rim: 0.12, grain: 0.0016, streak: 0.34, stretch: 1.5 },
  skin: { wrap: 0.2, rim: 0.1, grain: 0.0026, streak: 0.18, stretch: 1.2 },
  shell: { wrap: 0.05, rim: 0.05, grain: 0.0012, streak: 0.14, stretch: 1 },
};
const coatHead = /* glsl */`
varying vec3 vCoatP;
uniform vec4 uCoat, uCoat2; // wrap, rim, 1 / grain, streak; stretch, film, wet
float coatHash(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float coatNoise(vec3 p){
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(coatHash(i), coatHash(i + vec3(1, 0, 0)), f.x), mix(coatHash(i + vec3(0, 1, 0)), coatHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(coatHash(i + vec3(0, 0, 1)), coatHash(i + vec3(1, 0, 1)), f.x), mix(coatHash(i + vec3(0, 1, 1)), coatHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
`;
const coatFragment = {
  color_fragment: /* glsl */`$
    float coatWet = 0.0;
    {
      vec3 cp = vCoatP * uCoat.z; cp.z /= uCoat2.x;
      float cw = fwidth(cp.x) + fwidth(cp.y) + fwidth(cp.z);
      float see = clamp(1.3 - cw, 0.0, 1.0); // gone before the streaks are finer than the pixels
      if (see > 0.0) {
        float g = coatNoise(cp) * 0.65 + coatNoise(cp * 2.3 + 7.0) * 0.35;
        diffuseColor.rgb *= 1.0 + (g - 0.5) * 2.0 * uCoat.w * see;
      }
      float mx = max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b));
      coatWet = uCoat2.z * (1.0 - smoothstep(0.018, 0.034, mx));
    }`,
  roughnessmap_fragment: '$ roughnessFactor = mix(roughnessFactor, 0.12, coatWet);',
  lights_physical_pars_fragment: /* glsl */`$
    void RE_Direct_Coat( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
      RE_Direct_Physical( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
      float nl = dot(geometryNormal, directLight.direction), w = uCoat.x;
      float wrap = max(0.0, (nl + w) / ((1.0 + w) * (1.0 + w))) - max(nl, 0.0) / (1.0 + w) * 1.0;
      float nv = clamp(dot(geometryNormal, geometryViewDir), 0.0, 1.0);
      float back = clamp(0.5 - 0.5 * dot(geometryViewDir, directLight.direction), 0.0, 1.0);
      float rim = pow(1.0 - nv, 3.0) * back * back * smoothstep(-0.35, 0.35, nl) * uCoat.y;
      reflectedLight.directDiffuse += directLight.color * (max(wrap, 0.0) * RECIPROCAL_PI * material.diffuseColor + rim * (material.diffuseColor * 0.8 + 0.03));
      if (uCoat2.y > 0.0) {
        float nh = clamp(dot(geometryNormal, normalize(geometryViewDir + directLight.direction)), 0.0, 1.0);
        vec3 film = mix(vec3(0.30, 0.16, 0.75), vec3(0.08, 0.42, 0.62), smoothstep(0.35, 0.95, nv));
        reflectedLight.directSpecular += film * pow(nh, 7.0) * max(nl, 0.0) * directLight.color * 0.05 * uCoat2.y;
      }
    }
    #undef RE_Direct
    #define RE_Direct RE_Direct_Coat
  `,
};
// add each chunk of b to a's (a's own first); '$' stands for three's chunk, once
function addHooks(a, b) {
  const out = { ...a };
  for (const k in b) out[k] = out[k] ? out[k] + '\n' + b[k].replace('$', '') : b[k];
  return out;
}

// Shade from a cliff, a tree or a canyon wall falls on the animals too. The shadow is looked up SHADE_REACH metres
// nearer the sun than the skin, past the animal itself: the map is far too coarse for a small body to shade itself.
const SHADE_REACH = 1.2;
const shadeVertex = /* glsl */`$
    #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
      for (int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i++) vDirectionalShadowCoord[i] = directionalShadowMatrix[i] * vec4(worldPosition.xyz + uSunDir * ${SHADE_REACH.toFixed(2)}, 1.0);
    #endif`;
// once every animal is built: the ones that wear a coat take the shade
export function takeShade(scene) { scene.traverse((o) => { if (o.isMesh && o.material.userData?.coat) o.receiveShadow = true; }); }

export function critterMaterial(opts = {}) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: opts.rough ?? 0.7, metalness: 0, side: opts.side || THREE.FrontSide, transparent: !!opts.transparent, opacity: opts.opacity ?? 1 });
  const c = COATS[opts.coat || 'fur'];
  mat.userData.coat = opts.coat || 'fur';
  patchMaterial(mat, {
    fragmentHead: commonGLSL + coatHead,
    fragment: addHooks(coatFragment, opts.fragment || {}),
    vertexHead: 'varying vec3 vCoatP;\nuniform vec3 uSunDir;\n' + (opts.vertexHead || ''),
    vertex: addHooks({ begin_vertex: '$ vCoatP = position;', shadowmap_vertex: shadeVertex }, opts.vertex || {}),
    uniforms: {
      uCoat: { value: new THREE.Vector4(c.wrap, c.rim, 1 / (c.grain * (opts.grain || 1)), c.streak) },
      uCoat2: { value: new THREE.Vector4(c.stretch, c.film || 0, c.wet ?? 1, 0) },
      ...(opts.uniforms || {}),
    },
  }, opts.fragment || opts.vertex ? (opts.key || 'critter-x') : 'critter');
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
