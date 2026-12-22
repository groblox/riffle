// Stream water: a ribbon mesh following the channel, lifted and dropped by the shallow-water solver (hydro.js), with
// planar reflections backed by screen-space ones, depth-aware refraction / absorption, sun glints with shadows,
// flow-mapped detail, stretched foam lace and the waterfall's plunge.
import * as THREE from 'three';
import {
  WF_Z, WF_LEN, streamCenter, streamSlope, waterLevel, profileGLSL, waterExt,
} from './shape.js';
import { U, fogGLSL } from '../core/env.js';
import { sharedTextures } from '../gfx/textures.js';
import { Hydro, SIM } from './hydro.js';
import { clamp, smoothstep } from '../noise.js';

export { SIM };

// The shared ripple normal map wraps cleanly across (u) but not along (v): its noise octaves are stretched 4:6, 9:12,
// 18:24 and 40:48 against one shared period, so every tile ends in a faint straight seam that shows across the creek
// (TR-064, plainest looking steeply down into the pool). Cross-fade it with a copy shifted half a tile in v, weighted
// so each copy's seam sits where the other carries all the weight. The blend keeps the variance of the signed normal,
// so the ripples don't go flat in a band mid-fade; the foam pattern in alpha already wraps and is kept as it is.
function seamlessRipples(src) {
  const { data, width: W, height: H } = src.image;
  const out = new Uint8Array(data.length);
  for (let y = 0; y < H; y++) {
    const d = Math.min(y + 0.5, H - y - 0.5) / (H / 2); // 0 at the seam, 1 mid-tile
    const a = smoothstep(0.0, 1.0, d), b = 1 - a, k = 1 / Math.hypot(a, b);
    const ys = (y + H / 2) % H;
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4, j = (ys * W + x) * 4;
      for (let c = 0; c < 3; c++) out[i + c] = clamp(127.5 + ((data[i + c] - 127.5) * a + (data[j + c] - 127.5) * b) * k, 0, 255);
      out[i + 3] = data[i + 3];
    }
  }
  const t = new THREE.DataTexture(out, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = src.anisotropy;
  t.needsUpdate = true;
  return t;
}

// what the planar mirror leaves out: anything whose largest part is smaller than this (m) - critters, pebbles,
// flowers - hardly shows in rippled water but costs a draw call or more each
const REFL_SMALL = 0.3;
// how far the mirror looks: past this the far mountains are mostly haze, and the sky (drawn at the far plane) shows
const REFL_FAR = 3000;

const simConsts = /* glsl */`
const vec2 SIM_ORIGIN = vec2(${SIM.latMin.toFixed(1)}, ${SIM.z0.toFixed(1)});
const vec2 SIM_DOMAIN = vec2(${SIM.dLat.toFixed(1)}, ${SIM.dZ.toFixed(1)});
`;

const waterVert = /* glsl */`
attribute vec2 aSim;
attribute float aSteep;
attribute float aFall;
varying float vFall;
varying vec3 vWorldPos;
varying vec2 vSim;
varying float vSteep;
varying vec3 vGeoN;
varying float vBaseY;
uniform float uTime;
uniform sampler2D tHgt;
uniform vec2 uSimTexel;
uniform float uWaveDist;
${simConsts}
void main(){
  vSteep = aSteep;
  vFall = aFall;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vBaseY = w.y;
  // waterfall sheet shimmer
  w.y += sin(uTime * 13.0 + w.x * 3.0 + w.y * 5.0) * 0.015 * aSteep;
  // the solved surface: pillows against the stones, troughs behind them, wakes (near the eye, where the mesh is fine
  // enough to carry them)
  vec2 suv = (aSim - SIM_ORIGIN) / SIM_DOMAIN;
  float near = 1.0 - smoothstep(uWaveDist * 0.7, uWaveDist, distance(cameraPosition.xz, w.xz));
  if (near > 0.0 && suv.x > 0.0 && suv.x < 1.0 && suv.y > 0.0 && suv.y < 1.0) {
    vec2 o = uSimTexel * 0.7;
    float e = textureLod(tHgt, suv + o, 0.0).r + textureLod(tHgt, suv - o, 0.0).r
            + textureLod(tHgt, suv + vec2(o.x, -o.y), 0.0).r + textureLod(tHgt, suv - vec2(o.x, -o.y), 0.0).r;
    w.y += e * 0.25 * 1.1 * near * (1.0 - aSteep);
  }
  vWorldPos = w.xyz;
  vSim = aSim;
  vGeoN = normalize(normal);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const waterFrag = /* glsl */`
uniform sampler2D tHgt;
uniform sampler2D tVel;
uniform sampler2D tBed;
uniform sampler2D tFlow;
uniform sampler2D tDetail;
uniform sampler2D tScene;
uniform sampler2D tDepth;
uniform sampler2D tRefl;
uniform sampler2DShadow tShadow;
uniform mat4 uShadowMatrix;
uniform float uShadowOn;
uniform mat4 uReflMatrix;
uniform float uReflY;
uniform float uReflOn;
uniform mat4 uInvProj;
uniform mat4 uCamWorld;
uniform mat4 uProj;
uniform int uSsrSteps;
uniform float uSsrDist;
uniform vec2 uResolution;
uniform vec2 uSimTexel;
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uSkyAmb;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform sampler2D uNoise;
uniform vec4 uWind;
uniform float uRain;
uniform float uNight;
uniform float uSeason;
uniform float uSnow;
uniform float uShadowSize;
uniform vec4 uFirePos;
uniform sampler2D tChuteCov;
${profileGLSL}
${fogGLSL}
varying vec3 vWorldPos;
varying vec2 vSim;
varying float vSteep;
varying float vFall;
varying vec3 vGeoN;
varying float vBaseY;

${simConsts}
const float CELL = ${SIM.cell.toFixed(5)};
const float WFZ = ${WF_Z.toFixed(3)};
const float WFLEN = ${WF_LEN.toFixed(3)};

vec3 recon(vec2 uv, float d){
  vec4 ndc = vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  vec4 vp = uInvProj * ndc; vp /= vp.w;
  return (uCamWorld * vp).xyz;
}
vec3 skyCol(vec3 R){
  float h = max(R.y, 0.0);
  vec3 c = mix(uHorizon, uZenith, pow(h, 0.42));
  float cs = max(dot(R, uSunDir), 0.0);
  c += uSunColor * (pow(cs, 10.0) * 0.35 + pow(cs, 120.0) * 1.0) * (1.0 - uNight);
  return c;
}
vec2 dn(vec2 p){ return texture2D(tDetail, p).rg * 2.0 - 1.0; }
// signed distance to the nearest emergent boulder (the float field is fetched and blended by hand)
float rockDist(vec2 uv){
  vec2 p = clamp(uv, 0.0, 1.0) * vec2(${SIM.W.toFixed(1)}, ${SIM.H.toFixed(1)}) - 0.5;
  ivec2 i = clamp(ivec2(floor(p)), ivec2(0), ivec2(${SIM.W - 2}, ${SIM.H - 2}));
  vec2 f = clamp(p - vec2(i), 0.0, 1.0);
  float a = texelFetch(tBed, i, 0).b, b = texelFetch(tBed, i + ivec2(1, 0), 0).b;
  float c = texelFetch(tBed, i + ivec2(0, 1), 0).b, d = texelFetch(tBed, i + ivec2(1, 1), 0).b;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
// ---- screen-space reflection, where the single mirror plane can't serve ----
// (march the reflected ray through the opaque scene's depth; steps lengthen with distance)
float eyeDepth(float d){ return uProj[3][2] / (d * 2.0 - 1.0 + uProj[2][2]); }
vec2 toUv(vec3 p){ vec4 c = uProj * vec4(p, 1.0); return c.xy / c.w * 0.5 + 0.5; }
float onScreen(vec2 uv){
  vec2 e = smoothstep(vec2(0.0), vec2(0.07, 0.1), uv) * smoothstep(vec2(0.0), vec2(0.07, 0.1), 1.0 - uv);
  return e.x * e.y;
}
vec4 ssr(vec3 o, vec3 d, float jitter){
  float tPrev = 0.02;
  for (int i = 1; i <= 48; i++) {
    if (i > uSsrSteps) break;
    float s = (float(i) - jitter) / float(uSsrSteps);
    float t = 0.03 + uSsrDist * s * s;
    vec3 p = o + d * t;
    if (p.z > -0.2) break;
    vec2 uv = toUv(p);
    if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) break;
    float z = textureLod(tDepth, uv, 0.0).r;
    if (z < 1.0) {
      float diff = -p.z - eyeDepth(z);
      // behind the surface, but not so far behind that the ray simply passed by something in front
      if (diff > 0.02 && diff < 0.35 + (t - tPrev) * 1.3) {
        float lo = tPrev, hi = t;
        for (int k = 0; k < 5; k++) {
          float mid = 0.5 * (lo + hi);
          vec3 q = o + d * mid;
          if (-q.z > eyeDepth(textureLod(tDepth, toUv(q), 0.0).r)) hi = mid; else lo = mid;
        }
        vec2 hit = toUv(o + d * hi);
        return vec4(textureLod(tScene, hit, 0.0).rgb, onScreen(hit));
      }
    }
    tPrev = t;
  }
  return vec4(0.0);
}

void main(){
  vec3 wp = vWorldPos;
  vec2 simUv = (vSim - SIM_ORIGIN) / SIM_DOMAIN;
  float inSim = step(0.0, simUv.x) * step(simUv.x, 1.0) * step(0.0, simUv.y) * step(simUv.y, 1.0);
  vec4 sv = texture2D(tVel, simUv) * inSim;   // vl, vz, vorticity, foam
  float hl = texture2D(tHgt, simUv - vec2(uSimTexel.x, 0.0)).r;
  float hr = texture2D(tHgt, simUv + vec2(uSimTexel.x, 0.0)).r;
  float hd = texture2D(tHgt, simUv - vec2(0.0, uSimTexel.y)).r;
  float hu = texture2D(tHgt, simUv + vec2(0.0, uSimTexel.y)).r;
  vec2 grad = vec2(hr - hl, hu - hd) / (2.0 * CELL) * inSim;
  grad /= 1.0 + length(grad) * 0.6;

  vec4 pa = profileA(wp.z);
  vec4 pb = profileB(wp.z);
  float u = abs(vSim.x) / max(pa.z, 0.1);
  vec4 fl = texture2D(tFlow, simUv);
  // the solved current, steadied a little toward the stream's own profile so the flow-mapped detail doesn't twitch
  vec2 vel = mix(vec2(0.0, pa.w * max(0.0, 1.0 - u * u)), mix(fl.rg, sv.rg, 0.75), inSim);
  float speed = length(vel);
  // (channel axes -> world xz)
  vec2 velW = vec2(vel.y * pb.x + vel.x, vel.y - vel.x * pb.x) / sqrt(1.0 + pb.x * pb.x);
  float turb = pb.z;

  // ---- screen-space scene info ----
  vec2 suv = gl_FragCoord.xy / uResolution;
  float viewDist = length(wp - cameraPosition);
  float sd0 = texture2D(tDepth, suv).r;
  vec3 sp0 = recon(suv, sd0);
  float thick0 = sd0 >= 1.0 ? 50.0 : length(sp0 - wp);
  float vdepth = sd0 >= 1.0 ? 50.0 : (wp.y - sp0.y);
  float shallow = 1.0 - smoothstep(0.05, 0.6, vdepth);

  // ---- flow-mapped detail normals ----
  float T = 1.4;
  float ph0 = fract(uTime / T), ph1 = fract(uTime / T + 0.5);
  float wgt = abs(ph0 - 0.5) * 2.0;
  vec2 fv = velW;
  vec2 o0 = fv * ph0 * T, o1 = fv * ph1 * T;
  vec2 q = wp.xz;
  vec2 n0 = dn((q - o0) * 0.32) * 0.6 + dn((q - o0) * 0.83 + 0.21) * 0.4;
  vec2 n1 = dn((q - o1) * 0.32 + 0.5) * 0.6 + dn((q - o1) * 0.83 + 0.71) * 0.4;
  vec2 dnm = mix(n0, n1, wgt);
  // fine glitter layer
  vec2 g0 = dn((q - o0 * 1.2) * 2.3 + 0.13), g1 = dn((q - o1 * 1.2) * 2.3 + 0.63);
  vec2 gl = mix(g0, g1, wgt);
  // wind cat's-paws on calm water
  float gust = smoothstep(0.45, 0.85, texture2D(uNoise, q * 0.018 - uWind.xy * uTime * 0.06).r) * uWind.z;
  vec2 wr = dn(q * 1.7 - uWind.xy * uTime * 0.9) * 0.5 + dn(q * 3.1 + uWind.xy * uTime * 0.4) * 0.5;

  // ---- waterfall coordinates ----
  float fz = vFall;                                          // 0 at the brink, 1 at the foot
  // emergent rocks on the lip split the sheet: no curtain falls behind them
  float gap = texture2D(tFlow, vec2((vSim.x - SIM_ORIGIN.x) / SIM_DOMAIN.x, (WFZ - 0.12 - SIM_ORIGIN.y) / SIM_DOMAIN.y)).b;
  gap = smoothstep(0.25, 0.75, gap);
  float chan = (1.0 - smoothstep(0.82, 1.0, u)) * (1.0 - gap);
  float curtain = smoothstep(0.0, 0.14, fz) * (1.0 - smoothstep(0.95, 1.08, fz)) * chan;
  float fallT = clamp(fz, 0.0, 1.0);
  float brink = smoothstep(-3.2, -0.3, wp.z - WFZ) * (1.0 - smoothstep(0.04, 0.28, fz)) * chan;   // glassy tongue
  // plunge zone: only where the chutes actually land
  float chuteCov = texture2D(tChuteCov, vec2((vSim.x - SIM_ORIGIN.x) / SIM_DOMAIN.x, 0.5)).r;
  float foot = smoothstep(0.88, 1.05, fz) * (1.0 - smoothstep(1.0 + 0.55 / WFLEN, 1.0 + 2.6 / WFLEN, fz * (1.0 - chuteCov * 0.25))) * (1.0 - smoothstep(0.8, 1.0, u)) * chuteCov;

  // plunge pool: SWE-driven outflow jets & boiling agitation (no periodic concentric sine rings!)
  vec2 footP = vec2(profileA(WFZ + WFLEN).x, WFZ + WFLEN);
  float poolD = length((q - footP) * vec2(0.82, 1.0));
  float poolAg = smoothstep(WFZ - 0.2, WFZ + WFLEN + 0.15, wp.z) * exp(-poolD / 13.5) * (1.0 - smoothstep(0.85, 1.05, u));
  float amp = 0.1 + speed * 0.22 + turb * 0.5 + shallow * speed * 0.35 + uRain * 0.15 + poolAg * 0.32;
  amp *= 1.0 - brink * 0.85;
  // slow swells and a wind ruffle: still water is never quite a mirror
  vec2 sw = dn(q * 0.07 + vec2(0.0, -uTime * 0.03)) * 0.6 + dn(q * 0.16 + vec2(uTime * 0.02, 0.0) + 0.37) * 0.4;
  float calm = 1.0 - smoothstep(0.3, 1.2, speed);
  // organic multi-directional plunge chop driven by the local SWE current and turbulence
  vec2 chop = (dn((q - o0 * 0.8) * 0.58 + 0.17) * (1.0 - wgt) + dn((q - o1 * 0.8) * 0.58 + 0.67) * wgt) * poolAg * (0.20 + 0.28 * clamp(sv.a, 0.0, 1.5));
  vec2 pert = dnm * amp + gl * (0.05 + speed * 0.06 + poolAg * 0.05) * (1.0 - brink * 0.8) + wr * (gust * 0.22 + 0.05) * calm
            + sw * (0.1 + poolAg * 0.12) * calm + chop - grad * (1.0 + poolAg * 0.42);
  // brink: smooth stream-wise corrugations as the water accelerates over the sill
  vec2 bn = dn(vec2(vSim.x * 0.9, (wp.z - uTime * 1.6) * 0.22));
  pert += vec2(bn.x * 0.22, bn.y * 0.04) * brink;
  // curtain: vertical ropes of water rippling across
  vec2 cn = dn(vec2(vSim.x * 1.6, wp.y * 0.45 + uTime * 2.6)) * 0.6 + dn(vec2(vSim.x * 3.7 + 0.3, wp.y * 0.9 + uTime * 3.4)) * 0.4;
  pert = mix(pert, vec2(cn.x * 0.55, cn.y * 0.15), curtain);
  vec3 Ng = normalize(vGeoN);

  // ---- winter shelf ice mask (evaluated early so ice calms surface normals & ripples underneath) ----
  float rd0 = inSim > 0.5 ? rockDist(simUv) : 2.0;
  float ice = 0.0, inIce = -1.0, iceN = 0.5, collar = 0.0, collarIn = 0.0;
  if (uSnow > 0.01) {
    iceN = texture2D(uNoise, q * 0.14 + 0.17).r * 0.62 + texture2D(uNoise, q * 0.41 + 0.53).g * 0.38;
    float iceLo = texture2D(uNoise, q * 0.045 + 0.71).g, iceHi = texture2D(uNoise, q * 0.9 + 0.31).r;
    // the shelf reaches out in bays and tongues a metre or three across, not in a band of one width
    float bankZone = smoothstep(0.46, 0.96, u + (iceN - 0.5) * 0.30 + (iceLo - 0.5) * 0.42) * (1.0 - smoothstep(0.08, 0.58, max(vdepth, 0.0) + (iceLo - 0.5) * 1.5 + (iceHi - 0.5) * 0.5 + (iceN - 0.5) * 0.5));
    // fast center channel, turbulent riffles, glassy brink, and plunge boil stay open and dark
    float open = clamp(foot * 1.6 + poolAg * 0.55, 0.0, 1.0);
    float quiet = (1.0 - smoothstep(0.34, 0.88, speed)) * (1.0 - smoothstep(0.20, 0.56, turb)) * (1.0 - open) * (1.0 - curtain) * (1.0 - brink);
    float iceField = bankZone * quiet;
    inIce = iceField - (1.0 - uSnow * 0.86);
    ice = smoothstep(-0.02, 0.09, inIce) * smoothstep(0.02, 0.20, uSnow);
    // a ragged shore edge: the floodplain lies flush with the water, so the sheet would otherwise end along the
    // ruler-straight edges of terrain triangles
    ice *= smoothstep(0.0, 0.13, vdepth - (iceHi * 0.42 + iceN * 0.30 + iceLo * 0.62 - 0.44) * 0.34);
    // the collar round a stone: a brim of clear ice a hand wide, scalloped, all the way round it; the current gnaws it
    // narrower where it runs fast, and splash keeps the churn at the falls open
    float brim = (0.045 + 0.20 * smoothstep(0.22, 0.78, iceN * 0.55 + iceHi * 0.45)) * mix(1.0, 0.45, smoothstep(0.25, 1.0, speed)) * smoothstep(0.25, 0.85, uSnow);
    brim *= step(0.5, inSim) * (1.0 - smoothstep(0.2, 0.75, open)) * (1.0 - curtain) * (1.0 - brink) * (1.0 - smoothstep(1.1, 1.8, speed));
    brim *= 1.0 - smoothstep(-0.4, -0.15, fz) * (1.0 - smoothstep(1.1, 1.5, fz)); // (the sheet over the drop is not flat water)
    collarIn = clamp(1.0 - rd0 / max(brim, 0.002), 0.0, 1.0); // 0 at its lip .. 1 against the stone
    collar = smoothstep(0.0, 0.14, collarIn) * step(0.01, brim) * (1.0 - ice);
  }
  pert *= 1.0 - max(ice, collar) * 0.90;
  vec3 N = normalize(Ng + vec3(pert.x, pert.y * curtain * 0.5, pert.y * (1.0 - curtain)));
  vec3 Nsharp = normalize(Ng + vec3(pert.x + gl.x * 0.12 * (1.0 - curtain) * (1.0 - max(ice, collar)), 0.0, pert.y + gl.y * 0.12 * (1.0 - max(ice, collar))) * 1.1);

  vec3 V = normalize(cameraPosition - wp);
  float NdV = clamp(dot(N, V), 0.0, 1.0);
  float F = 0.02 + 0.98 * pow(1.0 - NdV, 5.0);
  F = clamp(F, 0.0, 0.92);

  // ---- refraction ----
  // bent by the broad ripples and the sim's rings, not the fine glitter or the wind's shiver, and less the deeper the
  // water and the flatter we look across it (a grazing view stretches every offset over the screen): a trout or a
  // stone below keeps a readable outline rather than breaking into a squiggle (TR-068)
  vec2 pertR = dnm * amp * 0.6 + sw * (0.1 + poolAg * 0.12) * calm - grad * 0.85 + vec2(bn.x * 0.22, bn.y * 0.04) * brink;
  float viewK = smoothstep(0.06, 0.45, abs(dot(Ng, V)));
  float depthK = 1.0 - 0.45 * smoothstep(0.4, 1.6, thick0);
  vec2 distort = pertR * 0.45 * viewK * depthK * clamp(thick0, 0.0, 0.9) / max(viewDist, 1.0);
  vec2 ruv = clamp(suv + distort, vec2(0.001), vec2(0.999));
  float sd = texture2D(tDepth, ruv).r;
  vec3 sp = recon(ruv, sd);
  if (sd < 1.0 && length(sp - cameraPosition) < viewDist - 0.02) { ruv = suv; sd = sd0; sp = sp0; }
  float thick = sd >= 1.0 ? 50.0 : length(sp - wp);
  vec3 refr = texture2D(tScene, ruv).rgb;

  // shadow at the surface
  float shadow = 1.0;
  if (uShadowOn > 0.5) {
    vec4 sc = uShadowMatrix * vec4(wp, 1.0);
    sc.xyz /= sc.w;
    if (sc.x > 0.0 && sc.x < 1.0 && sc.y > 0.0 && sc.y < 1.0 && sc.z < 1.0) {
      float s = 0.0;
      vec2 ts = vec2(1.5 / uShadowSize);
      s += texture(tShadow, vec3(sc.xy + vec2(-ts.x, -ts.y), sc.z - 0.0008));
      s += texture(tShadow, vec3(sc.xy + vec2( ts.x, -ts.y), sc.z - 0.0008));
      s += texture(tShadow, vec3(sc.xy + vec2(-ts.x,  ts.y), sc.z - 0.0008));
      s += texture(tShadow, vec3(sc.xy + vec2( ts.x,  ts.y), sc.z - 0.0008));
      shadow = s * 0.25;
    }
  }
  float sunVis = shadow * smoothstep(-0.02, 0.06, uSunDir.y);

  // absorption & buoyant subsurface bubble plumes (seasonal optics: vibrant emerald summer -> crisp clear autumn -> cold deep teal winter)
  float bedDepth = max(vdepth, 0.0);
  float summerK = 1.0 - clamp(uSeason, 0.0, 1.0);
  // flow-advected buoyant underwater bubble plumes rising & spreading outward from active chute impacts
  float plumeC1 = texture2D(uNoise, (q - o0 * 0.65) * 0.26 + vec2(0.13, -uTime * 0.04)).r;
  float plumeC2 = texture2D(uNoise, (q - o1 * 0.65) * 0.26 + vec2(0.63, -uTime * 0.04)).r;
  float plumeCloud = mix(plumeC1, plumeC2, wgt);
  float plumeFine = texture2D(uNoise, (q - o0 * 0.4) * 0.72 + 0.41).g;
  float plumeReach = smoothstep(WFZ + 0.15, WFZ + WFLEN + 0.4, wp.z) * exp(-poolD / 7.8) * (1.0 - smoothstep(0.85, 1.08, u));
  float bubblePlume = clamp((plumeReach * (0.28 + 0.92 * clamp(sv.a, 0.0, 1.4)) * (0.45 + 0.75 * plumeCloud) + foot * 0.92) * smoothstep(0.06, 0.45, bedDepth), 0.0, 1.35);
  bubblePlume *= 0.82 + 0.34 * plumeFine;

  vec3 baseAbs = mix(vec3(0.54, 0.205, 0.25), vec3(0.60, 0.215, 0.26), summerK);
  baseAbs = mix(baseAbs, vec3(0.72, 0.27, 0.23), uSnow);
  vec3 absorb = baseAbs * (1.0 + poolAg * 0.55 + bubblePlume * 1.15);
  vec3 Tr = exp(-absorb * thick * 1.2 - vec3(0.45, 0.27, 0.3) * smoothstep(0.5, 2.5, bedDepth) * bedDepth * 0.5);
  vec3 lightIn = uSkyAmb * 0.9 + uSunColor * uSunIntensity * 0.12 * max(uSunDir.y, 0.0) * (0.4 + 0.6 * sunVis);
  vec3 baseScatter = mix(vec3(0.02, 0.062, 0.056), vec3(0.015, 0.052, 0.064), uSnow);
  vec3 plumeScatter = mix(vec3(0.14, 0.36, 0.37), vec3(0.16, 0.34, 0.42), uSnow) * (0.85 + 0.35 * sunVis);
  vec3 scatterCol = mix(baseScatter, plumeScatter, clamp(bubblePlume * 0.78 + poolAg * 0.22, 0.0, 1.0)) * lightIn;
  vec3 body = refr * Tr + scatterCol * (1.0 - Tr);
  // buoyant milky-turquoise glow visible right under the clear upper layer around the plunge boil
  body += plumeScatter * lightIn * clamp(bubblePlume, 0.0, 1.0) * (0.28 + 0.25 * (1.0 - Tr.g)) * smoothstep(0.08, 0.6, thick);
  // sunlit sediment glow in shallows (warmer in summer/autumn, subtler in cold winter)
  body += vec3(0.06, 0.05, 0.02) * shallow * uSunIntensity * sunVis * 0.05 * (1.0 - uSnow * 0.65);

  // ---- reflection ----
  vec4 rc = uReflMatrix * vec4(wp, 1.0);
  // rougher water -> wobblier, blurrier reflections (5-tap blur along the surface)
  float rough = clamp(0.3 + speed * 0.35 + poolAg * 0.9 + turb * 0.6 + uRain * 0.4, 0.0, 1.2);
  vec2 rv = rc.xy / rc.w + N.xz * (0.05 + rough * 0.06);
  vec2 rr = vec2(0.004, 0.007) * rough * (1.0 + 4.0 / max(viewDist, 1.0));
  vec3 refl = texture2D(tRefl, clamp(rv, vec2(0.001), vec2(0.999))).rgb * 0.36;
  refl += texture2D(tRefl, clamp(rv + vec2(rr.x, rr.y), vec2(0.001), vec2(0.999))).rgb * 0.16;
  refl += texture2D(tRefl, clamp(rv + vec2(-rr.x, rr.y * 0.5), vec2(0.001), vec2(0.999))).rgb * 0.16;
  refl += texture2D(tRefl, clamp(rv + vec2(rr.x * 0.5, -rr.y), vec2(0.001), vec2(0.999))).rgb * 0.16;
  refl += texture2D(tRefl, clamp(rv + vec2(-rr.x * 0.7, -rr.y * 0.6), vec2(0.001), vec2(0.999))).rgb * 0.16;
  vec3 R = reflect(-V, N);
  R.y = abs(R.y);
  vec3 sky = skyCol(R);
  float planeOk = (1.0 - smoothstep(0.2, 0.7, abs(vBaseY - uReflY))) * uReflOn * (1.0 - vSteep) * (1.0 - curtain);
  vec3 away = sky;
  if (planeOk < 0.98 && uSsrSteps > 0 && vSteep < 0.9) {
    // the mirror can't serve this stretch of the sloping creek: trace the ray on screen instead. A calmer normal than
    // the glints use, or the hits turn to noise
    vec3 Rs = reflect(-V, normalize(mix(Ng, N, 0.55)));
    Rs.y = max(abs(Rs.y), 0.02);
    vec3 vo = (viewMatrix * vec4(wp, 1.0)).xyz, vd = mat3(viewMatrix) * normalize(Rs);
    // past the last hit, the sky as drawn (clouds and all) where that direction is on screen
    vec4 far = uProj * vec4(vd, 0.0);
    if (far.w > 0.0) {
      vec2 fuv = far.xy / far.w * 0.5 + 0.5;
      float k = onScreen(fuv);
      if (k > 0.0) away = mix(away, textureLod(tScene, fuv, 0.0).rgb, k * step(1.0, textureLod(tDepth, fuv, 0.0).r));
    }
    vec4 hit = ssr(vo, vd, fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 0.9);
    away = mix(away, hit.rgb, hit.a);
  }
  refl = mix(away, refl, planeOk);
  // haze distant reflections
  refl = mix(refl, sky, (1.0 - smoothstep(0.0, 0.3, R.y)) * 0.25 * planeOk);

  // micro-roughness dims the mirror a little where the surface is broken up
  F *= 1.0 - clamp(rough - 0.3, 0.0, 1.0) * 0.35;
  vec3 col = mix(body, refl, F);
  // brink: polished lip catches the sky in a bright rolling line
  float rim = exp(-pow(abs(fz - 0.04) / 0.07, 2.0)) * chan;
  col += sky * 0.35 * rim;
  // thin falling sheet: light passes through as green-gold
  vec3 thinLight = uSkyAmb * 0.8 + uSunColor * uSunIntensity * 0.1 * max(dot(-V, uSunDir) * 0.5 + 0.5, 0.2);
  col = mix(col, col * 0.7 + vec3(0.07, 0.17, 0.15) * thinLight, curtain * 0.45);

  // ---- sun glints ----
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(L + V);
  float nh = max(dot(Nsharp, H), 0.0);
  // kept soft: a few bright points and a gentle sheen rather than a field of sparkles
  float spec = pow(nh, 1400.0) * 26.0 + pow(nh, 160.0) * 1.1 + pow(max(dot(N, H), 0.0), 40.0) * 0.06;
  col += uSunColor * uSunIntensity * spec * sunVis * F * 4.0 * (1.0 - uNight * 0.35);

  // backlit translucency on wave crests / rapids
  float sss = pow(clamp(dot(V, -L + N * 0.5), 0.0, 1.0), 3.0) * (turb + speed * 0.3 + shallow * 0.2);
  col += vec3(0.1, 0.27, 0.22) * uSunColor * uSunIntensity * sss * sunVis * 0.06;

  // ---- foam ----
  // SWE-advected foam + vorticity-curled eddy ribbons that genuinely drift past plunge boulders and the fallen log
  float eddyFoam = smoothstep(1.3, 5.5, abs(sv.b)) * smoothstep(0.05, 0.35, sv.a) * 0.52;
  float foamAmt = (sv.a * (0.86 + 0.22 * poolAg) + eddyFoam + turb * 0.38 * (1.0 - u * u)) * (1.0 - brink * 0.9) + foot * 0.34;
  foamAmt += smoothstep(0.12, 0.0, vdepth) * smoothstep(0.4, 1.2, speed) * 0.58;
  // collars round the stones, heaviest on the face the current strikes
  if (rd0 < 0.3) {
    vec2 away0 = vec2(rockDist(simUv + vec2(uSimTexel.x * 2.0, 0.0)) - rockDist(simUv - vec2(uSimTexel.x * 2.0, 0.0)),
                      rockDist(simUv + vec2(0.0, uSimTexel.y * 2.0)) - rockDist(simUv - vec2(0.0, uSimTexel.y * 2.0)));
    float face = max(-dot(normalize(away0 + 1e-5), vel / max(speed, 0.05)), 0.0);
    foamAmt += (1.0 - smoothstep(0.02, 0.1 + 0.2 * face, rd0)) * smoothstep(0.15, 1.2, speed) * (0.35 + face * 0.85);
  }
  // drifting foam rafts in the plunge pool, advected by the SWE current & broken up into lacy webs
  float raftN = mix(texture2D(uNoise, (q - o0 * 0.85) * 0.26).r, texture2D(uNoise, (q - o1 * 0.85) * 0.26 + 0.5).r, wgt);
  foamAmt += poolAg * smoothstep(0.08, 0.55, sv.a + foot * 0.45) * smoothstep(0.42, 0.78, raftN + plumeFine * 0.24) * 0.44;
  // whitewater lace: the edges between foam cells, smeared along the current into filaments, at two scales
  vec2 fo0 = (q - o0 * 1.05), fo1 = (q - o1 * 1.05);
  vec2 along = velW / max(length(velW), 1e-3) * (0.02 + min(speed, 2.2) * 0.055);
  float laceBig = 0.0, laceFine = 0.0;
  for (int k = 0; k < 3; k++) {
    vec2 b = along * float(k);
    laceBig += 1.0 - mix(texture2D(tDetail, (fo0 - b) * 0.47).a, texture2D(tDetail, (fo1 - b) * 0.47 + 0.5).a, wgt);
    laceFine += 1.0 - mix(texture2D(tDetail, (fo0 - b * 0.5) * 1.45 + 0.2).a, texture2D(tDetail, (fo1 - b * 0.5) * 1.45 + 0.7).a, wgt);
  }
  float pat = laceBig * 0.2 + laceFine * 0.1333;
  float th = 1.02 - clamp(foamAmt, 0.0, 1.55) * 0.34;
  float foam = smoothstep(th, th + 0.18, pat);
  // waterfall aeration: white ropes that thicken as the jet falls, glassy gaps between
  float s1 = texture2D(uNoise, vec2(vSim.x * 0.85, wp.y * 0.16 + uTime * 1.5)).b;
  float s2 = texture2D(uNoise, vec2(vSim.x * 2.2 + 0.31, wp.y * 0.33 + uTime * 2.3)).g;
  float s3 = texture2D(uNoise, vec2(vSim.x * 5.0 + 0.7, wp.y * 0.7 + uTime * 3.1)).b;
  float streak = s1 * 0.5 + s2 * 0.32 + s3 * 0.18;
  float cov = mix(0.04, 0.78, pow(fallT, 1.3)) + smoothstep(0.6, 0.95, u) * 0.3;
  float aer = smoothstep(1.0 - cov, 1.0 - cov + 0.22, streak) * (0.75 + 0.25 * s3);
  foam = mix(foam, aer, curtain);
  // dense churn: bubbly, lacy broken texture so turquoise bubble plumes peek through (never a flat white slab)
  float churn = smoothstep(1.35, 3.0, foamAmt) * 0.78;
  float bub = texture2D(tDetail, fo0 * 2.6 + 0.3).a * 0.5 + texture2D(tDetail, fo1 * 3.4 + 0.8).a * 0.5;
  foam = max(foam, churn * smoothstep(0.32, 0.72, bub + churn * 0.18) * (1.0 - curtain));
  // boils at the foot: cellular domes of upwelling white water right where chutes land
  float boil = texture2D(tDetail, (q - vec2(0.0, uTime * 0.45)) * 0.9).a * 0.62 + texture2D(uNoise, q * 0.65 - vec2(0.0, uTime * 0.14)).r * 0.38;
  float footK = foot * (1.0 - smoothstep(0.0, 1.0, (fz - 1.0) * WFLEN));
  foam = max(foam, smoothstep(0.64 - footK * 0.38, 0.84 - footK * 0.26, boil) * foot * 0.86);
  foam *= 1.0 - max(ice, collar) * 0.92;
  foam = clamp(foam, 0.0, 1.0);
  vec3 foamLight = uSunColor * uSunIntensity * (0.32 + 0.68 * max(dot(N, L), 0.0)) * sunVis * mix(0.30, 0.24, poolAg) + uSkyAmb * 1.02;
  vec3 foamCol = vec3(0.91, 0.94, 0.96) * foamLight * (0.86 + 0.14 * pat);
  // bubbly sub-surface tint around foam
  col = mix(col, col * 0.8 + foamLight * vec3(0.12, 0.2, 0.19), smoothstep(0.1, 0.7, foamAmt) * 0.35 * (1.0 - ice));
  col = mix(col, foamCol, foam * 0.92);

  // ---- winter shelf ice along shallow margins & quiet rock collars (cohesive with alpine tarn ice) ----
  if (ice > 0.002) {
    vec3 iceLight = uSunColor * uSunIntensity * (0.35 + 0.65 * max(uSunDir.y, 0.0)) * sunVis * 0.32 + uSkyAmb * 1.05;
    // thin dark clear ice at the open-water rim -> frosted crystalline blue-white inward -> drifted snow at the bank
    vec3 clearIce = mix(body * 0.46, col * vec3(0.56, 0.72, 0.78), 0.6) + vec3(0.015, 0.032, 0.04) * lightIn + refl * (0.06 + F * 0.62);
    float frost = smoothstep(0.04, 0.34, inIce);
    float n3 = texture2D(uNoise, q * 0.45 + 0.21).b * 0.65 + texture2D(uNoise, vec2(q.x * 1.5 + q.y * 0.4, q.y * 0.6) + 0.07).r * 0.35; // (its finer half drawn out by the wind)
    float drift = smoothstep(0.28, 0.72, inIce * 0.95 + (n3 - 0.5) * 1.35 + 0.02 + smoothstep(0.75, 1.0, u) * 0.30 - (1.0 - smoothstep(0.35, 0.65, texture2D(uNoise, q * 0.045 + 0.71).g)) * 0.30);
    vec3 frostCol = vec3(0.62, 0.72, 0.79) * iceLight * 0.76 + refl * F * 0.24;
    vec3 snowCol = mix(vec3(0.79, 0.83, 0.90), vec3(0.89, 0.91, 0.94), n3) * iceLight;
    float crack = (1.0 - smoothstep(0.03, 0.09, texture2D(tDetail, q * 0.26 + 0.3).a)) * frost * (1.0 - drift);
    vec3 iceCol = mix(clearIce, frostCol, frost * (0.38 + 0.5 * smoothstep(0.35, 0.65, n3)));
    iceCol = mix(iceCol, clearIce * 0.88, crack * 0.52);
    iceCol = mix(iceCol, snowCol, drift * 0.78);
    // crisp pale slushy rim right along the open-water lip + sharp glassy sun glint
    iceCol += iceLight * vec3(0.46, 0.52, 0.58) * exp(-pow(abs(inIce - 0.045) / 0.042, 2.0)) * 0.34;
    iceCol += uSunColor * uSunIntensity * pow(max(dot(Ng, H), 0.0), 820.0) * 4.5 * sunVis * (1.0 - frost * 0.8);
    col = mix(col, iceCol, ice);
  }
  if (collar > 0.002) {
    // glass over the moving water: the bed shows through it, greener for its thickness; frost creeps in from the cold
    // stone, and the lip, rounded by the current, holds a line of light
    vec3 iceLight = uSunColor * uSunIntensity * (0.35 + 0.65 * max(uSunDir.y, 0.0)) * sunVis * 0.32 + uSkyAmb * 1.05;
    float iceHi = texture2D(uNoise, q * 0.9 + 0.31).r;
    float fr = smoothstep(0.62, 1.25, collarIn * 0.55 + iceHi * 0.6 + iceN * 0.45);
    float webs = 1.0 - smoothstep(0.02, 0.10, texture2D(tDetail, q * 0.55 + 0.3).a);
    vec3 glass = col * vec3(0.70, 0.84, 0.88) + vec3(0.05, 0.075, 0.085) * iceLight + refl * F * 0.35;
    vec3 cc = mix(glass, vec3(0.66, 0.76, 0.83) * iceLight * 0.8, fr * 0.6);
    cc += iceLight * vec3(0.10, 0.12, 0.13) * webs * (1.0 - fr);
    float lip = smoothstep(0.0, 0.10, collarIn) * (1.0 - smoothstep(0.10, 0.30, collarIn));
    cc += iceLight * vec3(0.42, 0.50, 0.56) * lip * (0.12 + 0.34 * iceN);
    cc += uSunColor * uSunIntensity * pow(max(dot(Ng, H), 0.0), 820.0) * 3.5 * sunVis;
    col = mix(col, cc, collar);
  }

  // warm campfire reflection & glow on nearby water
  if (uFirePos.w > 0.01) {
    vec3 toFire = uFirePos.xyz - wp;
    float fd2 = dot(toFire, toFire);
    if (fd2 < 324.0) {
      float fd = sqrt(fd2);
      vec3 fDir = toFire / max(fd, 0.001);
      float fAtt = pow(clamp(1.0 - fd / 18.0, 0.0, 1.0), 1.8) * uFirePos.w;
      vec3 fH = normalize(fDir + V);
      float fSpec = pow(max(dot(N, fH), 0.0), mix(56.0, 16.0, foam));
      float fDiff = max(dot(N, fDir), 0.0) * 0.14 + 0.04;
      col += vec3(1.0, 0.46, 0.14) * fAtt * (fSpec * 0.55 * F + fDiff * (0.18 + foam * 0.45));
    }
  }

  // far down the channel the ripples are finer than a pixel, and a flat mirror of the open sky is too blue by half: there
  // each facet leans a little, catching the dark banks as often as the sky, in long seams drawn out by the current
  float farR = smoothstep(45.0, 170.0, viewDist) * (1.0 - ice);
  if (farR > 0.0) {
    float seam = texture2D(uNoise, vec2(vSim.x * 0.10 + 0.3, wp.z * 0.011 - uTime * 0.012)).r * 0.6 + texture2D(uNoise, vec2(vSim.x * 0.31, wp.z * 0.034 - uTime * 0.03)).g * 0.4;
    vec3 dull = mix(vec3(dot(col, vec3(0.3, 0.5, 0.2))), col, 0.55) * vec3(0.92, 1.02, 0.98);
    col = mix(col, dull * mix(0.42, 1.22, smoothstep(0.32, 0.68, seam)), farR * 0.8);
  }
  col = applyFog(col, cameraPosition, wp, uSunDir);
  float alpha = smoothstep(0.0, 0.06, vdepth);
  // the falling sheet itself is drawn by the waterfall chutes
  alpha *= 1.0 - curtain;
  // no water sheet hanging beside the channel where the ribbon steps down
  alpha *= 1.0 - smoothstep(-0.15, 0.0, fz) * (1.0 - smoothstep(1.0, 1.4, fz)) * max(smoothstep(0.95, 1.1, u), gap);
  alpha = max(alpha, max(foam, max(ice * 0.92, collar)) * smoothstep(0.0, 0.025, vdepth) * (1.0 - curtain));
  if (alpha < 0.005) discard;
  gl_FragColor = vec4(col, alpha);
}`;

export class Water {
  constructor(renderer, rocks) {
    this.renderer = renderer;
    this.rocks = rocks;
    const tex = sharedTextures();
    this.detailTex = seamlessRipples(tex.waterNormal);
    this.hydro = new Hydro(renderer, rocks, this.detailTex);
    this.buildMesh();
    this.buildReflection();
    // after a lost GPU context three re-creates every buffer and texture, but the solver's state comes back empty
    // and would take seconds to build up again (far longer at a low frame rate): re-seed it at once (TR-095)
    renderer.domElement.addEventListener('webglcontextrestored', () => this.onContextRestored());
  }

  get flowTex() { return this.hydro.flowTex; }

  // rocks have been moved between zA and zB: their footprints, distance field and the walls of the solver
  refreshFlow(zA, zB) { this.hydro.refresh(zA, zB); }

  // start linking the solver's shaders ahead of the first frame (they are in no scene the boot compiles)
  compile() { return this.hydro.compile(); }

  setQuality(q) {
    this.uniforms.uWaveDist.value = q.waveDist;
    this.uniforms.uSsrSteps.value = q.ssr.steps;
    this.uniforms.uSsrDist.value = q.ssr.dist;
    this.hydro.causticEvery = q.causticEvery;
  }

  // The GPU context came back (TR-095): three has re-created the solver's targets, but empty, so the wakes and the
  // foam below the falls would be missing - for a long while at a low frame rate. Re-upload the data textures, start
  // from the undisturbed stream and run on by three seconds at once.
  onContextRestored() {
    this.detailTex.needsUpdate = true;
    this.hydro.contextRestored();
    this.bindState();
    this._reflFresh = false; // the mirror's target is empty too: draw it again before it is reused
  }

  // world-space disturbance. strength ~ metres of depression (0.02 small, 0.2 big splash)
  disturb(x, z, radius = 0.4, strength = 0.06) { this.hydro.disturb(x, z, radius, strength); }

  // how far the solved surface stands above the creek's level here (m)
  surfaceOffset(x, z) { return this.hydro.height(x, z); }

  // ---------- mesh ----------
  buildMesh() {
    // z samples: dense around the waterfall
    const zs = [];
    // the water runs on well past the play area, so its far end is lost in the haze rather than seen as an edge
    let z = -340;
    while (z < 340) {
      zs.push(z);
      const nearFall = Math.abs(z - (WF_Z + 0.6)) < 2.5;
      z += nearFall ? 0.08 : (Math.abs(z) < 160 ? 0.4 : Math.abs(z) < 240 ? 1.2 : 3);
    }
    this.uniforms = {
      tHgt: { value: null }, tVel: { value: null }, tBed: { value: this.hydro.bedTex }, tFlow: { value: this.flowTex }, tDetail: { value: this.detailTex },
      uWaveDist: { value: 30 }, uProj: { value: new THREE.Matrix4() }, uSsrSteps: { value: 24 }, uSsrDist: { value: 40 },
      tScene: { value: null }, tDepth: { value: null }, tRefl: { value: null },
      tShadow: { value: null }, uShadowMatrix: { value: new THREE.Matrix4() }, uShadowOn: { value: 0 },
      uReflMatrix: { value: new THREE.Matrix4() }, uReflY: { value: 0 }, uReflOn: { value: 1 },
      uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() },
      uResolution: { value: new THREE.Vector2(1, 1) }, uSimTexel: { value: new THREE.Vector2(1 / SIM.W, 1 / SIM.H) },
      uTime: U.uTime, uSunDir: U.uSunDir, uSunColor: U.uSunColor, uSunIntensity: U.uSunIntensity, uSkyAmb: U.uSkyAmb,
      uZenith: U.uZenith, uHorizon: U.uHorizon, uNoise: U.uNoise, uWind: U.uWind, uRain: U.uRain, uNight: U.uNight, uSeason: U.uSeason, uSnow: U.uSnow,
      uShadowSize: U.uShadowSize, uFirePos: U.uFirePos,
      uProfile: U.uProfile, tChuteCov: { value: new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1) },
      uFogColor: U.uFogColor, uFogSunColor: U.uFogSunColor, uFogDensity: U.uFogDensity, uFogHeight: U.uFogHeight,
    };
    this.material = new THREE.ShaderMaterial({
      vertexShader: waterVert, fragmentShader: waterFrag, uniforms: this.uniforms,
      transparent: true, depthWrite: true, side: THREE.DoubleSide,
    });
    // the ribbon in 8 m pieces: a coarse sheet for the distance, and near the eye (inside the solver's grid) a fine
    // one that can carry the solved surface; fine pieces are built the first time they are needed
    this.mesh = new THREE.Group();
    this.chunks = [];
    this.fineStep = 0.12;
    let from = 0;
    for (let j = 1; j < zs.length; j++) {
      // (past the solver's reach nothing ever swaps in a fine piece: long runs there, one draw each)
      const len = zs[from] >= SIM.z1 || zs[j] <= SIM.z0 ? 48 : 8;
      if (j < zs.length - 1 && zs[j] - zs[from] < len) continue;
      const rows = zs.slice(from, j + 1);
      from = j;
      const z0 = rows[0], z1 = rows[rows.length - 1];
      const chunk = { z0, z1, coarse: this.ribbon(rows, 34), fine: null, inSim: z0 >= SIM.z0 && z1 <= SIM.z1 };
      this.chunks.push(chunk);
      this.mesh.add(chunk.coarse);
    }
    // bounds of the ribbon in 8 m pieces, each with the span of water levels it holds, so the mirror can tell whether
    // any water that would show it is on screen
    this.creekBounds = [];
    const pts = [];
    for (let z0 = zs[0]; z0 < zs[zs.length - 1]; z0 += 8) {
      pts.length = 0;
      let lo = Infinity, hi = -Infinity;
      for (let zz = z0; zz <= z0 + 8.001; zz += 1) {
        const c = streamCenter(zz), k = Math.sqrt(1 + streamSlope(zz) ** 2), ext = waterExt(zz) * k, wl = waterLevel(zz);
        lo = Math.min(lo, wl); hi = Math.max(hi, wl);
        pts.push(new THREE.Vector3(c - ext, wl, zz), new THREE.Vector3(c + ext, wl, zz));
      }
      const sphere = new THREE.Sphere().setFromPoints(pts);
      sphere.radius += 0.6;
      this.creekBounds.push({ sphere, lo, hi });
    }
  }

  // one piece of the ribbon over the given rows, `cols` quads across, its origin at its own middle
  ribbon(zs, cols) {
    const pos = [], sim = [], steep = [], nor = [], fall = [];
    // the brink isn't a ruler line: shift the fall profile per lateral position
    const wob = (lat) => 0.14 * Math.sin(lat * 2.1 + 0.7) + 0.07 * Math.sin(lat * 4.7 + 1.9) + 0.03 * Math.sin(lat * 9.3);
    const mz = (zs[0] + zs[zs.length - 1]) / 2, mx = streamCenter(mz), my = waterLevel(mz);
    const n = new THREE.Vector3();
    for (const zz of zs) {
      const c = streamCenter(zz), k = Math.sqrt(1 + streamSlope(zz) ** 2);
      const ext = waterExt(zz);
      const nearF = Math.exp(-(((zz - WF_Z) / 2.5) ** 2));
      for (let i = 0; i <= cols; i++) {
        const t = i / cols * 2 - 1;
        const lat = Math.sign(t) * Math.pow(Math.abs(t), 1.15) * ext;
        const ze = zz - wob(lat) * nearF;
        const dl = (waterLevel(ze + 0.05) - waterLevel(ze - 0.05)) / 0.1;
        n.set(0, 1, -dl).normalize();
        pos.push(c + lat * k - mx, waterLevel(ze) - my, zz - mz);
        sim.push(lat, zz);
        steep.push(smoothstep(0.35, 1.2, Math.abs(dl)));
        nor.push(n.x, n.y, n.z);
        fall.push((ze - WF_Z) / WF_LEN);
      }
    }
    const idx = [];
    const W = cols + 1;
    for (let j = 0; j < zs.length - 1; j++) for (let i = 0; i < cols; i++) {
      const a = j * W + i, b = a + 1, c2 = a + W, d = c2 + 1;
      idx.push(a, c2, b, c2, d, b);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('aSim', new THREE.Float32BufferAttribute(sim, 2));
    geo.setAttribute('aSteep', new THREE.Float32BufferAttribute(steep, 1));
    geo.setAttribute('aFall', new THREE.Float32BufferAttribute(fall, 1));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setIndex(idx);
    geo.computeBoundingSphere();
    geo.boundingSphere.radius += 0.3;
    const mesh = new THREE.Mesh(geo, this.material);
    mesh.position.set(mx, my, mz);
    mesh.renderOrder = 1;
    mesh.updateMatrixWorld();
    return mesh;
  }

  // the fine pieces near the eye, the coarse ones beyond (the solved surface has faded out before the switch)
  updateDetail(camera) {
    const reach = this.uniforms.uWaveDist.value;
    for (const ch of this.chunks) {
      let fine = false;
      if (ch.inSim) {
        const s = ch.coarse.geometry.boundingSphere, p = ch.coarse.position;
        fine = Math.hypot(camera.position.x - p.x - s.center.x, camera.position.z - p.z - s.center.z) - s.radius < reach;
      }
      if (fine && !ch.fine) {
        const rows = [];
        for (let z = ch.z0; z < ch.z1 - 0.03;) { rows.push(z); z += Math.abs(z - (WF_Z + 0.6)) < 2.5 ? 0.08 : this.fineStep; }
        rows.push(ch.z1);
        ch.fine = this.ribbon(rows, 150);
        this.mesh.add(ch.fine);
      }
      ch.coarse.visible = !fine;
      if (ch.fine) ch.fine.visible = fine;
    }
  }

  // ---------- reflection ----------
  buildReflection() {
    this.reflCam = new THREE.PerspectiveCamera();
    // layer 0 only: the grass (and on Low the pebbles) sit on layer 1, which only the main camera draws
    this.reflCam.layers.set(0);
    this.reflRT = null;
    this.reflScale = 0.5;
    // passes drawn / skipped because no water that shows the mirror is on screen / skipped on Low reusing the last one
    this.reflStats = { rendered: 0, gated: 0, reused: 0 };
    this._reflFresh = false;      // whether tRefl holds a picture for the current plane and target size
    this._reflPlane = NaN;
    this._reflAge = 0;            // frames since it was drawn
    this._reflPos = new THREE.Vector3();
    this._reflDir = new THREE.Vector3();
    this._camDir = new THREE.Vector3();
    this._frustum = new THREE.Frustum();
    this._pv = new THREE.Matrix4();
    this._small = [];             // top-level scene objects left out of the mirror (see reflSmall)
    this._smallScene = null; this._smallN = -1; this._smallAge = 0;
    this._hidden = [];
    this._m4 = new THREE.Matrix4();
    this._camPos = new THREE.Vector3();
    this._normal = new THREE.Vector3(0, 1, 0);
    this._planePos = new THREE.Vector3();
    this._rot = new THREE.Matrix4();
    this._view = new THREE.Vector3();
    this._look = new THREE.Vector3();
    this._target = new THREE.Vector3();
    this._clipPt = new THREE.Vector3();
    this._plane = new THREE.Plane();
    this._cp = new THREE.Vector4();
    this._qv = new THREE.Vector4();
  }

  setSize(w, h) {
    if (this.reflRT) this.reflRT.dispose();
    this.reflRT = new THREE.WebGLRenderTarget(Math.max(1, Math.floor(w * this.reflScale)), Math.max(1, Math.floor(h * this.reflScale)), { type: THREE.HalfFloatType, samples: 0 });
    this.uniforms.uResolution.value.set(w, h);
    this._reflFresh = false;
  }

  // whether any of the creek that would show a mirror at height planeY is on screen: the ribbon's pieces in the view
  // whose water lies within the 0.9 m the shader still trusts the plane for (beyond that it shows the sky instead)
  creekInView(camera, planeY) {
    const f = this._frustum.setFromProjectionMatrix(this._pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const b of this.creekBounds) {
      if (b.hi < planeY - 0.9 || b.lo > planeY + 0.9) continue;
      if (f.intersectsSphere(b.sphere)) return true;
    }
    return false;
  }

  // The top-level scene objects too small to be worth mirroring: those whose largest part (a mesh, or one instance
  // of an instanced mesh) is under REFL_SMALL across - critters, pebbles, flowers. Whole objects only, so a deer or a
  // heron is mirrored whole, legs and all. Re-sorted when the scene gains or loses objects, and every couple of
  // seconds for pooled meshes that grow or shrink their instances.
  reflSmall(scene) {
    if (scene === this._smallScene && scene.children.length === this._smallN && ++this._smallAge < 120) return this._small;
    this._smallScene = scene; this._smallN = scene.children.length; this._smallAge = 0;
    const out = this._small, m4 = this._m4;
    out.length = 0;
    for (const root of scene.children) {
      let size = 0, meshes = 0;
      root.traverse((o) => {
        if (!o.isMesh || !o.geometry) return;
        meshes++;
        const g = o.geometry;
        // a bare quad (a wing, a card) is sized in its shader, not by its geometry: it says nothing about the size
        if (g.attributes.position && g.attributes.position.count <= 4) return;
        if (!g.boundingSphere) g.computeBoundingSphere();
        let s = g.boundingSphere.radius;
        if (o.isInstancedMesh) {
          // the biggest instance (sampled on very large sets): scale is the longest column of its matrix
          const n = o.count, step = Math.max(1, Math.floor(n / 512));
          let k2 = 0;
          for (let i = 0; i < n; i += step) {
            const e = m4.fromArray(o.instanceMatrix.array, i * 16).elements;
            k2 = Math.max(k2, e[0] * e[0] + e[1] * e[1] + e[2] * e[2], e[4] * e[4] + e[5] * e[5] + e[6] * e[6], e[8] * e[8] + e[9] * e[9] + e[10] * e[10]);
          }
          s *= Math.sqrt(k2);
        }
        size = Math.max(size, s * o.matrixWorld.getMaxScaleOnAxis());
      });
      if (meshes && size < REFL_SMALL) out.push(root);
    }
    return out;
  }

  // One planar reflection pass, for the creek (planeY omitted: the water level at the focus) or the tarn. Returns
  // whether it drew one. Skipped when no water that would show it is on screen (TR-036: the tarn's caller only asks
  // when the tarn is in view) - the shaders then fall back to the sky / the baked skyline, and the first frame the
  // water comes back into view draws a fresh one before it is shown, so nothing stale ever flashes. On Low the last
  // pass is reused every other frame while the eye holds roughly still.
  renderReflection(scene, camera, focusZ, planeY) {
    const tarn = planeY !== undefined;
    if (!tarn) planeY = waterLevel(focusZ);
    const camPos = this._camPos.setFromMatrixPosition(camera.matrixWorld);
    if (camPos.y < planeY + 0.05 || (!tarn && !this.creekInView(camera, planeY))) {
      this.uniforms.uReflOn.value = 0;
      this._reflFresh = false;
      this.reflStats.gated++;
      return false;
    }
    const dir = camera.getWorldDirection(this._camDir);
    // Low (the only preset that shrinks the mirror's target): every 2nd frame, unless the plane changed (creek to tarn),
    // the target is new, or the eye jumped or turned (a Places flight, a fast drag) - then the old picture is redrawn
    if (this.reflScale < 0.5 && this._reflFresh && this._reflAge < 1 && planeY === this._reflPlane
      && camPos.distanceToSquared(this._reflPos) < 0.35 * 0.35 && dir.dot(this._reflDir) > 0.9994) {
      this._reflAge++;
      this.reflStats.reused++;
      return false;
    }
    this._reflFresh = true; this._reflAge = 0; this._reflPlane = planeY;
    this._reflPos.copy(camPos); this._reflDir.copy(dir);
    const r = this.renderer;
    this.uniforms.uReflY.value = planeY;
    this.uniforms.uReflOn.value = 1;
    const normal = this._normal.set(0, 1, 0);
    const planePos = this._planePos.set(camPos.x, planeY, camPos.z);
    const rot = this._rot.extractRotation(camera.matrixWorld);
    const view = this._view.subVectors(planePos, camPos).reflect(normal).negate().add(planePos);
    const look = this._look.set(0, 0, -1).applyMatrix4(rot).add(camPos);
    const target = this._target.subVectors(planePos, look).reflect(normal).negate().add(planePos);
    const rc = this.reflCam;
    rc.position.copy(view);
    rc.up.set(0, 1, 0).applyMatrix4(rot).reflect(normal);
    rc.lookAt(target);
    rc.updateMatrixWorld();
    rc.fov = camera.fov; rc.aspect = camera.aspect; rc.zoom = camera.zoom;
    rc.near = camera.near; rc.far = Math.min(camera.far, REFL_FAR);
    rc.updateProjectionMatrix();
    const tm = this.uniforms.uReflMatrix.value;
    tm.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    tm.multiply(rc.projectionMatrix).multiply(rc.matrixWorldInverse);
    // oblique clip
    const plane = this._plane.setFromNormalAndCoplanarPoint(normal, this._clipPt.set(0, planeY - 0.05, 0));
    plane.applyMatrix4(rc.matrixWorldInverse);
    const cp = this._cp.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    const pm = rc.projectionMatrix;
    const qv = this._qv.set(
      (Math.sign(cp.x) + pm.elements[8]) / pm.elements[0],
      (Math.sign(cp.y) + pm.elements[9]) / pm.elements[5],
      -1, (1 + pm.elements[10]) / pm.elements[14]);
    cp.multiplyScalar(2 / cp.dot(qv));
    pm.elements[2] = cp.x; pm.elements[6] = cp.y; pm.elements[10] = cp.z + 1; pm.elements[14] = cp.w;
    rc.projectionMatrixInverse.copy(pm).invert();
    // leave out the small things for this pass (put back just after, exactly as they were)
    const hidden = this._hidden;
    hidden.length = 0;
    for (const o of this.reflSmall(scene)) if (o.visible) { o.visible = false; hidden.push(o); }
    this.onMirror?.(true);
    // a new shadow map waits for the main pass: drawn in this one it would miss everything the mirror leaves out (the
    // animals had no shadow whenever the two fell on one frame). The mirror makes do with the last one,
    // if there is one (none on the first frame, or just after a change of quality)
    const shadow = r.shadowMap.needsUpdate && !!this.sun?.shadow.map;
    if (shadow) r.shadowMap.needsUpdate = false;
    r.setRenderTarget(this.reflRT);
    r.setClearColor(0x000000, 1);
    r.clear(true, true, true);
    r.render(scene, rc);
    for (const o of hidden) o.visible = true;
    this.onMirror?.(false);
    if (shadow) r.shadowMap.needsUpdate = true;
    this.reflStats.rendered++;
    return true;
  }

  bindState() {
    this.uniforms.tVel.value = this.hydro.stateA.textures[0];
    this.uniforms.tHgt.value = this.hydro.stateA.textures[1];
  }

  update(dt, focus, bodies) {
    this.hydro.update(dt, focus ? focus.z : 0, bodies);
    this.bindState();
  }

  bindShadow(sunLight) {
    const u = this.uniforms;
    const sm = sunLight.shadow.map;
    this.sun = sunLight;
    if (sm && sm.depthTexture) {
      u.tShadow.value = sm.depthTexture;
      u.uShadowMatrix.value.copy(sunLight.shadow.matrix);
      u.uShadowOn.value = 1;
    } else u.uShadowOn.value = 0;
  }

  bindFrame(pipeline, camera, sunLight) {
    const u = this.uniforms;
    u.tScene.value = pipeline.rtScene.texture;
    u.tDepth.value = pipeline.rtScene.depthTexture;
    u.tRefl.value = this.reflRT.texture;
    u.uInvProj.value.copy(camera.projectionMatrixInverse);
    u.uProj.value.copy(camera.projectionMatrix);
    this.updateDetail(camera);
    u.uCamWorld.value.copy(camera.matrixWorld);
    this.bindShadow(sunLight);
  }
}
