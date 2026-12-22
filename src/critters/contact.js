// The soft dark patch where a small animal meets the ground. The sun's shadow map can't draw it: its texels are a few
// centimetres across and its bias is deeper than a chipmunk stands, so they all seemed to hover. One draw for the lot.
import * as THREE from 'three';
import { groundAt, waterLevel } from '../world/shape.js';

const MAX = 48, FAR = 42; // patches at once; beyond FAR metres from the eye they are too small to see
const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _up = new THREE.Vector3();

// How strongly an animal's patch shows: full at its feet, gone by `reach` metres up, with it as it fades and with distance
export const contactAlpha = (height, reach, fade, dist) => Math.max(0, 1 - Math.max(0, height) / reach) ** 2 * Math.min(1, Math.max(0, fade)) * Math.min(1, Math.max(0, (FAR - dist) / 8));

export class ContactShadows {
  // kinds: [{ list, len, wid (m, the patch's length and width), y(o) = the height of what it stands on (by default the
  // ground), on(o) = whether it is standing at all }]
  constructor(scene, kinds) {
    this.kinds = kinds;
    const g = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.alpha = new THREE.InstancedBufferAttribute(new Float32Array(MAX), 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aAlpha', this.alpha);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -6,
      vertexShader: `attribute float aAlpha; varying vec2 vP; varying float vA;
        void main(){ vP = uv * 2.0 - 1.0; vA = aAlpha; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying vec2 vP; varying float vA;
        void main(){ float d = 1.0 - min(1.0, dot(vP, vP)); gl_FragColor = vec4(0.012, 0.012, 0.018, vA * d * d * 0.78); }`,
    });
    const im = this.mesh = new THREE.InstancedMesh(g, mat, MAX);
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    im.name = 'contact-shadows'; im.frustumCulled = false; im.matrixAutoUpdate = false; im.renderOrder = 20; // after the land
    im.layers.set(1); // not in the creek's mirror
    im.raycast = () => {};
    scene.add(im);
  }
  update(eye) {
    let n = 0;
    const im = this.mesh;
    for (const k of this.kinds) for (const o of k.list) {
      const g = o.grp;
      if (n >= MAX || !g.visible || (k.on && !k.on(o))) continue;
      const p = g.position, gy = k.y ? k.y(o) : groundAt(p.x, p.z);
      if (!k.y && gy < waterLevel(p.z)) continue; // wading: the water hides its feet
      const a = contactAlpha(p.y - gy, k.len * 0.9, (o.fade ?? 1) * (o.distK ?? 1), p.distanceTo(eye));
      if (a < 0.02) continue;
      _up.set(0, 1, 0).applyQuaternion(g.quaternion);
      _p.copy(p).addScaledVector(_up, Math.min(0, gy - p.y) + 0.006);
      im.setMatrixAt(n, _m.compose(_p, g.quaternion, _s.set(k.wid, 1, k.len)));
      this.alpha.array[n++] = a;
    }
    im.count = n; im.visible = n > 0;
    if (n) { im.instanceMatrix.needsUpdate = true; this.alpha.needsUpdate = true; }
  }
}
