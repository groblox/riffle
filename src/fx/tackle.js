// The things a fly fisher carries, all built in code: the rod and line (thin tubes rewritten in place each frame: a GL
// line is one pixel wide and vanishes against water), the four flies, the strike indicator, the landing net, and the
// marks laid on the water while you aim. core/fishing.js poses them.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { U } from '../core/env.js';
import { canvasTexture } from '../gfx/textures.js';

// The rod and line live in the overlay (drawn over the finished water), where there are no lights: they take the sun and
// sky from the shared uniforms, so they sit in the light of the hour rather than glowing at night.
const tubeVert = /* glsl */`
  attribute float aS;
  varying float vS; varying vec3 vN; varying vec3 vP;
  void main() { vS = aS; vN = normal; vP = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`;
const light = /* glsl */`
  uniform vec3 uSunDir; uniform vec3 uSunColor; uniform float uSunIntensity; uniform vec3 uSkyAmb;
  varying float vS; varying vec3 vN; varying vec3 vP;
  vec3 lit(vec3 c, float ndl) { return c * (uSkyAmb * 1.25 + uSunColor * uSunIntensity * (0.04 + 0.26 * ndl) + 0.03); }`;
const rodFrag = /* glsl */`${light}
  void main() {
    vec3 n = normalize(vN), v = normalize(cameraPosition - vP);
    // cork, a burnished ring, then a dark olive blank wound with amber silk at each guide
    float cork = 1.0 - step(0.115, vS), ring = step(0.115, vS) * (1.0 - step(0.13, vS));
    float g = fract(vS * 7.0 + 0.12), wrap = step(0.13, vS) * step(g, 0.05 + 0.03 * vS);
    vec3 c = mix(vec3(0.045, 0.05, 0.028), vec3(0.42, 0.17, 0.035), wrap);
    c = mix(c, vec3(0.5, 0.33, 0.19) * (0.86 + 0.14 * sin(vS * 900.0)), cork);
    c = mix(c, vec3(0.45, 0.42, 0.36), ring);
    float ndl = max(dot(n, uSunDir), 0.0);
    vec3 h = normalize(uSunDir + v);
    float gloss = pow(max(dot(n, h), 0.0), 60.0) * (1.0 - cork) * smoothstep(0.0, 0.1, uSunDir.y);
    gl_FragColor = vec4(lit(c, ndl) + uSunColor * uSunIntensity * gloss * 0.35 + uSkyAmb * 0.12 * (1.0 - cork) * pow(1.0 - abs(dot(n, v)), 3.0), 1.0);
  }`;
const lineFrag = /* glsl */`${light}
  uniform float uLeader;
  void main() {
    // a pale straw fly line, then the clear leader
    float k = smoothstep(uLeader, uLeader + 0.05, vS);
    gl_FragColor = vec4(lit(mix(vec3(0.92, 0.78, 0.4), vec3(0.85, 0.9, 0.88), k), 0.75), mix(0.95, 0.5, k));
  }`;
const lightUniforms = () => ({ uSunDir: U.uSunDir, uSunColor: U.uSunColor, uSunIntensity: U.uSunIntensity, uSkyAmb: U.uSkyAmb });

const _t = new THREE.Vector3(), _n = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
// A tube through `pts` (a smooth Catmull-Rom curve), rewritten in place: nothing here allocates after it is made.
export class Tube {
  constructor(count, sub, sides, material) {
    this.pts = Array.from({ length: count }, () => new THREE.Vector3());
    const n = this.n = (count - 1) * sub;
    this.sub = sub; this.sides = sides;
    const geo = new THREE.BufferGeometry(), idx = [], s = new Float32Array((n + 1) * sides);
    this.pos = new THREE.BufferAttribute(new Float32Array((n + 1) * sides * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.nor = new THREE.BufferAttribute(new Float32Array((n + 1) * sides * 3), 3).setUsage(THREE.DynamicDrawUsage);
    for (let j = 0; j <= n; j++) for (let k = 0; k < sides; k++) {
      s[j * sides + k] = j / n;
      if (j < n) { const a = j * sides + k, b = j * sides + (k + 1) % sides; idx.push(a, b, a + sides, b, b + sides, a + sides); }
    }
    geo.setAttribute('position', this.pos); geo.setAttribute('normal', this.nor); geo.setAttribute('aS', new THREE.BufferAttribute(s, 1));
    geo.setIndex(idx);
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.frustumCulled = false; this.mesh.visible = false; this.mesh.matrixAutoUpdate = false;
    this.cos = Array.from({ length: sides }, (_, k) => Math.cos(k / sides * Math.PI * 2));
    this.sin = Array.from({ length: sides }, (_, k) => Math.sin(k / sides * Math.PI * 2));
  }
  // radius(s, distance to the eye) sizes each ring
  write(eye, radius) {
    const P = this.pts, m = P.length - 1, pos = this.pos.array, nor = this.nor.array, { n, sub, sides, cos, sin } = this;
    for (let j = 0; j <= n; j++) {
      const i = Math.min(m - 1, Math.floor(j / sub)), u = j / sub - i, u2 = u * u, u3 = u2 * u;
      const a = P[Math.max(0, i - 1)], b = P[i], c = P[i + 1], d = P[Math.min(m, i + 2)];
      const wa = (-u3 + 2 * u2 - u) / 2, wb = (3 * u3 - 5 * u2 + 2) / 2, wc = (-3 * u3 + 4 * u2 + u) / 2, wd = (u3 - u2) / 2;
      _c.set(a.x * wa + b.x * wb + c.x * wc + d.x * wd, a.y * wa + b.y * wb + c.y * wc + d.y * wd, a.z * wa + b.z * wb + c.z * wc + d.z * wd);
      const ta = (-3 * u2 + 4 * u - 1) / 2, tb = (9 * u2 - 10 * u) / 2, tc = (-9 * u2 + 8 * u + 1) / 2, td = (3 * u2 - 2 * u) / 2;
      _t.set(a.x * ta + b.x * tb + c.x * tc + d.x * td, a.y * ta + b.y * tb + c.y * tc + d.y * td, a.z * ta + b.z * tb + c.z * tc + d.z * td);
      if (_t.lengthSq() < 1e-12) _t.set(0, 0, 1); else _t.normalize();
      if (j === 0) { if (Math.abs(_t.y) < 0.9) _n.set(0, 1, 0); else _n.set(1, 0, 0); }
      _n.addScaledVector(_t, -_n.dot(_t));
      if (_n.lengthSq() < 1e-8) _n.set(_t.y, -_t.x, 0.01).normalize(); else _n.normalize();
      _b.crossVectors(_t, _n);
      const r = radius(j / n, _c.distanceTo(eye));
      for (let k = 0, o = j * sides * 3; k < sides; k++, o += 3) {
        const x = _n.x * cos[k] + _b.x * sin[k], y = _n.y * cos[k] + _b.y * sin[k], z = _n.z * cos[k] + _b.z * sin[k];
        nor[o] = x; nor[o + 1] = y; nor[o + 2] = z;
        pos[o] = _c.x + x * r; pos[o + 1] = _c.y + y * r; pos[o + 2] = _c.z + z * r;
      }
    }
    this.pos.needsUpdate = true; this.nor.needsUpdate = true;
  }
}

// ---- small painted shapes, joined into one mesh each ----
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
function paint(geo, color, { at = [0, 0, 0], turn = [0, 0, 0], scale = [1, 1, 1], tip } = {}) {
  const g = geo.index ? geo.toNonIndexed() : geo, n = g.attributes.position.count;
  const a = new THREE.Color(color), b = new THREE.Color(tip ?? color), col = new Float32Array(n * 3), P = g.attributes.position;
  g.computeBoundingBox();
  const { min, max } = g.boundingBox;
  for (let i = 0; i < n; i++) {
    const k = tip === undefined ? 0 : (P.getZ(i) - min.z) / Math.max(1e-6, max.z - min.z);
    col[i * 3] = a.r + (b.r - a.r) * k; col[i * 3 + 1] = a.g + (b.g - a.g) * k; col[i * 3 + 2] = a.b + (b.b - a.b) * k;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.deleteAttribute('uv');
  return g.applyMatrix4(_m.compose(_p.set(...at), _q.setFromEuler(_e.set(...turn)), _s.set(...scale)));
}
const ball = (w = 10, h = 7) => new THREE.SphereGeometry(1, w, h);
// a thin blade from the origin along -z (a wing, a tail, a fibre)
function blade(len, w0, w1) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-w0, 0, 0, w0, 0, 0, w1, 0, -len, -w0, 0, 0, w1, 0, -len, -w1, 0, -len], 3));
  g.computeVertexNormals();
  return g;
}
// turns a blade to stand out from the body like a spoke, at angle a
const spoke = (a) => [Math.PI / 2, Math.atan2(-Math.cos(a), Math.sin(a)), 0];
// Each fly is one unit long, its head toward +z and its back up
const FLY = {
  dry() {
    const L = [paint(ball(), 0x8a7a4c, { scale: [0.085, 0.085, 0.34], at: [0, 0, 0.02] })];
    for (const s of [-1, 1]) L.push(paint(blade(0.85, 0.05, 0.17), 0x9c7f4e, { at: [s * 0.05, 0.13, 0.28], turn: [0.1, s * 0.06, s * -0.85], tip: 0xe8d6a8 }));
    for (let i = 0; i < 30; i++) L.push(paint(blade(0.27 + (i % 4) * 0.02, 0.014, 0.004), i % 2 ? 0xb87a38 : 0x8a5626, { at: [0, 0.02, 0.24 + (i % 5) * 0.035], turn: spoke(i / 30 * Math.PI * 2) }));
    return L;
  },
  hopper() {
    const L = [paint(ball(), 0xcfae3f, { scale: [0.1, 0.1, 0.44] }), paint(ball(), 0x6f7a2c, { scale: [0.11, 0.12, 0.13], at: [0, 0.02, 0.38] }),
      paint(blade(0.72, 0.09, 0.13), 0x7a5a30, { at: [0, 0.13, 0.22], turn: [0.08, 0, 0], tip: 0xd9bf8a })];
    for (const s of [-1, 1]) {
      L.push(paint(new THREE.BoxGeometry(0.03, 0.045, 0.42), 0xb5a03a, { at: [s * 0.15, 0.12, -0.12], turn: [0.55, s * 0.18, 0] }));
      L.push(paint(new THREE.BoxGeometry(0.018, 0.018, 0.4), 0xa8402a, { at: [s * 0.2, 0.08, -0.42], turn: [-0.75, s * 0.1, 0] }));
      for (const z of [0.24, 0.05]) L.push(paint(blade(0.42, 0.012, 0.008), 0x4a3a1c, { at: [s * 0.08, 0, z], turn: [0, s * -(1.3 + z), 0] }));
    }
    return L;
  },
  nymph() {
    const L = [paint(ball(), 0x3a2e1a, { scale: [0.1, 0.1, 0.36], at: [0, 0, -0.06], tip: 0x6a5228 }), paint(ball(), 0x241c12, { scale: [0.14, 0.14, 0.15], at: [0, 0.01, 0.2] }),
      paint(ball(12, 9), 0xe0a838, { scale: [0.13, 0.13, 0.13], at: [0, 0, 0.4] })];
    for (let i = 0; i < 4; i++) L.push(paint(new THREE.TorusGeometry(1, 0.11, 5, 12), 0xb58a3a, { scale: [0.1 - i * 0.012, 0.1 - i * 0.012, 0.1], at: [0, 0, 0.04 - i * 0.1] }));
    for (const s of [-0.35, 0, 0.35]) L.push(paint(blade(0.3, 0.014, 0.005), 0x6a4a22, { at: [0, 0, -0.38], turn: [0, s, 0] }));
    for (const s of [-1, 1]) for (const z of [0.12, 0.24]) L.push(paint(blade(0.24, 0.014, 0.005), 0x5a4424, { at: [s * 0.1, -0.04, z], turn: [0.4, s * -0.9, 0] }));
    return L;
  },
  streamer() {
    const L = [paint(ball(), 0x4d5a22, { scale: [0.1, 0.11, 0.26], at: [0, 0, 0.16] }), paint(ball(), 0xe2dcc4, { scale: [0.085, 0.07, 0.24], at: [0, -0.055, 0.15] }),
      paint(ball(12, 9), 0xc9ced2, { scale: [0.11, 0.11, 0.11], at: [0, 0, 0.42] }), paint(ball(), 0xb8301e, { scale: [0.075, 0.075, 0.05], at: [0, -0.06, 0.33] })];
    for (let i = 0; i < 9; i++) { const a = i / 9 * Math.PI * 2; L.push(paint(blade(0.66 + (i % 3) * 0.07, 0.055, 0.012), 0x3d4a1c, { at: [Math.cos(a) * 0.04, Math.sin(a) * 0.05, 0.12], turn: [Math.sin(a) * 0.09, -Math.cos(a) * 0.09, a], tip: 0x8a9a48 })); }
    for (const s of [-1, 1]) L.push(paint(ball(6, 5), 0x0c0c0a, { scale: [0.03, 0.035, 0.035], at: [s * 0.085, 0.03, 0.44] }));
    return L;
  },
};

// A ring spreading on water: a thin lit crest with a fainter one inside it, the same few centimetres wide however far it
// has spread (and never thinner than a pixel or so), softened close to the eye. Scale it to the ring's radius.
const ringQuad = new THREE.PlaneGeometry(2.2, 2.2).rotateX(-Math.PI / 2);
export function waterRing() {
  const m = new THREE.Mesh(ringQuad, new THREE.ShaderMaterial({
    uniforms: { ...lightUniforms(), uA: { value: 0 } }, transparent: true, depthWrite: false,
    vertexShader: /* glsl */`varying vec2 vQ; varying vec3 vP; varying float vR;
      void main() { vQ = position.xz; vR = length(modelMatrix[0].xyz); vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */`uniform vec3 uSunDir; uniform vec3 uSunColor; uniform float uSunIntensity; uniform vec3 uSkyAmb; uniform float uA;
      varying vec2 vQ; varying vec3 vP; varying float vR;
      void main() {
        float d = length(vQ) * vR, near = distance(cameraPosition, vP), w = max(0.012 + 0.014 * vR, fwidth(d) * 0.9);
        float a = exp(-pow(abs(d - vR) / w, 2.0)) + 0.35 * exp(-pow(abs(d - vR * 0.7) / w, 2.0)) * smoothstep(0.2, 0.5, vR);
        // the side of the crest that faces the sun is the bright one
        float face = 0.78 + 0.22 * dot(vQ / max(length(vQ), 1e-3), normalize(uSunDir.xz + 1e-4));
        a *= uA * face * smoothstep(0.6, 6.0, near);
        if (a < 0.004) discard;
        gl_FragColor = vec4(uSkyAmb * 1.3 + uSunColor * uSunIntensity * 0.22 + vec3(0.03, 0.035, 0.04), a);
      }`,
  }));
  m.visible = false; m.frustumCulled = false; m.renderOrder = 4;
  return m;
}

// a teardrop hoop of bent ash with a turned handle; the bag is a soft net of cord. Hoop in the xy plane, handle down -y.
function netFrame() {
  const pts = [];
  for (let i = 0; i < 28; i++) { const a = i / 28 * Math.PI * 2 - Math.PI / 2, d = Math.max(0, -Math.sin(a)) ** 6; pts.push(new THREE.Vector3(Math.cos(a) * 0.31, Math.sin(a) * 0.235 - d * 0.07, 0)); }
  const hoop = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, true), 72, 0.0105, 6, true);
  return [paint(hoop, 0x8a5a2c), paint(new THREE.CylinderGeometry(0.014, 0.019, 0.26, 10), 0x6a3f1c, { at: [0, -0.43, 0] }), paint(new THREE.CylinderGeometry(0.0165, 0.0165, 0.02, 10), 0xc8a24a, { at: [0, -0.315, 0] })];
}
function netBag() {
  const g = new THREE.SphereGeometry(1, 26, 10, 0, Math.PI * 2, 0, Math.PI / 2);
  g.rotateX(-Math.PI / 2); g.scale(0.305, 0.23, 0.2);
  const uv = g.attributes.uv, P = g.attributes.position;
  // (the rim follows the hoop down into the handle)
  for (let i = 0; i < P.count; i++) { const x = P.getX(i) / 0.305, y = P.getY(i) / 0.23, r = Math.hypot(x, y) || 1; P.setY(i, P.getY(i) - Math.max(0, -y / r) ** 6 * 0.07 * r); }
  for (let i = 0; i < uv.count; i++) uv.setXY(i, P.getX(i) * 11 + P.getZ(i) * 4, P.getY(i) * 11 + P.getZ(i) * 5);
  g.computeVertexNormals();
  return g;
}
const mesh2D = () => canvasTexture(64, 64, (g) => {
  g.clearRect(0, 0, 64, 64); g.strokeStyle = '#d8c79c'; g.lineWidth = 6;
  for (const [a, b] of [[-64, 0], [0, 64], [64, 128]]) { g.beginPath(); g.moveTo(a, 0); g.lineTo(b, 64); g.stroke(); g.beginPath(); g.moveTo(b, 0); g.lineTo(a, 64); g.stroke(); }
}, { repeat: true });

const N_LINE = 30, N_ROD = 9;
export class Tackle {
  constructor(app) {
    this.eye = app.camera.position;
    this.line = new Tube(N_LINE, 2, 4, new THREE.ShaderMaterial({ vertexShader: tubeVert, fragmentShader: lineFrag, uniforms: { ...lightUniforms(), uLeader: { value: 0.8 } }, transparent: true, side: THREE.DoubleSide }));
    this.rod = new Tube(N_ROD, 4, 8, new THREE.ShaderMaterial({ vertexShader: tubeVert, fragmentShader: rodFrag, uniforms: lightUniforms(), side: THREE.DoubleSide }));
    this.line.mesh.renderOrder = 6; this.rod.mesh.renderOrder = 7;
    app.overlay.add(this.line.mesh, this.rod.mesh);
    this.lineR = (s, d) => d * (s > 0.82 ? 0.00075 : 0.00115);
    this.rodR = (s, d) => Math.max(s < 0.115 ? 0.0135 : 0.0068 - 0.0052 * s, d * 0.0009);

    // the flies, the indicator and the net are ordinary lit things in the scene (so the water refracts what is under it)
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, side: THREE.DoubleSide });
    const make = (parts) => { const m = new THREE.Mesh(mergeGeometries(parts), mat); m.visible = false; m.frustumCulled = false; app.scene.add(m); return m; };
    this.flies = Object.fromEntries(Object.entries(FLY).map(([id, f]) => [id, make(f())]));
    this.bob = make([paint(new THREE.SphereGeometry(1, 14, 7, 0, Math.PI * 2, 0, Math.PI / 2), 0xff5a14), paint(new THREE.SphereGeometry(1, 14, 5, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), 0xf4efe2), paint(new THREE.CylinderGeometry(0.12, 0.12, 0.7, 6), 0x2a211a, { at: [0, 1.15, 0] })]);
    this.net = make(netFrame());
    this.net.add(new THREE.Mesh(netBag(), new THREE.MeshStandardMaterial({ map: mesh2D(), alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.9 })));
    this.net.children[0].frustumCulled = false;

    // laid on the water while you aim: where the fly should land, and how far the line has run out toward it
    const ring = (r0) => { const m = new THREE.Mesh(new THREE.RingGeometry(r0, 1, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false })); m.visible = false; m.frustumCulled = false; m.renderOrder = 5; app.overlay.add(m); return m; };
    this.aim = ring(0.9); this.mark = ring(0.55);
  }

  hide() {
    this.line.mesh.visible = this.rod.mesh.visible = this.bob.visible = this.net.visible = this.aim.visible = this.mark.visible = false;
    this.showFly(null);
  }
  showFly(id) { for (const k in this.flies) this.flies[k].visible = k === id; return id ? this.flies[id] : null; }
}
