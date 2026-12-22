// Trout (rainbow, brown, cutthroat, brook) and mountain whitefish. Hold in the current facing upstream, cruise their pool,
// dart from disturbances and sip insects from the surface.
import * as THREE from 'three';
import { RNG, clamp } from '../noise.js';
import { flowAt, waterLevel, waterDepthAt, groundAt, isWater, streamCenter, streamHalfW, streamSlope, BOUNDS } from '../world/shape.js';
import { rockTopAt } from '../world/rocks.js';
import { U, commonGLSL, patchMaterial } from '../core/env.js';
import { lerpAngle, lowTier, listPicks } from './kit.js';
import { approach, follow, smooth, steerYaw, temper, wrapAngle } from './motion.js';
import { splashFx } from '../fx/particles.js';

// Trout (blunt head, deepest behind gill, slim wrist before a broad shallow-forked tail) or mountain whitefish
// (slimmer cylindrical body, smaller pointed head with subterminal mouth, deeper forked tail).
// Normalized to exact 1.0 unit total length (z in [-0.5, +0.5]) so mesh.scale = len matches reported catch length.
// aFin = (finType: 0 body, 1 tail, 2 dorsal, 3 adipose, 4 lower; span: 0 root..1 tip; chord: 0 leading..1 trailing).
function fishGeometry(whitefish = false) {
  const pos = [], fin = [], idx = [];
  // depth profile from the tail's root (t = 0) to the snout (t = 1): [t, half-height, half-width, centre y]
  const prof = whitefish
    ? [
        [0, 0.024, 0.011, 0.004], [0.14, 0.030, 0.015, 0.002], [0.32, 0.062, 0.035, -0.001],
        [0.52, 0.084, 0.048, -0.003], [0.66, 0.087, 0.051, -0.003], [0.78, 0.072, 0.043, -0.003],
        [0.88, 0.050, 0.030, -0.005], [0.95, 0.029, 0.019, -0.009], [1.0, 0.011, 0.008, -0.012],
      ]
    : [
        [0, 0.032, 0.012, 0.004], [0.12, 0.036, 0.015, 0.002], [0.3, 0.074, 0.034, -0.002],
        [0.5, 0.1, 0.05, -0.004], [0.64, 0.106, 0.055, -0.004], [0.78, 0.094, 0.053, -0.002],
        [0.88, 0.074, 0.045, 0.0], [0.95, 0.05, 0.033, 0.0], [1.0, 0.018, 0.013, -0.004],
      ];
  const at = (t, k) => {
    let i = 0; while (i < prof.length - 2 && prof[i + 1][0] < t) i++;
    const p0 = prof[i], p1 = prof[i + 1], u = clamp((t - p0[0]) / (p1[0] - p0[0]), 0, 1), e = u * u * (3 - 2 * u);
    return p0[k] + (p1[k] - p0[k]) * e;
  };
  const R = 30, S = 18;
  for (let i = 0; i <= R; i++) {
    const t = i / R, z = t - 0.5;
    const h = at(t, 1), w = at(t, 2), cy = at(t, 3);
    for (let s = 0; s < S; s++) {
      const a = s / S * Math.PI * 2, sn = Math.sin(a), cs = Math.cos(a);
      // a slightly keeled back and fuller belly; whitefish has a rounder belly and subtle subterminal jaw profile
      let hh = h * (sn > 0 ? 1.0 : whitefish ? 0.90 : 0.95);
      if (whitefish && t > 0.84 && sn < -0.1) {
        const sub = clamp((t - 0.84) / 0.16, 0, 1) * (-sn);
        hh *= 1 - 0.24 * sub;
      }
      pos.push(cs * w * (1 - (whitefish ? 0.06 : 0.12) * Math.max(0, sn) ** 4), cy + sn * hh, z);
      fin.push(0, 0, 0);
    }
  }
  for (let i = 0; i < R; i++) for (let s = 0; s < S; s++) {
    const a = i * S + s, b = i * S + (s + 1) % S, c = a + S, d = b + S;
    idx.push(a, b, c, b, d, c);
  }
  // snout and tail-root caps
  const tip = pos.length / 3;
  pos.push(0, whitefish ? -0.009 : -0.004, whitefish ? 0.510 : 0.512);
  fin.push(0, 0, 0);
  for (let s = 0; s < S; s++) idx.push(R * S + s, R * S + (s + 1) % S, tip);
  const root = pos.length / 3; pos.push(0, 0.004, -0.505); fin.push(0, 0, 0);
  for (let s = 0; s < S; s++) idx.push((s + 1) % S, s, root);
  // fins: strip from root line to outer edge; pushed after body so body writes depth before translucent fins blend
  const fan = (rootPts, edgePts, finType) => {
    const n = rootPts.length, b = pos.length / 3;
    for (let k = 0; k < n; k++) {
      const u = n > 1 ? k / (n - 1) : 0;
      for (let j = 0; j <= 3; j++) {
        const f = j / 3, r = rootPts[k], e = edgePts[k];
        pos.push(r[0] + (e[0] - r[0]) * f, r[1] + (e[1] - r[1]) * f, r[2] + (e[2] - r[2]) * f);
        fin.push(finType, f, u);
      }
    }
    for (let k = 0; k < n - 1; k++) for (let j = 0; j < 3; j++) {
      const a = b + k * 4 + j, c = a + 4;
      idx.push(a, c, a + 1, a + 1, c, c + 1);
    }
  };
  const line = (p0, p1, n) => Array.from({ length: n }, (_, k) => p0.map((v, i) => v + (p1[i] - v) * k / (n - 1)));
  // caudal (tail) fin: broad shallow fork on trout, deeply V-forked on mountain whitefish
  const tailEdge = whitefish
    ? [[0, 0.148, -0.685], [0, 0.102, -0.635], [0, 0.048, -0.58], [0, 0.0, -0.55], [0, -0.048, -0.58], [0, -0.102, -0.635], [0, -0.148, -0.685]]
    : [[0, 0.142, -0.67], [0, 0.1, -0.645], [0, 0.05, -0.62], [0, 0.0, -0.61], [0, -0.05, -0.62], [0, -0.1, -0.645], [0, -0.142, -0.67]];
  fan(line([0, whitefish ? 0.023 : 0.03, -0.48], [0, whitefish ? -0.020 : -0.026, -0.48], 7), tailEdge, 1);
  // dorsal: tall at the front, sloping back (slightly more forward and pointed on whitefish)
  if (whitefish) {
    fan(line([0, 0.082, 0.15], [0, 0.068, -0.03], 6), [[0, 0.19, 0.11], [0, 0.175, 0.075], [0, 0.15, 0.04], [0, 0.122, 0.01], [0, 0.098, -0.02], [0, 0.076, -0.045]], 2);
    // adipose fin: prominent fleshy flap on mountain whitefish
    fan(line([0, 0.044, -0.25], [0, 0.034, -0.33], 4), [[0, 0.064, -0.26], [0, 0.082, -0.29], [0, 0.078, -0.32], [0, 0.042, -0.345]], 3);
    // anal
    fan(line([0, -0.056, -0.17], [0, -0.04, -0.28], 5), [[0, -0.122, -0.195], [0, -0.118, -0.22], [0, -0.102, -0.245], [0, -0.08, -0.27], [0, -0.048, -0.295]], 4);
    for (const sd of [1, -1]) {
      fan(line([sd * 0.02, -0.076, 0.02], [sd * 0.018, -0.072, -0.04], 4), [[sd * 0.042, -0.125, -0.02], [sd * 0.046, -0.125, -0.05], [sd * 0.04, -0.11, -0.075], [sd * 0.022, -0.084, -0.07]], 4);
      fan(line([sd * 0.042, -0.042, 0.30], [sd * 0.038, -0.054, 0.26], 4), [[sd * 0.095, -0.066, 0.24], [sd * 0.112, -0.082, 0.195], [sd * 0.095, -0.088, 0.165], [sd * 0.052, -0.072, 0.175]], 4);
    }
  } else {
    fan(line([0, 0.098, 0.1], [0, 0.084, -0.08], 6), [[0, 0.2, 0.06], [0, 0.198, 0.03], [0, 0.185, 0.0], [0, 0.16, -0.035], [0, 0.13, -0.07], [0, 0.095, -0.1]], 2);
    // the adipose fin, a small fleshy flap
    fan(line([0, 0.056, -0.27], [0, 0.046, -0.33], 4), [[0, 0.07, -0.275], [0, 0.088, -0.3], [0, 0.084, -0.325], [0, 0.05, -0.345]], 3);
    // anal
    fan(line([0, -0.07, -0.16], [0, -0.05, -0.27], 5), [[0, -0.14, -0.18], [0, -0.14, -0.21], [0, -0.125, -0.24], [0, -0.1, -0.27], [0, -0.06, -0.29]], 4);
    for (const sd of [1, -1]) {
      // pelvic fins under the belly, pectorals low behind the gill cover, swept back
      fan(line([sd * 0.022, -0.092, -0.0], [sd * 0.02, -0.088, -0.06], 4), [[sd * 0.045, -0.14, -0.04], [sd * 0.05, -0.14, -0.07], [sd * 0.045, -0.128, -0.095], [sd * 0.025, -0.1, -0.09]], 4);
      fan(line([sd * 0.046, -0.05, 0.3], [sd * 0.044, -0.064, 0.26], 4), [[sd * 0.1, -0.075, 0.24], [sd * 0.12, -0.092, 0.19], [sd * 0.105, -0.1, 0.16], [sd * 0.06, -0.085, 0.17]], 4);
    }
  }
  // normalize uniformly to exact 1.0 unit total length (tail tip at -0.5, snout tip at +0.5)
  let zMin = Infinity, zMax = -Infinity;
  for (let i = 2; i < pos.length; i += 3) {
    if (pos[i] < zMin) zMin = pos[i];
    if (pos[i] > zMax) zMax = pos[i];
  }
  const rawLen = zMax - zMin, zMid = (zMin + zMax) * 0.5;
  for (let i = 0; i < pos.length; i += 3) {
    pos[i] /= rawLen;
    pos[i + 1] /= rawLen;
    pos[i + 2] = (pos[i + 2] - zMid) / rawLen;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aFin', new THREE.Float32BufferAttribute(fin, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

// ---- the swimming body ----
// A trout swims as a carangiform: the head barely yaws, the bend grows toward the tail, about one wave to the body. It
// also bows as a whole into a turn, nose and tail to the inside. bodyWave() is the lateral offset (body lengths) at
// s = 0 at the snout .. 1 at the tail's tip; the shader's fishWave() is the same sum.
const WAVE_K = 6.6; // radians of wave along the body
export const swimEnvelope = (s) => 0.16 - 0.62 * s + 1.46 * s * s;
export function bodyWave(s, phase, amp, bend) {
  const c = s - 0.42;
  return amp * swimEnvelope(s) * Math.sin(phase - WAVE_K * s) + bend * (c * c - 0.09);
}

const fishVertHead = /* glsl */`
attribute vec4 aSwim;    // phase, amplitude, bend, species
attribute vec3 aFin;
varying vec3 vObj; varying vec3 vObjN; varying vec3 vFin; varying vec3 vWorldPos; varying float vSpecies;
float fishWave(float s){
  float c = s - 0.42;
  return aSwim.y * (0.16 - 0.62 * s + 1.46 * s * s) * sin(aSwim.x - ${WAVE_K.toFixed(2)} * s) + aSwim.z * (c * c - 0.09);
}
// the paired fins low on the body scull slowly while it holds, and fold back as it drives
vec3 fishPose(vec3 p){
  float s = clamp(0.5 - p.z, 0.0, 1.0);
  if (aFin.x > 3.5 && abs(p.x) > 0.012 && p.z > 0.05) p.y += aFin.y * sin(aSwim.x * 0.42 + aFin.z * 1.6 + sign(p.x) * 0.7) * 0.03 * (1.0 - smoothstep(0.06, 0.1, aSwim.y));
  p.x += fishWave(s);
  return p;
}
`;

// One instanced mesh per body shape draws every fish: the species, the beat and the bend travel per instance. The fins
// are thin membranes, dithered by coverage rather than blended, so nothing has to be sorted and the fish stay in the
// opaque pass that the water refracts and tints.
function fishMaterial() {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.36, metalness: 0.0, side: THREE.DoubleSide, alphaToCoverage: true });
  const hooks = {
    uniforms: {},
    vertexHead: fishVertHead,
    fragmentHead: `${commonGLSL}
#define uSpecies vSpecies
varying vec3 vObj; varying vec3 vObjN; varying vec3 vFin; varying vec3 vWorldPos; varying float vSpecies;
vec2 fishHash2(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
vec2 fishCellSpot(vec2 p, float prob) {
  vec2 i = floor(p), f = fract(p);
  float md = 10.0, id = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 h = fishHash2(i + g);
      if (h.x > prob) continue;
      vec2 o = 0.2 + 0.6 * fishHash2(i + g + 19.37);
      float d = length(g + o - f);
      if (d < md) { md = d; id = h.y; }
    }
  }
  return vec2(md, id);
}`,
    vertex: {
      // the normals lean with the bend of the body, so light runs along the flank as it flexes
      beginnormal_vertex: `$
        {
          float fs = clamp(0.5 - position.z, 0.0, 1.0);
          float slope = (fishWave(fs - 0.02) - fishWave(fs + 0.02)) / 0.04;
          objectNormal = normalize(vec3(objectNormal.xy, objectNormal.z - slope * objectNormal.x));
        }`,
      begin_vertex: `$
        transformed = fishPose(transformed);
        vObj = position; vObjN = normal; vFin = aFin; vSpecies = aSwim.w;`,
      project_vertex: `$
        vWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;`,
    },
    fragment: {
      map_fragment: /* glsl */`
        vec3 o = vObj;
        vec3 n = normalize(vObjN);
        float t = clamp(o.z + 0.5, 0.0, 1.0);
        float isWF = step(3.5, uSpecies);
        float maxH = mix(0.09, 0.073, isWF);
        float up = clamp(o.y / maxH, -1.0, 1.0);
        // smooth cylindrical coordinate over back and both flanks (no dorsal seam or stretching)
        float arc = atan(o.x, o.y) * 0.072;
        vec2 bodyUV = vec2(o.z, arc);
        vec3 back, side, belly, stripe; float stripeW;
        if (uSpecies < 0.5) {          // rainbow: deep olive-slate back, warm silver flank, rosy lateral band
          back = vec3(0.065, 0.095, 0.055); side = vec3(0.56, 0.58, 0.54); belly = vec3(0.90, 0.89, 0.84);
          stripe = vec3(0.76, 0.30, 0.36); stripeW = 0.72;
        } else if (uSpecies < 1.5) {   // brown: deep bronze-olive back, buttery gold flank, warm cream belly
          back = vec3(0.11, 0.085, 0.032); side = vec3(0.58, 0.44, 0.17); belly = vec3(0.90, 0.82, 0.50);
          stripe = vec3(0.62, 0.42, 0.14); stripeW = 0.18;
        } else if (uSpecies < 2.5) {   // cutthroat: dark olive-bronze back, warm brass-silver flank, cream belly
          back = vec3(0.085, 0.095, 0.04); side = vec3(0.60, 0.52, 0.28); belly = vec3(0.90, 0.84, 0.68);
          stripe = vec3(0.74, 0.42, 0.30); stripeW = 0.32;
        } else if (uSpecies < 3.5) {   // brook: deep forest-olive back, moss flank, warm burnt-orange belly
          back = vec3(0.055, 0.08, 0.045); side = vec3(0.24, 0.30, 0.16); belly = vec3(0.84, 0.42, 0.12);
          stripe = vec3(0.42, 0.36, 0.18); stripeW = 0.12;
        } else {                        // mountain whitefish: smoky bronze-slate back, bright silver flank & belly
          back = vec3(0.12, 0.125, 0.10); side = vec3(0.74, 0.75, 0.72); belly = vec3(0.94, 0.94, 0.91);
          stripe = side; stripeW = 0.0;
        }
        // countershading: darker back and paler belly so underwater silhouettes read crisply
        float shadeUp = mix(up, n.y, 0.35);
        vec3 col = mix(belly, side, smoothstep(-0.78, -0.14, shadeUp));
        col = mix(col, back, smoothstep(0.06, 0.62, shadeUp));
        if (abs(uSpecies - 3.0) < 0.5) {
          // thin pale cream keel along the very underside of the brook trout's orange belly
          col = mix(col, vec3(0.88, 0.84, 0.72), smoothstep(-0.72, -0.94, n.y) * smoothstep(-0.28, 0.25, o.z));
        }
        col = mix(col, stripe, exp(-pow(abs(up * 3.3), 2.0)) * stripeW * smoothstep(0.14, 0.35, t) * smoothstep(0.92, 0.78, t));

        // species field marks on the body
        vec3 spotCol = vec3(0.035, 0.028, 0.02);
        // the spots, looked up once here for whichever species it is (frequency, offset, share of cells with a spot): a
        // search of nine cells written out in every branch made this the slowest creature shader to link
        vec4 s1 = uSpecies < 0.5 ? vec4(38.0, 1.3, 2.1, 0.62) : uSpecies < 1.5 ? vec4(26.0, 3.7, 0.9, 0.54) : uSpecies < 2.5 ? vec4(33.0, 5.1, 1.7, 0.66) : vec4(34.0, 2.3, 6.1, 0.50);
        vec4 s2 = uSpecies < 1.5 ? vec4(20.0, 7.4, 4.1, 0.46) : vec4(22.0, 8.1, 3.3, 0.45);
        vec2 cs = fishCellSpot(bodyUV * s1.x + s1.yz, s1.w), rs = fishCellSpot(bodyUV * s2.x + s2.yz, s2.w);
        if (uSpecies < 0.5) { // rainbow: small crisp round black spots across back and upper flanks
          float rLim = 0.19 + cs.y * 0.09;
          float sp = smoothstep(rLim, rLim - 0.07, cs.x) * smoothstep(-0.18, 0.25, shadeUp) * smoothstep(0.93, 0.84, t);
          col = mix(col, spotCol, sp * 0.86);
        } else if (uSpecies < 1.5) { // brown: larger dark spots + distinct red spots ringed with pale halos
          float rLim = 0.20 + cs.y * 0.08;
          float blk = smoothstep(rLim, rLim - 0.07, cs.x) * smoothstep(-0.12, 0.28, shadeUp) * smoothstep(0.92, 0.82, t);
          col = mix(col, vec3(0.06, 0.038, 0.018), blk * 0.88);
          float rSz = 0.82 + rs.y * 0.34;
          float flankBand = smoothstep(0.56, 0.14, abs(n.y)) * smoothstep(-0.32, -0.15, o.z) * smoothstep(0.34, 0.24, o.z);
          float halo = smoothstep(0.29 * rSz, 0.19 * rSz, rs.x) * flankBand;
          float rCore = smoothstep(0.165 * rSz, 0.10 * rSz, rs.x) * flankBand;
          col = mix(col, vec3(0.88, 0.84, 0.64), halo * 0.64);
          col = mix(col, vec3(0.75, 0.14, 0.07), rCore * 0.90);
        } else if (uSpecies < 2.5) { // cutthroat: round black spots denser toward tail + crimson throat slash under jaw
          float rLim = 0.19 + cs.y * 0.09;
          float tailBias = smoothstep(0.80, 0.28, t);
          float sp = smoothstep(rLim, rLim - 0.07, cs.x) * smoothstep(-0.22, 0.22, shadeUp) * tailBias;
          col = mix(col, spotCol, sp * 0.88);
          // crimson-orange slash tucked cleanly along the underside folds of the lower jaw (between chin and gill)
          float jawZ = smoothstep(0.352, 0.382, o.z) * smoothstep(0.460, 0.432, o.z);
          float jawUnder = smoothstep(-0.28, -0.68, n.y) * smoothstep(-0.004, -0.016, o.y);
          float jawFold = smoothstep(0.002, 0.008, abs(o.x)) * smoothstep(0.036, 0.020, abs(o.x));
          float slash = jawZ * jawUnder * jawFold;
          col = mix(col, vec3(0.88, 0.20, 0.06), slash * 0.92);
        } else if (uSpecies < 3.5) { // brook: fine sinuous worm-track vermiculations on back + blue-haloed red spots
          vec2 wuv = vec2(o.z * 62.0, arc * 66.0);
          vec2 warp = vec2(sin(wuv.y * 0.95 + sin(wuv.x * 0.85) * 1.8), cos(wuv.x * 0.90 + sin(wuv.y * 0.85) * 1.7)) * 1.35;
          float worm = sin((wuv.y + warp.y) * 1.65 + sin((wuv.x + warp.x) * 1.15) * 1.6);
          float verm = smoothstep(0.38, 0.76, worm) * smoothstep(0.20, 0.58, n.y) * smoothstep(0.93, 0.82, t);
          col = mix(col, vec3(0.64, 0.63, 0.34), verm * 0.72);
          // pale yellow spots along upper-mid flank below the worm tracks
          float yMask = smoothstep(0.42, 0.10, n.y) * smoothstep(-0.22, 0.08, n.y) * smoothstep(0.86, 0.72, t);
          col = mix(col, vec3(0.76, 0.74, 0.44), smoothstep(0.16, 0.09, cs.x) * yMask * 0.70);
          // crimson red spots ringed with soft slate-blue halos on mid-lower flank
          float bSz = 0.85 + rs.y * 0.3;
          float bMask = smoothstep(0.30, -0.05, n.y) * smoothstep(-0.52, -0.18, n.y) * smoothstep(-0.32, -0.14, o.z) * smoothstep(0.32, 0.20, o.z);
          float bHalo = smoothstep(0.29 * bSz, 0.19 * bSz, rs.x) * bMask;
          float bCore = smoothstep(0.155 * bSz, 0.095 * bSz, rs.x) * bMask;
          col = mix(col, vec3(0.26, 0.48, 0.74), bHalo * 0.76);
          col = mix(col, vec3(0.84, 0.14, 0.09), bCore * 0.92);
        } else { // mountain whitefish: large overlapping silver diamond scales along flank & upper sides
          vec2 scUV = vec2(o.z * 36.0, arc * 34.0);
          float row = floor(scUV.y);
          vec2 f1 = fract(vec2(scUV.x + 0.5 * mod(row, 2.0), scUV.y)) - 0.5;
          vec2 f2 = fract(vec2(scUV.x + 0.5 * mod(row + 1.0, 2.0), scUV.y + 0.5)) - 0.5;
          float d1 = length(f1 * vec2(1.0, 1.15));
          float d2 = length(f2 * vec2(1.0, 1.15));
          float scEdge = smoothstep(0.37, 0.50, min(d1, d2));
          float scSheen = smoothstep(0.34, 0.06, min(d1, d2));
          float scZone = smoothstep(0.35, 0.28, o.z) * smoothstep(-0.35, -0.26, o.z) * smoothstep(-0.65, -0.12, n.y);
          col *= 1.0 - scEdge * 0.17 * scZone;
          col += vec3(0.065, 0.07, 0.075) * scSheen * scZone * (1.0 - smoothstep(0.25, 0.75, n.y));
          // subtle underslung mouth crease under the pointed snout
          float mLine = exp(-pow(abs(o.z - 0.456) / 0.010, 2.0)) * smoothstep(-0.35, -0.78, n.y) * smoothstep(0.016, 0.004, abs(o.x));
          col *= 1.0 - mLine * 0.22;
        }

        // eye: dark pupil with tiny catch-light in a warm bronze ring (smaller on whitefish)
        vec2 eyePos = mix(vec2(0.426, 0.019), vec2(0.422, 0.008), isWF);
        float eyeR = mix(0.022, 0.0155, isWF);
        float eyeD = length(vec2(o.z - eyePos.x, o.y - eyePos.y));
        float eyeSide = smoothstep(0.006, 0.018, abs(o.x)) * smoothstep(0.45, 0.1, abs(n.y));
        col = mix(col, vec3(0.50, 0.40, 0.20), smoothstep(eyeR, eyeR * 0.80, eyeD) * eyeSide);
        col = mix(col, vec3(0.015, 0.015, 0.02), smoothstep(eyeR * 0.62, eyeR * 0.46, eyeD) * eyeSide);
        float glint = smoothstep(eyeR * 0.24, eyeR * 0.08, length(vec2(o.z - (eyePos.x + eyeR * 0.2), o.y - (eyePos.y + eyeR * 0.22))));
        col = mix(col, vec3(0.95, 0.94, 0.88), glint * eyeSide * 0.65);

        // soft curved gill cover gradient on the cheeks only (never a hard ring over back or throat)
        float gillZ = mix(0.352, 0.372, isWF);
        float gillCurve = o.z - gillZ + 2.4 * o.y * o.y;
        float gillMask = smoothstep(0.012, 0.028, abs(o.x)) * smoothstep(0.55, 0.12, abs(n.y));
        float gillShadow = exp(-pow(abs(gillCurve + 0.008) / 0.018, 2.0)) * smoothstep(0.014, -0.004, gillCurve) * gillMask;
        float gillRim = exp(-pow(abs(gillCurve - 0.006) / 0.014, 2.0)) * gillMask;
        col *= 1.0 - gillShadow * 0.20;
        col += col * gillRim * 0.06;

        // rosy cheek blush on rainbow trout
        if (uSpecies < 0.5) {
          float cheek = smoothstep(0.33, 0.375, o.z) * smoothstep(0.425, 0.38, o.z) * exp(-pow(abs(o.y + 0.006) * 26.0, 2.0)) * gillMask;
          col = mix(col, vec3(0.76, 0.34, 0.38), cheek * 0.52);
        }

        // fins: semi-transparent rayed membranes (adipose stays opaque and fleshy)
        float alpha = 1.0;
        if (vFin.x > 0.5) {
          float fType = vFin.x;
          float span = vFin.y;
          float chord = vFin.z;
          vec3 fc = mix(side, back, 0.55) * 0.78;
          if (fType > 2.5 && fType < 3.5) {
            // adipose fin: opaque fleshy flap matching the back
            fc = mix(back, side, 0.25);
            if (uSpecies > 0.5 && uSpecies < 1.5) fc = mix(fc, vec3(0.58, 0.24, 0.10), smoothstep(0.45, 0.95, span) * 0.5);
            alpha = 1.0;
          } else {
            float rayN = fType < 1.5 ? 16.0 : fType < 2.5 ? 11.0 : 8.0;
            float ray = 0.5 + 0.5 * cos(chord * rayN * 6.28318);
            float rayFine = pow(ray, 2.2);
            // translucent membrane tapering toward outer edge, slightly firmer along fin rays and root
            alpha = mix(0.90, 0.54, smoothstep(0.08, 0.92, span)) + rayFine * 0.13;
            fc *= 0.88 + 0.16 * rayFine;
            // species-specific fin markings
            if (uSpecies < 0.5 && fType < 2.5) { // rainbow: crisp small spots on dorsal and tail
              vec2 fs = fishCellSpot(vec2(o.z, o.y) * 40.0 + 1.5, 0.60);
              fc = mix(fc, spotCol, smoothstep(0.20, 0.12, fs.x) * 0.82);
            } else if (uSpecies >= 0.5 && uSpecies < 1.5) { // brown: unspotted tail, sparse spots on dorsal only
              if (fType > 1.5 && fType < 2.5) {
                vec2 fs = fishCellSpot(vec2(o.z, o.y) * 30.0 + 3.1, 0.42);
                fc = mix(fc, vec3(0.07, 0.045, 0.02), smoothstep(0.19, 0.11, fs.x) * 0.78);
              } else if (fType < 1.5) {
                fc = mix(fc, vec3(0.42, 0.30, 0.13), 0.35);
              }
            } else if (uSpecies >= 1.5 && uSpecies < 2.5) { // cutthroat: spotted dorsal and tail, warm amber lower fins
              if (fType < 2.5) {
                vec2 fs = fishCellSpot(vec2(o.z, o.y) * 36.0 + 4.3, 0.56);
                fc = mix(fc, spotCol, smoothstep(0.19, 0.11, fs.x) * 0.82);
              } else {
                fc = mix(fc, vec3(0.68, 0.44, 0.22), 0.55);
              }
            } else if (uSpecies >= 2.5 && uSpecies < 3.5) { // brook: mottled dorsal, orange lower fins with white/black leading edge (NOT tail)
              if (fType > 1.5 && fType < 2.5) {
                float dm = smoothstep(0.15, 0.65, sin(o.z * 55.0 + sin(o.y * 60.0) * 2.0));
                fc = mix(vec3(0.09, 0.12, 0.07), vec3(0.56, 0.55, 0.32), dm * 0.65);
              } else if (fType > 3.5) {
                vec3 lower = vec3(0.76, 0.28, 0.07) * (0.9 + 0.14 * rayFine);
                float blk = smoothstep(0.28, 0.21, chord) * smoothstep(0.11, 0.16, chord);
                float wht = smoothstep(0.16, 0.10, chord);
                fc = mix(lower, vec3(0.03), blk * 0.92);
                fc = mix(fc, vec3(0.93, 0.92, 0.88), wht * 0.95);
                alpha = max(alpha, max(wht, blk) * 0.88);
              } else {
                fc = mix(vec3(0.16, 0.18, 0.11), vec3(0.42, 0.28, 0.13), span * 0.5) * (0.9 + 0.15 * rayFine);
              }
            } else { // mountain whitefish: clean smoky-silver translucent fins, no spots
              fc = mix(vec3(0.32, 0.31, 0.27), vec3(0.50, 0.49, 0.44), 1.0 - span * 0.6) * (0.9 + 0.16 * rayFine);
            }
          }
          col = fc;
        }
        diffuseColor.rgb = col;
        // coverage comes in steps of a few samples: a little ordered noise keeps the steps from showing as bands
        if (alpha < 0.999) alpha += (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) * 0.3;
        diffuseColor.a = clamp(alpha, 0.0, 1.0);
      `,
      // The flank is plated with guanine: it mirrors whatever light is about it, sliding from rose to green-gold with
      // the angle, so a trout is a dark back until it turns and flashes. The creek's caustics net the sunlight on it.
      aomap_fragment: /* glsl */`
        {
          vec3 fv = normalize(vViewPosition);
          float nv = clamp(abs(dot(normal, fv)), 0.0, 1.0);
          float flank = (1.0 - smoothstep(0.35, 0.8, abs(normalize(vObjN).y))) * step(vFin.x, 0.5) * smoothstep(0.02, 0.12, clamp(vObj.z + 0.5, 0.0, 1.0));
          float plates = 0.75 + 0.25 * sin(vObj.z * 260.0 + sin(vObj.y * 420.0) * 1.4);
          vec3 film = 0.5 + 0.5 * cos(6.2832 * (nv * 1.15 + vObj.y * 2.2 + vec3(0.02, 0.36, 0.62)));
          float shine = flank * plates * (0.16 + 0.55 * pow(1.0 - nv, 2.0)) * mix(0.75, 1.35, step(3.5, vSpecies));
          vec3 lit = reflectedLight.directDiffuse / max(diffuseColor.rgb, vec3(0.05));
          reflectedLight.directDiffuse += min(lit, vec3(2.0)) * mix(vec3(0.75), film, 0.45) * shine * 0.42;
          reflectedLight.indirectDiffuse += reflectedLight.indirectDiffuse / max(diffuseColor.rgb, vec3(0.05)) * mix(vec3(0.8), film, 0.35) * shine * 0.4;
          float cau = 1.0 + caustics(vWorldPos) * 1.15;
          reflectedLight.directDiffuse *= cau; reflectedLight.directSpecular *= cau;
          // light passes through the fins' membranes
          if (vFin.x > 0.5 && (vFin.x < 2.5 || vFin.x > 3.5)) reflectedLight.indirectDiffuse += diffuseColor.rgb * uSunColor * uSunIntensity * 0.035 * vFin.y * smoothstep(0.0, 0.2, uSunDir.y);
        }`,
    },
  };
  return patchMaterial(mat, hooks, 'fish');
}
// the same pose in the shadow map, so each fish lays a swimming shadow on the bed under it
function fishDepthMaterial() {
  const mat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
  return patchMaterial(mat, { vertexHead: fishVertHead, vertex: { begin_vertex: `$
        transformed = fishPose(transformed);` } }, 'fish-depth');
}

const SPECIES = [
  { id: 'rainbow', label: 'Rainbow Trout' },
  { id: 'brown', label: 'Brown Trout' },
  { id: 'cutthroat', label: 'Cutthroat Trout' },
  { id: 'brook', label: 'Brook Trout' },
  { id: 'whitefish', label: 'Mountain Whitefish' },
];

// past this far from the eye (m; High, Low) a fish under water can't be made out: it isn't drawn, and past FISH_SLOW it is
// only moved every FISH_SKIP-th frame
const FISH_FAR = 70, FISH_FAR_LOW = 45, FISH_SLOW = 34, FISH_SKIP = 4;
const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ'), _p = new THREE.Vector3(), _s = new THREE.Vector3();

const ROCK_CELL = 4;
const rockCellKey = (cx, cz) => ((cx + 1024) << 12) | (cz + 1024);

// how fast the tail beats (rad/s) to go v m/s through the water, for a fish len m long; work 0..1: pulling away
export const tailBeat = (v, len, work = 0) => Math.min(40, 5 + 3.9 * Math.max(0, v) / len + 9 * Math.max(0, work));

export class Fishes {
  constructor(scene, ctx, count = 24) {
    this.ctx = ctx;
    this.rng = new RNG(808);
    this.list = [];
    this.rockGrid = new Map();
    this.buildRockGrid(ctx?.water?.rocks || []);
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
      const L = rng.range(0.26, 0.48) * (sp === 1 ? 1.15 : sp === 3 ? 0.85 : 1);
      const f = {
        phase: rng.next() * 10, amp: 0.05, bend: 0, bank: 0, wait: 0, wake: 0, x, z, y: y0, home: { x, z }, heading: Math.PI, swim: 0, state: 'hold', timer: rng.range(1, 5),
        target: { x, z }, len: L, species: sp, vy: 0, pitch: 0, nextRise: rng.range(8, 40), nextJump: rng.range(100, 400), flee: 0,
        ...temper(rng), yawV: 0, was: 'hold', since: 0, kick: 0, kickT: 0, snack: rng.range(3, 20), sx: 0, vUp: 0, low: 0,
        pick: { r: Math.max(0.35, L), label: SPECIES[sp].label, guide: SPECIES[sp].id, kind: 'fish', sys: this },
      };
      f.pick.obj = f;
      this.list.push(f);
    }
    // the trout in one mesh, the whitefish in another
    const mat = fishMaterial(), depth = fishDepthMaterial();
    this.meshes = [false, true].map((wf) => {
      const n = this.list.reduce((c, f) => c + ((f.species === 4) === wf ? 1 : 0), 0);
      const geo = fishGeometry(wf);
      const im = new THREE.InstancedMesh(geo, mat, Math.max(1, n));
      const swim = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, n) * 4), 4);
      swim.setUsage(THREE.DynamicDrawUsage); im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aSwim', swim);
      im.customDepthMaterial = depth;
      im.castShadow = true; im.receiveShadow = true;
      im.frustumCulled = false; // (only the fish near enough and in front are dealt out: see sync)
      im.matrixAutoUpdate = false;
      im.userData.wf = wf; im.name = 'fish';
      scene.add(im);
      return im;
    });
    this.frame = 0; this.picks = [];
    this.riseRate = 1;   // how readily they feed at the surface just now (the hour's hatch; core/fishing.js sets it)
    this.sync(null, null);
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

  // move a fish (one nobody can see) to live at (x, z); false if there isn't room for it there
  settle(f, x, z) {
    const depth = waterDepthAt(x, z);
    if (depth < 0.5 || !isWater(x, z)) return false;
    const y = waterLevel(z) - clamp(depth * 0.55, 0.22, 0.9);
    if (!this.rockClear(x, z, y, 0.55) || !this.fishClear(x, z, y, Math.PI, f.len)) return false;
    for (const g of this.list) if (g !== f && Math.hypot(g.x - x, g.z - z) < 1.2) return false;
    f.x = f.home.x = f.target.x = x; f.z = f.home.z = f.target.z = z; f.y = y;
    f.heading = Math.PI; f.state = 'hold'; f.timer = 2 + Math.random() * 3; f.pitch = f.bend = f.bank = f.yawV = f.vUp = f.sx = 0; f.spookT = 0; f.watch = null;
    return true;
  }

  scare(x, z, r) {
    for (const f of this.list) {
      const d = Math.hypot(f.x - x, f.z - z);
      if (d < r && f.state !== 'jump' && f.state !== 'hooked') {
        f.state = 'flee'; f.timer = 0.8 + Math.random() * 0.8; f.watch = null;
        f.fleeDir = Math.atan2(f.x - x, f.z - z) + (Math.random() - 0.5) * 0.8;
      }
    }
  }

  pickables() { return listPicks(this.list, this.picks, null, 0); }

  // Deal the fish worth drawing out to the instanced meshes. Called once everything that moves them has run (Fishing
  // plays a hooked one after update). Without a camera every fish is dealt (the shader warm-up at boot).
  sync(cam, fwd) {
    const far = lowTier() ? FISH_FAR_LOW : FISH_FAR;
    for (const im of this.meshes) {
      const M = im.instanceMatrix, S = im.geometry.attributes.aSwim;
      let n = 0;
      for (const f of this.list) {
        if ((f.species === 4) !== im.userData.wf) continue;
        if (cam) {
          const dx = f.x - cam.x, dy = f.y - cam.y, dz = f.z - cam.z;
          if (dx * dx + dy * dy + dz * dz > far * far || dx * fwd.x + dy * fwd.y + dz * fwd.z < -3) continue;
        }
        _q.setFromEuler(_e.set(-(f.pitch || 0), f.heading, f.bank));
        _m4.compose(_p.set(f.x, f.y, f.z), _q, _s.setScalar(f.len));
        _m4.toArray(M.array, n * 16);
        const k = n * 4;
        S.array[k] = f.phase; S.array[k + 1] = f.amp; S.array[k + 2] = f.bend; S.array[k + 3] = f.species;
        n++;
      }
      im.count = n; im.visible = n > 0;
      if (n) { M.needsUpdate = true; S.needsUpdate = true; }
    }
  }

  update(dt, cam = null) {
    this.frame++;
    for (let i = 0; i < this.list.length; i++) {
      const f = this.list[i];
      if (f.state === 'hooked') {
        // on the line: Fishing moves it; here it only thrashes
        f.amp = 0.12; f.phase += 22 * dt; f.bend *= Math.exp(-dt * 4); f.bank *= Math.exp(-dt * 4); f.wait = 0;
        continue;
      }
      // far-off fish swim on, but in longer strides (their turns are spread over the frames, not all on one)
      f.wait += dt;
      if (cam && f.state !== 'jump') {
        const dx = f.x - cam.x, dz = f.z - cam.z;
        if (dx * dx + dz * dz > FISH_SLOW * FISH_SLOW && (this.frame + i) % FISH_SKIP) continue;
      }
      const step = Math.min(f.wait, 0.1);
      f.wait = 0;
      this.swim(f, step);
    }
  }

  swim(f, dt) {
    const { water, parts, audio } = this.ctx;
    const rng = this.rng;
    {
      const h0 = f.heading;
      const fl = flowAt(f.x, f.z, this.flow);
      const flowSp = Math.hypot(fl.x, fl.z);
      const wl = waterLevel(f.z);
      const depth = waterDepthAt(f.x, f.z);
      let desired = f.heading, swimT = 0, effort = 0;
      if (f.state !== f.was) { f.was = f.state; f.since = 0; }
      f.since += dt; f.low -= dt;
      const y0 = f.y;
      f.timer -= dt;
      f.nextRise -= dt * this.riseRate; f.nextJump -= dt;
      if (f.state === 'hold' || f.state === 'cruise') {
        const dx = f.target.x - f.x, dz = f.target.z - f.z;
        const dist = Math.hypot(dx, dz);
        const upstream = Math.atan2(-fl.x, -fl.z - 1e-4);
        if (f.watch) {
          // something has caught its eye (a fly): it turns, comes up to it and hangs just off it, looking
          const w = f.watch, wx = w.x - f.x, wz = w.z - f.z, gap = Math.hypot(wx, wz) - w.off;
          desired = Math.atan2(wx, wz);
          swimT = clamp(gap * 1.7, -0.25, w.dash ? 2.6 : 1.25);
          f.timer = 2; f.nextRise = Math.max(f.nextRise, 6);
        } else {
          // The way it wants to go over the ground, less the way the creek carries it: that is the water it has to swim
          // through. So it noses into the current to hold its place, crabs across it at an angle to slip sideways, and
          // to go down it simply eases off and drops back tail first.
          const t = U.uTime.value + f.beat, far = dist > 0.8;
          // on its way somewhere it kicks and glides, kicks and glides; at its lie it sways, never quite still, and now
          // and then slides out to take something drifting by, and back
          if ((f.kickT -= dt) < 0) { f.kick = f.kick ? 0 : 1; f.kickT = (f.kick ? rng.range(0.4, 0.9) : rng.range(0.4, 1.3)) / f.brisk; }
          if ((f.snack -= dt) < 0) { f.sx = f.sx ? 0 : rng.range(0.22, 0.45) * (rng.chance(0.5) ? 1 : -1); f.snack = f.sx ? 0.5 : rng.range(6, 26); }
          const kick = far ? 0.45 + 0.75 * f.kick : 1, sway = far ? 0 : 1, go = Math.min(0.62, dist * 0.7) * kick * f.brisk, ux = dist > 1e-3 ? dx / dist : 0, uz = dist > 1e-3 ? dz / dist : 0;
          const side = sway * (0.055 * Math.sin(t * 0.61) + 0.03 * Math.sin(t * 1.37) + f.sx * 1.5), cx = flowSp > 0.05 ? -fl.z / flowSp : 1, cz = flowSp > 0.05 ? fl.x / flowSp : 0;
          const wx = ux * go + cx * side - fl.x, wz = uz * go + cz * side - fl.z, need = Math.hypot(wx, wz);
          desired = need > 0.12 ? Math.atan2(wx, wz) : flowSp > 0.08 ? upstream : f.heading + Math.sin(t * 0.8) * 0.25;
          // (it can be going the wrong way round for that: then it turns first)
          swimT = need * Math.max(0.15, Math.cos(wrapAngle(desired - f.heading)));
        }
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
        // Startled, it bends almost double and whips round (the first tenth of a second), then drives off with a few hard
        // strokes, weaving, and glides to a stop
        const q = f.since;
        desired = f.fleeDir + 0.4 * Math.sin(q * 11 + f.beat) * Math.exp(-q * 1.6) * (q > 0.12 ? 1 : 0);
        swimT = q < 0.09 ? 0.7 : (0.7 + 2.9 * Math.exp(-Math.max(0, q - 0.35) * 2.2)) * f.brisk; effort = q < 0.6 ? 1 : 0;
        if (f.timer < 0) { f.state = 'hold'; f.timer = 2.5; f.target.x = f.x; f.target.z = f.z; f.low = 5; } // (and lies low a while)
      } else if (f.state === 'rise') {
        // it tips up and lets the current lift it, with a stroke or two at the end
        swimT = flowSp + 0.12; effort = f.y > wl - 0.2 ? 0.5 : 0;
        const ty = wl - 0.05;
        f.y += (ty - f.y) * Math.min(1, dt * 3.4 * smooth(f.since / 0.45));
        if (f.y > wl - 0.09) {
          water.disturb(f.x + Math.sin(f.heading) * f.len * 0.4, f.z + Math.cos(f.heading) * f.len * 0.4, 0.25, 0.025);
          audio && audio.play('sip', { x: f.x, y: wl, z: f.z, gain: 0.5 });
          f.roseAt = U.uTime.value;   // (a fish feeding on top: the fly rod wants to know)
          f.state = 'hold'; f.timer = 1.5;
        }
      } else if (f.state === 'jumpPrep') {
        swimT = 1.8; effort = 1;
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
        effort = 1;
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
        const flee = f.state === 'flee', start = flee && f.since < 0.14;
        f.heading = steerYaw(f, f.heading, desired, start ? 15 : flee ? 6.5 : f.watch ? 3.6 : 2.6, start ? 260 : flee ? 70 : 11, dt);
        // hard to get going in a hurry, and slow to lose its way on the glide
        f.swim = approach(f.swim, swimT, flee ? 16 : 1.8 + Math.max(0, swimT) * 1.2, flee ? 4 : 1.5, dt);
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
          const lie = f.watch ? f.watch.y : wlNow - clamp(depthNow * (f.low > 0 ? 0.75 : 0.55), 0.16, 1.1) + Math.sin((U.uTime.value + f.beat) * 0.7) * 0.03;
          const ty = clamp(lie, Math.min(minY, maxY), maxY);
          f.vUp = follow(f.vUp, (ty - f.y) * 2.0, 0.18, dt);
          f.y += f.vUp * dt;
          if (f.y < minY && minY <= maxY) f.y = minY;
          if (f.y > maxY) f.y = maxY;
        }
        else f.vUp = (f.y - y0) / Math.max(dt, 1e-3);
        // nose up as it climbs through the water, down as it sinks away
        f.pitch = follow(f.pitch, clamp(Math.atan2((f.y - y0) / Math.max(dt, 1e-3), Math.max(0.35, f.swim)), -0.45, 0.6), 0.12, dt);
      }
      // The tail beats as often as the speed through the water asks (in body lengths a second), and as wide as it is
      // working: hard to speed up, hardly at all on the glide
      const U_L = Math.max(0, f.swim) / f.len, lag = clamp((swimT - f.swim) * 1.2, -1, 1), work = Math.max(effort, lag);
      f.amp = follow(f.amp, clamp((0.028 + 0.011 * U_L) * (1 + 0.7 * lag) + 0.03 * Math.max(0, work), 0.018, 0.13), work > 0.5 ? 0.06 : 0.22, dt);
      f.phase = (f.phase + tailBeat(f.swim, f.len, work) * dt) % (Math.PI * 200);
      // it bows into its turns and leans with them
      const turn = Math.atan2(Math.sin(f.heading - h0), Math.cos(f.heading - h0)) / Math.max(dt, 1e-3);
      f.bend = follow(f.bend, clamp(turn * 0.32, -1, 1), f.state === 'flee' ? 0.045 : 0.13, dt);
      f.bank += (clamp(-turn * 0.09, -0.35, 0.35) - f.bank) * Math.min(1, dt * 5);
      // a fish driving along just under the surface pushes a wake up over its back
      if (f.state === 'flee' && wl - f.y < 0.34 && (f.wake -= dt) < 0) {
        f.wake = 0.09;
        water.disturb(f.x + Math.sin(f.heading) * f.len * 0.4, f.z + Math.cos(f.heading) * f.len * 0.4, 0.2, 0.012);
      }
    }
  }
}
