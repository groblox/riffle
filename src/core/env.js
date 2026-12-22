// Shared uniforms & GLSL snippets used across materials.
import * as THREE from 'three';
import { getProfileTexture, profileGLSL, WORLD, LAKE, PEAK } from '../world/shape.js';
import { sharedTextures } from '../gfx/textures.js';

export const U = {
  uTime: { value: 0 },
  uWind: { value: new THREE.Vector4(0.8, 0.6, 0.6, 0) }, // dir.xy, strength, gust
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uSunColor: { value: new THREE.Color(1, 1, 1) },
  uSunIntensity: { value: 1 },
  uSkyAmb: { value: new THREE.Color(0.5, 0.6, 0.8) },
  uFogColor: { value: new THREE.Color(0.6, 0.7, 0.85) },
  uFogSunColor: { value: new THREE.Color(1, 0.8, 0.6) },
  uFogDensity: { value: 0.0012 },
  uFogHeight: { value: 0.012 },
  uZenith: { value: new THREE.Color() },
  uHorizon: { value: new THREE.Color() },
  uNight: { value: 0 },
  uSeason: { value: 1 },       // 0 summer, 1 autumn, 2 winter
  uSnow: { value: 0 },
  uRain: { value: 0 },
  uWet: { value: 0 },
  uCloud: { value: 0.35 },
  uProfile: { value: null },
  uNoise: { value: null },
  uPebbles: { value: null },
  uStrata: { value: null },
  uPushers: { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, -1000, 0, 0)) },
  uCamPos: { value: new THREE.Vector3() },
  uContact: { value: null }, // ground occlusion around the feet of rocks (world xz map)
  uCaustic: { value: null },  // the creek's caustic map (hydro.js), channel space
  uCausticWin: { value: new THREE.Vector4() }, // its window: z start, 1/length, strength
  uLake: { value: new THREE.Vector4(LAKE.x, LAKE.z, LAKE.y, LAKE.r) }, // the tarn: centre xz, water level, radius
  uFirePos: { value: new THREE.Vector4(0, -1000, 0, 0) }, // campfire world xyz + active intensity
};

// The sun's two shadow maps (world/sky.js) for the shaders that light themselves: the creek, the falls, the tarn, spray
export const SUN_SHADOW = {
  tShadow: { value: null }, uShadowMatrix: { value: new THREE.Matrix4() },  // the sharp map round the focus
  tCanyon: { value: null }, uCanyonMatrix: { value: new THREE.Matrix4() },  // the whole canyon, fixed to the world
  uShadowOn: { value: 0 },
  uShadowTexel: { value: new THREE.Vector3() }, // one texel of each map (0..1), and one metre of the depth they share
};

export function initEnv() {
  const t = sharedTextures();
  U.uProfile.value = getProfileTexture();
  U.uNoise.value = t.noise;
  U.uPebbles.value = t.pebbles;
  U.uStrata.value = t.strata;
}

export const commonGLSL = /* glsl */`
uniform float uTime;
uniform vec4 uWind;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform sampler2D uNoise;
uniform float uSeason;
uniform float uSnow;
uniform float uRain;
uniform float uWet;
uniform float uNight;
uniform vec4 uPushers[8];
uniform vec4 uLake;
uniform vec4 uFirePos;
uniform sampler2D uCaustic;
uniform vec4 uCausticWin;
${profileGLSL}

// winter snow only settles high up: the canyon rims, the ridgetops and the peaks, never the valley or the lower slopes
// the high mountain keeps its snow all year: a few drifts in the hollows about the tarn, more and larger
// patches higher up, joining into snowfields toward the summit. By summer the low drifts have melted back
// above the tarn: none lie on the moraine or the slopes below it.
float alpineSnow(vec3 wp){
  float near = 1.0 - smoothstep(120.0, 175.0, length(wp.xz - vec2(${PEAK.x.toFixed(1)}, ${PEAK.z.toFixed(1)})));
  if (near <= 0.0) return 0.0;
  float n1 = texture2D(uNoise, wp.xz * 0.009 + 0.3).g, n2 = texture2D(uNoise, wp.xz * 0.024 + 0.7).r, n3 = texture2D(uNoise, wp.xz * 0.11).b;
  float n4 = texture2D(uNoise, wp.xz * 0.37 + 0.2).a;
  // how much of the ground is snow at this height
  float summer = 1.0 - clamp(uSeason, 0.0, 1.0);
  float cov = clamp((wp.y + (n1 - 0.5) * 16.0 - ${(LAKE.y + 10).toFixed(1)} - summer * 16.0) / 55.0, 0.0, 1.0);
  cov = pow(cov, 0.8);
  // which patches: whole drifts that shrink as the snowline rises (never a translucent wash over the turf),
  // their edges ragged with melt and a few holes where rocks and turf poke through
  float drift = n2 * 0.9 + n3 * 0.1 + (n4 - 0.5) * 0.07;
  float s = smoothstep(1.0 - cov - 0.025, 1.0 - cov + 0.025, drift) * smoothstep(0.015, 0.045, cov);
  // in summer nothing below the tarn's own basin
  s *= 1.0 - summer * (1.0 - smoothstep(${(LAKE.y + 6).toFixed(1)}, ${(LAKE.y + 14).toFixed(1)}, wp.y + (n1 - 0.5) * 6.0));
  // nothing settles on the tarn's bed
  s *= smoothstep(0.0, 0.3, wp.y - uLake.z) + step(uLake.w + 3.0, length(wp.xz - uLake.xy));
  return clamp(s, 0.0, 1.0) * near;
}
float snowCover(vec3 wp){
  float a = alpineSnow(wp);
  if (uSnow <= 0.0) return a;
  float zc = clamp(wp.z, -330.0, 330.0);
  float h = wp.y - waterLevelAt(zc);
  float n = texture2D(uNoise, wp.xz * 0.013).g;
  float drift = texture2D(uNoise, wp.xz * 0.045 + 0.3).b;   // drifts and blown-bare patches
  // the Colorado side lies under a blanket from the banks up, patchy only close to the water; the desert side
  // is dusted, with bare red ground showing through low down, and whitens with height
  vec4 pa = profileA(zc);
  float desert = smoothstep(-4.0, 14.0, wp.x - pa.x);
  // distance out from the water's edge: the channel itself (and anything under water) stays clear
  float bank = abs(wp.x - pa.x) - pa.z;
  float co = smoothstep(0.2, 1.6, bank + (n - 0.5) * 1.2) * mix(0.62 + 0.38 * smoothstep(0.3, 0.55, drift), 1.0, smoothstep(3.0, 10.0, h));
  // the desert's patches: windblown drifts in the lee of things, ragged at the edges
  float dd = drift * 0.6 + texture2D(uNoise, wp.xz * 0.13 + 0.7).r * 0.25 + texture2D(uNoise, wp.xz * 0.012).a * 0.3;
  float de = mix(0.7 * smoothstep(0.42, 0.78, dd), 1.0, smoothstep(8.0, 45.0, h + (n - 0.5) * 24.0)) * smoothstep(0.3, 2.5, bank);
  return max(a, uSnow * mix(co, de, desert) * smoothstep(-0.3, -0.05, h));
}

float hash11(float p){ p = fract(p*.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec3 hash32(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yxz+33.33); return fract((p3.xxy+p3.yzz)*p3.zyx); }

// Large-scale gust field + local sway. Returns xz displacement direction*amount (unitless, scale by height).
vec2 windField(vec3 wp, float phase){
  vec2 dir = uWind.xy;
  float gust = texture2D(uNoise, wp.xz*0.0035 - dir*uTime*0.045).r;
  gust = smoothstep(0.25, 0.85, gust);
  float s = uWind.z * (0.35 + gust*1.3);
  float sway = sin(uTime*1.9 + phase + dot(wp.xz, vec2(0.31,0.23)))*0.6 + sin(uTime*3.3 + phase*1.7 + wp.x*0.5)*0.3;
  return dir * s * (0.55 + 0.45*sway) + vec2(-dir.y, dir.x) * s * 0.18 * sin(uTime*2.3 + phase*2.1);
}
// Push vegetation away from interactors (cursor, critters)
vec2 pushField(vec3 wp){
  vec2 o = vec2(0.0);
  for(int i=0;i<8;i++){
    vec4 p = uPushers[i];
    vec2 d = wp.xz - p.xz;
    float r = p.w;
    if (r <= 0.0) continue;
    float l = length(d);
    float k = 1.0 - smoothstep(r*0.3, r, l);
    float dy = abs(wp.y - p.y);
    k *= 1.0 - smoothstep(1.0, 3.0, dy);
    o += (d / max(l, 0.001)) * k * 0.9;
  }
  return o;
}

// Caustics for a submerged world point: the change in sunlight there, to scale the direct (shadowed) light by
// (0 = as if the water were flat). The map is solved from the creek's surface each frame (hydro.js) over a window
// about the camera's focus, in channel space: x across the meandering creek, y downstream.
float caustics(vec3 wp){
  if (uCausticWin.z <= 0.0) return 0.0;
  float depth = waterLevelAt(wp.z) - wp.y;
  if (depth <= 0.0) return 0.0;
  // back up along the sun's ray to where the light entered the water
  vec2 q = wp.xz + uSunDir.xz / max(uSunDir.y, 0.25) * depth * 0.75;
  vec4 pa = profileA(q.y);
  float lat = (q.x - pa.x) / sqrt(1.0 + profileB(q.y).x * profileB(q.y).x);
  vec2 uv = vec2((lat + 14.0) / 28.0, (q.y - uCausticWin.x) * uCausticWin.y);
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0 || abs(lat) > pa.z * 1.6) return 0.0;
  vec2 I = textureLod(uCaustic, uv, 0.0).rg;
  float c = mix(I.x, I.y, smoothstep(0.15, 0.8, depth)) - 1.0;
  c = c > 0.0 ? c * 1.3 : c * 0.55;
  float fade = smoothstep(0.0, 0.1, depth) * exp(-depth * 0.5) * (1.0 - smoothstep(0.4, 0.5, abs(uv.y - 0.5)));
  return c * fade * uCausticWin.z * smoothstep(0.02, 0.2, uSunDir.y);
}
`;

// How much sun reaches a world point (0..1): four taps `spread` texels out (one for 0), `bias` metres clear of the surface. The sharp
// map near the focus dissolves into the canyon's over its outer band; both hold the same casters seen from the same sun,
// so where a shadow lies never depends on where the camera is.
export const SHADOW_BAND = 0.14;
export const sunShadowGLSL = /* glsl */`
uniform sampler2DShadow tShadow, tCanyon;
uniform mat4 uShadowMatrix, uCanyonMatrix;
uniform float uShadowOn;
uniform vec3 uShadowTexel;
float sunShadowTaps(sampler2DShadow map, vec3 c, float t){
  if (t <= 0.0) return texture(map, c);
  return 0.25 * (texture(map, c + vec3(-t, -t, 0.0)) + texture(map, c + vec3(t, -t, 0.0)) + texture(map, c + vec3(-t, t, 0.0)) + texture(map, c + vec3(t, t, 0.0)));
}
float sunShadowAt(vec3 wp, float spread, float bias){
  if (uShadowOn < 0.5) return 1.0;
  vec3 a = (uShadowMatrix * vec4(wp, 1.0)).xyz;
  float k = smoothstep(0.0, ${SHADOW_BAND.toFixed(2)}, min(min(a.x, 1.0 - a.x), min(a.y, 1.0 - a.y)));
  float near = 1.0, wide = 1.0;
  if (k > 0.0) near = sunShadowTaps(tShadow, vec3(a.xy, min(a.z, 1.0) - bias * uShadowTexel.z), uShadowTexel.x * spread);
  if (k < 1.0) {
    vec3 b = (uCanyonMatrix * vec4(wp, 1.0)).xyz;
    if (min(min(b.x, 1.0 - b.x), min(b.y, 1.0 - b.y)) > 0.0) wide = sunShadowTaps(tCanyon, vec3(b.xy, min(b.z, 1.0) - bias * uShadowTexel.z), uShadowTexel.y * spread);
  }
  return mix(wide, near, k);
}
`;

// Contact occlusion where rocks meet the ground (baked by Rocks into a world-space map).
export const contactGLSL = /* glsl */`
uniform sampler2D uContact;
float contactAO(vec3 p){
  vec2 uv = (p.xz + ${WORLD.toFixed(1)}) / ${(WORLD * 2).toFixed(1)};
  if (uv.x <= 0.0 || uv.y <= 0.0 || uv.x >= 1.0 || uv.y >= 1.0) return 0.0;
  return texture2D(uContact, uv).r;
}
`;

// Fog (height-based exponential with sun inscatter). Needs uniforms below.
export const fogGLSL = /* glsl */`
uniform vec3 uFogColor;
uniform vec3 uFogSunColor;
uniform float uFogDensity;
uniform float uFogHeight;
vec3 applyFog(vec3 col, vec3 camPos, vec3 wp, vec3 sunDir){
  vec3 rd = wp - camPos;
  float dist = length(rd);
  rd /= max(dist, 1e-4);
  float b = uFogHeight;
  float a = uFogDensity * exp(-b * (camPos.y - 2.0));
  float ry = rd.y * b;
  float fogAmt = abs(ry) > 1e-4 ? a * (1.0 - exp(-dist * ry)) / ry : a * dist;
  fogAmt = 1.0 - exp(-max(fogAmt, 0.0) - dist * 0.00014);
  // the valley holds its own air: a haze lying low between the walls, so each bend of the canyon stands a tone paler
  // than the one before it, well before the open distance turns blue
  fogAmt += 0.17 * smoothstep(80.0, 520.0, dist) * exp(-max(wp.y - 4.0, 0.0) * 0.016) * (1.0 - fogAmt);
  float sunAmt = pow(max(dot(rd, sunDir), 0.0), 6.0);
  vec3 fc = mix(uFogColor, uFogSunColor, sunAmt);
  // distant ridges sit in a deeper blue haze instead of washing out white (which reads as snow);
  // right at the horizon it returns to the sky's colour so the land's edge doesn't show
  float farK = 1.0 - smoothstep(2900.0, 3400.0, dist);
  fc = mix(fc, fc * vec3(0.52, 0.64, 0.9), smoothstep(200.0, 1200.0, dist) * farK * (1.0 - sunAmt) * 0.85);
  // ...and the land never quite dissolves into it: the ranges keep their silhouettes
  fogAmt = min(fogAmt, mix(1.0, 0.72, farK));
  return mix(col, fc, clamp(fogAmt, 0.0, 1.0));
}
`;

// Patch a built-in material with extra shader code. hooks: { uniforms, vertexHead, vertex: {chunk: code}, fragmentHead, fragment: {chunk: code} }
// fragment/vertex map: key '#include <x>' replaced by provided code (use '$' to insert original).
export function patchMaterial(mat, hooks, key) {
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, U, hooks.uniforms || {});
    shader.vertexShader = (hooks.vertexHead || '') + '\n' + shader.vertexShader;
    shader.fragmentShader = (hooks.fragmentHead || '') + '\n' + shader.fragmentShader;
    for (const [k, v] of Object.entries(hooks.vertex || {})) {
      const inc = `#include <${k}>`;
      if (!shader.vertexShader.includes(inc)) console.warn('patch: missing vertex chunk', k);
      shader.vertexShader = shader.vertexShader.replace(inc, v.split('$').join(inc + '\n'));
    }
    for (const [k, v] of Object.entries(hooks.fragment || {})) {
      const inc = `#include <${k}>`;
      if (!shader.fragmentShader.includes(inc)) console.warn('patch: missing fragment chunk', k);
      shader.fragmentShader = shader.fragmentShader.replace(inc, v.split('$').join(inc + '\n'));
    }
    mat.userData.shader = shader;
  };
  mat.customProgramCacheKey = () => key || hooks.key || 'patched';
  return mat;
}

// Common "world position varying" vertex snippet
export const worldPosVertex = /* glsl */`
  vec4 wPos4 = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    wPos4 = instanceMatrix * wPos4;
  #endif
  wPos4 = modelMatrix * wPos4;
  vWorldPos = wPos4.xyz;
`;
