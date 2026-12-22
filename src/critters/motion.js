// How the animals move: the few rules every kind shares, kept apart from the models and the land so they can be
// tested in Node (tests/critters.test.mjs). Nothing here allocates per call: results go into the caller's object or
// one of the scratch objects below.
//
//   speed     approach() and stopSpeed(): it takes time and distance to get going and to pull up
//   turning   steerYaw(): a turn builds up and dies away (yaw rate and yaw acceleration are both capped)
//   gait      strideOf() and foot(): a foot on the ground goes back exactly as fast as the body goes forward
//   legs      kneeBend(): a two-joint leg reaching for a spot on the ground
//   temper    each animal's own boldness, briskness and clock, so no two ever move in step
const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const wrapAngle = (d) => { d %= TAU; return d > Math.PI ? d - TAU : d < -Math.PI ? d + TAU : d; };
export const smooth = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };

// v toward `to`, gaining at most `up` and losing at most `down` per second
export function approach(v, to, up, down, dt) {
  const d = to - v;
  if (v * d >= 0 && Math.abs(to) >= Math.abs(v)) return v + clamp(d, -up * dt, up * dt);
  return v + clamp(d, -down * dt, down * dt);
}
// ease a toward b with time constant tau (frame-rate independent)
export const follow = (a, b, tau, dt) => b + (a - b) * Math.exp(-dt / tau);
// the fastest it may go and still pull up within `dist` metres, slowing at `decel`
export const stopSpeed = (dist, decel, vmax) => Math.min(vmax, Math.sqrt(2 * decel * Math.max(0, dist)));

// One step of a turn from heading `cur` toward `want`: o.yawV (rad/s) builds up at `acc` to at most `rate` and is let
// off in time to finish on the mark. Returns the new heading; the caller zeroes o.yawV if it may not turn that way.
export function steerYaw(o, cur, want, rate, acc, dt) {
  const e = wrapAngle(want - cur), v0 = o.yawV || 0;
  if (Math.abs(e) < 1e-4 && Math.abs(v0) < 0.02) { o.yawV = 0; return cur + e; }
  // the speed it could still stop from, given that the change only bites on the next frame
  const top = Math.min(rate, Math.sqrt(2 * acc * 0.8 * Math.abs(e)), Math.abs(e) / dt);
  let v = v0 + clamp(Math.sign(e) * top - v0, -acc * dt, acc * dt);
  v = clamp(v, -rate, rate);
  // never past the mark once it is this close
  if (Math.abs(v * dt) > Math.abs(e) && v * e > 0) v = e / dt;
  o.yawV = v;
  return cur + v * dt;
}
// the head goes first: how far round from the body it looks (o.hy), toward `want`, at most `max` either way
export function leadHead(o, heading, want, max, tau, dt) {
  o.hy = follow(o.hy || 0, clamp(wrapAngle(want - heading), -max, max), tau, dt);
  return o.hy;
}

// ---------------- gait ----------------
// spec: { base, gain (stride = base + gain x speed, m), reach (how far a foot sweeps under its hip, m), duty (the
// share of the stride a foot is down at a slow walk) }. Going faster the stride grows, and since the legs do not,
// each foot is down for less of it: sweep = duty x stride, always, which is what keeps the feet from skating.
export function strideOf(spec, v, out) {
  const stride = spec.base + spec.gain * v;
  const sweep = Math.min(spec.reach, spec.duty * stride);
  out.stride = stride; out.sweep = sweep; out.duty = sweep / stride;
  return out;
}
export const gaitNow = { stride: 1, sweep: 0, duty: 0.5 };
export const footNow = { x: 0, lift: 0, down: false };
// Where a foot is at phase p (0..1, touch-down at 0) of a stride: x = +0.5 (furthest ahead) .. -0.5 (behind) of its
// sweep, straight back at the body's own speed while it is down; then lifted and swung forward, slow to leave the
// ground and slow to meet it.
export function foot(p, duty, out = footNow) {
  p -= Math.floor(p);
  if (p < duty) { out.x = 0.5 - p / duty; out.lift = 0; out.down = true; return out; }
  const s = (p - duty) / (1 - duty);
  out.x = -0.5 + smooth(s); out.lift = Math.sin(Math.PI * s); out.down = false;
  return out;
}
// Swing simple one-piece legs through a gait. Each pivot's userData.gait = { off (0..1, the footfall pattern), len (m,
// hip to foot, or shoulder to foot sideways), axis, side, lift (rad) }: 'x' swings under the body, 'y' sweeps out at
// the side (a lizard's sprawl). cyc: strides so far; sweep and duty from strideOf (sweep in the model's own metres).
export function strideLegs(pivots, cyc, sweep, duty, amp) {
  for (let i = 0; i < pivots.length; i++) {
    const r = pivots[i].rotation, g = pivots[i].userData.gait;
    foot(cyc + g.off, duty);
    const a = Math.asin(clamp(footNow.x * sweep / g.len, -0.95, 0.95)) * amp;
    if (g.axis === 'y') { r.y = -a * g.side; r.z = footNow.lift * g.lift * amp * g.side; } else r.x = -a;
  }
}

// A two-joint leg in its own plane. geom: { up, lo (lengths), rest (the bend built into it at the joint), sign (which
// way it folds) }. For a foot (y, z) from the hip, out.knee is the turn at the joint and out.hip the turn at the hip,
// both about +x and both 0 in the pose it was built in; out.short is how far it fell short of the spot.
export function legGeom(ay, az, by, bz, sign) {
  const up = Math.hypot(ay, az), lo = Math.hypot(by, bz);
  return { ay, az, by, bz, up, lo, rest: wrapAngle(Math.atan2(bz, by) - Math.atan2(az, ay)), sign };
}
export const legNow = { hip: 0, knee: 0, short: 0 };
export function kneeBend(g, y, z, out = legNow) {
  const D = Math.hypot(y, z), far = (g.up + g.lo) * 0.9995, near = Math.abs(g.up - g.lo) + 0.02, d = clamp(D, near, far);
  const c = clamp((d * d - g.up * g.up - g.lo * g.lo) / (2 * g.up * g.lo), -1, 1);
  out.knee = g.sign * Math.acos(c) - g.rest;
  const ck = Math.cos(out.knee), sk = Math.sin(out.knee), fy = g.ay + g.by * ck - g.bz * sk, fz = g.az + g.by * sk + g.bz * ck;
  out.hip = wrapAngle(Math.atan2(z, y) - Math.atan2(fz, fy));
  out.short = Math.max(0, D - d);
  return out;
}

// ---------------- temper ----------------
// bold: how near something may come (and how soon it settles), brisk: how quickly it goes about things, beat: its own
// clock. All of them drawn once, from the animal's own generator.
export const temper = (rng) => ({ bold: rng.range(0.75, 1.3), brisk: rng.range(0.85, 1.18), beat: rng.range(0, 100) });

// Is (x, z) at least `min` metres from every animal in the lists (but `self`)? An animal on the way somewhere counts
// where it is going to land too (o.lx, o.lz while o.landing).
export function roomFor(lists, x, z, min, self = null) {
  for (let i = 0; i < lists.length; i++) for (let j = 0; j < lists[i].length; j++) {
    const o = lists[i][j];
    if (o === self || o.state === 'gone' || o.placed === false) continue;
    if ((o.x - x) ** 2 + (o.z - z) ** 2 < min * min) return false;
    if (o.landing && (o.lx - x) ** 2 + (o.lz - z) ** 2 < min * min) return false;
  }
  return true;
}

// ---------------- wings ----------------
// Turning flight: banked over by `bank`, going v m/s, how fast the heading comes round (rad/s)
export const bankTurn = (bank, v) => 9.8 * Math.tan(bank) / Math.max(v, 1);
// and the bank that turn asks for
export const turnBank = (yawRate, v, max) => clamp(Math.atan(yawRate * v / 9.8), -max, max);
// A wingbeat, up and down, from its phase: the downstroke is the slower, stronger part. Returns -1 (down) .. 1 (up).
export function wingbeat(ph, down = 0.58) {
  let p = ph / TAU; p -= Math.floor(p);
  return p < down ? Math.cos(Math.PI * p / down) : -Math.cos(Math.PI * (p - down) / (1 - down));
}
// Bouts of flapping with glides between, of uneven length. o.wing: { t (s left), on, k (0..1 eased: how hard) }.
// effort 0..1: how much of the time it flaps (climbing, or setting off, is all flapping).
export function flapBouts(w, effort, rng, dt, bout = 1) {
  w.t -= dt;
  if (w.t <= 0) {
    w.on = !w.on;
    const e = clamp(effort, 0, 1);
    w.t = bout * (w.on ? rng.range(0.5, 1.4) * (0.4 + 1.6 * e) : rng.range(0.5, 1.6) * (0.15 + 2.2 * (1 - e)));
  }
  if (effort >= 0.99) w.on = true; else if (effort <= 0.01) w.on = false;
  w.k = follow(w.k, w.on ? 1 : 0, 0.16, dt);
  return w.k;
}
