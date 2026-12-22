// The land beyond the play area as bare numbers: heights and biomes of the polar grid that runs out to the horizon, and
// of the two fine strips that carry the creek round its bends. No three.js objects here, so boot can have a worker do
// it (core/jobs.js); terrain.js makes the meshes.
import { WORLD, farHeight, streamCenter, streamSlope } from './shape.js';
import { smoothstep } from '../noise.js';

// the polar grid: spokes, rings, and the radii of its first and last ring
export const FAR = { spokes: 400, rings: 170, r0: 120, r1: 3200 };
// the fine strip along the creek beyond the near terrain: |z| from the near mesh's edge out past the bends,
// `half` metres either side of the centreline (measured square to the creek)
export const STRIP = { z0: WORLD, z1: 470, half: 36, cols: 72 };
// how far inside that strip a point lies (m; <= 0 outside)
function insideStrip(x, z) {
  const az = Math.abs(z);
  if (az < STRIP.z0 || az > STRIP.z1) return 0;
  const lat = (x - streamCenter(z)) / Math.sqrt(1 + streamSlope(z) ** 2);
  return Math.min(STRIP.half - Math.abs(lat), az - STRIP.z0, STRIP.z1 - az);
}
// the z of each row of a strip
export function stripRows(sgn) {
  const zs = [];
  for (let z = STRIP.z0; z < STRIP.z1; z += z < 360 ? 1 : 2) zs.push(z * sgn);
  zs.push(STRIP.z1 * sgn);
  return sgn < 0 ? zs.reverse() : zs;
}

export function farLand() {
  const sb = { canyon: 0, forest: 0, riparian: 0, bank: 0, arid: 0 };
  // the same biomes as the near land continue out into the haze, giving way to the broad
  // forest-west / plateau-east split far out
  // (`sb` holds the biomes farHeight(x, z, sb) sampled for this same vertex)
  const farBio = (x, z, out, o) => {
    const west = Math.min(1, Math.max(0, (-(x + 0.35 * z) + 220) / 480));
    const f = smoothstep(260, 620, Math.hypot(x, z));
    out[o] = sb.canyon + (1 - west - sb.canyon) * f; out[o + 1] = sb.forest + (west - sb.forest) * f;
    out[o + 2] = sb.riparian * (1 - f); out[o + 3] = sb.arid + (1 - west - sb.arid) * f;
  };
  const { spokes, rings, r0, r1 } = FAR, n = (spokes + 1) * (rings + 1);
  const pos = new Float32Array(n * 3), bio = new Float32Array(n * 4);
  for (let j = 0; j <= rings; j++) {
    const rr = r0 + (r1 - r0) * Math.pow(j / rings, 2.2);
    for (let i = 0; i <= spokes; i++) {
      const a = i / spokes * Math.PI * 2;
      const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
      let h = farHeight(x, z, sb);
      // hidden under the near mesh (or the creek strip): sink it, but only a little right at the seam so no
      // triangle tilts into view
      const inside = Math.max(WORLD - Math.max(Math.abs(x), Math.abs(z)), insideStrip(x, z));
      if (inside > 0) h -= Math.min(14, 0.15 + inside * 0.5);
      const k = j * (spokes + 1) + i;
      pos[k * 3] = x; pos[k * 3 + 1] = h; pos[k * 3 + 2] = z;
      farBio(x, z, bio, k * 4);
    }
  }
  const strip = (sgn) => {
    const zs = stripRows(sgn), W = STRIP.cols + 1, p = new Float32Array(zs.length * W * 3), b = new Float32Array(zs.length * W * 4);
    zs.forEach((z, j) => {
      const c = streamCenter(z), kk = Math.sqrt(1 + streamSlope(z) ** 2);
      for (let i = 0; i < W; i++) {
        const x = c + (i / STRIP.cols * 2 - 1) * STRIP.half * kk, q = j * W + i;
        p[q * 3] = x; p[q * 3 + 1] = farHeight(x, z, sb); p[q * 3 + 2] = z;
        farBio(x, z, b, q * 4);
      }
    });
    return [p, b];
  };
  const [up, upBio] = strip(-1), [down, downBio] = strip(1);
  return { pos, bio, up, upBio, down, downBio };
}
