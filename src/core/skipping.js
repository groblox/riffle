// Skipping stones: the throw and what the water does to it, with no three.js and no page in it (see
// tests/minigames.test.mjs). A flat stone thrown low and spinning planes off the surface; each touch costs it speed and
// height, so the hops shorten into a last quick patter before it goes down.
import { clamp } from '../noise.js';

export const G = 9.8;
export const WIND = 0.85;      // s of winding up for the strongest throw
const HAND = 0.75;             // the stone leaves the hand this far above the water (m)
export const MAX_SKIPS = 24;

// power for a throw wound up for `t` seconds: a quick tap is still a decent throw
export const windPower = (t) => 0.3 + 0.7 * clamp(t / WIND, 0, 1) ** 0.8;

// a flat throw from (sx, sz) toward (tx, tz), over water standing at `level`
export function flatThrow(sx, sz, tx, tz, level, power, rnd = Math.random) {
  const dx = tx - sx, dz = tz - sz, d = Math.hypot(dx, dz) || 1, u = 7 + 5.2 * power;
  return {
    x: sx, y: level + HAND, z: sz, vx: dx / d * u, vy: 0.25 + 0.35 * rnd(), vz: dz / d * u,
    spin: (0.4 + 0.6 * power) * (0.6 + 0.4 * rnd()), hand: rnd() < 0.8 ? 1 : -1, skips: 0,
  };
}

// a lob that comes down on the spot: onto land, a boulder, or water too close to skip on
export function lob(sx, sy, sz, tx, ty, tz, rnd = Math.random) {
  const dx = tx - sx, dz = tz - sz, T = clamp(Math.hypot(dx, dz) / 10, 0.45, 2.2);
  return { x: sx, y: sy, z: sz, vx: dx / T, vy: (ty - sy) / T + 0.5 * G * T, vz: dz / T, spin: 0.3, hand: rnd() < 0.5 ? 1 : -1, skips: 0 };
}

// The stone meets the water. calm: 1 on a still pool, 0 in a rapid. Returns true and sends it on if it skips, false if
// it goes under.
export function touchWater(s, calm, rnd = Math.random) {
  const u = Math.hypot(s.vx, s.vz), angle = Math.atan2(-s.vy, u), chop = 1 - clamp(calm, 0, 1);
  const need = 2.5 + chop * 1.5 + 9 * Math.max(0, angle - 0.4);
  if (u < need || angle > 0.7 || s.skips >= MAX_SKIPS) return false;
  s.skips++;
  // (mostly a clean kiss of the surface; now and then an edge catches)
  const keep = 0.93 - 0.17 * rnd() ** 2 - 0.07 * chop - 0.05 * (1 - s.spin) - (rnd() < 0.05 ? 0.2 : 0);
  s.vx *= keep; s.vz *= keep;
  // it always leaves lower than it came in, down to a patter
  s.vy = Math.max(-s.vy * (0.6 + 0.12 * s.spin - 0.08 * chop + (rnd() - 0.5) * 0.08), 0.4);
  s.spin *= 0.97;
  // as it slows, the spin carries it round in a curve
  const a = s.hand * 0.012 * s.skips, c = Math.cos(a), n = Math.sin(a), vx = s.vx;
  s.vx = vx * c - s.vz * n; s.vz = vx * n + s.vz * c;
  return true;
}

// what is said of a throw: nothing for one or two, and your best only once you have one to beat
export function skipWords(n, best) {
  if (n < 3) return null;
  const word = n >= 14 ? 'right across the pool' : n >= 10 ? 'beautiful' : n >= 7 ? 'lovely' : '';
  const more = best > 0 && n > best ? 'your best yet' : best > n ? `your best is ${best}` : '';
  return { count: `${n} skips`, note: [word, more].filter(Boolean).join(' · ') };
}
