// Procedurally generated textures. All tileable.
import * as THREE from 'three';
import { mulberry32, clamp } from '../noise.js';

function hash2(i, j, seed) {
  let h = (i * 374761393 + j * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
// Boot cost: the lattice values (a hash per cell, and for gradient noise its cos/sin) are the same for every texel
// that lands in a cell, so they are computed once per (period, seed) and looked up. The arithmetic on them is
// unchanged, so the textures are byte-for-byte what computing them per texel gave.
const lattice = (cache, period, seed, stride, fill) => {
  const key = period * 1024 + seed;
  let t = cache.get(key);
  if (!t) {
    cache.set(key, (t = new Float64Array(period * period * stride)));
    for (let j = 0; j < period; j++) for (let i = 0; i < period; i++) fill(t, (j * period + i) * stride, i, j, seed);
  }
  return t;
};
const valueCells = new Map(), gradCells = new Map(), worleyCells = new Map();
const fillValue = (t, o, i, j, seed) => { t[o] = hash2(i, j, seed); };
const fillGrad = (t, o, i, j, seed) => { const a = hash2(i, j, seed) * Math.PI * 2; t[o] = Math.cos(a); t[o + 1] = Math.sin(a); };
// feature point offset (x, y) and id
const fillWorley = (t, o, i, j, seed) => { t[o] = hash2(i, j, seed); t[o + 1] = hash2(i, j, seed + 99); t[o + 2] = hash2(i, j, seed + 7); };
const wrap = (a, period) => ((a % period) + period) % period;

// periodic value noise
function vnoise(x, y, period, seed) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const t = lattice(valueCells, period, seed, 1, fillValue);
  const x0 = wrap(xi, period), x1 = wrap(xi + 1, period), r0 = wrap(yi, period) * period, r1 = wrap(yi + 1, period) * period;
  const a = t[r0 + x0], b = t[r0 + x1];
  const c = t[r1 + x0], d = t[r1 + x1];
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
// periodic gradient noise (smoother, less blocky)
function gnoise(x, y, period, seed) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const t = lattice(gradCells, period, seed, 2, fillGrad);
  const x0 = wrap(xi, period) * 2, x1 = wrap(xi + 1, period) * 2, r0 = wrap(yi, period) * period * 2, r1 = wrap(yi + 1, period) * period * 2;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const i00 = r0 + x0, i10 = r0 + x1, i01 = r1 + x0, i11 = r1 + x1;
  const n00 = t[i00] * fx + t[i00 + 1] * fy, n10 = t[i10] * (fx - 1) + t[i10 + 1] * fy;
  const n01 = t[i01] * fx + t[i01 + 1] * (fy - 1), n11 = t[i11] * (fx - 1) + t[i11 + 1] * (fy - 1);
  const nx0 = n00 + (n10 - n00) * u, nx1 = n01 + (n11 - n01) * u;
  return (nx0 + (nx1 - nx0) * v) * 0.7071 + 0.5;
}
function fbm(x, y, period, oct, seed, fn = gnoise) {
  let a = 0.5, s = 0, n = 0, f = 1;
  for (let o = 0; o < oct; o++) { s += a * fn(x * f, y * f, period * f, seed + o * 17); n += a; a *= 0.5; f *= 2; }
  return s / n;
}
// the two nearest feature points and the nearest's id, returned in `cell` (reused: this runs per texel)
const cell = [0, 0, 0];
function worley(x, y, period, seed) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const t = lattice(worleyCells, period, seed, 3, fillWorley);
  let f1 = 9, f2 = 9, id = 0;
  for (let j = -1; j <= 1; j++) {
    const cy = yi + j, row = wrap(cy, period) * period;
    for (let i = -1; i <= 1; i++) {
      const cx = xi + i, o = (row + wrap(cx, period)) * 3;
      // (sqrt rather than the far slower hypot: they can differ in the last bit, never by a texture byte here)
      const dx = cx + t[o] - x, dy = cy + t[o + 1] - y, d = Math.sqrt(dx * dx + dy * dy);
      if (d < f1) { f2 = f1; f1 = d; id = t[o + 2]; } else if (d < f2) f2 = d;
    }
  }
  cell[0] = f1; cell[1] = f2; cell[2] = id;
  return cell;
}

function makeTex(data, size, opts = {}) {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = opts.aniso || 8;
  if (opts.srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

// RGBA: r = low fbm, g = mid fbm, b = high fbm, a = worley edges
export function makeNoiseTexture(size = 256) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size;
    const r = fbm(u * 4, v * 4, 4, 5, 1);
    const g = fbm(u * 8, v * 8, 8, 4, 2);
    const b = fbm(u * 16, v * 16, 16, 4, 3);
    const [f1, f2] = worley(u * 12, v * 12, 12, 5);
    const i = (y * size + x) * 4;
    data[i] = clamp((r - 0.5) * 1.8 + 0.5, 0, 1) * 255;
    data[i + 1] = clamp((g - 0.5) * 1.8 + 0.5, 0, 1) * 255;
    data[i + 2] = clamp((b - 0.5) * 1.6 + 0.5, 0, 1) * 255;
    data[i + 3] = clamp(f2 - f1, 0, 1) * 255;
  }
  return makeTex(data, size);
}

// Pebbles / gravel: rgb = colour, a = height (dome)
export function makePebbleTexture(size = 512) {
  const data = new Uint8Array(size * size * 4);
  const P = 22;
  const palette = [
    [0.62, 0.58, 0.54], [0.5, 0.47, 0.44], [0.7, 0.45, 0.33], [0.55, 0.32, 0.24], [0.78, 0.72, 0.62],
    [0.4, 0.38, 0.36], [0.66, 0.55, 0.42], [0.35, 0.33, 0.3], [0.82, 0.6, 0.45], [0.58, 0.5, 0.5],
  ];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size * P, v = y / size * P;
    const wu = u + (fbm(x / size * 8, y / size * 8, 8, 2, 11) - 0.5) * 0.6;
    const wv = v + (fbm(x / size * 8, y / size * 8, 8, 2, 12) - 0.5) * 0.6;
    const [f1, f2, id] = worley(wu, wv, P, 21);
    const edge = f2 - f1;
    const dome = clamp(edge * 2.4, 0, 1);
    const hgt = Math.sqrt(dome);
    const c = palette[Math.floor(id * palette.length) % palette.length];
    const grain = fbm(x / size * 64, y / size * 64, 64, 2, 31, vnoise);
    const shade = (0.55 + 0.45 * hgt) * (0.85 + 0.3 * grain);
    const gap = edge < 0.06 ? 0.35 : 1;
    const i = (y * size + x) * 4;
    data[i] = clamp(c[0] * shade * gap, 0, 1) * 255;
    data[i + 1] = clamp(c[1] * shade * gap, 0, 1) * 255;
    data[i + 2] = clamp(c[2] * shade * gap, 0, 1) * 255;
    data[i + 3] = hgt * 255;
  }
  return makeTex(data, size, { srgb: false });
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

// Water detail normal map: rg = normal xy, b = height, a = foam pattern
export function makeWaterNormalTexture(size = 256) {
  const hgt = new Float32Array(size * size);
  const foam = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size;
    // anisotropic-ish ripples: stretch across flow (x) a bit
    let h = 0;
    h += (gnoise(u * 6, v * 4, 6, 41) - 0.5) * 1.0;
    h += (gnoise(u * 12, v * 9, 12, 42) - 0.5) * 0.5;
    h += (gnoise(u * 24, v * 18, 24, 43) - 0.5) * 0.25;
    h += (gnoise(u * 48, v * 40, 48, 44) - 0.5) * 0.12;
    hgt[y * size + x] = h;
    const [f1, f2] = worley(u * 10, v * 10, 10, 50);
    const [g1, g2] = worley(u * 23, v * 23, 23, 51);
    foam[y * size + x] = clamp((f2 - f1) * 1.5, 0, 1) * 0.6 + clamp((g2 - g1) * 1.5, 0, 1) * 0.4;
  }
  const data = new Uint8Array(size * size * 4);
  const s = 6.0;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const xl = (x - 1 + size) % size, xr = (x + 1) % size, yd = (y - 1 + size) % size, yu = (y + 1) % size;
    const dx = (hgt[y * size + xr] - hgt[y * size + xl]) * s;
    const dy = (hgt[yu * size + x] - hgt[yd * size + x]) * s;
    const l = Math.hypot(dx, dy, 1);
    const i = (y * size + x) * 4;
    data[i] = clamp(-dx / l * 0.5 + 0.5, 0, 1) * 255;
    data[i + 1] = clamp(-dy / l * 0.5 + 0.5, 0, 1) * 255;
    data[i + 2] = clamp(hgt[y * size + x] * 0.8 + 0.5, 0, 1) * 255;
    data[i + 3] = foam[y * size + x] * 255;
  }
  return makeTex(data, size);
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

// Coverage-preserving mip chain for alpha-tested cutouts (needles, leaves, flowers; TR-028). A plain box-filtered
// mip averages thin opaque strokes with the clear gaps around them until nothing passes the alpha test, so a
// distant spruce turns into bare poles. Each level here is an alpha-weighted 2x2 average of the level above (so the
// clear texels' black never bleeds into the colour channels, which carry data: brightness, colour pick, twig and
// flower markers), then its alpha is scaled until the same fraction of texels passes `threshold` as at level 0.
// Clear texels take the level's mean colour so bilinear filtering at a cutout's edge doesn't pull the colour to black.
export function coverageMips(img, threshold) {
  let w = img.width, h = img.height;
  const T = threshold * 255;
  // level 0 as premultiplied floats
  let cur = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h * 4; i += 4) {
    const a = img.data[i + 3] / 255;
    cur[i] = img.data[i] * a; cur[i + 1] = img.data[i + 1] * a; cur[i + 2] = img.data[i + 2] * a; cur[i + 3] = img.data[i + 3];
  }
  let pass = 0;
  for (let i = 3; i < cur.length; i += 4) if (cur[i] > T) pass++;
  const target = pass / (w * h);
  const out = (f, fw, fh, scale) => {
    const d = new ImageData(fw, fh), o = d.data;
    let mr = 0, mg = 0, mb = 0, ma = 0;
    for (let i = 0; i < f.length; i += 4) { mr += f[i]; mg += f[i + 1]; mb += f[i + 2]; ma += f[i + 3] / 255; }
    const fill = ma > 0 ? [mr / ma, mg / ma, mb / ma] : [0, 0, 0];
    for (let i = 0; i < f.length; i += 4) {
      const a = f[i + 3] / 255;
      if (a > 1e-4) { o[i] = f[i] / a; o[i + 1] = f[i + 1] / a; o[i + 2] = f[i + 2] / a; } else { o[i] = fill[0]; o[i + 1] = fill[1]; o[i + 2] = fill[2]; }
      o[i + 3] = Math.min(255, f[i + 3] * scale);
    }
    return d;
  };
  const mips = [out(cur, w, h, 1)];
  while (w > 1 || h > 1) {
    const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1);
    const nx = new Float32Array(nw * nh * 4);
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
      const o = (y * nw + x) * 4;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const sx = Math.min(w - 1, x * 2 + dx), sy = Math.min(h - 1, y * 2 + dy), s = (sy * w + sx) * 4;
        nx[o] += cur[s] * 0.25; nx[o + 1] += cur[s + 1] * 0.25; nx[o + 2] += cur[s + 2] * 0.25; nx[o + 3] += cur[s + 3] * 0.25;
      }
    }
    w = nw; h = nh; cur = nx;
    // the alpha scale that restores level 0's coverage (bisection: coverage only grows with the scale)
    const cov = (k) => { let n = 0; for (let i = 3; i < cur.length; i += 4) if (cur[i] * k > T) n++; return n / (w * h); };
    let lo = 1, hi = 1;
    if (cov(1) < target) { hi = 2; while (cov(hi) < target && hi < 64) hi *= 2; for (let it = 0; it < 14; it++) { const m = (lo + hi) / 2; if (cov(m) < target) lo = m; else hi = m; } }
    mips.push(out(cur, w, h, hi));
  }
  return mips;
}

let _shared = null;
const SHARED = {
  noise: () => makeNoiseTexture(256),
  pebbles: () => makePebbleTexture(512),
  strata: () => makeStrataTexture(),
  waterNormal: () => makeWaterNormalTexture(256),
};
export function sharedTextures() {
  if (_shared) return _shared;
  _shared = {};
  for (const k in SHARED) _shared[k] = SHARED[k]();
  return _shared;
}
// the same four, handing the main thread back after each (boot only: sharedTextures() then finds them made)
export async function sharedTexturesAsync(breathe) {
  if (_shared) return _shared;
  const made = {};
  for (const k in SHARED) { made[k] = SHARED[k](); await breathe(); }
  return (_shared = made);
}
