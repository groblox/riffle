// Skins that fade by a dither, and skins that bend: the materials of the animals that move as one lofted body.
import * as THREE from 'three';
import { critterMaterial } from './kit.js';

const FADE_GLSL = {
  common: '$\nuniform float uFade;',
  clipping_planes_fragment: '$\n  if (uFade < 0.999 && fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) >= uFade) discard;',
};
export function fadeMaterial(opts) {
  const uniforms = { uFade: { value: 1 }, ...(opts.uniforms || {}) };
  return { mat: critterMaterial({ ...opts, uniforms, fragment: FADE_GLSL }), uFade: uniforms.uFade };
}
// ---------------- a body that bends ----------------
// The rodents, lizards, frogs and small birds are one skin each, so their heads turn, their backs arch and flex and their frames
// snake from side to side in the vertex shader. Per animal:
//   uHead  the head's yaw (+ to its left, toward +x), pitch (+ nose up) and roll about the neck, and the back's arch (m, up)
//   uTail  how far the tail end lifts (rad, small)
//   uBend  the side-to-side wave down the spine (m, and its phase), the bend of the whole body (1 / m), the leap (0..1)
// and per kind: uNeck where the head begins (z from, z to, y from, y to), uNeck2 the neck joint (y, z), how far out from
// the middle still counts as head (m) and the wave's number (rad / m), uTrunk the arch's middle and half length (z, m)
// and where the wave (and the tail) starts, and how fast the wave grows from there; uFoot: the height (m, from, to) the arch
// comes in over, for a bird that dips with its feet planted. aLeap, aLeapN: from the folded pose to the stretched one, and its normals.
const POSE_GLSL = {
  head: /* glsl */`
uniform vec4 uHead, uBend, uNeck, uNeck2, uTrunk;
uniform vec2 uFoot;
uniform float uTail;
attribute vec3 aLeap, aLeapN;
float poseHeadK(vec3 p){
  float z = p.z + 0.35 * max(0.0, p.y - uNeck2.x);
  return smoothstep(uNeck.x, uNeck.y, z) * smoothstep(uNeck.z, uNeck.w, p.y) * (1.0 - smoothstep(uNeck2.z, uNeck2.z * 1.5, abs(p.x)));
}
vec3 poseTurn(vec3 v, float k){
  vec3 a = uHead.xyz * k, c = cos(a), s = sin(a);
  v.xy = vec2(c.z * v.x - s.z * v.y, s.z * v.x + c.z * v.y);
  v.yz = vec2(c.y * v.y + s.y * v.z, c.y * v.z - s.y * v.y);
  v.xz = vec2(c.x * v.x + s.x * v.z, c.x * v.z - s.x * v.x);
  return v;
}
`,
  vertex: {
    beginnormal_vertex: '$\n  float poseK = poseHeadK(position);\n  objectNormal = poseTurn(objectNormal + aLeapN * uBend.w, poseK);',
    begin_vertex: /* glsl */`$
      transformed += aLeap * uBend.w;
      vec3 poseN = vec3(0.0, uNeck2.xy);
      transformed = poseTurn(transformed - poseN, poseK) + poseN;
      transformed.y += uHead.w * cos(clamp((position.z - uTrunk.x) / uTrunk.y, -1.0, 1.0) * 1.5708) * smoothstep(uFoot.x, uFoot.y, position.y) + uTail * max(0.0, uTrunk.z - position.z);
      transformed.x += uBend.x * sin(position.z * uNeck2.w + uBend.y) * (0.22 + uTrunk.w * max(0.0, uTrunk.z - position.z)) + 0.5 * uBend.z * position.z * position.z;`,
  },
};
const STRAIGHT = { uHead: { value: new THREE.Vector4(0, 0, 0, 0) }, uBend: { value: new THREE.Vector4(0, 0, 0, 0) }, uTail: { value: 0 } }; // (the limbs: they move on their own joints)
// neck: { uNeck, uNeck2, uTrunk } as arrays. Returns the skin's material, one for the limbs (the same program), and the pose
export function posedMaterial(opts, neck) {
  const kind = neck.uniforms ||= { uNeck: { value: new THREE.Vector4(...neck.uNeck) }, uNeck2: { value: new THREE.Vector4(...neck.uNeck2) }, uTrunk: { value: new THREE.Vector4(...neck.uTrunk) }, uFoot: { value: new THREE.Vector2(...(neck.uFoot || [-2, -1])) } };
  const head = new THREE.Vector4(0, 0, 0, 0), bend = new THREE.Vector4(0, 0, 0, 0), uFade = { value: 1 }, tail = { value: 0 };
  const make = (pose) => critterMaterial({ ...opts, key: 'critter-fade', uniforms: { uFade, ...kind, ...pose }, fragment: FADE_GLSL, vertexHead: POSE_GLSL.head, vertex: POSE_GLSL.vertex });
  return { mat: make({ uHead: { value: head }, uBend: { value: bend }, uTail: tail }), limb: make(STRAIGHT), uFade, head, bend, tail };
}
