// The sums behind the woods past the play area (distance.js): where each tree stands, and the pictures of them. Plain
// numbers in and out, so boot has a worker do it (core/jobs.js).
import { RNG, clamp, smoothstep } from '../noise.js';
import { coverageMips } from '../gfx/texgen.js';
import { farHeight, streamCenter, streamHalfW, streamSlope, waterLevel, PZ0, PZ1 } from './shape.js';

export const NEAR_EDGE = 144, FAR_EDGE = 470; // where the pictures take over (|x| or |z|), and where they give out (radius)
export const CW = 144, CH = 288, KIND = { spruce: 0, aspen: 1, juniper: 2, willow: 3 };

// Where they stand: [{ kind, x, y, z, s }], thinning with distance. The land is asked at every try, so this stays a
// plain function of the seed and nothing else.
export function farTreePlan(seed = 5150, tries = 11000) {
  const rng = new RNG(seed), out = [], bio = { canyon: 0, forest: 0, riparian: 0, bank: 0, arid: 0 };
  const put = (kind, x, z, y, s) => out.push({ kind, x, y, z, s });
  for (let i = 0; i < tries; i++) {
    // (more of the tries close in, where each tree still counts)
    const r = NEAR_EDGE + (FAR_EDGE - NEAR_EDGE) * Math.pow(rng.next(), 1.25), a = rng.range(0, Math.PI * 2), roll = rng.next(), size = rng.range(0.78, 1.18), pick = rng.next();
    const x = Math.cos(a) * r * 1.12, z = Math.sin(a) * r * 1.12;
    if (Math.max(Math.abs(x), Math.abs(z)) < NEAR_EDGE) continue;
    const zc = clamp(z, PZ0, PZ1), k = Math.sqrt(1 + streamSlope(zc) ** 2), u = Math.abs(x - streamCenter(zc)) / k / streamHalfW(zc);
    if (u < 2.2 && Math.abs(z) < PZ1) continue;
    const y = farHeight(x, z, bio);
    if (y < waterLevel(zc) + 0.5 && u < 6) continue;
    const e = 2.5, slope = Math.hypot(farHeight(x + e, z) - y, farHeight(x, z + e) - y) / e;
    // the biomes as the far land wears them (terrain.js: forest to the west, plateau to the east)
    const west = clamp((220 - (x + 0.35 * z)) / 480, 0, 1), f = smoothstep(260, 620, Math.hypot(x, z));
    const forest = bio.forest + (west - bio.forest) * f, dry = Math.max(bio.arid, bio.canyon) * (1 - f) + (1 - west) * f;
    const stand = 0.5 + 0.5 * Math.sin(x * 0.031 + 1.7 * Math.sin(z * 0.017)) * Math.sin(z * 0.027 + 1.3 * Math.sin(x * 0.021)); // the forest comes in stands
    if (forest > 0.25 && slope < 1.0) {
      if (roll > forest * (0.35 + 0.65 * stand) * (1 - smoothstep(0.75, 1.0, slope))) continue;
      const aspen = pick < 0.24 * smoothstep(0.6, 0.15, stand) + (u < 9 ? 0.22 : 0.04) && y < 60;
      put(aspen ? KIND.aspen : KIND.spruce, x, z, y, size);
    } else if (dry > 0.4 && slope < 0.7 && roll < 0.34) put(KIND.juniper, x, z, y, size * 1.05);
  }
  // both banks of the creek, round the bends and out of sight: willows at the edge, a few aspen behind them
  for (const sgn of [-1, 1]) for (let d = NEAR_EDGE; d < 336; d += rng.range(1.1, 3.4)) {
    const z = d * sgn, side = rng.chance(0.5) ? 1 : -1, back = rng.next(), lat = side * streamHalfW(z) * (1.35 + back * 1.5) + side * 0.5, x = streamCenter(z) + lat * Math.sqrt(1 + streamSlope(z) ** 2);
    const y = farHeight(x, z, bio), s = rng.range(0.8, 1.35), tall = rng.chance(0.2);
    if (y < waterLevel(z) + 0.12 || y > waterLevel(z) + 5 || rng.next() > 0.8) continue;
    put(tall && back > 0.45 && bio.arid < 0.5 ? KIND.aspen : KIND.willow, x, z, y, tall && back > 0.45 ? s * 0.8 : s);
  }
  return out;
}

// ---- painting the pictures ----
// A tree's triangles laid flat (seen along -z) into a cell, nearest first by a depth buffer, at twice the size and then
// averaged down. Kept per texel: the way the surface faces (r, g: across and up), its brightness (b; the wood in the
// bottom quarter of the range, the leaves above it) and how much of the texel is covered.
function paint(tree, bare, leafImg, out, W, ox) {
  const w = CW * 2, h = CH * 2, depth = new Float32Array(w * h).fill(-1e9), px = new Float32Array(w * h * 4);
  const S = h / tree.cell;
  const draw = (g, leaf) => {
    const { P, N, UV, L, I } = g;
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t], b = I[t + 1], c = I[t + 2];
      const ax = P[a * 3] * S + w / 2, ay = P[a * 3 + 1] * S, bx = P[b * 3] * S + w / 2, by = P[b * 3 + 1] * S, cx = P[c * 3] * S + w / 2, cy = P[c * 3 + 1] * S;
      const D = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (Math.abs(D) < 1e-3) continue;
      // (a twig finer than a texel still leaves its mark)
      const pad = leaf ? 0 : 0.35;
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx) - pad)), x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx, cx) + pad));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy) - pad)), y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by, cy) + pad));
      const eps = leaf ? 0 : -pad / Math.sqrt(Math.abs(D));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const qx = x + 0.5 - ax, qy = y + 0.5 - ay, v = (qx * (cy - ay) - (cx - ax) * qy) / D, q = ((bx - ax) * qy - qx * (by - ay)) / D, u = 1 - v - q;
        if (u < eps || v < eps || q < eps) continue;
        const z = P[a * 3 + 2] * u + P[b * 3 + 2] * v + P[c * 3 + 2] * q, k = y * w + x;
        if (z <= depth[k]) continue;
        let shade = 0.12;
        if (leaf) {
          const tu = clamp(UV[a * 2] * u + UV[b * 2] * v + UV[c * 2] * q, 0, 0.999), tv = clamp(UV[a * 2 + 1] * u + UV[b * 2 + 1] * v + UV[c * 2 + 1] * q, 0, 0.999);
          const m = (Math.floor((1 - tv) * leafImg.height) * leafImg.width + Math.floor(tu * leafImg.width)) * 4;
          if (leafImg.data[m + 3] < 110) continue;
          shade = 0.32 + 0.4 * leafImg.data[m] / 255 + 0.26 * L[a * 4 + 3];
        }
        depth[k] = z;
        px[k * 4] = N[a * 3] * u + N[b * 3] * v + N[c * 3] * q; px[k * 4 + 1] = N[a * 3 + 1] * u + N[b * 3 + 1] * v + N[c * 3 + 1] * q; px[k * 4 + 2] = shade; px[k * 4 + 3] = 1;
      }
    }
  };
  draw(tree.trunk, false);
  if (!bare) draw(tree.leaves, true);
  for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
    let r = 0, g = 0, b = 0, n = 0;
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) { const k = ((y * 2 + j) * w + x * 2 + i) * 4; if (px[k + 3]) { r += px[k]; g += px[k + 1]; b += px[k + 2]; n++; } }
    if (!n) continue;
    const o = (y * W + ox + x) * 4; // (bottom row first, as a texture is)
    out[o] = (r / n * 0.5 + 0.5) * 255; out[o + 1] = (g / n * 0.5 + 0.5) * 255; out[o + 2] = b / n * 255; out[o + 3] = n * 63.75;
  }
}

// cells: [{ tree: { trunk, leaves } as bare arrays, bare, leaf }], leaves: [{ data, width, height }]. Returns the plan
// (five numbers a tree: kind, x, y, z, scale), the metres up each cell, and every mip of the atlas end to end.
export function farTrees({ cells, leaves }) {
  const plan = farTreePlan(), W = CW * cells.length, img = new ImageData(W, CH), size = new Float32Array(cells.length);
  cells.forEach((c, i) => {
    let hw = 0, top = 0;
    for (const { P } of [c.tree.trunk, c.tree.leaves]) for (let k = 0; k < P.length; k += 3) { hw = Math.max(hw, Math.abs(P[k])); top = Math.max(top, P[k + 1]); }
    c.tree.cell = size[i] = Math.max(top, hw * 2 * CH / CW) * 1.02;
    paint(c.tree, c.bare, leaves[c.leaf], img.data, W, i * CW);
  });
  const mips = coverageMips(img, 0.45), texels = new Uint8Array(mips.reduce((n, m) => n + m.data.length, 0));
  let o = 0;
  for (const m of mips) { texels.set(m.data, o); o += m.data.length; }
  return { plan: Float32Array.from(plan.flatMap((t) => [t.kind, t.x, t.y, t.z, t.s])), size, texels };
}
