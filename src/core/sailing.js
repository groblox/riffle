// How a leaf boat goes down the creek, with no three.js and no page in it (tests/minigames.test.mjs sails some in Node).
// It rides the current with a little help from the breeze, turns its bow the way it is going, knocks off stones and
// slides round them, works itself loose when it is stuck, and goes over the falls: out off the lip, down, under, and up
// again among the bubbles.
import { clamp } from '../noise.js';

export const RIDE = 0.02;        // the waterline, m above the surface
const STUCK = 4.5;               // s in one place before it starts working loose
const UNDER = 1.15;              // s held down by the plunge
const angle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

export function newBoat(x, y, z, heading = 0) {
  return { mode: 'drop', x, y, z, vx: 0, vy: 0, vz: 0, heading, spin: 0, pitch: 0, roll: 0, t: 0, age: 0, bob: 0, dist: 0, falls: 0, stuck: 0, az: z, knock: 0, seed: (x * 7.3 + z * 3.1) % 6.28 };
}

// env: { flow(x, z, out), level(x, z), wave(x, z), top(x, z) the highest solid thing there, center(z), wind: { x, z },
//        still(x, z) no current here, lip, foot: the falls' brink and landing (z), end: where the creek leaves us (z) }
// Returns null or what just happened: 'afloat', 'knock', 'over', 'plunge', 'up', 'aground', 'gone'.
const _f = { x: 0, z: 0 };
export function stepBoat(b, env, dt) {
  b.t += dt; b.age += dt;
  b.knock = Math.max(0, b.knock - dt);
  if (b.mode === 'drop') {                       // set down on the water from the hand
    b.vy -= 5 * dt; b.y += b.vy * dt;
    if (b.y > env.level(b.x, b.z) + RIDE) return null;
    b.mode = 'sail'; b.t = 0; b.bob = 0.7; b.vy = 0;
    return 'afloat';
  }
  if (b.mode === 'fall') {
    b.vy -= 9.8 * dt;
    b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
    b.pitch += (-1.15 - b.pitch) * Math.min(1, dt * 4); b.roll *= Math.exp(-dt * 2);
    const z = Math.max(b.z, env.foot);
    if (b.y > env.level(b.x, z)) return null;
    b.z = z; b.mode = 'under'; b.t = 0; b.falls++;
    return 'plunge';
  }
  if (b.mode === 'under') {
    const k = b.t / UNDER;
    b.vz += (0.8 - b.vz) * Math.min(1, dt * 3); b.vx *= Math.exp(-dt * 2);
    move(b, env, dt);
    b.y = env.level(b.x, b.z) - 0.55 * Math.sin(Math.min(1, k) * Math.PI) - 0.05;
    b.pitch = -1.15 + 2 * Math.min(1, k); b.roll = Math.sin(b.t * 7) * 0.5; b.heading += dt * 1.5;
    if (k < 1) return null;
    b.mode = 'sail'; b.t = 0; b.bob = 1;
    return 'up';
  }
  if (b.mode !== 'sail') return null;
  const still = env.still(b.x, b.z), f = _f;
  if (still) f.x = f.z = 0; else env.flow(b.x, b.z, f);
  const sail = still ? 0.22 : 0.1, z0 = b.z, x0 = b.x;
  const wx = f.x * 0.92 + env.wind.x * sail, wz = f.z * 0.92 + env.wind.z * sail, ease = Math.min(1, dt * 1.7);
  b.vx += (wx - b.vx) * ease; b.vz += (wz - b.vz) * ease;
  // a slow place: nothing much happens for a while, then it is worked loose, back toward the middle of the creek
  const sp = Math.hypot(b.vx, b.vz);
  let ev = null;
  if (move(b, env, dt) && sp > 0.22 && b.knock <= 0) { b.knock = 0.7; b.spin += (Math.sin(b.seed + b.age) > 0 ? 1 : -1) * Math.min(2, sp * 2); ev = 'knock'; }
  const went = Math.hypot(b.x - x0, b.z - z0);
  b.dist += went;
  if (!still) {
    // (stuck: circling an eddy, or up against a stone, and getting no further down the creek)
    if (b.z > b.az + 0.6 || b.z < b.az - 1.5) { b.az = b.z; b.stuck = 0; } else b.stuck += dt;
    if (b.stuck > STUCK) { const s = Math.sign(env.center(b.z) - b.x) || 1; b.vx += (s * 0.7 + Math.sin(b.age * 1.3) * 1.1) * dt * 2; b.vz += (0.5 + Math.cos(b.age * 0.9) * 0.9) * dt * 2; }
    if (b.stuck > 26) { b.mode = 'aground'; b.t = 0; return 'aground'; }
  }
  // the bow comes round to the way it is going; in slack water it idles about
  const go = Math.hypot(b.vx, b.vz);
  b.spin += (angle(Math.atan2(b.vx, b.vz) - b.heading) * Math.min(3, go * 3.5) - b.spin * 1.6) * dt + Math.sin(b.age * 0.5 + b.seed) * 0.12 * dt;
  b.heading += b.spin * dt;
  // over the brink
  if (z0 < env.lip && b.z >= env.lip) {
    b.mode = 'fall'; b.t = 0; b.vy = 0.1; b.vz = clamp(b.vz * 1.15, 1.1, 2.2); b.vx *= 0.6;
    return 'over';
  }
  if (b.z > env.end) { b.mode = 'gone'; b.t = 0; return 'gone'; }
  // it sits on the water as it finds it: up the pillows, down the troughs, and bobbing after a knock or a plunge
  const L = 0.17, sh = Math.sin(b.heading), ch = Math.cos(b.heading), at = (x, z) => env.level(x, z) + env.wave(x, z);
  const fore = at(b.x + sh * L, b.z + ch * L), aft = at(b.x - sh * L, b.z - ch * L), port = at(b.x + ch * L, b.z - sh * L), star = at(b.x - ch * L, b.z + sh * L);
  b.bob *= Math.exp(-dt * 1.5);
  const s = Math.min(1, dt * 9), wob = Math.sin(b.age * 2.1 + b.seed);
  b.pitch += (clamp(Math.atan2(fore - aft, 2 * L), -0.6, 0.6) + wob * 0.03 + Math.sin(b.t * 7) * 0.4 * b.bob - b.pitch) * s;
  b.roll += (clamp(Math.atan2(port - star, 2 * L), -0.6, 0.6) + Math.cos(b.age * 1.7 + b.seed) * 0.05 - clamp(b.spin * 0.1, -0.25, 0.25) + Math.cos(b.t * 6) * 0.35 * b.bob - b.roll) * s;
  const y = Math.max((fore + aft + port + star) / 4, b.stuck > 0 ? env.top(b.x, b.z) : -1e9) + RIDE + Math.sin(b.t * 7.5) * 0.05 * b.bob;
  b.y += (y - b.y) * Math.min(1, dt * 14);
  return ev;
}

// move it, unless something solid stands there: then it gives up what speed it had into it and slides along
// (held long enough, it is light enough to be lifted over a low one)
function move(b, env, dt) {
  const over = clamp((b.stuck - STUCK * 2) * 0.03, 0, 0.22) - 0.03;
  const nx = b.x + b.vx * dt, nz = b.z + b.vz * dt, solid = (x, z) => env.top(x, z) > env.level(x, z) + over, e = 0.16;
  // (it has a size: look ahead of the bow, not just under the mast)
  const go = Math.hypot(b.vx, b.vz) || 1, px = b.vx / go * 0.13, pz = b.vz / go * 0.13;
  if (!solid(nx + px, nz + pz)) { b.x = nx; b.z = nz; return false; }
  let gx = env.top(nx + e, nz) - env.top(nx - e, nz), gz = env.top(nx, nz + e) - env.top(nx, nz - e);
  const l = Math.hypot(gx, gz);
  if (l < 1e-4) { gx = nx - env.center(nz) || 1; gz = 0; } else { gx /= l; gz /= l; }
  const g = Math.hypot(gx, gz) || 1; gx /= g; gz /= g;
  const into = b.vx * gx + b.vz * gz;
  if (into > 0) { b.vx -= gx * into * 1.25; b.vz -= gz * into * 1.25; }
  b.vx -= gx * 0.5 * dt; b.vz -= gz * 0.5 * dt;
  const sx = b.x + b.vx * dt - gx * 0.12 * dt, sz = b.z + b.vz * dt - gz * 0.12 * dt;
  if (!solid(sx, sz)) { b.x = sx; b.z = sz; }
  return into > 0.15;
}
