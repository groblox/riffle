// The rules of fly fishing, with no three.js, no page and no clock in them (tests/minigames.test.mjs runs them in Node):
// which fly suits the hour and the fish, how a cast loads, whether a trout takes, and how one fights on the line.
// core/fishing.js plays them out in the world.
import { clamp, lerp, smoothstep } from '../noise.js';

export const REACH = 21;      // longest cast, m from the angler
export const NEAR = 2.6;      // and the shortest

// ---- the fly box ----
// top: it floats, and you watch the fly itself; otherwise it fishes under the surface (a nymph under a strike indicator)
export const FLIES = [
  { id: 'dry', name: 'Caddis', top: true, note: 'small and pale, for rising fish and low sun' },
  { id: 'hopper', name: 'Hopper', top: true, note: 'a big meal on a warm summer day' },
  { id: 'nymph', name: 'Nymph', top: false, note: 'drifts deep under an orange indicator' },
  { id: 'streamer', name: 'Streamer', top: false, note: 'a little fish: tap, tap to swim it home' },
];
export const flyById = (id) => FLIES.find((f) => f.id === id) || FLIES[0];
export const nextFly = (id) => FLIES[(FLIES.findIndex((f) => f.id === id) + 1) % FLIES.length].id;

// each kind's taste for the four flies, how hard it pulls, how readily it leaps, and what you notice holding one
export const KIND = {
  rainbow: { dry: 1.0, hopper: 1.0, nymph: 0.9, streamer: 0.8, pull: 1.1, leap: 0.55, mark: 'a rose stripe and fine black spots' },
  brown: { dry: 0.6, hopper: 1.15, nymph: 1.0, streamer: 1.35, pull: 1.25, leap: 0.12, mark: 'red spots ringed in pale halos' },
  cutthroat: { dry: 1.2, hopper: 1.1, nymph: 0.75, streamer: 0.6, pull: 0.9, leap: 0.15, mark: 'a crimson slash under the jaw' },
  brook: { dry: 1.1, hopper: 0.9, nymph: 0.8, streamer: 1.0, pull: 0.85, leap: 0.12, mark: 'blue-ringed spots and white-edged fins' },
  whitefish: { dry: 0.15, hopper: 0.05, nymph: 1.35, streamer: 0.2, pull: 0.7, leap: 0.05, mark: 'big silver scales and a small mouth' },
};
export const kindOf = (id) => KIND[id] || KIND.rainbow;

// How well a fly suits the moment, about 0 to 1.5. w: { sun: height of the sun (sine of its elevation), night 0..1,
// season 0 summer .. 2 winter, cloud 0..1, rain 0..1 }
export function hatch(fly, w) {
  const golden = Math.exp(-(((w.sun - 0.1) / 0.15) ** 2));   // the low sun of morning and evening
  const high = smoothstep(0.3, 0.7, w.sun), grey = smoothstep(0.5, 0.9, w.cloud);
  const winter = smoothstep(1.3, 1.8, w.season), autumn = smoothstep(0.3, 0.9, w.season);
  const dark = smoothstep(0.45, 0.8, w.night);
  switch (fly) {
    case 'hopper': return lerp(0.35 + 0.9 * high, 0.1, dark) * lerp(1, 0.6, autumn) * lerp(1, 0.08, winter) * (1 - 0.4 * w.rain);
    case 'nymph': return lerp(0.9 + 0.1 * golden, 0.6, dark) * lerp(1, 1.3, winter);
    case 'streamer': return lerp(0.55 + 0.35 * golden + 0.3 * grey + 0.2 * w.rain, 1.15, dark) * lerp(1, 0.75, winter);
    default: return lerp(0.75 + 0.6 * golden + 0.15 * grey, 0.25, dark) * lerp(1, 0.25, winter) * (1 - 0.25 * w.rain);
  }
}

// deep water suits the sunk flies; a floating one is seen from anywhere, a little less from the bottom of a deep pool
export function depthSuits(fly, depth) {
  if (fly === 'nymph') return clamp(depth / 0.8, 0.35, 1.15);
  if (fly === 'streamer') return clamp(depth / 0.8, 0.4, 1.2);
  return depth > 1.6 ? 0.8 : 1;
}

// what a fish makes of the fly, about 0 to 2: its own taste, the hour, the depth, and whether fish have been rising here
export function appeal(fly, kind, w, depth, rising = false) {
  return kindOf(kind)[fly] * hatch(fly, w) * depthSuits(fly, depth) * (rising ? (fly === 'dry' ? 1.35 : fly === 'hopper' ? 1.1 : 1) : 1);
}

// One line of advice for the fly box, from the same numbers the fish go by: the fly that suits, and why
export function readWater(w, rising = false) {
  let best = FLIES[0].id, top = -1;
  for (const f of FLIES) { const v = hatch(f.id, w) * (rising && f.id === 'dry' ? 1.35 : 1); if (v > top) { top = v; best = f.id; } }
  const why = best === 'dry' ? (rising ? 'Fish are rising to something small' : 'Low sun, and small flies over the water')
    : best === 'hopper' ? 'High sun, and hoppers in the grass'
      : best === 'streamer' ? (w.night > 0.5 ? 'Dark water: the big ones are hunting' : 'Grey light: the big ones will chase')
        : w.season > 1.5 ? 'Cold water: fish are holding deep' : 'Little showing on top: try deeper';
  return { fly: best, why };
}

// how far off a trout notices a drifting fly (m): the longer it has been drifting, the further word seems to get
export const noticeRange = (t) => 4.5 + Math.min(4.5, Math.max(0, t) * 0.45);

// The odds that a trout which has come up to look takes it. Big fish are warier; a fly dragging across the current is
// refused, except a hopper (sometimes) and a streamer, which should move. `snubs`: how many have turned away in a row,
// so a run of bad luck can't last.
export function takeChance({ fly, appeal: a, len, drag = 0, moving = 0, snubs = 0 }) {
  let p = 0.24 + 0.4 * a - clamp((len - 0.3) * 0.9, 0, 0.25) + snubs * 0.12;
  if (fly === 'streamer') p *= 0.55 + 0.6 * clamp(moving, 0, 1);
  else if (drag > 0.35) p *= fly === 'hopper' ? 0.4 : 0;
  return p <= 0 ? 0 : clamp(p, 0.05, 0.92);
}

// seconds to set the hook before it spits the fly
export const STRIKE = { dry: 1.5, hopper: 1.6, nymph: 1.35, streamer: 1.7 };

// ---- the cast ----
// While the rod is loading, line runs out toward the mark (`out`, metres), waits there a good while for you to let go,
// and only then runs on past it. D is the distance to the aim, which may move about meanwhile.
export const SWEET = 0.9;     // s the line waits at the mark
export const newLoad = () => ({ t: 0, out: NEAR, sweet: 0, over: 0 });
export function stepLoad(ch, D, dt) {
  const want = clamp(D, NEAR, REACH);
  ch.t += dt;
  if (ch.out - ch.over < want - 0.35) {            // still short of it (or it was moved further off)
    ch.sweet = 0; ch.over = 0;
    ch.out = Math.min(want, ch.out + dt * (6 + 9 * smoothstep(0, 0.6, ch.t)));
  } else {
    ch.sweet += dt;
    if (ch.sweet > SWEET) ch.over = Math.min(5, ch.over + dt * 3.5);
    ch.out += (want + ch.over - ch.out) * Math.min(1, dt * 12);
  }
  return ch;
}
// how a cast let go now would land: 'short', 'true' (on the mark) or 'slap' (too much line: it splashes down)
export function castQuality(ch, D) {
  const want = clamp(D, NEAR, REACH);
  return ch.over > 1.2 ? 'slap' : ch.out < want - 0.8 ? 'short' : 'true';
}

// ---- the fight ----
// A fish on the line, in the plane of the water. It swims where it likes (runs, off to one side and away); the line
// holds it to within L of the rod, slipping off the reel when it pulls hard. `side` is which way the rod leans (-1 left
// .. 1 right as you look at the fish), `reel` whether you are winding. Everything about it is forgiving: only winding
// hard against run after run, or doing nothing at all for ten seconds, loses it.
export const STRAIN = 2.4;    // s at full strain (easing off mends it slowly) before the hook pulls out
export const IDLE = 11;       // s without winding before it slips off
export function newFight({ kind, len, x, z, gx, gz }, rnd = Math.random) {
  return {
    x, z, vx: 0, vz: 0, power: kindOf(kind).pull * clamp(len / 0.4, 0.7, 1.35), leapy: kindOf(kind).leap,
    L: Math.hypot(x - gx, z - gz), T: 0.35, stam: 1, run: rnd() < 0.5 ? -1 : 1, runT: 1.1, leap: 0, strain: 0, idle: 0, t: 0, slip: 0, turned: 0,
  };
}
// env: { gx, gz: the rod; fx, fz: the current; ok(x, z): open water there; edge: how near the rod it can be brought (m) }
// Returns null, or what just happened: 'run', 'leap', 'land' (back in the water), 'tired', 'in' (ready for the net),
// 'pulled' (the hook came out) or 'slipped' (it got away from a slack line).
export function stepFight(F, { reel, side }, env, dt, rnd = Math.random) {
  let ev = null;
  F.t += dt;
  let ux = F.x - env.gx, uz = F.z - env.gz;
  const d0 = Math.hypot(ux, uz) || 1; ux /= d0; uz /= d0;
  const tired = F.stam <= 0.25;
  // runs
  F.runT -= dt;
  const against = F.run !== 0 && side * F.run < -0.25;
  F.turned = against ? 1 : 0;
  if (F.run) {
    if (against) F.runT -= dt * 1.5;
    if (F.runT < 0) { F.run = 0; F.runT = (1.2 + rnd() * 1.5) * (tired ? 1.8 : 1); }
    else if (!F.leap && !tired && rnd() < dt * F.leapy) { F.leap = LEAP; ev = 'leap'; }
  } else if (F.runT < 0) {
    F.run = rnd() < 0.5 ? -1 : 1; F.runT = (0.7 + rnd() * 0.9) * (0.5 + 0.6 * F.stam); ev = 'run';
  }
  if (F.leap > 0) { F.leap = Math.max(0, F.leap - dt); if (!F.leap) ev = 'land'; }
  // where it means to go
  const k = F.power * (F.run ? 0.9 + 1.6 * F.stam : 0.25 + 0.35 * F.stam);
  const weave = Math.sin(F.t * 2.3);
  const along = F.run ? 0.55 : 0.15, across = F.run ? 0.84 * F.run : 0.7 * weave;
  const wx = (ux * along - uz * across) * k + env.fx * 0.3, wz = (uz * along + ux * across) * k + env.fz * 0.3;
  const s = Math.min(1, dt * 4.5);
  F.vx += (wx - F.vx) * s; F.vz += (wz - F.vz) * s;
  const out = F.vx * ux + F.vz * uz;               // its speed straight away from you
  // the pull on the line
  const lean = against ? 0.18 : 0;
  const want = 0.2 + (reel ? 0.28 : 0) + Math.max(0, out) * F.power * (reel ? 0.34 : 0.13) + (F.leap > 0 && reel ? 0.35 : 0) - lean * (reel ? 1 : 0);
  F.T += (clamp(want, 0.05, 1.25) - F.T) * Math.min(1, dt * (want > F.T ? 4 : 6));
  // winding in; the harder it pulls, the less you gain
  if (reel) { F.L -= dt * (1.5 + 1.4 * (1 - F.stam)) * (1 - 0.85 * clamp((F.T - 0.5) / 0.4, 0, 1)); F.idle = 0; } else F.idle += dt * (F.run ? 0.5 : 1);
  F.L = Math.max(env.edge, F.L);
  F.stam = Math.max(0, F.stam - dt * (0.035 + 0.085 * F.T + (against ? 0.05 : 0)) / F.power);
  // move it, keep it in the water, and hold it on the line
  let nx = F.x + F.vx * dt, nz = F.z + F.vz * dt;
  let rx = nx - env.gx, rz = nz - env.gz;
  const r = Math.hypot(rx, rz) || 1;
  F.slip = 0;
  if (r > F.L) {
    const e = r - F.L, give = F.run && !tired ? (reel ? 0.55 : 0.95) : 0.15;   // line taken off the reel
    F.L += e * give; F.slip = e * give / Math.max(dt, 1e-3);
    rx *= F.L / r; rz *= F.L / r; nx = env.gx + rx; nz = env.gz + rz;
  }
  if (env.ok(nx, nz)) { F.x = nx; F.z = nz; }
  else if (env.ok(nx, F.z)) { F.x = nx; F.vz *= -0.3; }
  else if (env.ok(F.x, nz)) { F.z = nz; F.vx *= -0.3; }
  else { F.vx *= -0.4; F.vz *= -0.4; if (F.run) F.run = -F.run; F.L = Math.max(F.L, Math.min(d0, F.L + dt * 2)); }
  // the ways it ends
  F.strain = F.T > 0.9 ? F.strain + dt : Math.max(0, F.strain - dt * 0.45);
  if (F.strain > STRAIN) return 'pulled';
  if (F.idle > IDLE) return 'slipped';
  if (!tired && F.stam <= 0.25) ev = 'tired';
  if (F.L <= env.edge + 0.7 && F.leap <= 0) {
    if (F.stam <= 0.4) return 'in';
    if (!F.run) { F.run = rnd() < 0.5 ? -1 : 1; F.runT = 0.8 + rnd() * 0.5; F.stam = Math.max(0.3, F.stam - 0.12); ev = 'run'; }   // it sees you: one more dash
  }
  return ev;
}
export const LEAP = 0.8;      // s a leap lasts

export const nth = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
