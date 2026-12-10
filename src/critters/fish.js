// Trout (rainbow, brown, cutthroat, brook) and mountain whitefish. Hold in the current facing upstream, cruise their pool,
// dart from disturbances and sip insects from the surface.
import * as THREE from 'three';
import { RNG, clamp } from '../noise.js';
import { flowAt, waterLevel, waterDepthAt, groundAt, isWater, streamCenter, streamHalfW, streamSlope, BOUNDS } from '../world/shape.js';
import { rockTopAt } from '../world/rocks.js';
import { U, commonGLSL, patchMaterial } from '../core/env.js';
import { lerpAngle } from './kit.js';
import { splashFx } from '../fx/particles.js';

// A trout: blunt head, deepest just behind it, a slim wrist before a broad, slightly forked tail; dorsal,
// adipose, anal, paired pelvic and pectoral fins. aFin is 0 on the body, 1 + (0 at the fin's root .. 1 at
// its edge) on a fin, so the shader can colour fins and their margins.
function fishGeometry() {
  const pos = [], fin = [], idx = [];
  // depth profile from the tail's root (t = 0) to the snout (t = 1): [t, half-height, half-width, centre y]
  const prof = [[0, 0.032, 0.012, 0.004], [0.12, 0.036, 0.015, 0.002], [0.3, 0.074, 0.034, -0.002], [0.5, 0.1, 0.05, -0.004], [0.64, 0.106, 0.055, -0.004],
    [0.78, 0.094, 0.053, -0.002], [0.88, 0.074, 0.045, 0.0], [0.95, 0.05, 0.033, 0.0], [1.0, 0.018, 0.013, -0.004]];
  const at = (t, k) => {
    let i = 0; while (i < prof.length - 2 && prof[i + 1][0] < t) i++;
    const p0 = prof[i], p1 = prof[i + 1], u = clamp((t - p0[0]) / (p1[0] - p0[0]), 0, 1), e = u * u * (3 - 2 * u);
    return p0[k] + (p1[k] - p0[k]) * e;
  };
  const R = 30, S = 18;
  for (let i = 0; i <= R; i++) {
    const t = i / R, z = t - 0.5 + (t > 0.96 ? 0 : 0);
    const h = at(t, 1), w = at(t, 2), cy = at(t, 3);
    for (let s = 0; s < S; s++) {
      const a = s / S * Math.PI * 2, sn = Math.sin(a), cs = Math.cos(a);
      // a slightly keeled back and a fuller belly
      const hh = h * (sn > 0 ? 1.0 : 0.95);
      pos.push(cs * w * (1 - 0.12 * Math.max(0, sn) ** 4), cy + sn * hh, z);
      fin.push(0);
    }
  }
  for (let i = 0; i < R; i++) for (let s = 0; s < S; s++) {
    const a = i * S + s, b = i * S + (s + 1) % S, c = a + S, d = b + S;
    idx.push(a, b, c, b, d, c);
  }
  // snout and tail-root caps
  const tip = pos.length / 3; pos.push(0, -0.004, 0.512); fin.push(0);
  for (let s = 0; s < S; s++) idx.push(R * S + s, R * S + (s + 1) % S, tip);
  const root = pos.length / 3; pos.push(0, 0.004, -0.505); fin.push(0);
  for (let s = 0; s < S; s++) idx.push((s + 1) % S, s, root);
  // fins: a strip from a root line to an outer edge (both as point lists), double sided
  const fan = (rootPts, edgePts) => {
    const n = rootPts.length, b = pos.length / 3;
    for (let k = 0; k < n; k++) {
      for (let j = 0; j <= 3; j++) {
        const f = j / 3, r = rootPts[k], e = edgePts[k];
        pos.push(r[0] + (e[0] - r[0]) * f, r[1] + (e[1] - r[1]) * f, r[2] + (e[2] - r[2]) * f);
        fin.push(1 + f);
      }
    }
    for (let k = 0; k < n - 1; k++) for (let j = 0; j < 3; j++) {
      const a = b + k * 4 + j, c = a + 4;
      idx.push(a, c, a + 1, a + 1, c, c + 1);
    }
  };
  const line = (p0, p1, n) => Array.from({ length: n }, (_, k) => p0.map((v, i) => v + (p1[i] - v) * k / (n - 1)));
  // the tail: a broad fan, the fork shallow
  const tailEdge = [[0, 0.142, -0.67], [0, 0.1, -0.645], [0, 0.05, -0.62], [0, 0.0, -0.61], [0, -0.05, -0.62], [0, -0.1, -0.645], [0, -0.142, -0.67]];
  fan(line([0, 0.03, -0.48], [0, -0.026, -0.48], 7), tailEdge);
  // dorsal: tall at the front, sloping back
  fan(line([0, 0.098, 0.1], [0, 0.084, -0.08], 6), [[0, 0.2, 0.06], [0, 0.198, 0.03], [0, 0.185, 0.0], [0, 0.16, -0.035], [0, 0.13, -0.07], [0, 0.095, -0.1]]);
  // the adipose fin, a small fleshy flap
  fan(line([0, 0.056, -0.27], [0, 0.046, -0.33], 4), [[0, 0.07, -0.275], [0, 0.088, -0.3], [0, 0.084, -0.325], [0, 0.05, -0.345]]);
  // anal
  fan(line([0, -0.07, -0.16], [0, -0.05, -0.27], 5), [[0, -0.14, -0.18], [0, -0.14, -0.21], [0, -0.125, -0.24], [0, -0.1, -0.27], [0, -0.06, -0.29]]);
  for (const sd of [1, -1]) {
    // pelvic fins under the belly, pectorals low behind the gill cover, swept back
    fan(line([sd * 0.022, -0.092, -0.0], [sd * 0.02, -0.088, -0.06], 4), [[sd * 0.045, -0.14, -0.04], [sd * 0.05, -0.14, -0.07], [sd * 0.045, -0.128, -0.095], [sd * 0.025, -0.1, -0.09]]);
    fan(line([sd * 0.046, -0.05, 0.3], [sd * 0.044, -0.064, 0.26], 4), [[sd * 0.1, -0.075, 0.24], [sd * 0.12, -0.092, 0.19], [sd * 0.105, -0.1, 0.16], [sd * 0.06, -0.085, 0.17]]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aFin', new THREE.Float32BufferAttribute(fin, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

function fishMaterial(species) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.38, metalness: 0.1, side: THREE.DoubleSide });
  const uniforms = { uAmp: { value: 0.05 }, uFreq: { value: 9 }, uPhase: { value: Math.random() * 10 }, uSpecies: { value: species } };
  patchMaterial(mat, {
    uniforms,
    vertexHead: `${commonGLSL}\nuniform float uAmp, uFreq, uPhase; attribute float aFin; varying vec3 vObj; varying float vFin;`,
    fragmentHead: `${commonGLSL}\nuniform float uSpecies; varying vec3 vObj; varying float vFin;`,
    vertex: {
      begin_vertex: `$
        float ft = clamp(position.z + 0.5, 0.0, 1.0);
        float sw = sin(ft * 6.5 - uPhase);
        transformed.x += sw * uAmp * pow(1.0 - ft, 1.5);
        transformed.x += sin(uPhase * 0.5) * uAmp * 0.15;
        vObj = position; vFin = aFin;`,
    },
    fragment: {
      map_fragment: /* glsl */`
        vec3 o = vObj;
        float t = o.z + 0.5;
        float up = clamp(o.y / 0.12, -1.0, 1.0);
        float spots = smoothstep(0.62, 0.7, texture2D(uNoise, o.zy * vec2(2.2, 3.0) + o.x * 0.5 + uSpecies).a + texture2D(uNoise, o.zy * 5.0).b * 0.2);
        vec3 back, side, belly, stripe; float stripeW;
        vec3 spotCol = vec3(0.04, 0.03, 0.02); float spotK = 0.85;
        if (uSpecies < 0.5) {          // rainbow
          back = vec3(0.12, 0.15, 0.08); side = vec3(0.6, 0.6, 0.55); belly = vec3(0.85, 0.85, 0.8);
          stripe = vec3(0.8, 0.28, 0.35); stripeW = 0.75;
        } else if (uSpecies < 1.5) {   // brown
          back = vec3(0.2, 0.14, 0.05); side = vec3(0.55, 0.4, 0.16); belly = vec3(0.8, 0.7, 0.4);
          stripe = vec3(0.6, 0.38, 0.12); stripeW = 0.2;
        } else if (uSpecies < 2.5) {   // cutthroat
          back = vec3(0.16, 0.16, 0.06); side = vec3(0.6, 0.52, 0.3); belly = vec3(0.85, 0.75, 0.6);
          stripe = vec3(0.75, 0.4, 0.3); stripeW = 0.4;
        } else if (uSpecies < 3.5) {   // brook: dark olive with pale worm-tracks, orange belly
          back = vec3(0.1, 0.13, 0.07); side = vec3(0.32, 0.36, 0.2); belly = vec3(0.86, 0.46, 0.16);
          stripe = vec3(0.5, 0.42, 0.22); stripeW = 0.15; spotCol = vec3(0.72, 0.7, 0.45); spotK = 0.7;
        } else {                        // whitefish: plain silver under a bronze-grey back
          back = vec3(0.22, 0.22, 0.18); side = vec3(0.68, 0.68, 0.64); belly = vec3(0.88, 0.88, 0.85);
          stripe = side; stripeW = 0.0; spotK = 0.0;
        }
        vec3 col = mix(belly, side, smoothstep(-0.75, -0.15, up));
        col = mix(col, back, smoothstep(0.05, 0.65, up));
        col = mix(col, stripe, exp(-pow(up * 3.2, 2.0)) * stripeW * smoothstep(0.08, 0.3, t));
        float spotZone = abs(uSpecies - 2.0) < 0.5 ? smoothstep(0.7, 0.2, t) : 1.0;
        col = mix(col, spotCol, spots * smoothstep(-0.3, 0.3, up) * spotZone * spotK);
        if ((uSpecies > 0.5 && uSpecies < 1.5) || abs(uSpecies - 3.0) < 0.5) {
          float red = smoothstep(0.7, 0.76, texture2D(uNoise, o.zy * 3.7 + 0.5).a);
          col = mix(col, vec3(0.75, 0.15, 0.08), red * smoothstep(0.4, -0.2, abs(up)) * 0.9);
        }
        if (abs(uSpecies - 2.0) < 0.5) { // throat slash
          col = mix(col, vec3(0.9, 0.25, 0.1), smoothstep(0.85, 0.92, t) * smoothstep(-0.3, -0.75, up));
        }
        // the eye: a dark pupil in a bronze ring; the gill cover's curved edge
        float eyeD = length(vec2(o.z - 0.425, o.y - 0.022));
        float eyeSide = smoothstep(0.012, 0.03, abs(o.x));
        col = mix(col, vec3(0.42, 0.33, 0.16), smoothstep(0.027, 0.022, eyeD) * eyeSide);
        col = mix(col, vec3(0.01), smoothstep(0.017, 0.013, eyeD) * eyeSide);
        float gill = exp(-pow((o.z - 0.335 + 2.2 * o.y * o.y) / 0.007, 2.0)) * smoothstep(0.085, 0.04, abs(o.y + 0.005));
        col *= 1.0 - gill * 0.35;
        if (uSpecies < 0.5) col = mix(col, vec3(0.75, 0.35, 0.38), smoothstep(0.3, 0.36, o.z) * smoothstep(0.42, 0.36, o.z) * exp(-pow((o.y + 0.01) * 18.0, 2.0)) * 0.6); // rosy cheek
        if (vFin > 0.5) {
          // fins: a darker, translucent-looking version of the flank, spotted on tail and dorsal for the
          // spotted trout; the brook trout's lower fins orange with a white leading margin
          float fe = vFin - 1.0;
          vec3 fc = mix(side, back, 0.55) * 0.8;
          fc = mix(fc, spotCol, spots * spotK * step(0.0, o.y) * (uSpecies > 3.5 ? 0.0 : 0.8));
          if (abs(uSpecies - 3.0) < 0.5 && o.y < -0.04) fc = mix(mix(vec3(0.75, 0.28, 0.08), vec3(0.04), smoothstep(0.55, 0.75, fe)), vec3(0.9), smoothstep(0.8, 0.95, fe));
          if (abs(uSpecies - 2.0) < 0.5 && o.y < -0.04) fc = mix(fc, vec3(0.65, 0.4, 0.2), 0.5);
          col = fc;
        }
        diffuseColor.rgb = col;
      `,
    },
  }, 'fish');
  mat.userData.u = uniforms;
  return mat;
}

const SPECIES = [
  { id: 'rainbow', label: 'Rainbow Trout' },
  { id: 'brown', label: 'Brown Trout' },
  { id: 'cutthroat', label: 'Cutthroat Trout' },
  { id: 'brook', label: 'Brook Trout' },
  { id: 'whitefish', label: 'Mountain Whitefish' },
];

const ROCK_CELL = 4;
const rockCellKey = (cx, cz) => ((cx + 1024) << 12) | (cz + 1024);

export class Fishes {
  constructor(scene, ctx, count = 24) {
    this.ctx = ctx;
    this.rng = new RNG(808);
    this.list = [];
    this.rockGrid = new Map();
    this.buildRockGrid(ctx?.water?.rocks || []);
    const geo = fishGeometry();
    const rng = this.rng;
    let tries = 0;
    while (this.list.length < count && tries++ < 8000) {
      // favour pools
      const zr = rng.next();
      const z = zr < 0.35 ? rng.range(-34, -20) : zr < 0.6 ? rng.range(55, 82) : rng.range(-BOUNDS, BOUNDS);
      const hw = streamHalfW(z);
      const lat = rng.range(-0.6, 0.6) * hw;
      const x = streamCenter(z) + lat * Math.sqrt(1 + streamSlope(z) ** 2);
      const depth = waterDepthAt(x, z);
      if (depth < 0.5) continue;
      const y0 = waterLevel(z) - clamp(depth * 0.55, 0.22, 0.45);
      if (!this.rockClear(x, z, y0, 0.55) || !this.fishClear(x, z, y0, Math.PI, 0.55)) continue;
      const minGap = tries < 3000 ? 1.5 : tries < 5500 ? 0.9 : 0.5;
      let crowded = false;
      for (let i = 0; i < this.list.length; i++) {
        const o = this.list[i];
        if (Math.hypot(o.home.x - x, o.home.z - z) < minGap) { crowded = true; break; }
      }
      if (crowded) continue;
      const r = rng.next(), sp = r < 0.13 ? 2 : r < 0.36 ? 1 : r < 0.5 ? 3 : r < 0.62 ? 4 : 0;
      const mat = fishMaterial(sp);
      const mesh = new THREE.Mesh(geo, mat);
      const L = rng.range(0.26, 0.48) * (sp === 1 ? 1.15 : sp === 3 ? 0.85 : 1);
      mesh.scale.setScalar(L);
      mesh.castShadow = false; mesh.receiveShadow = true;
      scene.add(mesh);
      const f = {
        mesh, mat, x, z, y: y0, home: { x, z }, heading: Math.PI, swim: 0, state: 'hold', timer: rng.range(1, 5),
        target: { x, z }, len: L, species: sp, vy: 0, pitch: 0, nextRise: rng.range(8, 40), nextJump: rng.range(100, 400), flee: 0,
        pick: { r: Math.max(0.35, L), label: SPECIES[sp].label, guide: SPECIES[sp].id, kind: 'fish', sys: this },
      };
      f.pick.obj = f;
      this.list.push(f);
    }
    this.flow = { x: 0, z: 0 };
    this._av = { x: 0, z: 0 };
    this._push = { x: 0, z: 0, hit: false };
  }

  buildRockGrid(rocks) {
    const grid = this.rockGrid;
    grid.clear();
    for (let i = 0; i < rocks.length; i++) {
      const rk = rocks[i];
      const cx = rk.cx ?? rk.x, cz = rk.cz ?? rk.z;
      const R = Math.max(rk.r, rk.r * (rk.zs || 1));
      const hw = streamHalfW(cz), k = Math.sqrt(1 + streamSlope(cz) ** 2);
      if (Math.abs(cx - streamCenter(cz)) > (hw + R + 5) * k) continue;
      if (rk.y > waterLevel(cz) + 0.5) continue;
      const pad = R * 1.15 + 1.4;
      const x0 = Math.floor((cx - pad) / ROCK_CELL), x1 = Math.floor((cx + pad) / ROCK_CELL);
      const z0 = Math.floor((cz - pad) / ROCK_CELL), z1 = Math.floor((cz + pad) / ROCK_CELL);
      for (let gx = x0; gx <= x1; gx++) for (let gz = z0; gz <= z1; gz++) {
        const key = rockCellKey(gx, gz);
        let bucket = grid.get(key);
        if (!bucket) { bucket = []; grid.set(key, bucket); }
        bucket.push(rk);
      }
    }
  }

  rocksAt(x, z) {
    return this.rockGrid.get(rockCellKey(Math.floor(x / ROCK_CELL), Math.floor(z / ROCK_CELL)));
  }

  rockTop(x, z, pad = 0) {
    const L = this.rocksAt(x, z);
    if (!L) return -Infinity;
    let mx = -Infinity;
    for (let i = 0; i < L.length; i++) {
      const rk = L[i];
      if (rk.moving) continue;
      const cx = rk.cx ?? rk.x, cz = rk.cz ?? rk.z;
      const R = Math.max(rk.r, rk.r * (rk.zs || 1)) * 1.15 + pad;
      const dx = x - cx, dz = z - cz;
      if (dx * dx + dz * dz > R * R) continue;
      const t = rockTopAt(rk, x, z);
      if (t > mx) mx = t;
    }
    return mx;
  }

  rockClear(x, z, y, pad = 0.12) {
    const L = this.rocksAt(x, z);
    if (!L) return true;
    for (let i = 0; i < L.length; i++) {
      const rk = L[i];
      if (rk.moving) continue;
      if (rk.y + rk.h < y - 0.1) continue;
      const cx = rk.cx ?? rk.x, cz = rk.cz ?? rk.z;
      const R = Math.max(rk.r, rk.r * (rk.zs || 1));
      const dx = x - cx, dz = z - cz, d2 = dx * dx + dz * dz;
      const reach = R * 1.12 + pad;
      if (d2 >= reach * reach) continue;
      if (rockTopAt(rk, x, z) > y - 0.08) return false;
      if (pad > 0) {
        const d = Math.sqrt(d2) || 1e-4;
        const step = Math.min(pad, d);
        if (rockTopAt(rk, x - (dx / d) * step, z - (dz / d) * step) > y - 0.08) return false;
      }
    }
    return true;
  }

  fishClear(x, z, y, heading, len) {
    const fx = Math.sin(heading), fz = Math.cos(heading);
    const nx = x + fx * len * 0.54, nz = z + fz * len * 0.54;
    const tx = x - fx * len * 0.48, tz = z - fz * len * 0.48;
    if (!this.rockClear(x, z, y, 0.12)) return false;
    if (!this.rockClear(nx, nz, y, 0.1)) return false;
    if (!this.rockClear(tx, tz, y, 0.06)) return false;
    return true;
  }

  rockAvoidance(x, z, y, fx, fz, len, out) {
    const L = this.rocksAt(x, z);
    let ax = 0, az = 0;
    if (L) {
      for (let i = 0; i < L.length; i++) {
        const rk = L[i];
        if (rk.moving) continue;
        if (rk.y + rk.h < y - 0.12) continue;
        const cx = rk.cx ?? rk.x, cz = rk.cz ?? rk.z;
        const R = Math.max(rk.r, rk.r * (rk.zs || 1));
        const infl = R * 1.08 + len * 0.65 + 0.65;
        const dx = x - cx, dz = z - cz, d2 = dx * dx + dz * dz;
        if (d2 >= infl * infl) continue;
        const d = Math.sqrt(d2) || 1e-4;
        const ux = dx / d, uz = dz / d;
        const ahead = -(fx * ux + fz * uz); // positive when swimming toward rock
        const tight = d < R * 1.05 + len * 0.55 + 0.22;
        if (ahead < -0.3 && !tight) continue;
        const w = clamp((infl - d) / Math.max(0.25, infl - R * 0.85), 0, 1.8);
        // steer radially out plus smoothly tangent around the rock's nearer open side
        const cross = fx * (-uz) - fz * (-ux); // >0 rock on left -> turn right
        const sgn = cross >= 0 ? 1 : -1;
        const tx = -uz * sgn, tz = ux * sgn;
        const radW = tight ? 1.35 : 0.7;
        ax += (ux * radW + tx * 0.85) * w;
        az += (uz * radW + tz * 0.85) * w;
      }
    }
    out.x = ax; out.z = az;
    return out;
  }

  pushOutOfRocks(x, z, y, fx, fz, len, maxStep, out) {
    const L = this.rocksAt(x, z);
    let px = 0, pz = 0, hit = false;
    if (L) {
      const noseX = x + fx * len * 0.54, noseZ = z + fz * len * 0.54;
      const tailX = x - fx * len * 0.48, tailZ = z - fz * len * 0.48;
      for (let i = 0; i < L.length; i++) {
        const rk = L[i];
        if (rk.moving) continue;
        if (rk.y + rk.h < y - 0.1) continue;
        const cx = rk.cx ?? rk.x, cz = rk.cz ?? rk.z;
        const R = Math.max(rk.r, rk.r * (rk.zs || 1));
        const pad = len * 0.56 + 0.14;
        const dx = x - cx, dz = z - cz, d2 = dx * dx + dz * dz;
        const reach = R * 1.15 + pad;
        if (d2 >= reach * reach) continue;
        const d = Math.sqrt(d2) || 1e-4;
        const ux = dx / d, uz = dz / d;
        const step = Math.min(pad, d);
        if (
          rockTopAt(rk, x, z) > y - 0.08
          || rockTopAt(rk, noseX, noseZ) > y - 0.08
          || rockTopAt(rk, tailX, tailZ) > y - 0.08
          || rockTopAt(rk, x - ux * step, z - uz * step) > y - 0.08
        ) {
          hit = true;
          px += ux; pz += uz;
        }
      }
    }
    if (!hit) { out.x = x; out.z = z; out.hit = false; return out; }
    const pl = Math.hypot(px, pz) || 1;
    out.x = x + (px / pl) * maxStep; out.z = z + (pz / pl) * maxStep; out.hit = true;
    return out;
  }

  scare(x, z, r) {
    for (const f of this.list) {
      const d = Math.hypot(f.x - x, f.z - z);
      if (d < r && f.state !== 'jump' && f.state !== 'hooked') {
        f.state = 'flee'; f.timer = 0.8 + Math.random() * 0.8;
        f.fleeDir = Math.atan2(f.x - x, f.z - z) + (Math.random() - 0.5) * 0.8;
      }
    }
  }

  pickables() { return this.list.map((f) => { f.pick.x = f.x; f.pick.y = f.y; f.pick.z = f.z; return f.pick; }); }

  update(dt) {
    const { water, parts, audio } = this.ctx;
    const rng = this.rng;
    for (const f of this.list) {
      if (f.state === 'hooked') {
        // on the line: Fishing moves it; here it only thrashes
        f.mat.userData.u.uAmp.value = 0.12; f.mat.userData.u.uPhase.value += 22 * dt;
        f.mesh.position.set(f.x, f.y, f.z); f.mesh.rotation.set(-(f.pitch || 0), f.heading, 0, 'YXZ');
        continue;
      }
      const fl = flowAt(f.x, f.z, this.flow);
      const flowSp = Math.hypot(fl.x, fl.z);
      const wl = waterLevel(f.z);
      const depth = waterDepthAt(f.x, f.z);
      let desired = f.heading, swimT = 0, amp = 0.05, freq = 9;
      f.timer -= dt;
      f.nextRise -= dt; f.nextJump -= dt;
      if (f.state === 'hold' || f.state === 'cruise') {
        const dx = f.target.x - f.x, dz = f.target.z - f.z;
        const dist = Math.hypot(dx, dz);
        const upstream = Math.atan2(-fl.x, -fl.z - 1e-4);
        if (dist > 0.8) { desired = Math.atan2(dx, dz); swimT = 0.5 + flowSp * 0.3; amp = 0.07; freq = 11; }
        else { desired = flowSp > 0.08 ? upstream : f.heading + Math.sin(f.timer) * 0.3; swimT = flowSp * 0.98; amp = 0.04 + flowSp * 0.03; }
        if (f.timer < 0) {
          f.timer = rng.range(2, 8);
          for (let k = 0; k < 10; k++) {
            const tx = f.home.x + rng.range(-4, 4), tz = f.home.z + rng.range(-5, 5);
            if (waterDepthAt(tx, tz) <= 0.45) continue;
            const ty = waterLevel(tz) - clamp(waterDepthAt(tx, tz) * 0.55, 0.2, 0.9);
            if (!this.rockClear(tx, tz, ty, f.len * 0.65 + 0.25)) continue;
            if (!this.rockClear((f.x + tx) * 0.5, (f.z + tz) * 0.5, f.y, f.len * 0.5 + 0.12)) continue;
            let nearOther = false;
            for (let j = 0; j < this.list.length; j++) {
              const g = this.list[j];
              if (g === f) continue;
              if (Math.hypot(g.x - tx, g.z - tz) < 0.7 || Math.hypot(g.target.x - tx, g.target.z - tz) < 0.7) { nearOther = true; break; }
            }
            if (nearOther) continue;
            f.target.x = tx; f.target.z = tz; break;
          }
        }
        if (f.nextRise < 0 && depth > 0.3) { f.state = 'rise'; f.nextRise = rng.range(15, 50); }
      } else if (f.state === 'flee') {
        desired = f.fleeDir; swimT = 2.8; amp = 0.11; freq = 20;
        if (f.timer < 0) { f.state = 'hold'; f.timer = 2; f.target.x = f.x; f.target.z = f.z; }
      } else if (f.state === 'rise') {
        swimT = flowSp; amp = 0.05;
        const ty = wl - 0.05;
        f.y += (ty - f.y) * Math.min(1, dt * 3);
        if (f.y > wl - 0.09) {
          water.disturb(f.x + Math.sin(f.heading) * f.len * 0.4, f.z + Math.cos(f.heading) * f.len * 0.4, 0.25, 0.025);
          audio && audio.play('sip', { x: f.x, y: wl, z: f.z, gain: 0.5 });
          f.state = 'hold'; f.timer = 1.5;
        }
      } else if (f.state === 'jumpPrep') {
        swimT = 1.8; amp = 0.1; freq = 18;
        f.y += (wl - 0.25 - f.y) * Math.min(1, dt * 4);
        if (f.timer < 0) {
          f.state = 'jump'; f.vy = 3.4 + rng.range(0, 1.2); f.jumpSp = 1.4;
          splashFx(parts, f.x, wl, f.z, 0.5);
          water.disturb(f.x, f.z, 0.45, 0.06);
          audio && audio.play('splash', { x: f.x, y: wl, z: f.z, gain: 0.6, size: 0.5 });
          this.ctx.onEvent && this.ctx.onEvent('fishjump', f);
        }
      }
      if (f.state === 'jump') {
        f.vy -= 9.8 * dt;
        f.y += f.vy * dt;
        f.x += Math.sin(f.heading) * f.jumpSp * dt; f.z += Math.cos(f.heading) * f.jumpSp * dt;
        f.pitch = Math.atan2(f.vy, f.jumpSp);
        amp = 0.13; freq = 22;
        if (f.vy < 0 && f.y < wl) {
          f.state = 'flee'; f.timer = 0.6; f.fleeDir = f.heading; f.pitch = 0;
          splashFx(parts, f.x, wl, f.z, 0.9);
          water.disturb(f.x, f.z, 0.6, 0.1);
          audio && audio.play('splash', { x: f.x, y: wl, z: f.z, gain: 0.9, size: 0.8 });
        }
      } else {
        // steer away from submerged boulders, shallows, and nearby fish
        const fx0 = Math.sin(f.heading), fz0 = Math.cos(f.heading);
        const av = this.rockAvoidance(f.x, f.z, f.y, fx0, fz0, f.len, this._av);
        let ax = av.x, az = av.z;
        // light separation from nearby fish (TR-131)
        let sepX = 0, sepZ = 0;
        for (let j = 0; j < this.list.length; j++) {
          const g = this.list[j];
          if (g === f || g.state === 'hooked' || g.state === 'jump') continue;
          const dx = f.x - g.x, dz = f.z - g.z, d = Math.hypot(dx, dz);
          const sepR = Math.max(0.48, (f.len + g.len) * 0.75);
          if (d < sepR) {
            const ux = d > 1e-4 ? dx / d : Math.cos(f.home.x * 13.7 + f.species);
            const uz = d > 1e-4 ? dz / d : Math.sin(f.home.z * 13.7 + f.species);
            const k = (sepR - d) / sepR;
            const push = k * (d < 0.3 ? 1.4 : 0.75);
            sepX += ux * push; sepZ += uz * push;
            if (d < 0.38) { ax += ux * k * 0.9; az += uz * k * 0.9; }
          }
        }
        // look-ahead for shallows and rocks
        const lh1 = f.len * 0.65 + 0.4, lh2 = f.len * 0.65 + 0.85;
        const blocked1 = waterDepthAt(f.x + fx0 * lh1, f.z + fz0 * lh1) < 0.3 || !this.rockClear(f.x + fx0 * lh1, f.z + fz0 * lh1, f.y, 0.14);
        const blocked2 = !blocked1 && (waterDepthAt(f.x + fx0 * lh2, f.z + fz0 * lh2) < 0.3 || !this.rockClear(f.x + fx0 * lh2, f.z + fz0 * lh2, f.y, 0.14));
        if (blocked1 || blocked2) {
          const leftH = f.heading + 0.85, rightH = f.heading - 0.85;
          const ld = waterDepthAt(f.x + Math.sin(leftH) * 0.85, f.z + Math.cos(leftH) * 0.85)
            * (this.rockClear(f.x + Math.sin(leftH) * 0.85, f.z + Math.cos(leftH) * 0.85, f.y, 0.16) ? 1 : 0);
          const rd = waterDepthAt(f.x + Math.sin(rightH) * 0.85, f.z + Math.cos(rightH) * 0.85)
            * (this.rockClear(f.x + Math.sin(rightH) * 0.85, f.z + Math.cos(rightH) * 0.85, f.y, 0.16) ? 1 : 0);
          const turnH = ld > rd + 0.02 ? leftH : rd > ld + 0.02 ? rightH : f.heading + (f.species % 2 ? 0.9 : -0.9);
          const w = blocked1 ? 1.6 : 0.9;
          ax += Math.sin(turnH) * w; az += Math.cos(turnH) * w;
          if (f.state === 'flee') f.fleeDir = lerpAngle(f.fleeDir, turnH, Math.min(1, dt * 4));
        }
        if (ax * ax + az * az > 0.01) {
          const aLen = Math.hypot(ax, az);
          const avoidH = Math.atan2(ax, az);
          desired = lerpAngle(desired, avoidH, clamp(aLen * 0.75, 0, 1));
          if (f.state === 'flee') f.fleeDir = lerpAngle(f.fleeDir, avoidH, Math.min(1, dt * 3.5));
        }
        const turnRate = f.state === 'flee' ? 6.0 : 2.6;
        const dh = Math.atan2(Math.sin(desired - f.heading), Math.cos(desired - f.heading));
        const maxTurn = Math.min(0.38, (f.state === 'flee' ? 7.0 : 3.6) * dt);
        f.heading += clamp(dh * Math.min(1, dt * turnRate), -maxTurn, maxTurn);
        f.swim += (swimT - f.swim) * Math.min(1, dt * 3);
        const fx = Math.sin(f.heading), fz = Math.cos(f.heading);
        let nx = f.x + (fx * f.swim + fl.x + sepX) * dt;
        let nz = f.z + (fz * f.swim + fl.z + sepZ) * dt;
        const noseX = nx + fx * f.len * 0.52, noseZ = nz + fz * f.len * 0.52;
        if (waterDepthAt(nx, nz) > 0.24 && waterDepthAt(noseX, noseZ) > 0.16 && this.fishClear(nx, nz, f.y, f.heading, f.len)) {
          f.x = nx; f.z = nz;
        } else {
          // try smooth rock push-out / tangential slide rather than entering a boulder
          const p = this.pushOutOfRocks(f.x + sepX * dt, f.z + sepZ * dt, f.y, fx, fz, f.len, Math.max(0.8, f.swim) * dt * 1.35, this._push);
          if (p.hit && waterDepthAt(p.x, p.z) > 0.22) {
            f.x = p.x; f.z = p.z;
          } else {
            const slideX = f.x + (fl.x * 0.15 + sepX * 0.5) * dt, slideZ = f.z + (fl.z * 0.15 + sepZ * 0.5) * dt;
            if (waterDepthAt(slideX, slideZ) > 0.24 && this.fishClear(slideX, slideZ, f.y, f.heading, f.len)) {
              f.x = slideX; f.z = slideZ;
            } else {
              f.x -= fl.x * dt * 0.15;
            }
          }
          // if target is blocked behind a boulder, pick a fresh target soon
          if (f.state === 'hold' || f.state === 'cruise') f.timer = Math.min(f.timer, 0.35);
        }
        // if a rock was placed onto this fish or a turn swung its nose into a boulder, push out cleanly
        if (!this.fishClear(f.x, f.z, f.y, f.heading, f.len)) {
          const esc = this.pushOutOfRocks(f.x, f.z, f.y, fx, fz, f.len, 2.2 * dt, this._push);
          if (esc.hit && waterDepthAt(esc.x, esc.z) > 0.2) { f.x = esc.x; f.z = esc.z; }
        }
        const wlNow = waterLevel(f.z);
        const depthNow = waterDepthAt(f.x, f.z);
        const bedNow = Math.max(
          groundAt(f.x, f.z),
          groundAt(f.x + fx * f.len * 0.5, f.z + fz * f.len * 0.5),
          groundAt(f.x - fx * f.len * 0.5, f.z - fz * f.len * 0.5),
        );
        const rockBed = Math.max(
          this.rockTop(f.x, f.z, 0.08),
          this.rockTop(f.x + fx * f.len * 0.5, f.z + fz * f.len * 0.5, 0.08),
        );
        const minY = Math.max(bedNow, rockBed) + 0.06;
        const maxY = wlNow - Math.max(0.11, f.len * 0.22);
        if (f.state !== 'rise' && f.state !== 'jumpPrep') {
          const ty = clamp(wlNow - clamp(depthNow * 0.55, 0.16, 1.1) + Math.sin(U.uTime.value * 0.7 + f.home.x) * 0.03, Math.min(minY, maxY), maxY);
          f.y += (ty - f.y) * Math.min(1, dt * 2.0);
          if (f.y < minY && minY <= maxY) f.y = minY;
          if (f.y > maxY) f.y = maxY;
        }
        f.pitch *= Math.exp(-dt * 4);
      }
      f.mat.userData.u.uAmp.value += (amp - f.mat.userData.u.uAmp.value) * Math.min(1, dt * 4);
      f.mat.userData.u.uFreq.value = freq;
      f.mat.userData.u.uPhase.value += freq * dt;
      f.mesh.position.set(f.x, f.y, f.z);
      f.mesh.rotation.set(-f.pitch, f.heading, 0, 'YXZ');
    }
  }
}
