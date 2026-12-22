// Running water as sound, worked out sample by sample (on a worker when there is one: core/jobs.js).
const rand = (a, b) => a + Math.random() * (b - a);

// bubbles summed offline into a seamless stereo loop (each channel its own bubbles, so it's wide).
// They arrive in clusters, the way water gurgles in pockets, and bigger bubbles ring louder.
export function bubbleLoop({ sr, secs, rate, fLo, fHi, cluster, xi }) {
  const n = Math.floor(sr * secs), out = { left: new Float32Array(n), right: new Float32Array(n) };
  const lo = Math.log(fLo), hi = Math.log(fHi);
  let ss = 0;
  for (const d of [out.left, out.right]) {
    const nc = Math.round(rate * secs);
    for (let c = 0; c < nc; c++) {
      const tc = Math.floor(Math.random() * n), fc = Math.exp(lo + (hi - lo) * Math.random() ** 1.4);
      const m = 1 + Math.floor(Math.random() * cluster);
      for (let j = 0; j < m; j++) {
        const t0 = tc + Math.floor(Math.random() * 0.09 * sr);
        const f0 = fc * rand(0.8, 1.25);
        const dd = 0.043 * f0 + 0.0014 * Math.pow(f0, 1.5), sg = xi * dd * rand(0.6, 1.6);
        const a = rand(0.3, 1) * Math.sqrt(600 / f0);
        // rung until it has died to ~2%, decaying by a constant factor per sample
        const len = Math.floor(Math.min(3.9 / dd, 0.12) * sr), w = 2 * Math.PI * f0 / sr, dw = w * sg / sr;
        const att = Math.floor(sr * 0.0015), tail = Math.floor(len * 0.8), r = Math.exp(-dd / sr);
        let ph = 0, e = a;
        for (let i = 0; i < len; i++) {
          ph += w + dw * i;
          const fade = i < att ? i / att : i > tail ? (len - i) / (len - tail) : 1;
          d[(t0 + i) % n] += e * Math.sin(ph) * fade;
          e *= r;
        }
      }
    }
    for (let i = 0; i < n; i++) ss += d[i] * d[i];
  }
  // normalise to a known loudness so the mix levels mean something
  const k = 0.1 / Math.sqrt(ss / (2 * n) || 1);
  for (const d of [out.left, out.right]) for (let i = 0; i < n; i++) d[i] *= k;
  return out;
}
