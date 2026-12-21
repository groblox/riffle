// The falls: water rolls smoothly over a granite boulder step in multi-layered volumetric chutes,
// clings in glassy trickle veils to rock shoulders, deflects into fanning secondary cascades where
// jets strike mid-drop or foot boulders, and grows translucent icicles along the ledges in winter.
// Chutes, deflections, splash points, and icicles are rebuilt from whatever rocks sit near the lip,
// so moving a stone there reshapes the falls live.
import * as THREE from 'three';
import { WF_Z, WF_LEN, WF_DROP, streamCenter, streamHalfW, streamSlope, waterLevel, groundAt } from './shape.js';
import { rockWaterRadius, rockTopAt } from './rocks.js';
import { U, fogGLSL } from '../core/env.js';
import { RNG, clamp, smoothstep } from '../noise.js';
import { SIM } from './water.js';

const G = 9.8;

const chuteVert = /* glsl */`
attribute vec4 aCh;     // seed, chute width, distance to the chute's edge (m), fall fraction
attribute vec3 aTan;    // across the chute
attribute vec3 aMeta;   // layer (0 outer veil, 1 main body, 2 inner core), kind (0 chute, 1 trickle veil, 2 rock deflection), impact (0..1)
uniform float uTime;
varying vec2 vUv;       // u across, s = metres along the arc from the brink
varying vec4 vCh;
varying vec3 vMeta;
varying vec3 vWorldPos;
varying vec3 vN;
varying vec3 vTan;
varying float vSurge;

void main(){
  vUv = uv;
  vCh = aCh;
  vTan = aTan;
  vMeta = aMeta;

  float seed = aCh.x;
  float W = aCh.y;
  float edge = aCh.z;
  float fall = aCh.w;
  float layer = aMeta.x;
  float kind = aMeta.y;
  float impact = aMeta.z;
  float sFall = max(uv.y, 0.0);

  vec3 pos = position;
  vec3 nrm = normalize(normal);
  float surgeVal = 0.0;

  // 3D animated surge packets & streaky rope relief on falling chutes and deflected fans
  if (kind < 0.5 || kind > 1.5) {
    float fallEnv = smoothstep(0.05, 0.34, fall);
    float edgeEnv = 0.38 + 0.62 * smoothstep(0.0, 0.18, edge);
    float vSpeed = kind > 1.5 ? 5.2 : 7.4;
    float p1 = sin(sFall * 3.6 - uTime * vSpeed + seed * 6.2831);
    float p2 = sin(sFall * 7.8 - uTime * (vSpeed * 1.48) + uv.x * max(W * 5.0, 3.0) + seed * 3.7);
    float surge = p1 * 0.56 + p2 * 0.44;
    float ropeFreq = clamp(W * 9.5, 4.0, 26.0);
    float ridgePhase = uv.x * ropeFreq + seed * 5.1 + sin(sFall * 2.2 - uTime * 4.2 + seed) * 0.65;
    float ridge = sin(ridgePhase) * 0.65 + sin(ridgePhase * 2.13 + 1.1) * 0.35;
    float layerAmp = layer < 0.5 ? 1.25 : (layer < 1.5 ? 0.82 : 0.42);
    float disp = (surge * 0.038 + ridge * 0.022 + impact * (0.045 + 0.025 * p2)) * fallEnv * edgeEnv * layerAmp;
    // gentle outward air-entrainment billowing toward the plunge foot
    float billow = smoothstep(0.45, 1.0, fall) * (layer < 0.5 ? 0.09 : (layer < 1.5 ? 0.03 : -0.02)) * (0.65 + 0.35 * p1);
    pos += nrm * (disp + billow);
    // analytical normal tilt from the 3D ridge so crests catch sun and troughs stay shaded
    float dRidge = cos(ridgePhase) * 0.65 + cos(ridgePhase * 2.13 + 1.1) * 0.74;
    nrm = normalize(nrm - aTan * (dRidge * 0.14 * fallEnv * edgeEnv));
    surgeVal = surge * 0.5 + 0.5;
  } else {
    // rock-clinging trickle veils: subtle shimmering beads hugging the granite
    float bead = sin(sFall * 9.5 - uTime * 5.8 + seed * 4.7) * 0.006 * smoothstep(0.02, 0.25, fall);
    pos += nrm * bead;
    surgeVal = 0.5;
  }

  vSurge = surgeVal;
  vec4 w = modelMatrix * vec4(pos, 1.0);
  vWorldPos = w.xyz;
  vN = normalize(mat3(modelMatrix) * nrm);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const chuteFrag = /* glsl */`
uniform sampler2D tScene;
uniform sampler2D tDepth;
uniform sampler2DShadow tShadow;
uniform mat4 uShadowMatrix;
uniform float uShadowOn;
uniform float uShadowSize;
uniform mat4 uInvProj;
uniform mat4 uCamWorld;
uniform vec2 uResolution;
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uSkyAmb;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform sampler2D uNoise;
uniform float uNight;
uniform float uSeason;
uniform float uSnow;
uniform float uPoolY;
${fogGLSL}
varying vec2 vUv;
varying vec4 vCh;
varying vec3 vMeta;
varying vec3 vWorldPos;
varying vec3 vN;
varying vec3 vTan;
varying float vSurge;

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

float ropes(float X, float s, float spd){
  // multi-octave aerated water ropes drawn out along the accelerating fall
  return texture2D(uNoise, vec2(X * 1.25, (s - uTime * 2.2 * spd) * 0.07)).b * 0.44
       + texture2D(uNoise, vec2(X * 3.1 + 0.31, (s - uTime * 2.75 * spd) * 0.145)).g * 0.33
       + texture2D(uNoise, vec2(X * 7.8 + 0.71, (s - uTime * 3.4 * spd) * 0.31)).b * 0.23;
}

void main(){
  float seed = vCh.x + vMeta.x * 2.73;
  float W = vCh.y;
  float edge = vCh.z;
  float fall = vCh.w;
  float layer = vMeta.x;
  float kind = vMeta.y;      // 0 chute, 1 wet-rock trickle veil, 2 deflected rock splash fan
  float impact = vMeta.z;
  float isOuter = step(layer, 0.5);
  float isCore = step(1.5, layer);
  float isVeil = step(0.5, kind) * step(kind, 1.5);
  float isDefl = step(1.5, kind);

  float thin = 1.0 - smoothstep(0.28, 0.68, W);
  float s = vUv.y;
  float X = vUv.x * max(W, 0.35) + seed * 7.13;
  vec3 wp = vWorldPos;

  // seasonal flow energy & optical character
  float seasonSpd = mix(1.06, 0.94, clamp(uSeason, 0.0, 1.0));
  seasonSpd = mix(seasonSpd, 0.86, uSnow);

  // ---- aeration: glassy emerald lip -> ragged onset -> streaky 3D aerated whitewater ----
  float streak = ropes(X, s, seasonSpd * (isVeil > 0.5 ? 0.72 : 1.0));
  float pulse = texture2D(uNoise, vec2(seed * 0.37 + X * 0.08, (s - uTime * 2.4 * seasonSpd) * 0.14)).r;
  float edgeK = 1.0 - smoothstep(0.0, 0.24, edge);
  float onset = texture2D(uNoise, vec2(X * 0.75 + seed * 0.37, 0.31)).r;

  // keep the curving lip glassy and coherent before breaking into white ropes organically partway down
  float brinkGlass = 1.0 - smoothstep(0.02, 0.26, fall);
  float cov = mix(0.02, 0.88, pow(clamp((fall - 0.05) / 0.95, 0.0, 1.0), 0.92));
  cov += edgeK * 0.38 * smoothstep(0.02, 0.22, fall);
  cov += (pulse - 0.48) * 0.36 * smoothstep(0.06, 0.32, fall);
  cov += (onset - 0.48) * 0.65 * (1.0 - smoothstep(0.14, 0.62, fall)) * smoothstep(0.0, 0.14, fall);
  cov += smoothstep(0.70, 1.0, fall) * 0.42;
  cov += isCore * (0.22 + 0.18 * fall);
  cov -= isOuter * (0.14 * (1.0 - fall));
  cov += impact * 0.65;                      // rock-struck jets erupt into white spray immediately
  cov = mix(cov, cov * 0.22 + 0.05 * fall, isVeil); // rock-hugging trickles stay dark, glassy silver threads
  cov = mix(cov, max(cov * 0.85, 0.42 + 0.32 * fall), isDefl); // deflected rock fans are airy frothy spray
  cov *= 1.0 - thin * 0.45;
  cov *= mix(1.04, 0.92, uSnow * 0.5);       // slightly crisper, more translucent in winter
  float white = smoothstep(1.0 - cov, 1.0 - cov + 0.22, streak);
  white *= 1.0 - brinkGlass * 0.78 * (1.0 - impact) * (1.0 - isDefl);
  if (isVeil > 0.5) white *= 0.35;

  // ---- normal: fine cross-rope profile + longitudinal lip ridges ----
  float e = 0.024;
  float dX = (ropes(X + e, s, seasonSpd) - streak) / e;
  float dS = (ropes(X, s + e * 1.8, seasonSpd) - streak) / (e * 1.8);
  vec3 N = normalize(vN);
  N = gl_FrontFacing ? N : -N;
  // smooth glassy longitudinal ridges over the rolling crest, sharper rope relief below
  float lipWave = (texture2D(uNoise, vec2(X * 2.1, (s - uTime * 1.8 * seasonSpd) * 0.18)).g - 0.5);
  N = normalize(N - vTan * (dX * 0.055 * (1.0 - brinkGlass * 0.5) + lipWave * 0.14 * brinkGlass) + vec3(0.0, dS * 0.025, 0.0));

  vec3 V = normalize(cameraPosition - wp);
  float viewDist = length(cameraPosition - wp);
  float NdV = clamp(abs(dot(N, V)), 0.0, 1.0);
  float F = clamp(0.025 + 0.975 * pow(1.0 - NdV, 5.0), 0.0, 0.92);

  // ---- 4-tap PCF shadow (matching water.js quality) ----
  float shadow = 1.0;
  if (uShadowOn > 0.5) {
    vec4 sc = uShadowMatrix * vec4(wp, 1.0);
    sc.xyz /= sc.w;
    if (sc.x > 0.0 && sc.x < 1.0 && sc.y > 0.0 && sc.y < 1.0 && sc.z < 1.0) {
      vec2 ts = vec2(1.5 / uShadowSize);
      shadow = 0.25 * (
        texture(tShadow, vec3(sc.xy + vec2(-ts.x, -ts.y), sc.z - 0.0009)) +
        texture(tShadow, vec3(sc.xy + vec2( ts.x, -ts.y), sc.z - 0.0009)) +
        texture(tShadow, vec3(sc.xy + vec2(-ts.x,  ts.y), sc.z - 0.0009)) +
        texture(tShadow, vec3(sc.xy + vec2( ts.x,  ts.y), sc.z - 0.0009))
      );
    }
  }
  float sunVis = shadow * smoothstep(-0.02, 0.06, uSunDir.y);
  vec3 L = normalize(uSunDir);

  // ---- depth-checked refraction (no foreground boulder leakage!) ----
  vec2 suv = gl_FragCoord.xy / uResolution;
  float sd0 = texture2D(tDepth, suv).r;
  vec3 sp0 = recon(suv, sd0);
  float sceneDist = sd0 >= 1.0 ? 20.0 : (length(sp0 - cameraPosition) - viewDist);
  vec2 rOff = (N.xy * 0.034 + vec2(dX * 0.013, (streak - 0.5) * 0.028)) * (1.0 - white * 0.85) / max(viewDist * 0.18, 0.65);
  vec2 ruv = clamp(suv + rOff, vec2(0.001), vec2(0.999));
  float sd = texture2D(tDepth, ruv).r;
  vec3 sp = recon(ruv, sd);
  if (sd < 1.0 && length(sp - cameraPosition) < viewDist - 0.03) {
    ruv = suv; sd = sd0; sp = sp0;
  }
  vec3 refr = texture2D(tScene, ruv).rgb;

  // glassy water tint: lush emerald-turquoise in summer/autumn, cooler glacial blue-teal in winter
  vec3 glassTint = mix(vec3(0.50, 0.74, 0.69), vec3(0.44, 0.68, 0.76), uSnow);
  vec3 deepGlow = mix(vec3(0.025, 0.11, 0.095), vec3(0.02, 0.085, 0.115), uSnow);
  float milk = smoothstep(0.08, 0.62, fall) * 0.36 + edgeK * 0.14 + impact * 0.35;
  vec3 glass = refr * glassTint + deepGlow * uSkyAmb;
  glass = mix(glass, vec3(0.68, 0.84, 0.85) * (uSkyAmb * 0.82 + uSunColor * uSunIntensity * 0.07 * sunVis), milk * 0.58 * (1.0 - isVeil * 0.5));
  vec3 R = reflect(-V, N); R.y = abs(R.y);
  glass = mix(glass, skyCol(R), F * mix(0.95, 0.75, isCore));
  vec3 H = normalize(L + V);
  glass += uSunColor * uSunIntensity * (pow(max(dot(N, H), 0.0), 340.0) * 3.4 + pow(max(dot(N, H), 0.0), 55.0) * 0.18) * sunVis * (0.35 + F);

  // glassy rolling lip catches a smooth convex sky sheen where the creek bends over the granite
  float lipRim = exp(-pow(abs(s - 0.05 - (pulse - 0.5) * 0.07) / 0.11, 2.0)) * (1.0 - white * 0.8) * (1.0 - isCore) * (1.0 - isVeil);
  glass += skyCol(normalize(vec3(0.0, 0.72, 0.68))) * 0.28 * lipRim;

  // ---- aerated whitewater: directional lit ropes + backlit translucency + depth shading ----
  float wrapDiff = 0.30 + 0.70 * clamp(dot(N, L) * 0.8 + 0.2, 0.0, 1.0);
  float backScatter = pow(max(dot(-V, L), 0.0), 3.5);
  vec3 foamLight = uSunColor * uSunIntensity * wrapDiff * sunVis * 0.25 + uSkyAmb * 0.94;
  foamLight += uSunColor * uSunIntensity * backScatter * sunVis * (0.20 + 0.14 * isOuter);
  // rope crests bright, valleys and inner core cooler/deeper turquoise-grey for genuine 3D thickness
  float relief = (0.44 + 0.56 * streak) * (0.84 + 0.32 * vSurge);
  vec3 foamTint = mix(vec3(0.90, 0.94, 0.95), vec3(0.86, 0.92, 0.98), uSnow * 0.5);
  vec3 foamCol = foamTint * foamLight * relief * mix(1.0, 0.70, isCore);
  // keep deep emerald/turquoise showing through the valleys between aerated ropes
  foamCol = mix(foamCol, glass * 1.04, smoothstep(0.50, 0.20, streak) * 0.52 * (1.0 - fall * 0.38) * (1.0 - isCore * 0.45));
  // subtle cool underside shading where the sheet first curls away from the rock lip
  foamCol *= 1.0 - 0.16 * smoothstep(0.24, 0.02, fall) * smoothstep(-0.18, 0.02, s);
  vec3 col = mix(glass, foamCol, white * 0.94);
  col = applyFog(col, cameraPosition, wp, uSunDir);

  // ---- coverage: seamless rolling entry over the sill, ragged side filaments, soft plunge dissolve ----
  float a0 = smoothstep(-0.36, 0.04, s) * smoothstep(-0.08, 0.08, s + 0.12 - 0.52 * max(0.0, 0.20 - edge) * (0.55 + 0.7 * texture2D(uNoise, vec2(seed * 0.3, X * 0.25)).r));
  if (isDefl > 0.5) a0 = smoothstep(0.0, 0.18, fall);
  if (isVeil > 0.5) a0 = smoothstep(-0.12, 0.06, s);

  float rag = texture2D(uNoise, vec2(X * 1.65, (s - uTime * 2.5 * seasonSpd) * 0.28)).r;
  float rag2 = texture2D(uNoise, vec2(X * 4.3 + 0.4, (s - uTime * 3.0 * seasonSpd) * 0.65)).g;
  float cut = smoothstep(0.0, 0.045, edge - (rag - 0.36) * (0.07 + fall * 0.44) - (rag2 - 0.5) * (0.04 + fall * 0.09));
  float holes = smoothstep(0.26, 0.46, streak + 0.30 * (1.0 - fall) + impact * 0.18);
  float breakup = mix(1.0, holes, smoothstep(0.28, 0.92, fall) * mix(0.72, 0.95, isOuter));
  float glassA = mix(0.42, 0.86, smoothstep(0.0, 0.22, edge)) + F * 0.28;
  float alpha = a0 * cut * breakup * mix(glassA, 1.0, white);

  // outer veil is airier and wispy; inner core is denser behind it for true volumetric depth
  alpha *= isOuter > 0.5 ? (0.42 + 0.46 * white * smoothstep(0.08, 0.5, fall)) : (isCore > 0.5 ? 0.86 : 0.95);

  // thin strands and rock-clinging trickle veils run as glassy fingers and beads
  float bead = texture2D(uNoise, vec2(X * 1.15 + 0.13, (s - uTime * 1.65 * seasonSpd) * 0.52)).g;
  float strandMask = smoothstep(0.26, 0.52, bead + 0.28 * (1.0 - fall));
  alpha *= mix(1.0, strandMask, max(thin * 0.72, isVeil * 0.85));
  if (isVeil > 0.5) alpha *= 0.32 * (1.0 - smoothstep(0.6, 1.0, fall));
  if (isDefl > 0.5) alpha *= (1.0 - smoothstep(0.50, 1.0, fall)) * smoothstep(0.32, 0.72, streak) * 0.44;

  // dissolve organically into the churning plunge pool rather than slicing cleanly off
  alpha *= 1.0 - smoothstep(0.84, 1.02, fall) * (0.32 + 0.68 * rag);
  alpha *= smoothstep(-0.04, 0.14 + rag * 0.16, wp.y - uPoolY);

  // depth-softened intersection against boulders/cliffs (prevents harsh polygon cutout seams)
  if (isVeil < 0.5) {
    float softDist = isOuter > 0.5 ? 0.14 : 0.06;
    alpha *= smoothstep(-0.04, softDist, sceneDist);
  }

  if (alpha < 0.004) discard;
  gl_FragColor = vec4(col, alpha);
}`;

// ---- winter sculpted icicles & rim-ice crusts along waterfall ledges ----
const iceVert = /* glsl */`
attribute vec3 aAnchor; // world-space root attachment point on the granite ledge
attribute float aSeed;
uniform float uSnow;
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vN;
varying float vSeed;
varying float vGrow;

void main(){
  vUv = uv;
  vSeed = aSeed;
  // staggered smooth winter growth (zero harsh pop-in as seasons shift)
  float grow = smoothstep(0.08 + aSeed * 0.18, 0.78 + aSeed * 0.20, uSnow);
  vGrow = grow;
  // scale downward from anchor: thickness grows first, length extends downward naturally
  vec3 rel = position - aAnchor;
  float radScale = smoothstep(0.0, 0.45, grow) * (0.45 + 0.55 * grow);
  vec3 pos = aAnchor + vec3(rel.x * radScale, rel.y * grow, rel.z * radScale);
  vec4 w = modelMatrix * vec4(pos, 1.0);
  vWorldPos = w.xyz;
  vN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const iceFrag = /* glsl */`
uniform sampler2D tScene;
uniform sampler2D tDepth;
uniform sampler2DShadow tShadow;
uniform mat4 uShadowMatrix;
uniform float uShadowOn;
uniform float uShadowSize;
uniform mat4 uInvProj;
uniform mat4 uCamWorld;
uniform vec2 uResolution;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uSkyAmb;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform sampler2D uNoise;
uniform float uNight;
uniform float uSnow;
${fogGLSL}
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vN;
varying float vSeed;
varying float vGrow;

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

void main(){
  if (vGrow < 0.01) discard;
  vec3 wp = vWorldPos;
  vec3 N = normalize(vN);
  N = gl_FrontFacing ? N : -N;
  // subtle vertical fluted freeze ribs
  float flute = texture2D(uNoise, vec2(vUv.x * 3.5 + vSeed * 5.1, vUv.y * 2.2)).g - 0.5;
  N = normalize(N + vec3(flute * 0.14, 0.0, flute * 0.14));

  vec3 V = normalize(cameraPosition - wp);
  float viewDist = length(cameraPosition - wp);
  float NdV = clamp(abs(dot(N, V)), 0.0, 1.0);
  float F = clamp(0.04 + 0.96 * pow(1.0 - NdV, 4.2), 0.0, 0.95);

  // 4-tap PCF shadow
  float shadow = 1.0;
  if (uShadowOn > 0.5) {
    vec4 sc = uShadowMatrix * vec4(wp, 1.0);
    sc.xyz /= sc.w;
    if (sc.x > 0.0 && sc.x < 1.0 && sc.y > 0.0 && sc.y < 1.0 && sc.z < 1.0) {
      vec2 ts = vec2(1.5 / uShadowSize);
      shadow = 0.25 * (
        texture(tShadow, vec3(sc.xy + vec2(-ts.x, -ts.y), sc.z - 0.0009)) +
        texture(tShadow, vec3(sc.xy + vec2( ts.x, -ts.y), sc.z - 0.0009)) +
        texture(tShadow, vec3(sc.xy + vec2(-ts.x,  ts.y), sc.z - 0.0009)) +
        texture(tShadow, vec3(sc.xy + vec2( ts.x,  ts.y), sc.z - 0.0009))
      );
    }
  }
  float sunVis = shadow * smoothstep(-0.02, 0.06, uSunDir.y);
  vec3 L = normalize(uSunDir);

  // depth-checked glassy ice refraction
  vec2 suv = gl_FragCoord.xy / uResolution;
  vec2 ruv = clamp(suv + N.xy * 0.028 / max(viewDist * 0.22, 0.5), vec2(0.001), vec2(0.999));
  float sd = texture2D(tDepth, ruv).r;
  if (sd < 1.0 && length(recon(ruv, sd) - cameraPosition) < viewDist - 0.03) ruv = suv;
  vec3 refr = texture2D(tScene, ruv).rgb;

  // frosted snowy collar near rock root (vUv.y = 0 at root -> 1 at tip), crystal-clear glass toward tip
  float frost = (1.0 - smoothstep(0.04, 0.46, vUv.y)) * 0.58 + texture2D(uNoise, vec2(vUv.x * 2.0 + vSeed, vUv.y * 4.0)).r * 0.18;
  frost = clamp(frost, 0.0, 1.0);
  vec3 R = reflect(-V, N); R.y = abs(R.y);
  vec3 iceLight = uSunColor * uSunIntensity * (0.35 + 0.65 * max(dot(N, L), 0.0)) * sunVis * 0.34 + uSkyAmb * 1.05;
  float backGlow = pow(max(dot(-V, L), 0.0), 3.0) * sunVis;

  vec3 clearIce = refr * vec3(0.68, 0.85, 0.96) + vec3(0.06, 0.14, 0.20) * uSkyAmb + vec3(0.45, 0.76, 0.94) * uSunColor * uSunIntensity * backGlow * 0.28;
  clearIce = mix(clearIce, skyCol(R), F * 0.90);
  vec3 frostIce = vec3(0.76, 0.86, 0.95) * iceLight + skyCol(R) * F * 0.25;
  vec3 col = mix(clearIce, frostIce, frost * 0.68);

  // crisp sunlit crystal glint
  vec3 H = normalize(L + V);
  col += uSunColor * uSunIntensity * (pow(max(dot(N, H), 0.0), 420.0) * 4.5 + pow(max(dot(N, H), 0.0), 48.0) * 0.22) * sunVis * (0.4 + F);
  col = applyFog(col, cameraPosition, wp, uSunDir);

  float alpha = mix(0.68 + F * 0.28, 0.94, frost) * smoothstep(0.0, 0.22, vGrow);
  if (alpha < 0.005) discard;
  gl_FragColor = vec4(col, alpha);
}`;

// the brink isn't a ruler line: the same per-lateral wobble the water ribbon uses
export const brinkWobble = (lat) => 0.14 * Math.sin(lat * 2.1 + 0.7) + 0.07 * Math.sin(lat * 4.7 + 1.9) + 0.03 * Math.sin(lat * 9.3);

// C-infinity smooth ramp from 0 (upstream) to t (freefall) with zero kink at the granite lip
function smoothFallT(t, tStart, eps) {
  const f = 0.5 * (t + Math.sqrt(t * t + eps * eps));
  const f0 = 0.5 * (tStart + Math.sqrt(tStart * tStart + eps * eps));
  return Math.max(0, f - f0);
}

export class Waterfall {
  constructor(water, rocks) {
    this.water = water;
    this.rocks = rocks;
    this.hitPoints = [];
    const wu = water.uniforms;
    this.uniforms = {
      tScene: wu.tScene, tDepth: wu.tDepth,
      tShadow: wu.tShadow, uShadowMatrix: wu.uShadowMatrix, uShadowOn: wu.uShadowOn, uShadowSize: wu.uShadowSize,
      uInvProj: wu.uInvProj, uCamWorld: wu.uCamWorld, uResolution: wu.uResolution,
      uTime: wu.uTime, uSunDir: wu.uSunDir, uSunColor: wu.uSunColor, uSunIntensity: wu.uSunIntensity,
      uSkyAmb: wu.uSkyAmb, uZenith: wu.uZenith, uHorizon: wu.uHorizon, uNoise: wu.uNoise,
      uNight: wu.uNight, uSeason: U.uSeason, uSnow: wu.uSnow,
      uFogColor: wu.uFogColor, uFogSunColor: wu.uFogSunColor, uFogDensity: wu.uFogDensity, uFogHeight: wu.uFogHeight,
      uPoolY: { value: waterLevel(WF_Z + WF_LEN + 0.5) },
    };
    this.material = new THREE.ShaderMaterial({
      vertexShader: chuteVert, fragmentShader: chuteFrag, uniforms: this.uniforms,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
    });
    this.iceMaterial = new THREE.ShaderMaterial({
      vertexShader: iceVert, fragmentShader: iceFrag, uniforms: this.uniforms,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
    });
    this.chuteMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.chuteMesh.frustumCulled = false;
    this.chuteMesh.renderOrder = 2;

    this.iceMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.iceMaterial);
    this.iceMesh.frustumCulled = false;
    this.iceMesh.renderOrder = 2;

    this.mesh = new THREE.Group();
    this.mesh.add(this.chuteMesh, this.iceMesh);

    // lateral coverage of falling water, shared with the water ribbon's plunge foam AND hydro's SWE plunge jets
    this.covData = new Uint8Array(256 * 4);
    this.covTex = new THREE.DataTexture(this.covData, 256, 1, THREE.RGBAFormat);
    this.covTex.magFilter = this.covTex.minFilter = THREE.LinearFilter;
    wu.tChuteCov.value = this.covTex;
    water.hydro.setChuteCov(this.covTex);

    this.rebuild();
    water.renderer.domElement.addEventListener('webglcontextrestored', () => { this.covTex.needsUpdate = true; });
  }

  // called each frame so winter icicles cost zero draw calls in summer/autumn
  update() {
    this.iceMesh.visible = U.uSnow.value > 0.02;
  }

  // open stretches of the lip between emergent rocks and the banks
  findChutes() {
    const z = WF_Z - 0.05, hw = streamHalfW(WF_Z), wl = waterLevel(z), k = Math.sqrt(1 + streamSlope(z) ** 2), c = streamCenter(z);
    const N = 700, dl = (2 * hw) / N;
    const open = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      const lat = -hw + (i + 0.5) * dl;
      open[i] = Math.abs(lat) / hw < 0.92 && groundAt(c + lat * k, z) < wl - 0.03 ? 1 : 0;
    }
    for (const rk of this.rocks) {
      if (!rk.stream || rk.moving || Math.abs(rk.z - WF_Z) > 2) continue;
      const R = rockWaterRadius(rk);
      if (R <= 0) continue;
      // rocks just upstream of the brink split the flow as surely as rocks right on it
      const dz = Math.max(0, Math.abs(rk.z - (WF_Z - 0.35)) - 0.35);
      if (dz >= R) continue;
      const half = Math.sqrt(R * R - dz * dz) * 0.9;
      const lat = (rk.x - streamCenter(rk.z)) / Math.sqrt(1 + streamSlope(rk.z) ** 2);
      for (let i = Math.max(0, Math.floor((lat - half + hw) / dl)); i <= Math.min(N - 1, Math.ceil((lat + half + hw) / dl)); i++) open[i] = 0;
    }
    const chutes = [];
    let start = -1;
    for (let i = 0; i <= N; i++) {
      if (i < N && open[i]) { if (start < 0) start = i; continue; }
      if (start >= 0) {
        const a = -hw + start * dl, b = -hw + i * dl;
        if (b - a > 0.22) chutes.push({ a, b, w: b - a });
        start = -1;
      }
    }
    return { chutes, open, hw, dl, N };
  }

  // highest rock surface at (x, z) among candidate rocks near the falls
  maxRockTop(nearRocks, x, z) {
    let best = -Infinity, hitRk = null;
    for (const rk of nearRocks) {
      const rx = rk.cx ?? rk.x, rz = rk.cz ?? rk.z;
      const R = Math.max(rk.r, rk.r * (rk.zs || 1)) * 1.25 + 0.15;
      if (Math.abs(x - rx) > R || Math.abs(z - rz) > R) continue;
      const t = rockTopAt(rk, x, z);
      if (t > best) { best = t; hitRk = rk; }
    }
    return { top: best, rock: hitRk };
  }

  rebuild() {
    const { chutes, open, hw, dl, N } = this.findChutes();
    this.chutes = chutes;
    const rng = new RNG(77);
    const pos = [], uv = [], ch = [], tan = [], meta = [], idx = [];
    const hitPoints = [];
    const deflSpecs = [];
    const v0Base = WF_LEN * Math.sqrt(G / (2 * WF_DROP));
    const poolBase = waterLevel(WF_Z + WF_LEN + 0.4);
    const wlLip = waterLevel(WF_Z - 0.05);

    const nearRocks = this.rocks.filter((rk) => rk.stream && !rk.moving && Math.abs((rk.cz ?? rk.z) - WF_Z) < 4.5);
    const footRocks = nearRocks.filter((rk) => {
      const rz = rk.cz ?? rk.z;
      const top = (rk.y ?? 0) + (rk.h ?? 0);
      return rz > WF_Z + 0.15 && rz < WF_Z + 3.2 && top > poolBase + 0.08;
    });

    const addHit = (x, y, z, nx, ny, nz, energy) => {
      for (const h of hitPoints) {
        if ((h.x - x) ** 2 + (h.y - y) ** 2 + (h.z - z) ** 2 < 0.22 * 0.22) return;
      }
      hitPoints.push({ x, y, z, nx, ny, nz, energy });
    };
    const hitRockCounts = new Map();

    // ---- 1) Volumetric multi-layer sculpted chutes (inner core -> main body -> outer aerated veil) ----
    for (const layer of [2, 1, 0]) chutes.forEach((cu, ci) => {
      if (layer === 2 && cu.w < 0.55) return; // narrow strands only need 2 layers
      const seed = ci * 1.37 + rng.next();
      const mid = (cu.a + cu.b) / 2;
      const nu = clamp(Math.ceil(cu.w / 0.075), 7, 46), nv = 42;
      const base = pos.length / 3;
      const thick = clamp(cu.w / 1.2, 0.4, 1);
      const thin = 1 - smoothstep(0.3, 0.7, cu.w);
      const squeeze = layer === 2 ? 0.82 : (layer === 1 ? 0.96 : 1.04);
      const zOff = layer === 2 ? -0.065 : (layer === 1 ? 0.0 : 0.042);
      const yOff = layer === 2 ? -0.032 : (layer === 1 ? -0.008 : 0.008);
      const eps = layer === 2 ? 0.115 : 0.155;
      const tStart = layer === 2 ? -0.16 : (layer === 1 ? -0.28 : -0.36);

      for (let i = 0; i <= nu; i++) {
        const u = i / nu;
        const lat0 = mid + (cu.a + u * cu.w - mid) * squeeze;
        const z0 = WF_Z + brinkWobble(lat0) + zOff;
        const dip = 0.045 * (0.5 + 0.5 * Math.sin(lat0 * 4.3 + 1.1) * Math.sin(lat0 * 1.7 + 0.4));
        const y0 = waterLevel(z0) + yOff - dip;
        const centre = Math.max(0, 1 - (2 * u - 1) ** 2);
        const vScale = layer === 2 ? 0.87 : (layer === 1 ? 0.98 : 1.05);
        const v0 = v0Base * (0.80 + 0.24 * Math.sqrt(centre) + 0.10 * centre * thick + 0.05 * Math.sin(lat0 * 3.1 + seed)) * vScale * (1 - thin * 0.60);
        const pool = waterLevel(z0 + WF_LEN + 0.4);
        const tEnd = Math.sqrt((2 * Math.max(0.2, y0 - pool + 0.22)) / G);

        if (layer === 0 && (i === 0 || i === nu)) {
          (cu.edges = cu.edges || []).push({ lat0, mid, z0, y0, v0, tEnd, side: i ? 1 : -1 });
        }

        let s = 0, prev = null, prevT = 0;
        let deflLat = 0, deflZ = 0, colImpact = 0;
        for (let j = 0; j <= nv; j++) {
          const f = j / nv;
          const t = tStart + (tEnd - tStart) * Math.pow(f, 1.22);
          const fall = clamp(t / tEnd, 0, 1);
          const spread = 1 - 0.14 * fall + (layer === 0 ? 0.34 : (layer === 1 ? 0.28 : 0.24)) * fall * fall;
          const side = Math.sign(u - 0.5) * Math.pow(Math.abs(2 * u - 1), 3);
          const waver = side * (0.055 * Math.sin(fall * 6.5 + seed * 3.1 + side * 1.7) + 0.03 * Math.sin(fall * 15 + seed * 5.3)) * Math.min(1, fall * 4) * Math.min(1, cu.w);
          const lat = mid + (lat0 - mid) * spread + waver + deflLat;
          let z = z0 + v0 * t + deflZ;
          const tFall = smoothFallT(t, tStart, eps);
          const yRef = t < 0 ? waterLevel(z) : waterLevel(z0);
          let y = yRef + 0.01 + yOff - dip * smoothstep(tStart, 0.05, t) - 0.5 * G * tFall * tFall;
          const sl = Math.sqrt(1 + streamSlope(z) ** 2);
          let x = streamCenter(z) + lat * sl;

          // check mid-drop & foot boulder collisions: deflect water laterally away from flanking boulders,
          // and only crest over rocks that sit directly underneath the chute's interior
          if (fall > 0.12 && y > pool + 0.04) {
            const hit = this.maxRockTop(footRocks, x, z);
            if (hit.rock && hit.top > pool + 0.08 && y < hit.top + 0.065) {
              const rk = hit.rock;
              const rx = rk.cx ?? rk.x, rz = rk.cz ?? rk.z;
              const rkLat = (rx - streamCenter(rz)) / sl;
              const centeredUnderChute = rkLat > cu.a + 0.12 && rkLat < cu.b - 0.12;
              let dx = x - rx, dz = z - rz;
              const dl2 = Math.hypot(dx, dz) || 0.01;
              dx /= dl2; dz /= dl2;
              if (centeredUnderChute) {
                const lift = (hit.top + 0.03 + (2 - layer) * 0.02) - y;
                if (lift > 0) y += lift * 0.75;
                deflLat += dx * 0.035;
                deflZ += Math.max(0.015, dz * 0.035 + 0.015);
                colImpact = Math.max(colImpact, clamp(0.55 + lift * 2.0, 0.45, 0.95));
                if (layer === 0 && j % 3 === 0) {
                  addHit(x, hit.top + 0.05, z, dx * 0.7, 0.55, Math.max(0.35, dz), clamp(cu.w * 0.55, 0.35, 1.0));
                  hitRockCounts.set(rk, (hitRockCounts.get(rk) || 0) + 1);
                }
              } else {
                // flanking boulder: tuck the chute shoulder cleanly alongside the rock into the open pool
                // instead of stretching a white blanket over the boulder's dry front face
                const pushDir = mid > rkLat ? 1 : -1;
                deflLat += pushDir * 0.028;
                colImpact = Math.max(colImpact, 0.32);
                if (layer === 0 && j % 4 === 0 && fall > 0.35) {
                  addHit(x, Math.min(y, hit.top) + 0.04, z, pushDir * 0.65, 0.55, 0.55, 0.55);
                }
              }
            }
          }

          if (t >= 0) s = prevT < 0 || !prev ? v0 * t : s + Math.hypot(x - prev[0], y - prev[1], z - prev[2]);
          pos.push(x, y, z);
          prev = [x, y, z]; prevT = t;
          uv.push(u, t < 0 ? v0 * t : s);
          const edge = Math.min(u, 1 - u) * cu.w * squeeze * spread;
          ch.push(seed, cu.w, edge, fall);
          tan.push(1 / sl, 0, -streamSlope(z) / sl);
          meta.push(layer, 0, colImpact);
        }
      }
      const stride = nv + 1;
      for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
        const a = base + i * stride + j, b = a + 1, c = a + stride, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    });

    // ---- 2) Delicate wet-rock clinging glassy trickle threads beside each chute lip ----
    chutes.forEach((cu, ci) => {
      for (const side of [-1, 1]) {
        const edgeLat = side < 0 ? cu.a : cu.b;
        const veilW = 0.14 + rng.next() * 0.09;
        const seed = 19.3 + ci * 2.1 + (side > 0 ? 0.7 : 0.0);
        const nu = 4, nv = 18;
        const base = pos.length / 3;
        for (let i = 0; i <= nu; i++) {
          const u = i / nu;
          const lat0 = edgeLat + side * (u * veilW - 0.04);
          const z0 = WF_Z + brinkWobble(lat0) - 0.05;
          const sl0 = Math.sqrt(1 + streamSlope(z0) ** 2);
          const x0 = streamCenter(z0) + lat0 * sl0;
          const rkTop0 = this.maxRockTop(nearRocks, x0, z0).top;
          const yStart = Math.max(wlLip - 0.08, Math.min(wlLip + 0.10, rkTop0 > -50 ? rkTop0 + 0.015 : wlLip - 0.04));
          const v0 = v0Base * (0.22 + 0.14 * (1 - u));
          const tEnd = Math.sqrt((2 * Math.max(0.25, yStart - poolBase + 0.06)) / G);
          let s = 0, prev = null;
          for (let j = 0; j <= nv; j++) {
            const f = j / nv;
            const t = -0.08 + (tEnd + 0.08) * Math.pow(f, 1.15);
            const fall = clamp(t / tEnd, 0, 1);
            const lat = lat0 + side * (0.03 * fall + 0.02 * Math.sin(fall * 8 + seed));
            const z = z0 + v0 * t;
            const sl = Math.sqrt(1 + streamSlope(z) ** 2);
            const x = streamCenter(z) + lat * sl;
            const tFall = smoothFallT(t, -0.08, 0.12);
            let y = yStart - 0.5 * G * tFall * tFall;
            const surf = Math.max(groundAt(x, z), this.maxRockTop(nearRocks, x, z).top);
            if (surf > -50 && y < surf + 0.022) y = surf + 0.022;
            if (prev) s += Math.hypot(x - prev[0], y - prev[1], z - prev[2]);
            pos.push(x, y, z);
            prev = [x, y, z];
            uv.push(u, t < 0 ? v0 * t : s);
            const edge = Math.min(u, 1 - u) * veilW;
            ch.push(seed, veilW, edge, fall);
            tan.push(1 / sl, 0, -streamSlope(z) / sl);
            meta.push(0, 1, 0);
          }
        }
        const stride = nv + 1;
        for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
          const a = base + i * stride + j, b = a + 1, c = a + stride, d = c + 1;
          idx.push(a, c, b, b, c, d);
        }
      }
    });

    // ---- 3) Secondary rock-deflected micro-cascades & bounce splash points on boulders under active chutes ----
    for (const rk of footRocks) {
      const rx = rk.cx ?? rk.x, rz = rk.cz ?? rk.z;
      const rLat = (rx - streamCenter(rz)) / Math.sqrt(1 + streamSlope(rz) ** 2);
      let nearChute = false, directHit = (hitRockCounts.get(rk) || 0) >= 2, chuteW = 0;
      for (const cu of chutes) {
        if (rLat > cu.a - rk.r * 0.85 && rLat < cu.b + rk.r * 0.85) {
          nearChute = true;
          chuteW = Math.max(chuteW, cu.w);
        }
        // direct hit only if boulder sits squarely inside an active chute's falling impact path
        if (rLat > cu.a + 0.15 && rLat < cu.b - 0.15 && rz < WF_Z + WF_LEN + 0.78) directHit = true;
      }
      if (!nearChute) continue;
      const top = rockTopAt(rk, rx, rz);
      if (top < poolBase + 0.12 || top > wlLip - 0.15) continue;
      // lively splash bounce points on the chute-facing rim of foot boulders
      for (let k = 0; k < 2; k++) {
        const ang = (k === 0 ? -0.45 : 0.45) + rng.range(-0.2, 0.2);
        const hx = rx + Math.sin(ang) * rk.r * 0.42;
        const hz = rz + Math.cos(ang) * rk.r * 0.32;
        const ht = rockTopAt(rk, hx, hz);
        if (ht > poolBase + 0.10) {
          addHit(hx, ht + 0.04, hz, Math.sin(ang) * 0.85, 0.65, 0.55 + Math.cos(ang) * 0.35, clamp(chuteW * 0.5, 0.35, 0.95));
        }
      }
      if (directHit) deflSpecs.push({ rk, rx, rz, top, w: clamp(rk.r * 0.75, 0.28, 0.62) });
    }

    deflSpecs.forEach((ds, di) => {
      const seed = 41.7 + di * 3.13;
      const nu = 7, nv = 14;
      const base = pos.length / 3;
      const hDrop = Math.max(0.18, ds.top - poolBase + 0.08);
      const tEnd = Math.sqrt((2 * hDrop) / G);
      for (let i = 0; i <= nu; i++) {
        const u = i / nu;
        const ang = (u - 0.5) * 1.45; // fan around front shoulder
        const sx = ds.rx + Math.sin(ang) * ds.rk.r * 0.55;
        const sz = ds.rz + Math.cos(ang) * ds.rk.r * 0.42;
        const sy = Math.max(poolBase + 0.14, rockTopAt(ds.rk, sx, sz) + 0.03);
        const vx = Math.sin(ang) * (0.45 + 0.25 * (1 - Math.abs(u - 0.5) * 2));
        const vz = (0.55 + 0.45 * Math.cos(ang));
        const vy0 = 0.28 * (1 - Math.abs(u - 0.5));
        let s = 0, prev = null;
        for (let j = 0; j <= nv; j++) {
          const fall = j / nv;
          const t = fall * tEnd;
          const x = sx + vx * t;
          const z = sz + vz * t;
          const y = sy + vy0 * t - 0.5 * G * t * t;
          if (prev) s += Math.hypot(x - prev[0], y - prev[1], z - prev[2]);
          pos.push(x, y, z);
          prev = [x, y, z];
          uv.push(u, s);
          const edge = Math.min(u, 1 - u) * ds.w * (1 + fall * 0.5);
          ch.push(seed, ds.w, edge, fall);
          tan.push(Math.cos(ang), 0, -Math.sin(ang));
          meta.push(0, 2, 0.85);
        }
      }
      const stride = nv + 1;
      for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
        const a = base + i * stride + j, b = a + 1, c = a + stride, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    });

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('aCh', new THREE.Float32BufferAttribute(ch, 4));
    g.setAttribute('aTan', new THREE.Float32BufferAttribute(tan, 3));
    g.setAttribute('aMeta', new THREE.Float32BufferAttribute(meta, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    // face downstream (towards +z) so lighting is consistent from the pool side
    const n = g.attributes.normal;
    let sum = 0;
    for (let i = 0; i < n.count; i++) sum += n.getZ(i);
    if (sum < 0) { for (let i = 0; i < n.count; i++) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i)); }
    g.computeBoundingSphere();
    this.chuteMesh.geometry.dispose();
    this.chuteMesh.geometry = g;

    this.hitPoints = hitPoints;

    // ---- 4) Lateral coverage texture for water plunge foam + hydro SWE plunge jets ----
    const d = this.covData;
    for (let i = 0; i < 256; i++) {
      const lat = SIM.latMin + (i + 0.5) / 256 * SIM.dLat;
      let cov = 0;
      for (const cu of chutes) {
        const flare = cu.w * 0.14 + 0.14;
        cov = Math.max(cov, smoothstep(cu.a - flare, cu.a + 0.1, lat) * (1 - smoothstep(cu.b - 0.1, cu.b + flare, lat)) * clamp(cu.w / 0.8, 0.45, 1));
      }
      d[i * 4] = cov * 255; d[i * 4 + 1] = d[i * 4 + 2] = 0; d[i * 4 + 3] = 255;
    }
    this.covTex.needsUpdate = true;
    this.totalW = chutes.reduce((s, c) => s + c.w, 0);

    // ---- 5) Winter sculpted icicles & rim ice along granite ledges and flanking wet boulders ----
    this.buildIcicles(chutes, open, hw, dl, N, nearRocks, wlLip, poolBase);
  }

  buildIcicles(chutes, open, hw, dl, N, nearRocks, wlLip, poolBase) {
    const rng = new RNG(314);
    const pos = [], uv = [], anc = [], seeds = [], idx = [];
    const addIcicle = (ax, ay, az, len, rTop) => {
      const segs = 6, rings = 5;
      const base = pos.length / 3;
      const seed = rng.next();
      const tiltX = rng.range(-0.04, 0.04), tiltZ = rng.range(0.01, 0.06);
      for (let j = 0; j <= rings; j++) {
        const v = j / rings;
        // organic ringed icicle taper: bulbous frozen collar at root, wavy freeze ridges, needle tip
        const wave = 1 + 0.14 * Math.sin(v * 15.0 + seed * 6.28) * (1 - v);
        const rad = rTop * Math.pow(1 - v, 1.35) * (j === 0 ? 1.35 : wave);
        const y = ay - len * v;
        const cx = ax + tiltX * v, cz = az + tiltZ * v;
        for (let i = 0; i <= segs; i++) {
          const u = i / segs;
          const a = u * Math.PI * 2 + seed * 6.28;
          const rib = 1 + 0.12 * Math.sin(a * 3 + seed * 9);
          pos.push(cx + Math.cos(a) * rad * rib, y, cz + Math.sin(a) * rad * rib);
          uv.push(u, v);
          anc.push(ax, ay, az);
          seeds.push(seed);
        }
      }
      const stride = segs + 1;
      for (let j = 0; j < rings; j++) for (let i = 0; i < segs; i++) {
        const a = base + j * stride + i, b = a + 1, c = a + stride, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    };

    // clusters hanging off the granite lip shoulders right beside active chutes & along the flanking ledges
    const nearChuteDist = (lat) => {
      let best = 99;
      for (const cu of chutes) {
        if (lat >= cu.a + 0.08 && lat <= cu.b - 0.08) return -1; // inside fast active jet -> stays open
        best = Math.min(best, Math.abs(lat - cu.a), Math.abs(lat - cu.b));
      }
      return best;
    };

    const zStep = 0.18;
    for (let lat = -hw * 1.02; lat <= hw * 1.02; lat += zStep) {
      const dChute = nearChuteDist(lat);
      if (dChute < 0) continue; // active fast chute stays ice-free
      // richest icicle curtains hang along the granite lip ledges right beside the spraying chutes
      const sprayChance = dChute < 0.65 ? 0.94 : (dChute < 1.9 ? 0.72 : 0.32);
      if (!rng.chance(sprayChance)) continue;
      const z0 = WF_Z + brinkWobble(lat) + rng.range(0.14, 0.26);
      const sl = Math.sqrt(1 + streamSlope(z0) ** 2);
      const x0 = streamCenter(z0) + lat * sl;
      const rk = this.maxRockTop(nearRocks, x0, z0 - 0.18);
      // anchor right on the granite lip overhang (not high up on the convex front of flanking bank boulders)
      const ledgeY = rk.top > wlLip - 0.18 && rk.top < wlLip + 0.45 ? rk.top - 0.02 : wlLip + 0.02;
      const maxDrop = Math.max(0.24, ledgeY - poolBase - 0.28);
      const count = dChute < 0.75 ? rng.int(3, 5) : rng.int(2, 4);
      for (let k = 0; k < count; k++) {
        const ox = x0 + rng.range(-0.10, 0.10);
        const oz = z0 + rng.range(-0.02, 0.07);
        const oy = ledgeY + rng.range(-0.05, 0.03);
        const baseLen = dChute < 0.75 ? rng.range(0.38, 0.88) : rng.range(0.22, 0.58);
        const len = Math.min(baseLen, maxDrop);
        const rTop = clamp(len * rng.range(0.052, 0.084), 0.020, 0.054);
        addIcicle(ox, oy, oz, len, rTop);
      }
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('aAnchor', new THREE.Float32BufferAttribute(anc, 3));
    g.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));
    g.setIndex(idx);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    this.iceMesh.geometry.dispose();
    this.iceMesh.geometry = g;
  }

  // a drop tearing off a chute's edge partway down: position and velocity on the jet's arc
  edgeDrop(out = {}) {
    const cu = this.chutes[Math.floor(Math.random() * this.chutes.length)];
    if (!cu || !cu.edges) return null;
    const e = cu.edges[Math.random() < 0.5 ? 0 : 1];
    const t = e.tEnd * (0.15 + Math.random() * 0.72);
    const fall = t / e.tEnd;
    const lat = e.mid + (e.lat0 - e.mid) * (1 - 0.14 * fall + 0.34 * fall * fall);
    const z = e.z0 + e.v0 * t, sl = Math.sqrt(1 + streamSlope(z) ** 2);
    out.x = streamCenter(z) + lat * sl; out.y = e.y0 - 0.5 * G * t * t; out.z = z;
    out.vx = e.side * (0.18 + Math.random() * 0.4); out.vy = -G * t; out.vz = e.v0 * (0.9 + Math.random() * 0.25);
    return out;
  }

  // a splash point where falling water strikes a mid-drop or foot boulder
  hitPoint(out = {}) {
    if (!this.hitPoints.length) return null;
    const h = this.hitPoints[Math.floor(Math.random() * this.hitPoints.length)];
    out.x = h.x + (Math.random() - 0.5) * 0.22;
    out.y = h.y + Math.random() * 0.08;
    out.z = h.z + (Math.random() - 0.5) * 0.18;
    const spd = (1.1 + Math.random() * 1.9) * (0.65 + 0.5 * h.energy);
    out.vx = (h.nx + (Math.random() - 0.5) * 0.9) * spd;
    out.vy = (h.ny + 0.2 + Math.random() * 0.85) * spd;
    out.vz = (h.nz + Math.random() * 0.65) * spd;
    out.energy = h.energy;
    return out;
  }

  // a random point where falling water meets the pool (weighted by chute width)
  footPoint(out = {}) {
    let r = Math.random() * this.totalW;
    let cu = this.chutes[0];
    for (const c of this.chutes) { r -= c.w; if (r <= 0) { cu = c; break; } }
    if (!cu) return null;
    const lat = cu.a + Math.random() * cu.w;
    const z = WF_Z + brinkWobble(lat) + WF_LEN * (1.02 + Math.random() * 0.34);
    out.x = streamCenter(z) + lat * Math.sqrt(1 + streamSlope(z) ** 2);
    out.z = z; out.y = waterLevel(z); out.w = cu.w;
    return out;
  }
}
