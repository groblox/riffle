// Fast checks of the pure creek, waterfall and fern logic, run in plain Node (no browser, no GPU): `npm test`
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as shape from '../src/world/shape.js';
import { Hydro, SIM } from '../src/world/hydro.js';
import { Waterfall, dripLine, icicleRadius } from '../src/world/waterfall.js';
import { buildFernClump } from '../src/world/vegetation.js';
import { splitIndex } from '../src/world/terrain.js';
import { FAR, STRIP, farLand } from '../src/world/farland.js';
import { NEAR_EDGE, FAR_EDGE, KIND, farTreePlan } from '../src/world/fartrees.js';
import { bodyWave, swimEnvelope } from '../src/critters/fish.js';
import { contactAlpha } from '../src/critters/contact.js';
import { listPicks } from '../src/critters/kit.js';
import { kdClusters } from '../src/world/rocks.js';
import { bubbleLoop } from '../src/audio/bubbles.js';
import { job } from '../src/core/jobs.js';

const { WF_Z, WF_LEN, WF_DROP, streamCenter, streamHalfW, streamSlope, streamDepth, streamSpeed, streamTurb, waterLevel, groundAt } = shape;

before(() => shape.buildGrid());

test('the stream profile stays finite and the water never climbs downstream', () => {
  let prev = Infinity;
  for (let z = shape.PZ0; z <= shape.PZ1; z += 0.25) {
    for (const [name, f] of Object.entries({ streamCenter, streamHalfW, streamSlope, streamDepth, streamSpeed, streamTurb, waterLevel })) {
      assert.ok(Number.isFinite(f(z)), `${name}(${z}) = ${f(z)}`);
    }
    assert.ok(streamHalfW(z) > 0, `half width at ${z}`);
    const level = waterLevel(z);
    assert.ok(level <= prev + 1e-4, `water climbs at z = ${z}: ${prev} -> ${level}`);
    prev = level;
  }
  const drop = waterLevel(WF_Z - 1) - waterLevel(WF_Z + WF_LEN + 0.5);
  assert.ok(Math.abs(drop - WF_DROP) < 0.2, `the falls drop ${drop.toFixed(2)} m, expected about ${WF_DROP}`);
});

test('the creek never runs dry on the shelf above the falls', () => {
  // (a dry bar there left the falls with nothing feeding them and grounded every leaf boat short of the lip)
  for (let z = WF_Z - 6; z <= WF_Z - 0.5; z += 0.25) {
    let deepest = -Infinity;
    for (let lat = -streamHalfW(z); lat <= streamHalfW(z); lat += 0.1) deepest = Math.max(deepest, waterLevel(z) - groundAt(streamCenter(z) + lat, z));
    assert.ok(deepest > 0.1, `only ${deepest.toFixed(2)} m of water anywhere across z = ${z}`);
  }
});

const chutesWith = (rocks) => Waterfall.prototype.findChutes.call({ rocks });
const openWidth = ({ chutes }) => chutes.reduce((sum, c) => sum + c.w, 0);
// a stone poking `proud` metres out of the water, `lat` metres off the centreline
const stone = (z, lat, { r = 0.5, proud = 0.3, ...rest } = {}) => ({
  stream: true, moving: false, x: streamCenter(z) + lat * Math.sqrt(1 + streamSlope(z) ** 2), z,
  y: waterLevel(z) + proud - r, h: r, r, ...rest,
});

test('a stone set on the lip splits the falls; a carried or far-off one does not', () => {
  const bare = chutesWith([]);
  assert.ok(openWidth(bare) > 1, 'the open lip should carry water');
  const widest = bare.chutes.reduce((a, b) => (b.w > a.w ? b : a));
  const mid = (widest.a + widest.b) / 2;

  const blocked = chutesWith([stone(WF_Z - 0.2, mid)]);
  assert.ok(openWidth(blocked) < openWidth(bare) - 0.5, 'the stone should take its width out of the falls');
  assert.ok(blocked.chutes.every((c) => c.w > 0.22 && c.a < c.b), 'no slivers or inside-out chutes');
  assert.ok(blocked.chutes.every((c) => mid < c.a || mid > c.b), 'no water pours through the stone');

  assert.equal(openWidth(chutesWith([stone(WF_Z - 0.2, mid, { moving: true })])), openWidth(bare));
  assert.equal(openWidth(chutesWith([stone(WF_Z - 6, mid)])), openWidth(bare));
});

test('only stones in the water push the creek about, and their speed is capped', () => {
  const uniform = () => ({ value: Array.from({ length: 4 }, () => ({ v: [0, 0, 0, 0], set(...v) { this.v = v; } })) });
  const hydro = { movers: new Map(), velMat: { uniforms: { uMovers: uniform(), uMoverVel: uniform() } } };
  const set = (bodies, dt) => Hydro.prototype.setMovers.call(hydro, bodies, dt);
  const size = () => hydro.velMat.uniforms.uMovers.value.map((m) => m.v[2]);
  const z = 10, rk = { r: 0.4, h: 0.4 };
  const body = (y, dx = 0) => ({ rk, C: { x: streamCenter(z) + dx, y, z } });

  set([body(waterLevel(z) + 2)], 1 / 60); // held high over the creek
  assert.deepEqual(size(), [0, 0, 0, 0]);
  set([body(waterLevel(z))], 1 / 60); // dipped in
  assert.ok(size()[0] > 0);
  set([body(waterLevel(z), 3)], 1 / 60); // yanked sideways
  const [vl, vz] = hydro.velMat.uniforms.uMoverVel.value[0].v;
  assert.ok(vl > 0 && vl <= 2.2 && Math.abs(vz) <= 2.2, `mover velocity ${vl}, ${vz}`);
  set([body(waterLevel(z) + 2)], 1 / 60); // and lifted out again
  assert.deepEqual(size(), [0, 0, 0, 0]);
  assert.equal(hydro.movers.size, 0);
  set([], 1 / 60);
  assert.deepEqual(size(), [0, 0, 0, 0]);
  assert.ok(SIM.latMin < 0 && SIM.latMax > 0 && groundAt(streamCenter(z), z) < waterLevel(z), 'the test stone is in the creek');
});

// three lights the back of a DoubleSide face with the normal turned over, so a triangle wound against its stored
// normal shades black
test('every fern leaflet and flower faces the way its normal points', () => {
  for (const flowers of [false, true]) {
    for (let seed = 1; seed <= 6; seed++) {
      const g = buildFernClump(seed, flowers), p = g.attributes.position.array, n = g.attributes.normal.array;
      let backwards = 0;
      for (let i = 0; i < p.length; i += 9) {
        const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2];
        const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
        const facing = (uy * vz - uz * vy) * n[i] + (uz * vx - ux * vz) * n[i + 1] + (ux * vy - uy * vx) * n[i + 2];
        if (facing <= 0) backwards++;
      }
      assert.equal(backwards, 0, `seed ${seed}, flowers ${flowers}: ${backwards} triangles wound backwards`);
    }
  }
});

// pow(x, y) is undefined in GLSL for a negative x, even squared: some GPUs return NaN, which bloom then smears
test('shader Gaussian falloffs never raise a negative number to a power', () => {
  // (plain file paths, not URLs: a '#' in a file name would cut a URL short. Sync-conflict copies aren't ours to check)
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  for (const file of readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.js') && !/edit conflict/i.test(f))) {
    const source = readFileSync(path.join(root, file), 'utf8');
    const bad = source.split('\n').filter((line) => /exp\(-pow\((?!abs\(|max\()/.test(line));
    assert.deepEqual(bad.map((l) => l.trim()), [], file);
  }
});

test('the drip line of a rock is its widest edge, where icicles can hang free', () => {
  // an upside-down cone: widest (1 m) at the top, a point at the foot
  const hull = [], N = 24;
  for (let i = 0; i < N; i++) {
    const a = i / N * Math.PI * 2, b = (i + 1) / N * Math.PI * 2;
    hull.push(Math.cos(a), 1, Math.sin(a), Math.cos(b), 1, Math.sin(b), 0, 0, 0);
  }
  const at = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 2, -3, 1]; // moved to (5, 2, -3)
  const line = dripLine(hull, null, at, 5, -3, 1).filter(Boolean);
  assert.ok(line.length > 40, `${line.length} points round the rim`);
  for (const p of line) {
    assert.ok(Math.abs(p.y - 3) < 1e-6 && Math.abs(Math.hypot(p.x - 5, p.z + 3) - 1) < 0.02, 'on the rim, not down the face');
    assert.ok(Math.abs((p.x - 5) * p.nx + (p.z + 3) * p.nz - Math.hypot(p.x - 5, p.z + 3)) < 1e-6, 'facing outward');
  }
});

test('an icicle tapers from a rounded root to a point', () => {
  assert.equal(icicleRadius(0), 0);
  assert.equal(icicleRadius(1), 0);
  for (let v = 0.12; v < 1; v += 0.02) assert.ok(icicleRadius(v) < icicleRadius(v - 0.02) && icicleRadius(v) > 0, `at ${v}`);
});

test('a swimming fish beats its tail, not its head', () => {
  let head = 0, tail = 0;
  for (let ph = 0; ph < 6.3; ph += 0.1) {
    head = Math.max(head, Math.abs(bodyWave(0.15, ph, 0.05, 0)));
    tail = Math.max(tail, Math.abs(bodyWave(1, ph, 0.05, 0)));
  }
  assert.ok(tail > head * 5, `tail ${tail}, head ${head}`);
  assert.ok(tail < 0.06, 'a stroke no fish could make');
  for (let s = 0; s <= 1; s += 0.05) assert.ok(swimEnvelope(s) > 0);
  assert.ok(Math.sign(bodyWave(0, 0, 0, 0.1)) === Math.sign(bodyWave(1, 0, 0, 0.1)), 'a bend curls both ends the same way');
});

test('the land splits into tiles without losing or repeating a triangle', () => {
  const N = 9, pos = [], idx = [];
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) pos.push(i, Math.sin(i * j), j);
  for (let j = 0; j < N - 1; j++) for (let i = 0; i < N - 1; i++) { const a = j * N + i; idx.push(a, a + N, a + 1, a + N, a + N + 1, a + 1); }
  const tiles = splitIndex(pos, idx, (k) => (pos[k * 3] >= 4 ? 1 : 0) + (pos[k * 3 + 2] >= 4 ? 2 : 0), 5);
  assert.equal(tiles.length, 4, 'the empty fifth tile is left out');
  const key = (l) => { const out = []; for (let t = 0; t < l.length; t += 3) out.push(l.slice(t, t + 3).join()); return out; };
  assert.deepEqual(tiles.flatMap((t) => key(t.index)).sort(), key(idx).sort());
  for (const t of tiles) for (const k of t.index) assert.ok(Math.hypot(pos[k * 3] - t.x, pos[k * 3 + 1] - t.y, pos[k * 3 + 2] - t.z) <= t.r, 'inside its culling sphere');
});

test('the land beyond the play area is finite, meets the creek and closes on itself', () => {
  const { pos, bio, up, down } = farLand(), W = FAR.spokes + 1;
  assert.equal(pos.length / 3, W * (FAR.rings + 1));
  assert.ok(pos.every(Number.isFinite) && bio.every((b) => b >= -1e-4 && b <= 1.0001));
  for (let j = 0; j <= FAR.rings; j++) assert.ok(Math.abs(pos[j * W * 3 + 1] - pos[(j * W + FAR.spokes) * 3 + 1]) < 0.01, `a seam in ring ${j}`);
  // the bed of the creek stays under its water as far as the strips carry it round the bends
  for (const s of [up, down]) for (let j = 0; j < s.length / 3 / (STRIP.cols + 1); j += 7) {
    const k = (j * (STRIP.cols + 1) + STRIP.cols / 2) * 3;
    if (Math.abs(s[k + 2]) < 330) assert.ok(s[k + 1] < waterLevel(s[k + 2]), `dry bed at z = ${s[k + 2]}`);
  }
});

test('the far woods stand past the real ones, on dry land, the same every time', () => {
  const plan = farTreePlan();
  assert.ok(plan.length > 1200 && plan.length < 8000, `${plan.length} trees`);
  assert.deepEqual(plan.slice(0, 40), farTreePlan().slice(0, 40));
  const seen = new Set();
  for (const t of plan) {
    assert.ok(Math.max(Math.abs(t.x), Math.abs(t.z)) >= NEAR_EDGE - 1e-6 && Math.hypot(t.x, t.z) < FAR_EDGE * 1.13, `out of place at ${t.x}, ${t.z}`);
    const z = Math.max(shape.PZ0, Math.min(shape.PZ1, t.z));
    if (Math.abs(t.z) < shape.PZ1) assert.ok(Math.abs(t.x - streamCenter(z)) / Math.sqrt(1 + streamSlope(z) ** 2) > streamHalfW(z), `in the creek at z = ${t.z}`);
    seen.add(t.kind);
  }
  assert.deepEqual([...seen].sort(), Object.values(KIND).sort(), 'every kind of tree is there');
});

test('plants batched by place are all still there', () => {
  const items = Array.from({ length: 100 }, (_, i) => ({ x: (i * 37) % 200, z: (i * 53) % 90, i }));
  const batches = kdClusters([...items], 12, 70);
  assert.ok(batches.length > 1 && batches.every((b) => b.length >= 12));
  assert.deepEqual(batches.flat().map((it) => it.i).sort((a, b) => a - b), items.map((it) => it.i));
});

test('an animal darkens the ground only where it stands', () => {
  assert.equal(contactAlpha(0, 0.3, 1, 5), 1);
  assert.ok(contactAlpha(0.1, 0.3, 1, 5) < 0.5 && contactAlpha(0.1, 0.3, 1, 5) > 0);
  for (const gone of [contactAlpha(0.3, 0.3, 1, 5), contactAlpha(0, 0.3, 0, 5), contactAlpha(0, 0.3, 1, 60)]) assert.equal(gone, 0);
});

test('picking up the animals in view reuses the same list', () => {
  const list = [1, 2, 3].map((x) => ({ x, y: 1, z: 0, hid: x === 2, pick: {} })), out = [];
  assert.equal(listPicks(list, out, (o) => !o.hid, 0.5), out);
  assert.deepEqual(out.map((p) => [p.x, p.y]), [[1, 1.5], [3, 1.5]]);
  listPicks(list, out, () => false);
  assert.equal(out.length, 0);
});

test('the bubble loops are finite and of one loudness, and jobs run without a worker', async () => {
  const { left, right } = await job('bubbles', bubbleLoop, { sr: 8000, secs: 1, rate: 20, fLo: 260, fHi: 1700, cluster: 4, xi: 0.1 });
  const all = [...left, ...right], rms = Math.sqrt(all.reduce((a, v) => a + v * v, 0) / all.length);
  assert.ok(all.every(Number.isFinite) && Math.abs(rms - 0.1) < 1e-3, `rms ${rms}`);
  await assert.rejects(job('none', () => { throw new Error('as it should'); }), /as it should/);
});
