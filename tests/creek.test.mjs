// Fast checks of the pure creek, waterfall and fern logic, run in plain Node (no browser, no GPU): `npm test`
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as shape from '../src/world/shape.js';
import { Hydro, SIM } from '../src/world/hydro.js';
import { Waterfall } from '../src/world/waterfall.js';
import { buildFernClump } from '../src/world/vegetation.js';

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
