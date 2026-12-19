// Particle systems (overlay pass, after water):
// 1) Particles: depth-softened, shadow-sampled, Henyey-Greenstein sun-backlit volumetric mist, churn,
//    rain/snow, sparks, and silt.
// 2) DropletStreaks: instanced velocity-stretched ballistic water droplets & spray arcs that collide
//    with waterfall boulders and feed real ripple impulses into water.disturb().
import * as THREE from 'three';
import { U, fogGLSL } from '../core/env.js';
import { WF_Z, waterLevel, groundAt, isWater } from '../world/shape.js';
import { rockTopAt } from '../world/rocks.js';

const vert = /* glsl */`
attribute vec4 aColor;
attribute vec3 aSize;   // size (m), shape, seed
varying vec4 vColor;
varying float vShape;
varying float vSeed;
varying float vSize;
varying float vViewZ;
varying vec3 vWorldPos;
uniform float uScale;
void main(){
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec4 mv = viewMatrix * wp;
  gl_Position = projectionMatrix * mv;
  float px = aSize.x * uScale / max(-mv.z, 0.1);
  gl_PointSize = clamp(px, 0.0, 256.0);
  // keep sub-pixel particles visible but fainter
  vColor = aColor;
  vColor.a *= clamp(px / 1.5, 0.15, 1.0);
  vShape = aSize.y;
  vSeed = aSize.z;
  vSize = aSize.x;
  vViewZ = -mv.z;
  vWorldPos = wp.xyz;
}`;

const frag = /* glsl */`
varying vec4 vColor;
varying float vShape;
varying float vSeed;
varying float vSize;
varying float vViewZ;
varying vec3 vWorldPos;
uniform vec3 uLight;
uniform float uLit;
uniform float uTime;
uniform sampler2D uNoise;
#ifdef PART_SOFT_DEPTH
uniform sampler2D tDepth;
uniform mat4 uProj;
uniform vec2 uResolution;
float eyeDepth(float d){ return uProj[3][2] / (d * 2.0 - 1.0 + uProj[2][2]); }
#endif
#ifdef PART_SHADOW
uniform sampler2DShadow tShadow;
uniform mat4 uShadowMatrix;
uniform float uShadowOn;
uniform float uShadowSize;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uSkyAmb;
uniform float uNight;
${fogGLSL}
float sampleShadow(vec3 wp, float soft){
  if (uShadowOn < 0.5) return 1.0;
  vec4 sc = uShadowMatrix * vec4(wp, 1.0);
  sc.xyz /= sc.w;
  if (sc.x <= 0.0 || sc.x >= 1.0 || sc.y <= 0.0 || sc.y >= 1.0 || sc.z >= 1.0) return 1.0;
  if (soft > 0.5) {
    vec2 ts = vec2(2.0 / uShadowSize);
    float s = texture(tShadow, vec3(sc.xy + vec2(-ts.x, -ts.y), sc.z - 0.0012))
            + texture(tShadow, vec3(sc.xy + vec2( ts.x,  ts.y), sc.z - 0.0012));
    return s * 0.5;
  }
  return texture(tShadow, vec3(sc.xy, sc.z - 0.0012));
}
#endif

void main(){
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float d = length(p);
  float a;
  bool isMist = (vShape > 2.5 && vShape < 3.5);
  if (vShape < 0.5) {            // soft round
    a = smoothstep(1.0, 0.2, d);
  } else if (vShape < 1.5) {     // streak (rain)
    a = smoothstep(0.12, 0.0, abs(p.x)) * smoothstep(1.0, 0.6, abs(p.y));
  } else if (vShape < 2.5) {     // sparkle
    a = smoothstep(1.0, 0.0, d) * 0.35 + smoothstep(0.12, 0.0, abs(p.x)) * smoothstep(1.0, 0.0, abs(p.y)) + smoothstep(0.12, 0.0, abs(p.y)) * smoothstep(1.0, 0.0, abs(p.x));
    a = clamp(a, 0.0, 1.0);
  } else if (isMist) {           // volumetric wispy mist cloud
    if (d > 1.0) discard;
    float ang = vSeed * 6.2831 + uTime * (fract(vSeed * 13.7) - 0.5) * 0.22;
    float ca = cos(ang), sa = sin(ang);
    vec2 rp = vec2(p.x * ca - p.y * sa, p.x * sa + p.y * ca);
    float n1 = texture2D(uNoise, rp * 0.36 + vec2(vSeed * 0.37, vSeed * 0.71 - uTime * 0.035)).r;
    float n2 = texture2D(uNoise, rp * 0.78 + vec2(vSeed * 0.83, -uTime * 0.055)).g;
    float wisp = mix(0.52, 1.28, n1 * 0.65 + n2 * 0.35);
    a = exp(-d * d * 2.45) * smoothstep(1.0, 0.22, d) * wisp;
  } else {                        // snowflake / droplet with highlight
    a = smoothstep(1.0, 0.55, d);
  }

  #ifdef PART_SOFT_DEPTH
  // depth-softened intersection against opaque geometry (boulders, fallen log, cliff walls, riverbed)
  {
    vec2 suv = gl_FragCoord.xy / uResolution;
    float sd = texture2D(tDepth, suv).r;
    if (sd < 1.0) {
      float sceneZ = eyeDepth(sd);
      float softRange = max(vSize * (isMist ? 0.85 : 0.45), isMist ? 0.18 : 0.06);
      a *= smoothstep(-softRange * 0.22, softRange, sceneZ - vViewZ);
    }
  }
  #endif

  vec3 c;
  #ifdef PART_SHADOW
  {
    // volumetric shadow lookup across the billboard face (so mist straddling a cliff shadow shades cleanly)
    vec3 sampleWp = vWorldPos + (uCamRight * p.x + uCamUp * p.y) * (vSize * (isMist ? 0.42 : 0.1));
    float shadow = sampleShadow(sampleWp, isMist ? 1.0 : 0.0);
    float sunVis = shadow * smoothstep(-0.02, 0.07, uSunDir.y);

    // Henyey-Greenstein forward sun scattering (silver-lining backlit mist, warm golden glow at dawn/dusk)
    vec3 viewDir = normalize(vWorldPos - cameraPosition);
    vec3 L = normalize(uSunDir);
    float cosT = dot(viewDir, L);
    float g = isMist ? 0.60 : 0.42;
    float g2 = g * g;
    float hg = (1.0 - g2) / pow(max(1.0 + g2 - 2.0 * g * cosT, 0.08), 1.5);
    float fwd = clamp(hg * 0.38, 0.0, 3.2);
    float lowSun = 1.0 - smoothstep(0.06, 0.38, uSunDir.y);
    float rim = isMist ? (0.65 + 0.65 * smoothstep(0.16, 0.88, d)) : 1.0;

    // cool shaded ambient + crisp direct sun + forward-scattered silver/gold backlit rim
    vec3 amb = uSkyAmb * (0.90 + 0.20 * (1.0 - uNight));
    vec3 direct = uSunColor * uSunIntensity * sunVis * (0.14 + (0.24 + 0.22 * lowSun) * fwd * rim);
    vec3 lit = (amb + direct) * mix(1.0, 0.65, uNight);
    if (isMist) lit *= 0.88 + 0.20 * clamp(p.y * 0.5 + 0.5, 0.0, 1.0);
    c = vColor.rgb * lit;
    c = applyFog(c, cameraPosition, vWorldPos, uSunDir);
  }
  #else
  c = vColor.rgb * mix(vec3(1.0), uLight, uLit);
  #endif

  float outA = clamp(vColor.a * a, 0.0, 1.0);
  if (outA < 0.003) discard;
  gl_FragColor = vec4(c, outA);
}`;

const dummyDepth = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
dummyDepth.needsUpdate = true;

export class Particles {
  constructor(max = 6000, additive = false, lit = true, opts = {}) {
    const useShadow = !!opts.shadow;
    const useDepth = !!opts.softDepth;
    this.max = max;
    this.n = 0;
    this.p = []; // particle objects pool
    const geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4);
    this.size = new Float32Array(max * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setDrawRange(0, 0);
    this.geo = geo;
    this.uniforms = {
      uScale: { value: 600 },
      uLight: { value: new THREE.Vector3(1, 1, 1) },
      uLit: { value: lit ? 1 : 0 },
      uTime: U.uTime,
      uNoise: U.uNoise,
    };
    const defines = {};
    if (useDepth) {
      defines.PART_SOFT_DEPTH = 1;
      this.uniforms.tDepth = { value: dummyDepth };
      this.uniforms.uProj = { value: new THREE.Matrix4() };
      this.uniforms.uResolution = { value: new THREE.Vector2(1, 1) };
    }
    if (useShadow) {
      defines.PART_SHADOW = 1;
      Object.assign(this.uniforms, {
        tShadow: { value: null },
        uShadowMatrix: { value: new THREE.Matrix4() },
        uShadowOn: { value: 0 },
        uShadowSize: U.uShadowSize,
        uCamRight: { value: new THREE.Vector3(1, 0, 0) },
        uCamUp: { value: new THREE.Vector3(0, 1, 0) },
        uSunDir: U.uSunDir,
        uSunColor: U.uSunColor,
        uSunIntensity: U.uSunIntensity,
        uSkyAmb: U.uSkyAmb,
        uNight: U.uNight,
        uFogColor: U.uFogColor,
        uFogSunColor: U.uFogSunColor,
        uFogDensity: U.uFogDensity,
        uFogHeight: U.uFogHeight,
      });
    }
    this.mat = new THREE.ShaderMaterial({
      vertexShader: vert, fragmentShader: frag, uniforms: this.uniforms, defines,
      transparent: true, depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 4 : 3;
    this.water = null;
    this.onSplash = null;
  }

  // Share the creek water's per-frame depth, shadow & projection uniforms
  bindWaterUniforms(wu) {
    const u = this.uniforms;
    if ('tShadow' in u) {
      u.tShadow = wu.tShadow;
      u.uShadowMatrix = wu.uShadowMatrix;
      u.uShadowOn = wu.uShadowOn;
      u.uShadowSize = wu.uShadowSize;
    }
    if ('tDepth' in u) {
      u.tDepth = wu.tDepth;
      u.uProj = wu.uProj;
      u.uResolution = wu.uResolution;
    }
  }

  spawn(o) {
    if (this.p.length >= this.max) return null;
    const q = {
      x: o.x, y: o.y, z: o.z, vx: o.vx || 0, vy: o.vy || 0, vz: o.vz || 0,
      life: o.life || 1, age: 0, size: o.size || 0.05, size1: o.size1 ?? o.size ?? 0.05,
      r: o.color ? o.color[0] : 1, g: o.color ? o.color[1] : 1, b: o.color ? o.color[2] : 1, a: o.color ? o.color[3] ?? 1 : 1,
      grav: o.gravity ?? 9.8, drag: o.drag ?? 0.2, shape: o.shape || 0, water: o.water || 'none',
      fadeIn: o.fadeIn || 0.05, flicker: o.flicker || 0, wander: o.wander || 0, seed: Math.random() * 100,
      wind: o.wind ?? 0,
      update: o.update || null,
    };
    this.p.push(q);
    return q;
  }

  update(dt, camera, height) {
    const arr = this.p;
    // keep camera right/up vectors fresh for billboard shadow offsets
    if (this.uniforms.uCamRight) {
      const e = camera.matrixWorld.elements;
      this.uniforms.uCamRight.value.set(e[0], e[1], e[2]);
      this.uniforms.uCamUp.value.set(e[4], e[5], e[6]);
    }
    if (arr.length === 0 && !this.prevN) return;
    this.uniforms.uScale.value = height * camera.projectionMatrix.elements[5] * 0.5;
    const t = U.uTime.value;
    const wx = U.uWind.value.x * U.uWind.value.z, wz = U.uWind.value.y * U.uWind.value.z;
    let w = 0;
    for (let i = 0; i < arr.length; i++) {
      const q = arr[i];
      q.age += dt;
      if (q.age >= q.life) continue;
      if (q.update) { if (q.update(q, dt, t) === false) continue; }
      else {
        q.vy -= q.grav * dt;
        if (q.wind) { q.vx += wx * q.wind * dt; q.vz += wz * q.wind * dt; }
        const d = Math.exp(-q.drag * dt);
        q.vx *= d; q.vy *= d; q.vz *= d;
        if (q.wander) {
          q.vx += Math.sin(t * 1.3 + q.seed) * q.wander * dt;
          q.vz += Math.cos(t * 1.1 + q.seed * 1.7) * q.wander * dt;
          q.vy += Math.sin(t * 0.9 + q.seed * 2.3) * q.wander * 0.5 * dt;
        }
        q.x += q.vx * dt; q.y += q.vy * dt; q.z += q.vz * dt;
        if (q.water !== 'none' && q.vy < 0) {
          const wl = waterLevel(q.z);
          if (q.y < wl && isWater(q.x, q.z)) {
            if (q.water === 'ripple' && this.water) this.water.disturb(q.x, q.z, 0.25, 0.012 * Math.min(1, q.size * 20));
            if (q.water === 'ripple' || q.water === 'die') { q.age = q.life; continue; }
          }
          const g = groundAt(q.x, q.z);
          if (q.y < g) { q.age = q.life; continue; }
        }
      }
      arr[w++] = q;
    }
    arr.length = w;
    const n = Math.min(w, this.max);
    for (let i = 0; i < n; i++) {
      const q = arr[i];
      const k = q.age / q.life;
      const fade = Math.min(1, q.age / q.fadeIn) * (1 - Math.pow(k, 2.0));
      const fl = q.flicker ? (0.5 + 0.5 * Math.sin(t * q.flicker + q.seed * 10)) : 1;
      this.pos[i * 3] = q.x; this.pos[i * 3 + 1] = q.y; this.pos[i * 3 + 2] = q.z;
      this.col[i * 4] = q.r; this.col[i * 4 + 1] = q.g; this.col[i * 4 + 2] = q.b; this.col[i * 4 + 3] = q.a * fade * fl;
      this.size[i * 3] = q.size + (q.size1 - q.size) * k;
      this.size[i * 3 + 1] = q.shape;
      this.size[i * 3 + 2] = q.seed;
    }
    this.geo.setDrawRange(0, n);
    this.prevN = n;
    if (n > 0) {
      this.geo.attributes.position.needsUpdate = true;
      this.geo.attributes.aColor.needsUpdate = true;
      this.geo.attributes.aSize.needsUpdate = true;
    }
  }
}

// ---- Instanced velocity-stretched ballistic water droplets & splash streaks ----
const streakVert = /* glsl */`
attribute vec3 aPos;
attribute vec3 aVel;
attribute vec4 aCol;
attribute vec2 aParam;   // radius (m), stretch time (s)
varying vec2 vUv;
varying vec4 vCol;
varying float vViewZ;
varying vec3 vWorldPos;
varying float vSpeed;
uniform vec2 uResolution;

void main(){
  vUv = uv;
  vCol = aCol;
  vSpeed = length(aVel);

  vec4 p0 = viewMatrix * vec4(aPos, 1.0);
  vec4 p1 = viewMatrix * vec4(aPos + aVel * aParam.y, 1.0);
  vec3 V = normalize(-p0.xyz);
  vec3 seg = p1.xyz - p0.xyz;
  vec3 along = seg - V * dot(seg, V);
  float len = length(along);
  vec3 dir = len > 1e-4 ? along / len : vec3(0.0, 1.0, 0.0);
  vec3 side = normalize(cross(V, dir));

  // keep droplets at least ~1.1 px wide so sunlit spray glints cleanly at medium distance
  float dist = max(-p0.z, 0.15);
  float pxWorld = dist * 2.2 / max(uResolution.y * projectionMatrix[1][1], 1.0);
  float halfW = max(aParam.x, pxWorld * 0.75);
  float halfL = max(len * 0.5 + halfW, halfW * 1.25);

  vec3 mvPos = p0.xyz + dir * (position.y * halfL * 2.0) + side * (position.x * halfW * 2.0);
  vViewZ = -mvPos.z;
  vWorldPos = aPos;
  gl_Position = projectionMatrix * vec4(mvPos, 1.0);
}`;

const streakFrag = /* glsl */`
varying vec2 vUv;
varying vec4 vCol;
varying float vViewZ;
varying vec3 vWorldPos;
varying float vSpeed;
uniform sampler2D tDepth;
uniform sampler2DShadow tShadow;
uniform mat4 uShadowMatrix;
uniform float uShadowOn;
uniform mat4 uProj;
uniform vec2 uResolution;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uSkyAmb;
uniform float uNight;
${fogGLSL}

float eyeDepth(float d){ return uProj[3][2] / (d * 2.0 - 1.0 + uProj[2][2]); }

void main(){
  // tapered teardrop streak: bright rounded droplet head (vUv.y ~ 0.8), fine wispy trail toward tail (vUv.y ~ 0)
  float x = (vUv.x - 0.5) * 2.0;
  float y = vUv.y;
  float widthProfile = mix(0.28, 1.0, smoothstep(0.0, 0.72, y)) * smoothstep(1.0, 0.78, y);
  float across = 1.0 - smoothstep(widthProfile * 0.35, max(widthProfile, 0.08), abs(x));
  float head = smoothstep(0.0, 0.25, y) * smoothstep(1.0, 0.82, y);
  float a = across * head * (0.45 + 0.55 * smoothstep(0.3, 0.82, y));

  // soft depth intersection against rocks & cliff walls
  vec2 suv = gl_FragCoord.xy / uResolution;
  float sd = texture2D(tDepth, suv).r;
  if (sd < 1.0) {
    float sceneZ = eyeDepth(sd);
    a *= smoothstep(-0.02, 0.08, sceneZ - vViewZ);
  }

  float shadow = 1.0;
  if (uShadowOn > 0.5) {
    vec4 sc = uShadowMatrix * vec4(vWorldPos, 1.0);
    sc.xyz /= sc.w;
    if (sc.x > 0.0 && sc.x < 1.0 && sc.y > 0.0 && sc.y < 1.0 && sc.z < 1.0) {
      shadow = texture(tShadow, vec3(sc.xy, sc.z - 0.001));
    }
  }
  float sunVis = shadow * smoothstep(-0.02, 0.07, uSunDir.y);

  // Henyey-Greenstein forward scattering + crisp specular bead highlight
  vec3 V = normalize(vWorldPos - cameraPosition);
  vec3 L = normalize(uSunDir);
  float cosT = dot(V, L);
  float g = 0.62;
  float hg = (1.0 - g * g) / pow(max(1.0 + g * g - 2.0 * g * cosT, 0.08), 1.5);
  float fwd = clamp(hg * 0.36, 0.0, 3.0);
  float headSpec = smoothstep(0.55, 0.9, y) * (1.0 - abs(x));
  vec3 lit = uSkyAmb * 1.05 + uSunColor * uSunIntensity * sunVis * (0.20 + 0.30 * fwd + 0.35 * headSpec);
  lit *= mix(1.0, 0.65, uNight);

  vec3 c = applyFog(vCol.rgb * lit, cameraPosition, vWorldPos, uSunDir);
  float outA = clamp(vCol.a * a, 0.0, 1.0);
  if (outA < 0.004) discard;
  gl_FragColor = vec4(c, outA);
}`;

export class DropletStreaks {
  constructor(max = 750) {
    this.max = max;
    this.p = [];
    this.water = null;
    this.wfRocks = [];

    const baseGeo = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = baseGeo.index;
    geo.attributes.position = baseGeo.attributes.position;
    geo.attributes.uv = baseGeo.attributes.uv;

    this.posArr = new Float32Array(max * 3);
    this.velArr = new Float32Array(max * 3);
    this.colArr = new Float32Array(max * 4);
    this.parArr = new Float32Array(max * 2);

    geo.setAttribute('aPos', new THREE.InstancedBufferAttribute(this.posArr, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aVel', new THREE.InstancedBufferAttribute(this.velArr, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aCol', new THREE.InstancedBufferAttribute(this.colArr, 4).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aParam', new THREE.InstancedBufferAttribute(this.parArr, 2).setUsage(THREE.DynamicDrawUsage));
    geo.instanceCount = 0;
    this.geo = geo;

    this.uniforms = {
      tDepth: { value: dummyDepth },
      tShadow: { value: null },
      uShadowMatrix: { value: new THREE.Matrix4() },
      uShadowOn: { value: 0 },
      uProj: { value: new THREE.Matrix4() },
      uResolution: { value: new THREE.Vector2(1, 1) },
      uSunDir: U.uSunDir,
      uSunColor: U.uSunColor,
      uSunIntensity: U.uSunIntensity,
      uSkyAmb: U.uSkyAmb,
      uNight: U.uNight,
      uFogColor: U.uFogColor,
      uFogSunColor: U.uFogSunColor,
      uFogDensity: U.uFogDensity,
      uFogHeight: U.uFogHeight,
    };
    this.mat = new THREE.ShaderMaterial({
      vertexShader: streakVert, fragmentShader: streakFrag, uniforms: this.uniforms,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
  }

  bindWaterUniforms(wu) {
    const u = this.uniforms;
    u.tDepth = wu.tDepth;
    u.tShadow = wu.tShadow;
    u.uShadowMatrix = wu.uShadowMatrix;
    u.uShadowOn = wu.uShadowOn;
    u.uProj = wu.uProj;
    u.uResolution = wu.uResolution;
  }

  setRocks(rocks) {
    this.allRocks = rocks;
    this.refreshRocks();
  }

  refreshRocks() {
    if (!this.allRocks) return;
    this.wfRocks = this.allRocks.filter((rk) => rk.stream && !rk.moving && Math.abs((rk.cz ?? rk.z) - WF_Z) < 6.0);
  }

  spawn(o) {
    if (this.p.length >= this.max) return null;
    const q = {
      x: o.x, y: o.y, z: o.z,
      vx: o.vx || 0, vy: o.vy || 0, vz: o.vz || 0,
      life: o.life || 0.9, age: 0,
      radius: o.radius || 0.014,
      stretch: o.stretch ?? 0.026,
      r: o.color ? o.color[0] : 0.92, g: o.color ? o.color[1] : 0.96, b: o.color ? o.color[2] : 1.0, a: o.color ? (o.color[3] ?? 0.85) : 0.85,
      drag: o.drag ?? 0.25,
      ripple: o.ripple ?? true,
      bounces: 0,
    };
    this.p.push(q);
    return q;
  }

  update(dt) {
    const arr = this.p;
    if (arr.length === 0 && !this.prevN) return;
    const wx = U.uWind.value.x * U.uWind.value.z * 0.55;
    const wz = U.uWind.value.y * U.uWind.value.z * 0.55;
    const rocks = this.wfRocks;
    let w = 0, ripplesLeft = 5;

    for (let i = 0; i < arr.length; i++) {
      const q = arr[i];
      q.age += dt;
      if (q.age >= q.life) continue;
      q.vy -= 9.8 * dt;
      q.vx += wx * dt;
      q.vz += wz * dt;
      const d = Math.exp(-q.drag * dt);
      q.vx *= d; q.vy *= d; q.vz *= d;
      q.x += q.vx * dt; q.y += q.vy * dt; q.z += q.vz * dt;

      // rock-top bounce collision near waterfall boulders
      if (q.vy < 0 && Math.abs(q.z - WF_Z) < 5.5) {
        let hitTop = -Infinity, hitRk = null;
        for (let r = 0; r < rocks.length; r++) {
          const rk = rocks[r];
          const rx = rk.cx ?? rk.x, rz = rk.cz ?? rk.z;
          const R = rk.r * 1.25;
          if (Math.abs(q.x - rx) > R || Math.abs(q.z - rz) > R) continue;
          const t = rockTopAt(rk, q.x, q.z);
          if (t > hitTop) { hitTop = t; hitRk = rk; }
        }
        if (hitRk && q.y <= hitTop + 0.025) {
          if (q.bounces < 1 && Math.abs(q.vy) > 0.7) {
            q.y = hitTop + 0.03;
            const rx = hitRk.cx ?? hitRk.x, rz = hitRk.cz ?? hitRk.z;
            let dx = q.x - rx, dz = q.z - rz;
            const l = Math.hypot(dx, dz) || 1;
            dx /= l; dz /= l;
            q.vy = Math.abs(q.vy) * 0.24 + 0.35 + Math.random() * 0.45;
            q.vx = q.vx * 0.4 + dx * (0.5 + Math.random() * 0.7) + (Math.random() - 0.5) * 0.5;
            q.vz = q.vz * 0.4 + dz * (0.5 + Math.random() * 0.7) + 0.25;
            q.bounces++;
          } else {
            continue;
          }
        }
      }

      // water surface & ground collision -> feeds real impulses into water.disturb()
      if (q.vy < 0) {
        const wl = waterLevel(q.z);
        if (q.y <= wl && isWater(q.x, q.z)) {
          if (q.ripple && ripplesLeft > 0 && this.water) {
            this.water.disturb(q.x, q.z, 0.16, 0.008 + q.radius * 0.28);
            ripplesLeft--;
          }
          continue;
        }
        if (q.y < groundAt(q.x, q.z)) continue;
      }

      arr[w++] = q;
    }
    arr.length = w;
    const n = Math.min(w, this.max);
    for (let i = 0; i < n; i++) {
      const q = arr[i];
      const k = q.age / q.life;
      const fade = Math.min(1, q.age / 0.04) * (1 - k * k);
      this.posArr[i * 3] = q.x; this.posArr[i * 3 + 1] = q.y; this.posArr[i * 3 + 2] = q.z;
      this.velArr[i * 3] = q.vx; this.velArr[i * 3 + 1] = q.vy; this.velArr[i * 3 + 2] = q.vz;
      this.colArr[i * 4] = q.r; this.colArr[i * 4 + 1] = q.g; this.colArr[i * 4 + 2] = q.b; this.colArr[i * 4 + 3] = q.a * fade;
      this.parArr[i * 2] = q.radius; this.parArr[i * 2 + 1] = q.stretch;
    }
    this.geo.instanceCount = n;
    this.prevN = n;
    if (n > 0) {
      this.geo.attributes.aPos.needsUpdate = true;
      this.geo.attributes.aVel.needsUpdate = true;
      this.geo.attributes.aCol.needsUpdate = true;
      this.geo.attributes.aParam.needsUpdate = true;
    }
  }
}

// ---- helpers for common effects ----
export function splashFx(parts, x, y, z, strength = 1) {
  const n = Math.round(14 + strength * 40);
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, s = (0.6 + Math.random() * 1.8) * Math.sqrt(strength);
    parts.spawn({
      x: x + Math.cos(a) * 0.1, y: y + 0.02, z: z + Math.sin(a) * 0.1,
      vx: Math.cos(a) * s * 0.7, vy: (1.8 + Math.random() * 2.6) * Math.sqrt(strength), vz: Math.sin(a) * s * 0.7,
      life: 1.6, size: 0.03 + Math.random() * 0.04, color: [0.85, 0.95, 1.0, 0.9], drag: 0.6, shape: 4, water: 'ripple',
    });
  }
  // crown of mist
  for (let i = 0; i < 6 * strength + 2; i++) {
    const a = Math.random() * Math.PI * 2;
    parts.spawn({
      x: x + Math.cos(a) * 0.2, y: y + 0.1, z: z + Math.sin(a) * 0.2, vx: Math.cos(a) * 0.4, vy: 0.5 + Math.random() * 0.5, vz: Math.sin(a) * 0.4,
      life: 1.2, size: 0.3, size1: 0.9 * strength + 0.3, color: [0.9, 0.95, 1, 0.22], gravity: 0, drag: 2, shape: 3,
    });
  }
}

export function dustFx(parts, x, y, z, color = [0.6, 0.5, 0.38]) {
  for (let i = 0; i < 10; i++) {
    const a = Math.random() * Math.PI * 2;
    parts.spawn({ x, y: y + 0.05, z, vx: Math.cos(a) * 0.6, vy: 0.3 + Math.random() * 0.5, vz: Math.sin(a) * 0.6, life: 1.4, size: 0.15, size1: 0.6, color: [...color, 0.35], gravity: -0.1, drag: 2.5, shape: 3 });
  }
}
