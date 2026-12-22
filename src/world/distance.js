// The country past the play area. Real trees stand out to about 143 m; beyond that the land used to run on bare to the
// mountains, so both ends of the creek gave out in an empty bowl. Here the forest, the aspens, the junipers and the
// willows along the water carry on for another three hundred metres, as pictures of the same trees: each is painted
// once at boot from its own model (its shape, its normals) and stood up facing the eye, two triangles apiece, lit,
// coloured, snowed on and stripped of leaves by the same rules as the trees near to.
import * as THREE from 'three';
import { RNG } from '../noise.js';
import { commonGLSL, patchMaterial } from '../core/env.js';
import { job } from '../core/jobs.js';
import { makeLeafClusterTexture, makeNeedleTexture, makeJuniperSprayTexture } from '../gfx/foliage.js';
import { buildAspen, buildSpruce, buildJuniper, buildShrub } from './vegetation.js';
import { CW, CH, farTrees } from './fartrees.js';

// the pictures: which tree, and whether in leaf. A deciduous tree's bare winter self is the cell after it.
const CELLS = [
  { kind: 0, make: () => buildSpruce(7, 'spire') }, { kind: 0, make: () => buildSpruce(9, 'bent') }, { kind: 0, make: () => buildSpruce(14, 'column') },
  { kind: 1, make: () => buildAspen(1) }, { kind: 1, bare: true }, { kind: 1, make: () => buildAspen(3) }, { kind: 1, bare: true },
  { kind: 2, make: () => buildJuniper(22) },
  { kind: 3, make: () => buildShrub(161, 'willow') }, { kind: 3, bare: true },
];
const OF_KIND = [0, 1, 2, 3].map((k) => CELLS.map((c, i) => (c.kind === k && !c.bare ? i : -1)).filter((i) => i >= 0));

// The models are made here and handed over to be painted; the promise comes back with the finished numbers.
export function prepareDistance() {
  const image = (t) => { const c = t.image, d = c.getContext('2d').getImageData(0, 0, c.width, c.height); t.dispose(); return { data: d.data, width: c.width, height: c.height }; };
  const leaves = [image(makeNeedleTexture(3)), image(makeLeafClusterTexture('aspen', 11)), image(makeJuniperSprayTexture(5)), image(makeLeafClusterTexture('willow', 43))];
  const bare = ({ attributes: a, index }) => ({ P: a.position.array, N: a.normal.array, UV: a.uv.array, L: a.aLeaf.array, I: index.array });
  let tree = null;
  const cells = CELLS.map((c) => {
    if (!c.bare) { const t = c.make(); tree = { trunk: bare(t.trunk), leaves: bare(t.leaves) }; }
    return { tree, bare: !!c.bare, leaf: c.kind };
  });
  return job('farTrees', farTrees, { cells, leaves });
}

function atlas(texels) {
  let w = CW * CELLS.length, h = CH, o = 0;
  const tex = new THREE.DataTexture(null, w, h);
  while (o < texels.length) {
    tex.mipmaps.push({ data: texels.subarray(o, o + w * h * 4), width: w, height: h });
    o += w * h * 4; w = Math.max(1, w >> 1); h = Math.max(1, h >> 1);
  }
  tex.image = tex.mipmaps[0];
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter; tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function farTreeMaterial(tex) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.9, side: THREE.DoubleSide, alphaToCoverage: true });
  patchMaterial(mat, {
    uniforms: { tTrees: { value: tex } },
    vertexHead: /* glsl */`
      attribute vec4 aAt;   // the foot, and the height of the picture (m)
      attribute vec4 aLook; // cell, kind, tint, how far along in the turning of the leaves (negative: mirrored)
      varying vec2 vPic; varying vec3 vLook; varying vec3 vWp; varying vec3 vRight; varying vec3 vUp;`,
    vertex: {
      beginnormal_vertex: 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);',
      begin_vertex: /* glsl */`
        vec3 toEye = cameraPosition - aAt.xyz;
        vRight = normalize(vec3(toEye.z, 0.0, -toEye.x));
        // upright from the valley floor; leaning back a little from an eye high above, so it never thins to a line
        vUp = normalize(vec3(0.0, 1.0, 0.0) - normalize(toEye) * 0.55 * smoothstep(0.35, 0.95, normalize(toEye).y));
        vec3 transformed = aAt.xyz + (vRight * position.x * ${(CW / CH).toFixed(4)} + vUp * position.y) * aAt.w;
        vWp = transformed;
        float side = sign(aLook.w);
        vPic = vec2(position.x * side + 0.5, position.y);
        vRight *= side;
        vLook = vec3(aLook.xy, aLook.z + abs(aLook.w) * 0.5);`,
    },
    fragmentHead: /* glsl */`
      ${commonGLSL}
      uniform sampler2D tTrees;
      varying vec2 vPic; varying vec3 vLook; varying vec3 vWp; varying vec3 vRight; varying vec3 vUp;
      vec4 treePic(float cell){ return texture2D(tTrees, vec2((cell + clamp(vPic.x, 0.01, 0.99)) / ${CELLS.length.toFixed(1)}, vPic.y)); }
      vec4 tPic;`,
    fragment: {
      map_fragment: /* glsl */`
        float cell = floor(vLook.x + 0.5), kind = floor(vLook.y + 0.5), tint = fract(vLook.z);
        float decid = (kind > 0.5 && kind < 1.5) || kind > 2.5 ? 1.0 : 0.0;
        tPic = treePic(cell);
        // the leaves come down a few at a time, as on the near trees, and leave the bare tree
        if (decid > 0.5 && uSeason > 1.0 && smoothstep(1.0, 1.9, uSeason + hash12(floor(vPic * 40.0) + tint * 13.0) * 0.6) > 0.5) tPic = treePic(cell + 1.0);
        float aw = max(fwidth(tPic.a) * 0.6, 0.02);
        diffuseColor.a = smoothstep(0.45 - aw, 0.45 + aw, tPic.a);
        if (diffuseColor.a < 0.02) discard;
        float leafy = smoothstep(0.2, 0.3, tPic.b), br = clamp((tPic.b - 0.32) / 0.66, 0.0, 1.0);
        vec3 lo, hi, turnLo, turnHi, wood = vec3(0.13, 0.10, 0.08);
        if (kind < 0.5) { lo = vec3(0.035, 0.075, 0.04); hi = vec3(0.085, 0.15, 0.08); turnLo = lo; turnHi = hi; }
        else if (kind < 1.5) { lo = vec3(0.16, 0.30, 0.06); hi = vec3(0.30, 0.42, 0.10); turnLo = vec3(0.88, 0.42, 0.03); turnHi = vec3(0.98, 0.68, 0.08); wood = vec3(0.62, 0.60, 0.53); }
        else if (kind < 2.5) { lo = vec3(0.15, 0.18, 0.10); hi = vec3(0.27, 0.29, 0.17); turnLo = lo; turnHi = hi; wood = vec3(0.24, 0.19, 0.15); }
        else { lo = vec3(0.18, 0.32, 0.08); hi = vec3(0.30, 0.40, 0.12); turnLo = vec3(0.85, 0.50, 0.08); turnHi = vec3(0.92, 0.72, 0.20); wood = vec3(0.30, 0.10, 0.07); }
        vec3 leaf = mix(mix(lo, hi, br), mix(turnLo, turnHi, br), clamp(uSeason, 0.0, 1.0) * mix(1.0, 0.45 + 0.55 * tint, decid)) * (0.62 + 0.5 * br);
        leaf *= mix(0.62, 1.08, smoothstep(0.0, 0.75, vPic.y)) * (0.88 + 0.24 * tint); // the foot of the crown in the wood's own shade
        leaf = mix(leaf, vec3(0.9, 0.93, 0.97), snowCover(vWp) * smoothstep(0.15, 0.85, vPic.y) * 0.55 * (1.0 - decid));
        diffuseColor.rgb = mix(wood, leaf, leafy);`,
      normal_fragment_maps: /* glsl */`{
        vec2 pn = tPic.rg * 2.0 - 1.0;
        vec3 fwd = normalize(cross(vRight, vUp)); if (dot(fwd, cameraPosition - vWp) < 0.0) fwd = -fwd;
        normal = normalize(mat3(viewMatrix) * (vRight * pn.x + vUp * pn.y + fwd * sqrt(max(0.04, 1.0 - dot(pn, pn)))));
      }`,
    },
  }, 'far-trees');
  return mat;
}

// One draw for each quarter of the compass, so what is behind the eye costs nothing.
export function buildDistance(scene, { plan: P, size, texels }) {
  const plan = [];
  for (let i = 0; i < P.length; i += 5) plan.push({ kind: P[i], x: P[i + 1], y: P[i + 2], z: P[i + 3], s: P[i + 4] });
  const mat = farTreeMaterial(atlas(texels)), rng = new RNG(8), group = new THREE.Group();
  group.name = 'farTrees';
  const quarter = (t) => (Math.abs(t.z) > Math.abs(t.x) ? (t.z < 0 ? 0 : 1) : t.x < 0 ? 2 : 3);
  for (let q = 0; q < 4; q++) {
    const list = plan.filter((t) => quarter(t) === q);
    if (!list.length) continue;
    const g = new THREE.InstancedBufferGeometry(), at = new Float32Array(list.length * 4), look = new Float32Array(list.length * 4), box = new THREE.Box3(), v = new THREE.Vector3();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    // nearest the play area first: they hide what stands behind them
    list.sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
    list.forEach((t, i) => {
      const cells = OF_KIND[t.kind], c = cells[rng.int(0, cells.length - 1)], h = size[c] * t.s;
      at.set([t.x, t.y - 0.35, t.z, h], i * 4);
      look.set([c, t.kind, rng.range(0, 0.45), (rng.chance(0.5) ? 1 : -1) * rng.range(0.1, 1)], i * 4);
      box.expandByPoint(v.set(t.x, t.y, t.z)); box.expandByPoint(v.set(t.x, t.y + h, t.z));
    });
    g.setAttribute('aAt', new THREE.InstancedBufferAttribute(at, 4));
    g.setAttribute('aLook', new THREE.InstancedBufferAttribute(look, 4));
    g.instanceCount = list.length;
    g.boundingSphere = box.getBoundingSphere(new THREE.Sphere()); g.boundingSphere.radius += 8;
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = false; m.matrixAutoUpdate = false; m.raycast = () => {};
    group.add(m);
  }
  scene.add(group);
  return { group, count: plan.length };
}
