// Creek hydraulics: a 2D shallow-water ("virtual pipes") solver over the real creek bed and boulders, on a channel-space
// grid (lat, z): lat is the offset across the meandering creek, z runs downstream.
//
// What it solves is the *disturbance* of the creek about its designed water level: eta is the surface's height above
// waterLevel(z), so everything else that samples the water (fish, camera, terrain wetness) still agrees with it. The
// flow is driven toward the undisturbed stream profile, and the rocks are real walls in it, so water piles up on their
// upstream faces, draws down and speeds past their flanks and sheds swirls behind them.
//
//   bedTex  static (RGBA float): bed elevation b, rock top elevation, signed distance to emergent boulders, depth H
//   flowTex static (RGBA half):  undisturbed velocity (vl, vz), solid mask, riffle foam source
//   state   ping-pong MRT:       [0] face velocities u, w, vorticity, foam   [1] eta, divergence, speed
//
// Each step is two passes: velocities from the old surface (semi-Lagrangian advection, pressure gradient, bed forcing,
// vorticity confinement), then surface and foam from the new velocities (upwind fluxes through the cell faces).
import * as THREE from 'three';
import { WF_Z, WF_LEN, streamCenter, streamHalfW, streamSlope, waterLevel, streamSpeed, streamTurb, groundAt, setFlowSampler } from './shape.js';
import { rockTopAt } from './rocks.js';
import { U } from '../core/env.js';
import { clamp, smoothstep } from '../noise.js';

export const SIM = { latMin: -14, latMax: 14, z0: -150, z1: 150, W: 256, H: 2752 };
SIM.dLat = SIM.latMax - SIM.latMin; SIM.dZ = SIM.z1 - SIM.z0;
SIM.cell = SIM.dLat / SIM.W;

const NO_ROCK = -100;       // rock top where there is no rock
const SDF_MAX = 2;          // the signed distance saturates here (m)
const SOLID_H = 0.012;      // less water than this over bed or rock: a wall
const STEP = 1 / 60;
const WARM_STEPS = 300;     // five seconds of flow, so wakes and pillows are standing by the time they are seen
// window of the CPU readback and of the caustic map, metres either side of the focus
const READ = { W: 128, H: 512, half: 28 };
const CAUSTIC = { W: 512, H: 960, half: 26 };

const fsVert = /* glsl */`out vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const common = /* glsl */`
precision highp float;
precision highp int;
uniform sampler2D tBed;
uniform sampler2D tFlow;
in vec2 vUv;
const ivec2 SIZE = ivec2(${SIM.W}, ${SIM.H});
const vec2 N = vec2(${SIM.W.toFixed(1)}, ${SIM.H.toFixed(1)});
const vec2 ORIGIN = vec2(${SIM.latMin.toFixed(1)}, ${SIM.z0.toFixed(1)});
const vec2 DOMAIN = vec2(${SIM.dLat.toFixed(1)}, ${SIM.dZ.toFixed(1)});
const float CELL = ${SIM.cell.toFixed(6)};
const float SOLID_H = ${SOLID_H.toFixed(4)};
const float G = 9.81;
const float DT = ${STEP.toFixed(7)};
const float WFZ = ${WF_Z.toFixed(3)};
const float WFLEN = ${WF_LEN.toFixed(3)};
ivec2 cl(ivec2 c){ return clamp(c, ivec2(0), SIZE - 1); }
float depthAt(ivec2 c){ return texelFetch(tBed, cl(c), 0).a; }
bool solid(ivec2 c){ return depthAt(c) < SOLID_H; }
// the wave-carrying depth: capped, so waves stay well inside the step's stability limit and deep pools don't race
float waveDepth(ivec2 c){ return clamp(depthAt(c), 0.03, 0.45); }
// 0 on open water, 1 in the falling sheet and at the far ends of the grid, where waves leave the model
float sponge(vec2 m){
  float fall = smoothstep(WFZ - 0.45, WFZ - 0.05, m.y) * (1.0 - smoothstep(WFZ + WFLEN, WFZ + WFLEN + 0.3, m.y));
  float ends = 1.0 - smoothstep(0.0, 4.0, min(m.y - ${SIM.z0.toFixed(1)}, ${SIM.z1.toFixed(1)} - m.y));
  return max(fall, ends);
}
`;

const moverGLSL = /* glsl */`
uniform vec4 uMovers[4];   // lat, z, radius, 0
uniform vec4 uMoverVel[4]; // vl, vz
`;

const velFrag = /* glsl */`
${common}
${moverGLSL}
uniform sampler2D tVel;
uniform sampler2D tHgt;
uniform sampler2D tChuteCov;
uniform float uTime;
uniform float uSeason;
uniform float uSnow;
out vec4 outColor;
// face velocities live half a cell along from the texel centres: u on the lat face, w on the downstream face
vec2 velAt(vec2 p){
  return vec2(texture(tVel, (p - vec2(0.5, 0.0)) / N).r, texture(tVel, (p - vec2(0.0, 0.5)) / N).g);
}
float eta(ivec2 c){ return texelFetch(tHgt, cl(c), 0).r; }
float curl(ivec2 c){ return texelFetch(tVel, cl(c), 0).b; }
float hash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }

// one face: axis 0 = between cell c and c + (1,0), axis 1 = between c and c + (0,1)
float face(ivec2 c, int axis){
  ivec2 e = axis == 0 ? ivec2(1, 0) : ivec2(0, 1);
  ivec2 n = axis == 0 ? ivec2(0, 1) : ivec2(1, 0);
  vec2 p = vec2(c) + 0.5 + 0.5 * vec2(e);      // the face, in cell units
  vec2 m = ORIGIN + p / N * DOMAIN;            // ... and in metres
  for (int i = 0; i < 4; i++) {
    if (uMovers[i].z > 0.0 && distance(m, uMovers[i].xy) < uMovers[i].z) return axis == 0 ? uMoverVel[i].x : uMoverVel[i].y;
  }
  ivec2 d = c + e;
  if (solid(c) || solid(d) || d.x >= SIZE.x) return 0.0;
  vec2 v = velAt(p);
  vec2 back = p - v * DT / CELL;
  vec2 va = velAt(back);
  float u = axis == 0 ? va.x : va.y;
  u -= G * DT * (eta(d) - eta(c)) / CELL;
  // seasonal discharge: brisker summer snowmelt, crisp autumn baseflow, calmer cold winter
  float seasonFlow = mix(1.06, 0.96, clamp(uSeason, 0.0, 1.0));
  seasonFlow = mix(seasonFlow, 0.86, uSnow);
  // the slope pulls and the bed drags: between them the flow settles to the stream's own profile
  vec2 U0 = texture(tFlow, p / N).rg * seasonFlow;
  float u0 = axis == 0 ? U0.x : U0.y;
  float H = min(waveDepth(c), waveDepth(d));
  u += (u0 - u) * DT * (0.9 + 1.2 * (1.0 - smoothstep(0.03, 0.12, H)));
  // plunge-pool outflow jets driven by active waterfall chutes: surging downstream punch + radial fanning
  // and turbulent shear so the pool spins up real eddies around the plunge boulders and fallen log
  float pz = m.y - (WFZ + WFLEN);
  if (pz > -0.25 && pz < 2.8) {
    float cu = clamp(p.x / N.x, 0.0, 1.0);
    float cov = texture(tChuteCov, vec2(cu, 0.5)).r;
    if (cov > 0.02) {
      float jet = smoothstep(-0.15, 0.35, pz) * (1.0 - smoothstep(0.9, 2.7, pz)) * cov * seasonFlow;
      float surge = 0.65 + 0.35 * sin(uTime * 3.3 + m.x * 1.9 + pz * 0.9) * cos(uTime * 2.1 - m.x * 1.3);
      if (axis == 1) {
        u += DT * 4.2 * jet * surge;
      } else {
        float covL = texture(tChuteCov, vec2(clamp(cu - 3.0 / N.x, 0.0, 1.0), 0.5)).r;
        float covR = texture(tChuteCov, vec2(clamp(cu + 3.0 / N.x, 0.0, 1.0), 0.5)).r;
        float fan = (covL - covR) * 2.4;
        float shear = sin(uTime * 2.9 + m.x * 2.5 + pz * 1.6) * 0.85;
        u += DT * 2.6 * jet * (fan + shear);
      }
    }
  }
  // vorticity confinement: give back the swirl the advection smears away
  float wc = curl(c), wd = curl(d);
  vec2 g = vec2(0.0);
  float along = abs(wd) - abs(wc);
  float across = 0.25 * (abs(curl(c + n)) + abs(curl(d + n)) - abs(curl(c - n)) - abs(curl(d - n)));
  g = axis == 0 ? vec2(along, across) : vec2(across, along);
  float gl = length(g);
  if (gl > 1e-4) {
    vec2 nv = g / gl;
    float om = 0.5 * (wc + wd);
    u += 2.6 * CELL * DT * om * (axis == 0 ? nv.y : -nv.x);
  }
  // a little unsteadiness beside the stones, so their wakes start to shed
  if (solid(c + n) || solid(c - n) || solid(c - e) || solid(d + e)) {
    float t = uTime * 1.7 + hash(vec2(c / 6)) * 6.2831;
    u += DT * 0.9 * sin(t) * min(length(U0), 1.5);
  }
  return clamp(u, -2.6, 2.6);
}
void main(){
  ivec2 c = ivec2(gl_FragCoord.xy);
  outColor = vec4(face(c, 0), face(c, 1), 0.0, 0.0);
}`;

const heightFrag = /* glsl */`
${common}
${moverGLSL}
uniform sampler2D tNew;    // this step's face velocities
uniform sampler2D tVel;    // last step's state (foam)
uniform sampler2D tHgt;
uniform sampler2D tChuteCov;
uniform float uTime;
uniform float uSeason;
uniform float uSnow;
uniform vec4 uDrops[24];
uniform int uDropCount;
uniform float uRain;
uniform float uSeed;
layout(location = 0) out vec4 outVel;
layout(location = 1) out vec4 outHgt;
float hash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float eta(ivec2 c){ return texelFetch(tHgt, cl(c), 0).r; }
vec2 nv(ivec2 c){ return texelFetch(tNew, cl(c), 0).rg; }
vec2 centre(ivec2 c){ return 0.5 * (nv(c) + vec2(nv(c - ivec2(1, 0)).x, nv(c - ivec2(0, 1)).y)); }
// flux through the face between a (upstream side of +axis) and b, carrying the upwind column
float flux(ivec2 a, ivec2 b, float u){
  ivec2 up = u > 0.0 ? a : b;
  return u * max(waveDepth(up) + eta(up), 0.0);
}
void main(){
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec2 f = nv(c);
  vec4 old = texelFetch(tVel, c, 0);
  if (solid(c)) { outVel = vec4(f, 0.0, 0.0); outHgt = vec4(0.0); return; }
  float uR = f.x, uL = nv(c - ivec2(1, 0)).x, wT = f.y, wB = nv(c - ivec2(0, 1)).y;
  float FR = flux(c, c + ivec2(1, 0), uR), FL = flux(c - ivec2(1, 0), c, uL);
  float FT = flux(c, c + ivec2(0, 1), wT), FB = flux(c - ivec2(0, 1), c, wB);
  float e0 = eta(c), H = waveDepth(c);
  float e = e0 - DT / CELL * (FR - FL + FT - FB);
  // take the grid-scale chatter out, and let slow build-ups drain away
  float nb = 0.0, nn = 0.0;
  ivec2 o[4] = ivec2[4](ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1));
  for (int i = 0; i < 4; i++) if (!solid(c + o[i])) { nb += eta(c + o[i]); nn += 1.0; }
  if (nn > 0.0) e += (nb / nn - e0) * 0.03;
  e *= 1.0 - 0.7 * DT;

  vec2 vc = centre(c);
  float speed = length(vc);
  float om = (centre(c + ivec2(1, 0)).y - centre(c - ivec2(1, 0)).y - centre(c + ivec2(0, 1)).x + centre(c - ivec2(0, 1)).x) / (2.0 * CELL);
  float div = (uR - uL + wT - wB) / CELL;

  // foam: carried with the water, made where it folds together, tumbles, races over the shallows or slaps a stone
  vec2 back = vec2(c) + 0.5 - vc * DT / CELL;
  float foam = texture(tVel, back / N).a;
  float fnb = texture(tVel, (back + vec2(1.0, 0.0)) / N).a + texture(tVel, (back - vec2(1.0, 0.0)) / N).a
            + texture(tVel, (back + vec2(0.0, 1.0)) / N).a + texture(tVel, (back - vec2(0.0, 1.0)) / N).a;
  foam = mix(foam, fnb * 0.25, 0.04);
  vec2 m = ORIGIN + (vec2(c) + 0.5) / N * DOMAIN;
  float d = texelFetch(tBed, c, 0).b;
  float froude = speed / sqrt(G * max(depthAt(c), 0.04));
  float flick = hash(vec2(c / 2) + floor(uTime * 6.0));
  float src = smoothstep(1.0, 4.0, -div) * 1.5
            + smoothstep(3.0, 8.0, abs(om)) * smoothstep(0.3, 1.0, speed) * 0.65
            + smoothstep(1.0, 1.9, froude) * 0.45
            + (1.0 - smoothstep(0.03, 0.25, d)) * smoothstep(0.12, 1.0, speed) * 2.6
            + texture(tFlow, vUv).a * 0.55;

  // SWE-driven plunge-pool agitation & foam aeration right where active chutes impact
  float pz = m.y - (WFZ + WFLEN);
  float inPool = smoothstep(-0.2, 0.4, pz) * (1.0 - smoothstep(12.0, 20.0, pz));
  if (pz > -0.25 && pz < 2.4) {
    float cov = texture(tChuteCov, vec2(vUv.x, 0.5)).r;
    if (cov > 0.02) {
      float plunge = smoothstep(-0.15, 0.25, pz) * (1.0 - smoothstep(0.75, 2.1, pz)) * cov;
      float seasonEnergy = mix(1.08, 0.92, clamp(uSeason * 0.5, 0.0, 1.0));
      float chop = sin(uTime * 6.1 + m.x * 3.5 + pz * 4.2) * cos(uTime * 4.3 - m.x * 2.7 + pz * 2.9)
                 + 0.5 * sin(uTime * 9.7 - m.x * 5.8 + pz * 3.1);
      e += plunge * chop * 0.042 * DT * 18.0 * seasonEnergy;
      src += plunge * (1.35 + 1.05 * flick) * seasonEnergy;
    }
  }

  foam += src * DT * (0.4 + 1.2 * flick);
  // keep plunge-pool foam rafts alive longer so they genuinely drift & swirl around the boulders and fallen log
  float poolDecay = mix(1.0, 0.68, inPool);
  foam *= exp(-DT * (0.85 + 1.2 * smoothstep(0.6, 0.05, speed)) * poolDecay);

  for (int i = 0; i < 24; i++) {
    if (i >= uDropCount) break;
    vec4 dr = uDrops[i];
    float dist = length(m - dr.xy);
    if (dist < dr.z) {
      float k = cos(dist / dr.z * 1.5707963);
      e -= dr.w * k * k;
      foam += abs(dr.w) * k * 4.0 * step(0.0, dr.w);
    }
  }
  if (uRain > 0.0) {
    float rr = hash(vec2(c) + uSeed * 17.0);
    if (rr > 1.0 - uRain * 0.0009) e -= 0.025;
  }
  float s = sponge(m);
  e *= 1.0 - s * 0.35;
  // never drain a cell dry, never pile up past a hand's breadth or two
  e = clamp(e, max(-0.2, -0.7 * H), 0.24);
  if (!(abs(e) < 1.0)) e = 0.0;
  outVel = vec4(f, clamp(om, -30.0, 30.0), clamp(foam, 0.0, 3.0));
  outHgt = vec4(e, div, speed, 0.0);
}`;

const initFrag = /* glsl */`
${common}
layout(location = 0) out vec4 outVel;
layout(location = 1) out vec4 outHgt;
void main(){
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec2 v = solid(c) ? vec2(0.0) : texture(tFlow, vUv).rg;
  outVel = vec4(v, 0.0, 0.0);
  outHgt = vec4(0.0, 0.0, length(v), 0.0);
}`;

const readFrag = /* glsl */`
precision highp float;
uniform sampler2D tVel;
uniform sampler2D tHgt;
uniform vec2 uWin;   // v of the window's start and its height in v
in vec2 vUv;
out vec4 outColor;
void main(){
  vec2 uv = vec2(vUv.x, uWin.x + vUv.y * uWin.y);
  vec4 v = texture(tVel, uv);
  float e = texture(tHgt, uv).r;
  outColor = vec4(v.r / 6.0 + 0.5, v.g / 6.0 + 0.5, e / 0.6 + 0.5, v.a / 3.0);
}`;

// Caustics: sunlight bends where the surface slopes, so the light reaching the bed is bunched where the surface is
// convex and thinned where it is hollow. For each point of the window: the curvature (Hessian) of the solved surface
// plus the small ripples carried along by the flow, and the area ratio of the refracted beam (its Jacobian) at a
// shallow and a deeper bed. R = shallow intensity, G = deep, 1 = flat water.
const causticFrag = /* glsl */`
precision highp float;
uniform sampler2D tBed;
uniform sampler2D tVel;
uniform sampler2D tHgt;
uniform sampler2D tDetail;
uniform float uTime;
uniform vec2 uWin;   // z of the window's start and its length
in vec2 vUv;
out vec4 outColor;
const vec2 N = vec2(${SIM.W.toFixed(1)}, ${SIM.H.toFixed(1)});
const vec2 ORIGIN = vec2(${SIM.latMin.toFixed(1)}, ${SIM.z0.toFixed(1)});
const vec2 DOMAIN = vec2(${SIM.dLat.toFixed(1)}, ${SIM.dZ.toFixed(1)});
const float CELL = ${SIM.cell.toFixed(6)};
vec2 slopeTex(vec2 p, float lod){ return textureLod(tDetail, p, lod).rg * 2.0 - 1.0; }
// the slope of the ripples riding on the current at m (two-phase flow map)
vec2 ripples(vec2 m, vec2 o0, vec2 o1, float w){
  // (sampled no finer than the map's own texels, or the pattern breaks up into grain)
  vec2 a = slopeTex((m - o0) * 0.31, 2.1) + slopeTex((m - o0) * 0.57 + 0.21 + uTime * vec2(0.033, -0.027), 2.8) * 0.8;
  vec2 b = slopeTex((m - o1) * 0.31 + 0.5, 2.1) + slopeTex((m - o1) * 0.57 + 0.71 - uTime * vec2(0.029, 0.037), 2.8) * 0.8;
  return mix(a, b, w);
}
void main(){
  vec2 m = vec2(ORIGIN.x + vUv.x * DOMAIN.x, uWin.x + vUv.y * uWin.y);
  vec2 uv = (m - ORIGIN) / DOMAIN;
  if (texelFetch(tBed, ivec2(clamp(uv, 0.0, 0.9999) * N), 0).b > 0.0 && texelFetch(tBed, ivec2(clamp(uv, 0.0, 0.9999) * N), 0).a < -0.4) { outColor = vec4(1.0, 1.0, 0.0, 1.0); return; }
  vec2 vel = texture(tVel, uv).rg;
  float T = 1.3;
  float ph0 = fract(uTime / T), ph1 = fract(uTime / T + 0.5);
  float w = abs(ph0 - 0.5) * 2.0;
  vec2 o0 = vel * ph0 * T, o1 = vel * ph1 * T;
  float d = 0.065;
  vec2 xp = ripples(m + vec2(d, 0.0), o0, o1, w), xm = ripples(m - vec2(d, 0.0), o0, o1, w);
  vec2 yp = ripples(m + vec2(0.0, d), o0, o1, w), ym = ripples(m - vec2(0.0, d), o0, o1, w);
  // tDetail holds normals (minus the gradient): flip the sign for the height's curvature
  float hxx = -(xp.x - xm.x) / (2.0 * d), hyy = -(yp.y - ym.y) / (2.0 * d), hxy = -(yp.x - ym.x + xp.y - xm.y) / (4.0 * d);
  float rippleK = 1.25 * (0.75 + min(length(vel), 1.6) * 0.35);
  hxx *= rippleK; hyy *= rippleK; hxy *= rippleK;
  // the solved surface: bow waves, ring ripples from stones, wakes
  vec2 ex = vec2(CELL / DOMAIN.x * 1.5, 0.0), ey = vec2(0.0, CELL / DOMAIN.y * 1.5);
  float s = 1.5 * CELL;
  float c = texture(tHgt, uv).r;
  float l = texture(tHgt, uv - ex).r, r = texture(tHgt, uv + ex).r, dn = texture(tHgt, uv - ey).r, up = texture(tHgt, uv + ey).r;
  float diag = texture(tHgt, uv + ex + ey).r + texture(tHgt, uv - ex - ey).r - texture(tHgt, uv + ex - ey).r - texture(tHgt, uv - ex + ey).r;
  // (not against the stones: a wall cell holds no height, and the step to it would ring every rock in light)
  float open = smoothstep(0.12, 0.35, texelFetch(tBed, ivec2(clamp(uv, 0.0, 0.9999) * N), 0).b) * 0.7;
  hxx += (l + r - 2.0 * c) / (s * s) * open;
  hyy += (dn + up - 2.0 * c) / (s * s) * open;
  hxy += diag / (4.0 * s * s) * open;
  vec2 I;
  vec2 D = vec2(0.11, 0.24);
  for (int i = 0; i < 2; i++) {
    float k = D[i];
    float J = (1.0 - k * hxx) * (1.0 - k * hyy) - k * k * hxy * hxy;
    I[i] = 1.0 / max(abs(J), 0.24);
  }
  outColor = vec4(I, 0.0, 1.0);
}`;

export class Hydro {
  constructor(renderer, rocks, detailTex) {
    this._ch = { lat: 0, s: 0, k: 1 }; this._sv = { vl: 0, vz: 0, eta: 0 };   // scratch: see channel() and solved()
    this.renderer = renderer;
    this.rocks = rocks;
    this.drops = [];
    this.acc = 0;
    this.warm = WARM_STEPS;
    this.stats = { steps: 0, reads: 0 };
    this.win = { z0: 0, len: READ.half * 2, data: new Uint8Array(READ.W * READ.H * 4), valid: false, pending: false, age: 0 };
    this.causticOdd = 0;
    this.causticEvery = 1;
    this.movers = new Map();
    this.buildFields();
    this.buildPasses(detailTex);
    this._flow = (x, z, out) => this.sampleFlow(x, z, out);
    setFlowSampler(this._flow);
    this.init();
  }

  // ---------- static fields ----------
  buildFields() {
    const { W, H } = SIM;
    this.ground = new Float32Array(W * H);
    this.level = new Float32Array(H);
    this.rowC = new Float32Array(H); this.rowK = new Float32Array(H);
    for (let j = 0; j < H; j++) {
      const z = SIM.z0 + (j + 0.5) * SIM.cell;
      const c = streamCenter(z), k = Math.sqrt(1 + streamSlope(z) ** 2);
      this.level[j] = waterLevel(z); this.rowC[j] = c; this.rowK[j] = k;
    }
    // the ground is far coarser than the cells here, so sample every other cell each way and fill in between
    // (a quarter of the lookups, which this has to make before the first frame)
    const g = this.ground;
    for (let j = 0; j < H; j += 2) {
      const z = SIM.z0 + (j + 0.5) * SIM.cell, c = this.rowC[j], k = this.rowK[j], row = j * W;
      const at = (i) => groundAt(c + (SIM.latMin + (i + 0.5) * SIM.cell) * k, z);
      for (let i = 0; i < W; i += 2) g[row + i] = at(i);
      for (let i = 1; i < W - 1; i += 2) g[row + i] = (g[row + i - 1] + g[row + i + 1]) * 0.5;
      g[row + W - 1] = at(W - 1);
    }
    for (let j = 1; j < H; j += 2) {
      const above = j * W - W, below = j < H - 1 ? j * W + W : above;
      for (let i = 0; i < W; i++) g[j * W + i] = (g[above + i] + g[below + i]) * 0.5;
    }
    this.bed = new Float32Array(W * H * 4);
    this.bedTex = new THREE.DataTexture(this.bed, W, H, THREE.RGBAFormat, THREE.FloatType);
    this.bedTex.magFilter = this.bedTex.minFilter = THREE.NearestFilter; // (read with texelFetch: no float filtering needed)
    this.bedTex.wrapS = this.bedTex.wrapT = THREE.ClampToEdgeWrapping;
    this.bedTex.generateMipmaps = false;
    this.bedTex.onUpdate = () => { this._bedLive = true; };

    const FW = this.FW = 128, FH = this.FH = 1376;
    this.flowHalf = new Uint16Array(FW * FH * 4);
    this.flowTex = new THREE.DataTexture(this.flowHalf, FW, FH, THREE.RGBAFormat, THREE.HalfFloatType);
    this.flowTex.magFilter = this.flowTex.minFilter = THREE.LinearFilter;
    this.flowTex.wrapS = this.flowTex.wrapT = THREE.ClampToEdgeWrapping;
    this.flowU0 = new Float32Array(FW * FH);
    this.flowFoam0 = new Float32Array(FW * FH);
    for (let j = 0; j < FH; j++) {
      const z = SIM.z0 + (j + 0.5) / FH * SIM.dZ;
      const hw = streamHalfW(z), spd0 = streamSpeed(z), wl = waterLevel(z), turb = streamTurb(z);
      for (let i = 0; i < FW; i++) {
        const lat = SIM.latMin + (i + 0.5) / FW * SIM.dLat;
        const u = Math.abs(lat) / hw;
        const n = 2 * j * W + 2 * i; // the four bed cells this flow texel covers
        const depth = wl - (g[n] + g[n + 1] + g[n + W] + g[n + W + 1]) * 0.25;
        const U0 = spd0 * Math.max(0, 1 - u * u) * 1.15 * smoothstep(0.0, 0.25, depth);
        let foam = turb * 0.55 * Math.max(0, 1 - u * u);
        if (depth > 0 && depth < 0.16) foam += smoothstep(0.4, 1.2, U0) * 0.5;
        this.flowU0[j * FW + i] = U0; this.flowFoam0[j * FW + i] = foam;
      }
    }
    this.computeRows(0, H);
  }

  // bed, rock tops, signed distance and depth for rows [j0, j1), then the solid mask of the flow rows they cover
  computeRows(j0, j1) {
    const { W, H, cell } = SIM;
    const M = Math.ceil(SDF_MAX / cell) + 1;
    const a = Math.max(0, j0 - M), b = Math.min(H, j1 + M), h = b - a;
    const top = new Float32Array(W * h).fill(NO_ROCK);
    const zLo = SIM.z0 + a * cell, zHi = SIM.z0 + b * cell;
    for (const rk of this.rocks) {
      if (!rk.stream || rk.moving) continue;
      const R = Math.max(rk.r, rk.r * (rk.zs || 1)) * 1.15 + 0.1;
      const x = rk.cx ?? rk.x, z = rk.cz ?? rk.z;
      if (z + R < zLo || z - R > zHi) continue;
      const jA = Math.max(a, Math.floor((z - R - SIM.z0) / cell)), jB = Math.min(b - 1, Math.ceil((z + R - SIM.z0) / cell));
      for (let j = jA; j <= jB; j++) {
        const zz = SIM.z0 + (j + 0.5) * cell, c = this.rowC[j], k = this.rowK[j];
        const lat = (x - c) / k;
        const iA = Math.max(0, Math.floor((lat - R - SIM.latMin) / cell)), iB = Math.min(W - 1, Math.ceil((lat + R - SIM.latMin) / cell));
        for (let i = iA; i <= iB; i++) {
          const t = rockTopAt(rk, c + (SIM.latMin + (i + 0.5) * cell) * k, zz);
          const n = (j - a) * W + i;
          if (t > top[n]) top[n] = t;
        }
      }
    }
    // distance (in cells) to the emergent rock, and from inside it to open water
    const isRock = new Uint8Array(W * h);
    for (let j = 0; j < h; j++) {
      const wl = this.level[a + j];
      for (let i = 0; i < W; i++) isRock[j * W + i] = top[j * W + i] > wl - SOLID_H ? 1 : 0;
    }
    const out = chamfer(isRock, 1, W, h), inn = chamfer(isRock, 0, W, h);
    const D = this.bed;
    for (let j = j0; j < j1; j++) {
      const wl = this.level[j];
      for (let i = 0; i < W; i++) {
        const n = (j - a) * W + i, k = j * W + i, o = k * 4;
        const g = this.ground[k], t = top[n];
        const d = isRock[n] ? -(inn[n] - 0.5) * cell : (out[n] - 0.5) * cell;
        D[o] = g; D[o + 1] = t; D[o + 2] = clamp(d, -SDF_MAX, SDF_MAX); D[o + 3] = wl - Math.max(g, t);
      }
    }
    // the flow texture's rows over the same stretch: the undisturbed stream, walled where the fine field is
    const FW = this.FW, FH = this.FH, toHalf = THREE.DataUtils.toHalfFloat, out2 = this.flowHalf;
    const fa = Math.max(0, Math.floor(j0 / H * FH)), fb = Math.min(FH, Math.ceil(j1 / H * FH));
    const sx = W / FW, sy = H / FH;
    for (let j = fa; j < fb; j++) {
      const y = Math.min(H - 2, Math.floor(j * sy));
      for (let i = 0; i < FW; i++) {
        const x = i * sx, n = j * FW + i;
        let m = 0;
        for (let q = 0; q < 4; q++) if (D[((y + (q >> 1)) * W + x + (q & 1)) * 4 + 3] < SOLID_H) m += 0.25;
        const o = n * 4;
        out2[o] = 0; out2[o + 1] = toHalf(m > 0.9 ? 0 : this.flowU0[n]); out2[o + 2] = toHalf(m); out2[o + 3] = toHalf(this.flowFoam0[n]);
      }
    }
    this.flowTex.needsUpdate = true;
    // send only the changed rows once the whole texture is up
    const t = this.bedTex;
    if (this._bedLive && THREE.REVISION === '186' && j1 - j0 < H) for (let j = j0; j < j1; j++) t.addUpdateRange(j * W * 4, W * 4);
    else t.clearUpdateRanges();
    t.needsUpdate = true;
  }

  // rocks moved between zA and zB: rebuild the fields there (the distance field reaches SDF_MAX past a rock)
  refresh(zA, zB) {
    const pad = 6.5; // the biggest creek rock's reach plus the distance field's
    const rows = (lo, hi) => {
      const j0 = clamp(Math.floor((lo - pad - SIM.z0) / SIM.cell), 0, SIM.H), j1 = clamp(Math.ceil((hi + pad - SIM.z0) / SIM.cell), 0, SIM.H);
      if (j1 > j0) this.computeRows(j0, j1);
    };
    if (Math.abs(zA - zB) < 2 * pad) rows(Math.min(zA, zB), Math.max(zA, zB));
    else { rows(zA, zA); rows(zB, zB); }
  }

  // ---------- passes ----------
  buildPasses(detailTex) {
    const opt = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping };
    this.stateA = new THREE.WebGLRenderTarget(SIM.W, SIM.H, { ...opt, count: 2 });
    this.stateB = new THREE.WebGLRenderTarget(SIM.W, SIM.H, { ...opt, count: 2 });
    this.velRT = new THREE.WebGLRenderTarget(SIM.W, SIM.H, { ...opt, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    this.readRT = new THREE.WebGLRenderTarget(READ.W, READ.H, { depthBuffer: false });
    this.causticRT = new THREE.WebGLRenderTarget(CAUSTIC.W, CAUSTIC.H, { ...opt });
    const drops = Array.from({ length: 24 }, () => new THREE.Vector4());
    const movers = Array.from({ length: 4 }, () => new THREE.Vector4()), moverVel = Array.from({ length: 4 }, () => new THREE.Vector4());
    const mat = (fragmentShader, uniforms) => new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: fsVert, fragmentShader, uniforms, depthTest: false, depthWrite: false });
    const dummyCov = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
    dummyCov.needsUpdate = true;
    this.chuteCovUniform = { value: dummyCov };
    const fields = { tBed: { value: this.bedTex }, tFlow: { value: this.flowTex }, tChuteCov: this.chuteCovUniform };
    const mv = { uMovers: { value: movers }, uMoverVel: { value: moverVel } };
    this.velMat = mat(velFrag, { ...fields, ...mv, tVel: { value: null }, tHgt: { value: null }, uTime: U.uTime, uSeason: U.uSeason, uSnow: U.uSnow });
    this.hgtMat = mat(heightFrag, {
      ...fields, ...mv, tNew: { value: this.velRT.texture }, tVel: { value: null }, tHgt: { value: null }, uTime: U.uTime, uSeason: U.uSeason, uSnow: U.uSnow,
      uDrops: { value: drops }, uDropCount: { value: 0 }, uRain: { value: 0 }, uSeed: { value: 0 },
    });
    this.initMat = mat(initFrag, { ...fields });
    this.readMat = mat(readFrag, { tVel: { value: null }, tHgt: { value: null }, uWin: { value: new THREE.Vector2() } });
    this.causticMat = mat(causticFrag, { tBed: fields.tBed, tVel: { value: null }, tHgt: { value: null }, tDetail: { value: detailTex }, uTime: U.uTime, uWin: { value: new THREE.Vector2() } });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.velMat);
    this.quad.frustumCulled = false;
    this.scene = new THREE.Scene();
    this.scene.add(this.quad);
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  setChuteCov(tex) {
    this.chuteCovUniform.value = tex;
  }

  // start linking the pass shaders ahead of the first frame (they are in no scene the boot compiles)
  compile() {
    const r = this.renderer, list = [[this.velMat, this.velRT], [this.hgtMat, this.stateA], [this.readMat, this.readRT], [this.causticMat, this.causticRT]];
    const jobs = list.map(([m, rt]) => {
      this.quad.material = m;
      r.setRenderTarget(rt);
      return r.compileAsync(this.scene, this.cam);
    });
    r.setRenderTarget(null);
    return Promise.all(jobs);
  }

  draw(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.cam);
  }

  // the creek running undisturbed
  init() {
    this.draw(this.initMat, this.stateA);
    this.draw(this.initMat, this.stateB);
    this.renderer.setRenderTarget(null);
    this.warm = WARM_STEPS;
    this.acc = 0;
  }

  contextRestored() {
    this._bedLive = false;
    this.bedTex.clearUpdateRanges();
    this.bedTex.needsUpdate = true;
    this.flowTex.needsUpdate = true;
    this.win.pending = false;
    this.win.valid = false;
    this.init();
    const pending = this.drops;
    this.drops = [];
    for (let i = 0; i < 180; i++) this.step();
    this.drops = pending;
    this.warm = WARM_STEPS - 180;
    this.renderer.setRenderTarget(null);
  }

  step() {
    const v = this.velMat.uniforms, h = this.hgtMat.uniforms;
    const n = Math.min(this.drops.length, 24);
    for (let i = 0; i < n; i++) h.uDrops.value[i].copy(this.drops[i]);
    h.uDropCount.value = n;
    this.drops.splice(0, n);
    h.uRain.value = U.uRain.value;
    h.uSeed.value = Math.random() * 1000;
    v.tVel.value = h.tVel.value = this.stateA.textures[0];
    v.tHgt.value = h.tHgt.value = this.stateA.textures[1];
    this.draw(this.velMat, this.velRT);
    this.draw(this.hgtMat, this.stateB);
    const t = this.stateA; this.stateA = this.stateB; this.stateB = t;
    this.stats.steps++;
  }

  disturb(x, z, radius, strength) {
    if (this.drops.length > 60) return;
    const k = Math.sqrt(1 + streamSlope(z) ** 2);
    this.drops.push(new THREE.Vector4((x - streamCenter(z)) / k, z, radius, strength));
  }

  // stones being carried, rolling or sinking through the water push it about as they go
  setMovers(bodies, dt) {
    const m = this.velMat.uniforms.uMovers.value, mv = this.velMat.uniforms.uMoverVel.value;
    let n = 0;
    if (bodies) for (const b of bodies) {
      if (n >= 4) break;
      const rk = b.rk, C = b.C, wl = waterLevel(C.z);
      if (C.y - rk.h * 0.5 > wl - 0.01) { this.movers.delete(rk); continue; }
      const k = Math.sqrt(1 + streamSlope(C.z) ** 2);
      const lat = (C.x - streamCenter(C.z)) / k;
      if (lat < SIM.latMin || lat > SIM.latMax) continue;
      let p = this.movers.get(rk);
      if (!p) this.movers.set(rk, (p = { lat, z: C.z, vl: 0, vz: 0 }));
      if (dt > 0) {
        const s = Math.min(1, dt * 12);
        p.vl += (clamp((lat - p.lat) / dt, -2.2, 2.2) - p.vl) * s;
        p.vz += (clamp((C.z - p.z) / dt, -2.2, 2.2) - p.vz) * s;
        p.lat = lat; p.z = C.z;
      }
      m[n].set(lat, C.z, clamp(rk.r * 0.75, 0.12, 1.4), 0);
      mv[n].set(p.vl, p.vz, 0, 0);
      n++;
    }
    for (let i = n; i < 4; i++) m[i].set(0, 0, 0, 0);
    if (!bodies || !bodies.length) this.movers.clear();
  }

  // advance by dt, then refresh what follows the focus: the caustic map and the CPU's copy of the flow
  update(dt, focusZ, bodies) {
    this.setMovers(bodies, dt);
    this.acc += dt;
    let n = 0;
    while (this.acc >= STEP && n < 3) { this.step(); this.acc -= STEP; n++; }
    if (this.acc > STEP * 3) this.acc = 0;
    // the warm-up runs a few extra steps a frame
    for (let i = 0; i < 6 && this.warm > 0; i++, this.warm--) this.step();
    if ((this.causticOdd = (this.causticOdd + 1) % this.causticEvery) === 0) this.drawCaustics(focusZ);
    this.readback(focusZ);
    this.renderer.setRenderTarget(null);
  }

  drawCaustics(focusZ) {
    const len = CAUSTIC.half * 2;
    // snapped to the map's own texels, so the pattern doesn't shimmer as the window follows the focus
    const tex = len / CAUSTIC.H;
    const z0 = Math.round(clamp(focusZ - CAUSTIC.half, SIM.z0, SIM.z1 - len) / tex) * tex;
    const u = this.causticMat.uniforms;
    u.tVel.value = this.stateA.textures[0]; u.tHgt.value = this.stateA.textures[1];
    u.uWin.value.set(z0, len);
    this.draw(this.causticMat, this.causticRT);
    U.uCaustic.value = this.causticRT.texture;
    U.uCausticWin.value.set(z0, 1 / len, 1, 0);
  }

  readback(focusZ) {
    const w = this.win;
    if (w.pending || ++w.age < 5) return;
    w.age = 0;
    const len = READ.half * 2;
    const z0 = clamp(focusZ - READ.half, SIM.z0, SIM.z1 - len);
    const u = this.readMat.uniforms;
    u.tVel.value = this.stateA.textures[0]; u.tHgt.value = this.stateA.textures[1];
    u.uWin.value.set((z0 - SIM.z0) / SIM.dZ, len / SIM.dZ);
    this.draw(this.readMat, this.readRT);
    w.pending = true;
    this.renderer.readRenderTargetPixelsAsync(this.readRT, 0, 0, READ.W, READ.H, w.buffer || (w.buffer = new Uint8Array(READ.W * READ.H * 4)))
      .then(() => { w.data.set(w.buffer); w.z0 = z0; w.valid = true; this.stats.reads++; })
      .catch(() => { w.valid = false; }) // (a lost context: the analytic profile stands in)
      .finally(() => { w.pending = false; });
  }

  // ---------- CPU queries ----------
  // (these are asked many times a frame, by the fish, the leaves, the boats and the fly line: each fills one scratch
  // object, to be read before the next call)
  // channel coordinates of a world point, or null outside the grid
  channel(x, z) {
    if (z < SIM.z0 || z >= SIM.z1) return null;
    const s = streamSlope(z), k = Math.sqrt(1 + s * s);
    const lat = (x - streamCenter(z)) / k;
    if (lat < SIM.latMin || lat >= SIM.latMax) return null;
    const c = this._ch; c.lat = lat; c.s = s; c.k = k;
    return c;
  }

  // solved values at (lat, z) from the last readback, or null outside its window
  solved(lat, z) {
    const w = this.win;
    if (!w.valid) return null;
    const fx = (lat - SIM.latMin) / SIM.dLat * READ.W - 0.5, fy = (z - w.z0) / w.len * READ.H - 0.5;
    if (fx < 0 || fy < 0 || fx >= READ.W - 1 || fy >= READ.H - 1) return null;
    const i = Math.floor(fx), j = Math.floor(fy), tx = fx - i, ty = fy - j, D = w.data;
    const o = (j * READ.W + i) * 4, o2 = o + READ.W * 4;
    const wa = (1 - tx) * (1 - ty), wb = tx * (1 - ty), wc = (1 - tx) * ty, wd = tx * ty, v = this._sv;
    v.vl = ((D[o] * wa + D[o + 4] * wb + D[o2] * wc + D[o2 + 4] * wd) / 255 - 0.5) * 6;
    v.vz = ((D[o + 1] * wa + D[o + 5] * wb + D[o2 + 1] * wc + D[o2 + 5] * wd) / 255 - 0.5) * 6;
    v.eta = ((D[o + 2] * wa + D[o + 6] * wb + D[o2 + 2] * wc + D[o2 + 6] * wd) / 255 - 0.5) * 0.6;
    return v;
  }

  dist(i, j) { return this.bed[(clamp(j, 0, SIM.H - 1) * SIM.W + clamp(i, 0, SIM.W - 1)) * 4 + 2]; }

  // the current at a world point, rocks' wakes and eddies included (world x, z in m/s)
  sampleFlow(x, z, out) {
    const c = this.channel(x, z);
    if (!c) return false;
    const { lat, s, k } = c;
    let v = this.solved(lat, z);
    if (!v) {
      const FW = this.FW, FH = this.FH;
      const i = clamp(Math.floor((lat - SIM.latMin) / SIM.dLat * FW), 0, FW - 1), j = clamp(Math.floor((z - SIM.z0) / SIM.dZ * FH), 0, FH - 1);
      v = this._sv; v.vl = 0; v.vz = this.flowU0[j * FW + i]; v.eta = 0;
    }
    let { vl, vz } = v;
    // things afloat slide round a stone instead of parking against it
    const ci = Math.floor((lat - SIM.latMin) / SIM.cell), cj = Math.floor((z - SIM.z0) / SIM.cell);
    const d = this.dist(ci, cj);
    if (d < 0.3) {
      const gx = this.dist(ci + 2, cj) - this.dist(ci - 2, cj), gz = this.dist(ci, cj + 2) - this.dist(ci, cj - 2);
      const l = Math.hypot(gx, gz);
      if (l > 1e-4) {
        const nx = gx / l, nz = gz / l, push = (0.3 - d) * 1.6;
        const into = Math.min(0, vl * nx + vz * nz);
        vl += nx * (push - into);
        vz += nz * (push - into);
        // head-on into the face: pick a side rather than stall
        if (Math.abs(nx) < 0.35 && nz < 0) vl += (nx >= 0 ? 1 : -1) * push;
      }
    }
    out.x = (vz * s + vl) / k;
    out.z = (vz - vl * s) / k;
    return true;
  }

  // how far the solved surface stands above the creek's level at a world point
  height(x, z) {
    const c = this.channel(x, z);
    const v = c && this.solved(c.lat, z);
    return v ? v.eta : 0;
  }
}

// two-pass chamfer distance (in cells) to the nearest cell with mask === seed
function chamfer(mask, seed, W, H) {
  const BIG = 1e6, R2 = Math.SQRT2;
  const d = new Float32Array(W * H);
  for (let i = 0; i < d.length; i++) d[i] = mask[i] === seed ? 0 : BIG;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const k = j * W + i; let v = d[k];
    if (v === 0) continue;
    if (i > 0 && d[k - 1] + 1 < v) v = d[k - 1] + 1;
    if (j > 0) {
      if (d[k - W] + 1 < v) v = d[k - W] + 1;
      if (i > 0 && d[k - W - 1] + R2 < v) v = d[k - W - 1] + R2;
      if (i < W - 1 && d[k - W + 1] + R2 < v) v = d[k - W + 1] + R2;
    }
    d[k] = v;
  }
  for (let j = H - 1; j >= 0; j--) for (let i = W - 1; i >= 0; i--) {
    const k = j * W + i; let v = d[k];
    if (v === 0) continue;
    if (i < W - 1 && d[k + 1] + 1 < v) v = d[k + 1] + 1;
    if (j < H - 1) {
      if (d[k + W] + 1 < v) v = d[k + W] + 1;
      if (i < W - 1 && d[k + W + 1] + R2 < v) v = d[k + W + 1] + R2;
      if (i > 0 && d[k + W - 1] + R2 < v) v = d[k + W - 1] + R2;
    }
    d[k] = v;
  }
  return d;
}
