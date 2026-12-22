// Procedurally generated textures. All tileable.
import * as THREE from 'three';
import { mulberry32, clamp } from '../noise.js';
import { job } from '../core/jobs.js';
import { SIZE, coverageMips, sharedTexels } from './texgen.js';

function makeTex(data, size, opts = {}) {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = opts.aniso || 8;
  if (opts.srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

// Sandstone strata palette (1D, linear colour)
export function makeStrataTexture() {
  const W = 256;
  const data = new Uint8Array(W * 4);
  const rnd = mulberry32(77);
  const cols = [
    [0.91, 0.82, 0.69], [0.85, 0.55, 0.37], [0.71, 0.33, 0.18], [0.49, 0.2, 0.13], [0.6, 0.45, 0.43],
    [0.94, 0.9, 0.84], [0.8, 0.42, 0.21], [0.76, 0.38, 0.22], [0.66, 0.3, 0.18], [0.88, 0.62, 0.42],
  ];
  const weights = [2, 3, 4, 2, 1, 1, 3, 4, 3, 2];
  const pick = () => { let tot = weights.reduce((a, b) => a + b, 0); let r = rnd() * tot; for (let i = 0; i < cols.length; i++) { r -= weights[i]; if (r <= 0) return cols[i]; } return cols[0]; };
  let x = 0;
  while (x < W) {
    const th = 1 + Math.floor(rnd() * rnd() * 14);
    const c = pick(); const j = 0.9 + rnd() * 0.2;
    for (let k = 0; k < th && x < W; k++, x++) {
      const fade = 0.96 + 0.04 * Math.sin(k * 1.7);
      data[x * 4] = clamp(c[0] * j * fade, 0, 1) * 255;
      data[x * 4 + 1] = clamp(c[1] * j * fade, 0, 1) * 255;
      data[x * 4 + 2] = clamp(c[2] * j * fade, 0, 1) * 255;
      data[x * 4 + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(data, W, 1, THREE.RGBAFormat);
  t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.ClampToEdgeWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearFilter;
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

// Canvas helper. opts.coverage = an alpha-test threshold (0..1): the texture then gets its own mip chain that keeps
// the share of texels past that threshold the same at every level (see coverageMips).
export function canvasTexture(w, h, draw, opts = {}) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', opts.coverage ? { willReadFrequently: true } : undefined);
  draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = opts.linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  t.anisotropy = 4;
  if (opts.repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (opts.coverage) {
    t.mipmaps = coverageMips(g.getImageData(0, 0, w, h), opts.coverage);
    t.generateMipmaps = false;
  }
  return t;
}

let _shared = null;
const shared = (px) => ({
  noise: makeTex(px.noise, SIZE.noise), pebbles: makeTex(px.pebbles, SIZE.pebbles), strata: makeStrataTexture(), waterNormal: makeTex(px.waterNormal, SIZE.waterNormal),
});
export function sharedTextures() { return (_shared ??= shared(sharedTexels())); }
// the same four, painted on the worker while the main thread carves the land (boot only: sharedTextures() then finds
// them made)
export async function sharedTexturesAsync() {
  const px = _shared ? null : await job('textures', sharedTexels);
  return (_shared ??= shared(px));
}
