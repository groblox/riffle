// The glacial erratic: one block of granite, forty metres long, that the ice prised off a cliff up the valley, carried
// down here and let go on the hillside. Every other stone comes off the random styles in rockgen.js; this one is drawn
// by hand, in metres, for the slope it lies on: a flat bed that takes the hill's own tilt, broad joint faces rounded
// where the ice wore them and chipped at the corners, flanks that draw in under the widest girth so it stands on the
// ground rather than growing out of it, and the joints it would split along next.
// Axes as in the world: +x is downhill, toward the creek; +z is south.
import { RNG, Simplex, clamp, smoothstep } from '../noise.js';
import { ERRATIC, groundAt } from './shape.js';

const unit = ([x, y, z, o]) => { const l = Math.hypot(x, y, z); return { x: x / l, y: y / l, z: z / l, o }; };
// the lie of the hill under it: metres up per metre toward -x and +z
function hill(E) {
  let sx = 0, sz = 0;
  for (const d of [6, 10]) { sx += (groundAt(E.x - d, E.z) - groundAt(E.x + d, E.z)) / (4 * d); sz += (groundAt(E.x, E.z + d) - groundAt(E.x, E.z - d)) / (4 * d); }
  return { sx, sz };
}
// how far the block's middle stands over the ground, and how deep its bed has settled into it
// (`low`: where its frame starts, below the middle)
export const SEAT = { up: 6.4, sunk: 2.2, low: 12.6 };

// outward normal, distance from the middle (m)
const FACES = [
  [0.96, 0.16, 0.20, 14.6],    // the tall face over the meadow
  [0.70, 0.10, -0.70, 17.2],
  [0.08, 0.16, -0.98, 21.6],   // north end
  [0.52, 0.12, 0.84, 20.2],
  [-0.10, 0.28, 0.95, 22.4],   // south end
  [-0.93, 0.30, 0.20, 14.4],   // uphill
  [0.16, 0.975, -0.14, 11.6],  // the weathered top, and the shoulders falling away from it
  [0.10, 0.84, 0.54, 15.0],
  [0.72, 0.66, 0.02, 15.0],
  [0.22, 0.74, -0.64, 16.6],
  [-0.58, 0.79, 0.12, 13.8],
  [0.90, -0.42, 0.10, 14.4],   // the undercuts: a couple of metres, no more
  [0.42, -0.42, -0.80, 18.8],
  [0.34, -0.40, 0.85, 19.8],
].map(unit);
const GIRTH = [18.4, 15.0, 24.5];  // the ellipsoid that rounds it all off
const ROUND = 0.24;                // m: how far the edges are worn back
const CHIPS = 84;                  // lesser breaks, across the corners the great faces leave
// joints: a plane, how wide and deep it has weathered open, and the height (m) it closes up at
const JOINTS = [
  { ...unit([0.30, 0.16, -0.94, 6.8]), w: 0.36, d: 0.55, s: 3.1, shut: 5 },
  { ...unit([-0.42, 0.10, -0.90, -7.4]), w: 0.36, d: 0.45, s: 17.7, shut: -3 },
];
// sheets sprung off along a joint, each leaving a step: gone where the plane is passed, `t` metres thick
const SHEETS = [
  { ...unit([0.62, 0.72, 0.30, 11.2]), t: 0.55, s: 8.4 },
  { ...unit([0.75, -0.10, -0.64, 11.8]), t: 0.7, s: 23.9 },
  { ...unit([-0.25, 0.55, -0.79, 12.6]), t: 0.5, s: 51.2 },
];

// metres from the middle to the surface along a unit direction, and how deep in a joint that is (0..1)
export function erraticShape(E = ERRATIC) {
  const s = new Simplex(781), rng = new RNG(781), { sx, sz } = hill(E);
  const l = Math.hypot(sx, 1, sz), bed = { x: -sx / l, y: -1 / l, z: sz / l, o: SEAT.up / l + SEAT.sunk };
  const planes = [...FACES, bed], [gx, gy, gz] = GIRTH;
  const block = (x, y, z, k) => {
    let sum = Math.exp(-1 / Math.sqrt((x / gx) ** 2 + (y / gy) ** 2 + (z / gz) ** 2) / k);
    for (const p of planes) { const c = x * p.x + y * p.y + z * p.z; if (c > 0.02) sum += Math.exp(-p.o / c / k); }
    return -k * Math.log(sum);
  };
  const chips = [];
  for (let i = 0; i < CHIPS; i++) {
    const y = rng.range(-0.55, 1), a = rng.range(0, Math.PI * 2), h = Math.sqrt(1 - y * y), d = [Math.cos(a) * h, y, Math.sin(a) * h];
    chips.push(unit([...d, block(...d, ROUND) * rng.range(0.925, 0.985)]));
  }
  planes.push(...chips);
  return (x, y, z) => {
    let r = block(x, y, z, ROUND);
    // weathering: broad swells, then flakes sprung off the faces and scallops a metre or two across
    let px = x * r, py = y * r, pz = z * r;
    r += s.noise3(px * 0.09, py * 0.12, pz * 0.09) * 0.12 + s.noise3(px * 0.3 + 5, py * 0.33, pz * 0.3) * 0.07;
    for (const c of SHEETS) {
      const past = px * c.x + py * c.y + pz * c.z - c.o + s.noise3(px * 0.1 + c.s, py * 0.1, pz * 0.1) * 1.8 + s.noise3(px * 0.4 + c.s, py * 0.4, pz * 0.4) * 0.22;
      r -= c.t * smoothstep(-0.06, 0.06, past);
    }
    r -= 0.12 * smoothstep(0.2, 0.32, s.noise3(px * 0.2 + 21, py * 0.3, pz * 0.2)) + 0.04 * s.noise3(px * 1.1, py * 1.1 + 7, pz * 1.1);
    let crack = 0;
    px = x * r; py = y * r; pz = z * r;
    for (const j of JOINTS) {
      const sd = px * j.x + py * j.y + pz * j.z - j.o + s.noise3(px * 0.16 + j.s, py * 0.16, pz * 0.16) * 0.5;
      if (Math.abs(sd) > j.w * 3) continue;
      const g = Math.exp(-((sd / j.w) ** 2)) * smoothstep(j.shut, j.shut + 5, py + s.noise3(px * 0.12 + j.s, py * 0.12, pz * 0.12) * 1.5);
      r -= j.d * g; crack = Math.max(crack, g);
    }
    return [r, crack];
  };
}

// push a welded unit sphere (rockgen.js) out to the block. Fills `curv` (ao, worn edge, crack) and returns metres above
// the ground per vertex, for the soil at its foot.
export function shapeErratic(pos, index, curv, E = ERRATIC) {
  const f = erraticShape(E), N = pos.count, foot = new Float32Array(N), R = new Float32Array(N), gy = groundAt(E.x, E.z) + SEAT.up;
  for (let i = 0; i < N; i++) {
    const l = Math.hypot(pos.getX(i), pos.getY(i), pos.getZ(i)), x = pos.getX(i) / l, y = pos.getY(i) / l, z = pos.getZ(i) / l;
    const [r, crack] = f(x, y, z);
    R[i] = r; curv[i * 3 + 2] = crack;
    pos.setXYZ(i, x * r, y * r, z * r);
    foot[i] = gy + y * r - groundAt(E.x + x * r, E.z + z * r);
  }
  // hollow or ridge: each point against the mean of the surface about a metre round it
  let mean = R.slice(), sum = new Float32Array(N);
  const n = new Uint8Array(N);
  for (const k of index) n[k] += 2;
  for (let it = 0, rounds = Math.max(1, Math.round(Math.sqrt(N) / 45)); it < rounds; it++) {
    sum.fill(0);
    for (let t = 0; t < index.length; t += 3) { const a = index[t], b = index[t + 1], c = index[t + 2]; sum[a] += mean[b] + mean[c]; sum[b] += mean[a] + mean[c]; sum[c] += mean[a] + mean[b]; }
    for (let i = 0; i < N; i++) mean[i] = sum[i] / n[i];
  }
  for (let i = 0; i < N; i++) {
    const m = mean[i] - R[i];
    curv[i * 3] = clamp(1 - Math.max(m, 0) * 2.2 - curv[i * 3 + 2] * 0.25, 0.35, 1);
    curv[i * 3 + 1] = smoothstep(0.02, 0.16, -m);
  }
  return foot;
}

// Sky shut out of the ground round about by a rock standing on it (0..1): rays from the turf against the block itself, so
// the shade is deep under the overhang, about half at the foot of a wall, and gone a few metres out. (`R`: the block's
// radius over a grid of bearings and heights.)
export function skyShut(E = ERRATIC) {
  const f = erraticShape(E), A = 96, B = 48, R = new Float32Array(A * (B + 1));
  for (let j = 0; j <= B; j++) for (let i = 0; i < A; i++) {
    const a = i / A * Math.PI * 2, y = -1 + 2 * j / B, h = Math.sqrt(Math.max(0, 1 - y * y));
    R[j * A + i] = f(Math.cos(a) * h, y, Math.sin(a) * h)[0];
  }
  const inside = (x, y, z) => {
    const l = Math.hypot(x, y, z);
    if (l > 25) return false;
    const a = Math.floor(((Math.atan2(z, x) / (Math.PI * 2)) + 1) * A) % A;
    return l < R[Math.round((y / (l || 1) + 1) * 0.5 * B) * A + a];
  };
  const rays = [];
  for (let i = 0; i < 40; i++) { const u = (i + 0.5) / 40, a = i * 2.39996, s = Math.sqrt(u); rays.push([Math.cos(a) * s, Math.sqrt(1 - u), Math.sin(a) * s]); } // cosine-weighted
  const cy = groundAt(E.x, E.z) + SEAT.up;
  return (x, z) => {
    const px = x - E.x, py = groundAt(x, z) + 0.15 - cy, pz = z - E.z;
    if (inside(px, py, pz)) return 1;
    let shut = 0;
    for (const [dx, dy, dz] of rays) for (let t = 0.5; t < 45; t += 0.4 + t * 0.12) if (inside(px + dx * t, py + dy * t, pz + dz * t)) { shut++; break; }
    return shut / rays.length;
  };
}

// where the block meets the turf on a bearing: metres out from its middle
export function erraticContact(E = ERRATIC) {
  const f = erraticShape(E), cy = groundAt(E.x, E.z) + SEAT.up;
  return (a) => {
    const c = Math.cos(a), n = Math.sin(a);
    let out = 0;
    for (let y = -0.98; y < 0.7; y += 0.02) {
      const h = Math.sqrt(1 - y * y), d = f(c * h, y, n * h)[0];
      if (cy + y * d < groundAt(E.x + c * h * d, E.z + n * h * d)) out = Math.max(out, h * d);
    }
    return out;
  };
}
// loose stones along its foot: { x, z, r }, most of them downhill, the bigger ones close in
export function erraticFoot(rng, count, E = ERRATIC) {
  const at = erraticContact(E), ring = Array.from({ length: 72 }, (_, i) => at(i / 72 * Math.PI * 2)), out = [];
  while (out.length < count) {
    const a = rng.range(-Math.PI, Math.PI), size = rng.next() ** 3;
    if (rng.next() > 0.3 + 0.7 * smoothstep(-0.5, 0.7, Math.cos(a))) continue;
    const d = ring[Math.round((a / (Math.PI * 2) + 1) * 72) % 72] + rng.next() ** 2.2 * (7 - 5 * size) + size * 0.25 - 0.1;
    out.push({ x: E.x + Math.cos(a) * d, z: E.z + Math.sin(a) * d, r: 0.07 + 0.5 * size });
  }
  return out;
}
