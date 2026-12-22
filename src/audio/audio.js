// WebAudio soundscape. Recorded sounds (public/audio/sfx: the creek's bed, stones, thuds, the fire, the folio's
// leather and paper, and the animal calls) play once they've loaded, with the synthesized versions standing in
// until then; the rest is synthesized. The music is a playlist of recorded flute (public/audio/music), streamed.
import { clamp, smoothstep, lerp } from '../noise.js';
import { streamCenter, waterLevel, streamHalfW, lateral, WF_Z, bioAt } from '../world/shape.js';
import { job } from '../core/jobs.js';
import { bubbleLoop } from './bubbles.js';

const rand = (a, b) => a + Math.random() * (b - a);
// a non-finite number (NaN, ±Infinity) must never reach an AudioParam: it throws, or poisons the param for good
const fin = (v, d = 0) => (Number.isFinite(v) ? v : d);
const NO_SP = Object.freeze({ g: 1, pan: 0, d: 0 });
// music off: the bus falls with this time constant, and the element is paused once it's 4.8 time constants
// down, i.e. under -41 dB, so the stop itself can't be heard
const MUSIC_FADE_TC = 1.5;
const MUSIC_PAUSE_AFTER = MUSIC_FADE_TC * 4.8;
const OUT_POOL_MAX = 48; // idle output chains kept per bus for reuse
const UNLOCK_EVENTS = ['pointerdown', 'keydown'];

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.ready = false;
    this.listener = { x: 0, y: 0, z: 0, rx: 1, rz: 0, fx: 0, fz: -1 };
    this.volume = 0.9;      // effects and ambience (wind, rain, fire, birds), not the creek
    this.musicVolume = 0.3;
    this.waterVolume = 0.9; // the creek and falls, on their own level
    this.musicOn = true;
    this.muted = false;
    this.timers = {};
    this.onHeard = null; // callback(id) when a species is heard
    this.fire = null;    // { x, y, z, k } while a campfire burns
    this.liveOuts = [];  // output chains in use, each released once its sounds have played out
    this.outPools = new Map(); // bus -> idle output chains
    this._sp = { g: 1, pan: 0, d: 0 }; // spatial() scratch
    this.lastT = null;   // ctx.currentTime at the previous update, so timers count audio seconds
  }

  init() {
    if (this.ctx) { this.ctx.resume().catch(() => {}); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = this.ctx = new AC({ latencyHint: 'interactive' });
    this.sr = ctx.sampleRate;
    this.master = ctx.createGain(); this.master.gain.value = 0;
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -14; this.comp.knee.value = 12; this.comp.ratio.value = 3; this.comp.attack.value = 0.01; this.comp.release.value = 0.25;
    this.master.connect(this.comp).connect(ctx.destination);
    // reverb (canyon): long tail + discrete echoes off the walls
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = this.makeIR(3.2, 2.4, [[0.32, 0.35], [0.61, 0.22], [0.95, 0.12]]);
    this.reverbGain = ctx.createGain(); this.reverbGain.gain.value = 0.55;
    this.reverb.connect(this.reverbGain).connect(this.master);
    this.sfx = ctx.createGain(); this.sfx.gain.value = 1; this.sfx.connect(this.master);
    this.ambBus = ctx.createGain(); this.ambBus.gain.value = 1; this.ambBus.connect(this.master);
    // every voice of the running water (bubbles, bed recording, falls) goes through here, so it has its own level,
    // independent of the effects level
    this.waterBus = ctx.createGain(); this.waterBus.gain.value = this.waterVolume; this.waterBus.connect(this.master);
    this.musicBus = ctx.createGain(); this.musicBus.gain.value = 0.0; this.musicBus.connect(this.master);
    // the recordings carry their own room; just a breath of the canyon on top
    const musicVerb = ctx.createGain(); musicVerb.gain.value = 0.12; this.musicBus.connect(musicVerb).connect(this.reverb);

    // noise buffers
    this.white = this.makeNoise('white', 4);
    this.pink = this.makeNoise('pink', 4);
    this.brown = this.makeNoise('brown', 4);
    this.setupAmbience();
    this.setupMusic();
    this.loadSamples();
    this.ready = true;
    this.sfx.gain.value = this.ambBus.gain.value = this.volume;
    this.master.gain.setTargetAtTime(this.muted ? 0 : 1, ctx.currentTime, 1.5);
    if (!this._visBound) {
      this._visBound = true;
      document.addEventListener('visibilitychange', () => {
        if (!this.ctx) return;
        if (document.hidden) {
          this.ctx.suspend().catch(() => {});
          if (this.trackEl && !this.trackEl.paused) this.trackEl.pause();
        } else {
          this.ctx.resume().catch(() => {});
          if (this.trackOn && this.musicOn && this.trackEl && this.trackEl.paused) this.playTrack();
        }
      });
    }
    this.armUnlock();
  }

  // A context made without a user gesture (the `?play` link clicks Enter for you) starts suspended under the
  // browser's autoplay policy, and the music element refuses to play. The first real pointer press or key then
  // resumes the context and retries the music; the listener removes itself once sound is running.
  armUnlock() {
    if (this._unlock) return;
    const h = this._unlock = () => {
      const ctx = this.ctx;
      if (!ctx) return;
      if (ctx.state !== 'running') ctx.resume().then(() => this.disarmUnlock(), () => {});
      const el = this.trackEl;
      if (el && this.musicOn) {
        if (this.trackOn) { if (el.paused) this.playTrack(); }
        else if (this.musicBlocked) this.startTrack(3);
        // inside the gesture, so the element is allowed to play from now on (mobile browsers need this)
        else if (el.paused) el.play().then(() => { if (!this.trackOn) el.pause(); }, () => {});
      }
      if (ctx.state === 'running' && !this.musicBlocked) this.disarmUnlock();
    };
    for (const e of UNLOCK_EVENTS) window.addEventListener(e, h, { capture: true, passive: true });
  }
  disarmUnlock() {
    if (!this._unlock || this.musicBlocked || !this.ctx || this.ctx.state !== 'running') return;
    for (const e of UNLOCK_EVENTS) window.removeEventListener(e, this._unlock, { capture: true });
    this._unlock = null;
  }

  // whether a call could actually be heard: only then may it count as a 'heard' discovery
  audible() { return !this.muted && this.volume > 0 && !!this.ctx && this.ctx.state === 'running'; }

  // set an AudioParam toward v, ignoring anything non-finite
  tgt(param, v, now, k) { if (Number.isFinite(v)) param.setTargetAtTime(v, now, k); }

  setVolume(v) {
    if (!Number.isFinite(v)) return;
    this.volume = v;
    if (this.ready) for (const b of [this.sfx, this.ambBus]) b.gain.setTargetAtTime(v, this.ctx.currentTime, 0.1);
  }
  setMusicVolume(v) { if (Number.isFinite(v)) this.musicVolume = v; }
  setWaterVolume(v) {
    if (!Number.isFinite(v)) return;
    this.waterVolume = v;
    if (this.ready) this.waterBus.gain.setTargetAtTime(v, this.ctx.currentTime, 0.1);
  }
  setMuted(m) { this.muted = m; if (this.ready) this.master.gain.setTargetAtTime(m ? 0 : 1, this.ctx.currentTime, 0.15); }
  setMusic(on) { this.musicOn = on; }

  makeNoise(kind, secs) {
    const n = Math.floor(this.sr * secs);
    const buf = this.ctx.createBuffer(2, n, this.sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
      for (let i = 0; i < n; i++) {
        const w = Math.random() * 2 - 1;
        if (kind === 'white') d[i] = w * 0.5;
        else if (kind === 'pink') {
          b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
          b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
          d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
        } else { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; }
      }
    }
    return buf;
  }

  makeIR(secs, decay, echoes = []) {
    const n = Math.floor(this.sr * secs);
    const buf = this.ctx.createBuffer(2, n, this.sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < n; i++) {
        const t = i / this.sr;
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t / secs, decay) * 0.5 * Math.min(1, t * 60);
      }
      for (const [et, eg] of echoes) {
        const start = Math.floor((et + (ch ? 0.013 : 0)) * this.sr);
        for (let k = 0; k < this.sr * 0.18 && start + k < n; k++) d[start + k] += (Math.random() * 2 - 1) * eg * Math.exp(-k / (this.sr * 0.04));
      }
    }
    return buf;
  }

  // ---- recorded samples ----
  loadSamples() {
    this.samples = {};
    const base = `${import.meta.env.BASE_URL}audio/sfx/`;
    const files = {
      creek: ['creek-1', 'creek-2'], rocks: ['river-rocks-1', 'river-rocks-2'], large: ['large-rocks-1'],
      folioOpen: ['folio-open'], page: ['page-turn'],
      thudS: ['thud-small-1', 'thud-small-2'], thudL: ['thud-large-1', 'thud-large-2'], stoke: ['stoke-1', 'stoke-2'],
      raven: ['raven-1', 'raven-2'], frogTrill: ['frog-trill'], frogEep: ['frog-eep'], whistle: ['whistle'],
      wren: ['wren'], chickadee: ['chickadee'], woodpecker: ['woodpecker'], owl: ['owl-1', 'owl-2'], coyote: ['coyote'], hawk: ['hawk-1', 'hawk-2'],
    };
    for (const [key, names] of Object.entries(files)) {
      Promise.all(names.map((n) => fetch(base + n + '.mp3').then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
        .then((b) => this.ctx.decodeAudioData(b))))
        .then((bufs) => { this.samples[key] = bufs.map((buffer) => ({ buffer, hits: this.onsets(buffer) })); })
        .catch((e) => console.warn(`[audio] couldn't load ${key}:`, e.message));
    }
  }
  // where the hits are in a recording of stones knocking together, so single knocks can be cut out of it
  onsets(buf) {
    const d = buf.getChannelData(0), hop = Math.floor(buf.sampleRate * 0.004), env = [];
    for (let i = 0; i + hop <= d.length; i += hop) { let m = 0; for (let j = i; j < i + hop; j++) m = Math.max(m, Math.abs(d[j])); env.push(m); }
    const peak = env.reduce((a, b) => Math.max(a, b), 0), hits = [];
    let last = -1e9, avg = 0;
    env.forEach((e, k) => {
      if (e > peak * 0.18 && e > avg * 3.5 && k - last > 15) { hits.push({ t: k * hop / buf.sampleRate, a: e / peak }); last = k; }
      avg = avg * 0.85 + e * 0.15;
    });
    return hits;
  }
  // play part of a sample: from `from` seconds for `dur` (to the end if omitted), faded out over `fade`
  sample(key, dest, t, { from = 0, dur, rate = 1, gain = 1, fade = 0.05, pick } = {}) {
    const set = this.samples && this.samples[key];
    if (!set) return null;
    const sm = pick ?? set[Math.floor(Math.random() * set.length)];
    const s = this.ctx.createBufferSource(); s.buffer = sm.buffer; s.playbackRate.value = rate;
    const len = Math.min(dur ?? 1e9, sm.buffer.duration - from) / rate;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t); g.gain.setValueAtTime(gain, t + Math.max(0, len - fade)); g.gain.linearRampToValueAtTime(0.0001, t + len);
    s.connect(g).connect(dest); s.start(t, from, len * rate + 0.01);
    this.hold(dest, t + len); // the output chain stays connected until the whole recording has played
    return sm;
  }
  // one knock (with whatever chatter follows it) cut from the stone recordings; bigger stones ring lower
  knock(dest, t, size, gain, dur = 0.3) {
    const key = size > 0.9 && this.samples.large ? 'large' : 'rocks';
    const set = this.samples[key];
    if (!set) return false;
    const sm = set[Math.floor(Math.random() * set.length)];
    if (!sm.hits.length) return false;
    const h = sm.hits[Math.floor(Math.random() * sm.hits.length)];
    // the large recording is one pair of boulders; the bigger the stone, the further it's dropped in pitch
    const rate = (key === 'large' ? clamp(Math.pow(0.9 / size, 0.75), 0.4, 1.05) : clamp(Math.pow(0.5 / Math.max(size, 0.15), 0.35), 0.7, 1.35)) * rand(0.95, 1.05);
    this.sample(key, dest, t, { pick: sm, from: Math.max(0, h.t - 0.006), dur, rate, gain: gain / Math.max(0.4, h.a), fade: dur * 0.4 });
    return true;
  }

  // ---- routing helpers ----
  // gain and pan of a sound at (x, y, z) for the listener. Returns a shared scratch object: read it before the
  // next call.
  spatial(x, y, z, ref = 10, roll = 1.2) {
    const L = this.listener, o = this._sp;
    const dx = x - L.x, dy = y - L.y, dz = z - L.z;
    const d = Math.hypot(dx, dy, dz);
    if (!Number.isFinite(d)) { o.g = 0; o.pan = 0; o.d = 0; return o; }
    o.g = 1 / Math.pow(1 + d / ref, roll);
    o.pan = clamp((dx * L.rx + dz * L.rz) / Math.max(d, 1) * 0.9, -0.95, 0.95);
    if (!Number.isFinite(o.pan)) o.pan = 0;
    o.d = d;
    return o;
  }
  // an output chain (gain -> panner -> bus, with a send to the reverb) for one sound. It's released once
  // ctx.currentTime passes `life` seconds from now, or later if the sounds routed into it run longer (each
  // sound pushes the release back to its own end: see hold()). Released chains go back to a pool for reuse.
  out(pan = 0, gain = 1, wet = 0.2, bus = this.sfx, life = 4.5) {
    const ctx = this.ctx;
    let pool = this.outPools.get(bus);
    if (!pool) this.outPools.set(bus, pool = []);
    let r = pool.pop();
    if (!r) {
      const g = ctx.createGain(), p = ctx.createStereoPanner(), w = ctx.createGain();
      p.connect(bus); p.connect(w).connect(this.reverb);
      r = { g, p, w, bus, end: 0 };
      g._o = r;
    }
    r.g.gain.value = fin(gain); r.p.pan.value = clamp(fin(pan), -1, 1); r.w.gain.value = Math.max(0, fin(wet));
    r.g.connect(r.p);
    r.end = ctx.currentTime + Math.max(0.05, fin(life, 4.5));
    this.liveOuts.push(r);
    return r.g;
  }
  // keep the output chain `dest` (if it is one from out()) connected until at least ctx time `until`
  hold(dest, until) {
    const r = dest && dest._o;
    if (r && Number.isFinite(until) && until + 0.25 > r.end) r.end = until + 0.25;
  }
  // release the output chains whose sounds have all finished
  sweepOuts(now) {
    const live = this.liveOuts;
    for (let i = live.length - 1; i >= 0; i--) {
      const r = live[i];
      if (now < r.end) continue;
      live[i] = live[live.length - 1]; live.pop();
      try { r.g.disconnect(); } catch {}
      const pool = this.outPools.get(r.bus);
      if (pool.length < OUT_POOL_MAX) pool.push(r);
      else { try { r.p.disconnect(); r.w.disconnect(); } catch {} }
    }
  }
  // a recording at a spot in the world (placed and attenuated like the synthesized calls); false if it hasn't loaded
  voice(key, x, y, z, { ref = 25, roll = 0.9, gain = 1, wet = 0.4, rate = 1, delay = 0, from = 0, dur, fade = 0.1, pick } = {}) {
    if (!this.samples || !this.samples[key]) return false;
    const set = this.samples[key];
    const sm = pick ?? set[Math.floor(Math.random() * set.length)];
    const len = Math.min(dur ?? 1e9, sm.buffer.duration - from) / rate;
    const sp = this.spatial(x, y, z, ref, roll);
    const out = this.out(sp.pan, gain * sp.g, wet, this.sfx, delay + len + 0.5);
    this.sample(key, out, this.ctx.currentTime + 0.05 + delay, { rate, from, dur, fade, pick: sm });
    return true;
  }
  noiseSrc(buf = this.white, rate = 1) {
    const s = this.ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.playbackRate.value = rate;
    s.loopStart = 0; s.start(this.ctx.currentTime, Math.random() * 3);
    return s;
  }
  env(param, t0, a, peak, d, end = 0.0001) {
    param.cancelScheduledValues(t0);
    param.setValueAtTime(0.0001, t0);
    param.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t0 + a);
    param.exponentialRampToValueAtTime(Math.max(end, 0.0001), t0 + a + d);
  }
  tone(dest, type, f0, f1, t0, dur, peak, attack = 0.005) {
    const ctx = this.ctx;
    const o = ctx.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f0, t0);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(f1, 1), t0 + dur);
    const g = ctx.createGain();
    this.env(g.gain, t0, attack, peak, dur);
    o.connect(g).connect(dest);
    o.start(t0); o.stop(t0 + attack + dur + 0.05);
    this.hold(dest, t0 + attack + dur + 0.05);
    return o;
  }
  burst(dest, t0, dur, peak, type = 'bandpass', freq = 1000, q = 1, freq1 = null, buf = this.white) {
    const ctx = this.ctx;
    const s = ctx.createBufferSource(); s.buffer = buf; s.playbackRate.value = rand(0.9, 1.1);
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq, t0); f.Q.value = q;
    if (freq1) f.frequency.exponentialRampToValueAtTime(freq1, t0 + dur);
    const g = ctx.createGain(); this.env(g.gain, t0, Math.min(0.004, dur * 0.2), peak, dur);
    s.connect(f).connect(g).connect(dest);
    s.start(t0, Math.random() * 2); s.stop(t0 + dur + 0.05);
    this.hold(dest, t0 + dur + 0.05);
  }

  // a struck body: a handful of damped sine modes [freq, decay time constant (s), level], the way a stone,
  // a brass stud or a book board rings for a moment when hit
  modes(dest, t0, list) {
    const ctx = this.ctx;
    for (const [f, d, a] of list) {
      const o = ctx.createOscillator(); o.frequency.value = f;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(a, t0 + 0.0012); g.gain.setTargetAtTime(0, t0 + 0.0012, d);
      o.connect(g).connect(dest); o.start(t0); o.stop(t0 + d * 8 + 0.01);
      this.hold(dest, t0 + d * 8 + 0.01);
    }
  }
  // one air bubble ringing as it forms (Minnaert resonance): a sine that rises in pitch as it dies away.
  // Damping follows the bubble's size (van den Doel); xi sets how far the pitch climbs.
  bub(dest, t0, f0, a, xi = 0.1) {
    const ctx = this.ctx;
    const dd = 0.043 * f0 + 0.0014 * Math.pow(f0, 1.5), T = 5 / dd;
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(f0, t0); o.frequency.linearRampToValueAtTime(f0 * (1 + xi * dd * T), t0 + T);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(a, t0 + 0.0015); g.gain.setTargetAtTime(0, t0 + 0.0015, 1 / dd);
    o.connect(g).connect(dest); o.start(t0); o.stop(t0 + T + 0.02);
    this.hold(dest, t0 + T + 0.02);
  }
  // dry paper fluttering: band-limited noise whose level jitters every few milliseconds
  flutter(dest, t0, dur, peak, freq = 2600, q = 0.9, rate = 45) {
    const ctx = this.ctx;
    const s = ctx.createBufferSource(); s.buffer = this.pink;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 700;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t0);
    const n = Math.max(2, Math.round(dur * rate));
    for (let i = 1; i <= n; i++) {
      const k = i / n, shape = Math.sin(Math.PI * Math.min(1, k * 1.15)) ** 0.7;
      g.gain.linearRampToValueAtTime(peak * shape * rand(0.25, 1), t0 + k * dur);
    }
    g.gain.linearRampToValueAtTime(0.0001, t0 + dur + 0.03);
    s.connect(hp).connect(f).connect(g).connect(dest); s.start(t0, Math.random() * 3); s.stop(t0 + dur + 0.08);
    this.hold(dest, t0 + dur + 0.08);
  }
  // old leather flexing: stick-slip, a train of tiny ticks through a woody resonance, slowing then catching
  creak(dest, t0, dur, peak, f = 560) {
    let tt = t0;
    while (tt < t0 + dur) {
      const k = (tt - t0) / dur;
      const a = peak * Math.sin(Math.PI * k) * rand(0.5, 1);
      this.modes(dest, tt, [[f * rand(0.93, 1.07), 0.004, a], [f * 2.7 * rand(0.95, 1.05), 0.0025, a * 0.5]]);
      tt += (0.012 + 0.03 * Math.sin(Math.PI * k) ** 2) * rand(0.6, 1.4);
    }
  }

  // ---- one-shot sounds ----
  play(name, o = {}) {
    if (!this.ready || this.muted) return;
    const ctx = this.ctx, t = ctx.currentTime + 0.01;
    const sp = o.x !== undefined ? this.spatial(o.x, o.y ?? 0, o.z, o.ref ?? 10) : NO_SP;
    const gain = (o.gain ?? 1) * sp.g;
    if (!(gain >= 0.004)) return; // (NaN too)
    const wet = o.wet ?? clamp(0.12 + sp.d / 120, 0.1, 0.6);
    // the chain lives at least this long, and longer for any recording or note that outlasts it (see hold())
    const out = this.out(sp.pan, gain, wet, this.sfx, name === 'thunder' ? 7.0 : 4.0);
    const size = o.size ?? 1;
    switch (name) {
      case 'splash': {
        // a body breaking the surface: a hollow whump, spray, then the bubbles it dragged down
        this.tone(out, 'sine', 170 / Math.sqrt(size), 70, t, 0.12 + 0.08 * size, 0.45 * size, 0.004);
        this.burst(out, t, 0.18 + size * 0.22, 0.32 * size, 'bandpass', 1500, 0.6, 600, this.pink);
        this.burst(out, t + 0.01, 0.1 + size * 0.1, 0.16, 'highpass', 3800, 0.7);
        this.bub(out, t + 0.02, rand(380, 520) / Math.sqrt(size), 0.28 * size, 0.35);
        const nb = Math.round(5 + size * 9);
        for (let i = 0; i < nb; i++) this.bub(out, t + rand(0.04, 0.2 + 0.45 * size), rand(500, 2400), rand(0.03, 0.11), rand(0.08, 0.2));
        break;
      }
      case 'plop': {
        // the classic plop: one bubble pinched off as the cavity closes, its pitch swooping up
        this.bub(out, t + 0.008, rand(480, 760), 0.32, rand(0.45, 0.7));
        this.burst(out, t, 0.03, 0.08, 'bandpass', 2600, 1, null, this.pink);
        for (let i = 0; i < 3; i++) this.bub(out, t + rand(0.05, 0.25), rand(900, 2200), rand(0.03, 0.07), 0.12);
        break;
      }
      case 'sip': this.bub(out, t, rand(900, 1300), 0.12, 0.5); this.bub(out, t + 0.03, rand(1600, 2200), 0.05, 0.2); break;
      case 'skip': {
        // a flat stone slapping off the surface: a tick, then the little cavity it leaves chirping shut, higher as the
        // stone slows and its hops shorten (pitch)
        const p = o.pitch ?? 1;
        this.burst(out, t, 0.011, 0.3, 'highpass', 2800 * p, 0.7);
        this.bub(out, t + 0.004, rand(880, 1000) * p, 0.2, 0.45);
        this.bub(out, t + 0.03, rand(1500, 1900) * p, 0.06, 0.25);
        this.burst(out, t, 0.07, 0.07, 'bandpass', 1900 * p, 0.8, 900, this.pink);
        break;
      }
      case 'throw': this.burst(out, t, 0.25, 0.12, 'bandpass', 600, 1.2, 2200); break;
      case 'cast': {
        const p = o.pitch ?? 1;
        this.burst(out, t, 0.22, 0.11, 'bandpass', 850 * p, 1.4, 3200 * p, this.pink);
        this.burst(out, t + 0.08, 0.12, 0.055, 'highpass', 2800 * p, 0.9);
        break;
      }
      // the fly (and a little line) coming down on the water: a breath, a tick, a drop
      case 'flylay': {
        this.burst(out, t, 0.09, 0.035 * size, 'bandpass', 2600, 0.8, 1300, this.pink);
        this.bub(out, t + 0.03, rand(1250, 1600) / Math.sqrt(size), 0.13 * size, 0.4);
        this.bub(out, t + 0.075, rand(2100, 2700), 0.035, 0.2);
        break;
      }
      // a trout taking off the top: the slurp as its mouth opens under the fly, a boil, and a few late bubbles
      case 'rise': {
        const k = 1 / Math.sqrt(clamp(size, 0.5, 1.6));
        this.tone(out, 'sine', 210 * k, 95 * k, t, 0.11, 0.22, 0.004);
        this.bub(out, t + 0.006, rand(420, 520) * k, 0.38, 0.75);
        this.burst(out, t, 0.14, 0.17, 'bandpass', 1300 * k, 0.7, 520, this.pink);
        this.burst(out, t + 0.02, 0.07, 0.07, 'highpass', 3600, 0.7);
        for (let i = 0; i < 5; i++) this.bub(out, t + rand(0.07, 0.34), rand(800, 2100), rand(0.04, 0.1), 0.15);
        break;
      }
      // line stripped off the reel against its click: a short purr (called again and again while the fish runs)
      case 'zing': {
        const p = (o.pitch ?? 1) * rand(0.98, 1.02);
        for (let i = 0; i < 6; i++) this.modes(out, t + i * 0.0165 / p, [[2500 * p, 0.0035, 0.17], [5100 * p, 0.002, 0.07]]);
        this.burst(out, t, 0.1, 0.03, 'bandpass', 4200 * p, 2.5, null, this.pink);
        break;
      }
      // a hand's pull of line through the guides
      case 'strip': {
        const p = o.pitch ?? 1;
        this.burst(out, t, 0.16, 0.13, 'bandpass', 1500 * p, 1.6, 2700 * p, this.pink);
        this.modes(out, t + 0.15, [[1900 * p, 0.004, 0.06]]);
        break;
      }
      // the net: wood knocks the reel, and the bag comes up streaming
      case 'net': {
        this.modes(out, t, [[rand(300, 340), 0.02, 0.22], [rand(760, 840), 0.01, 0.1]]);
        this.burst(out, t + 0.1, 0.5, 0.1, 'bandpass', 2100, 0.6, 900, this.pink);
        for (let i = 0; i < 11; i++) this.bub(out, t + rand(0.35, 1.5), rand(900, 2600), rand(0.03, 0.09), rand(0.15, 0.4));
        break;
      }
      // a leaf boat: let go of (a papery whisper), and knocking off a stone (a tiny hollow tap)
      case 'leafset': this.flutter(out, t, 0.2, 0.16, 3000, 0.8, 60); break;
      case 'leafknock': this.modes(out, t, [[rand(520, 640), 0.012, 0.3], [rand(1300, 1500), 0.006, 0.12]]); this.bub(out, t + 0.02, rand(900, 1300), 0.06, 0.3); break;
      // a note made in the margin of the field guide
      case 'pencil': for (const [d, l] of [[0, 0.09], [0.13, 0.06], [0.23, 0.14]]) this.flutter(out, t + d, l, 0.13, 4300, 1.4, 90); break;
      case 'reel': {
        const p = (o.pitch ?? 1) * rand(0.96, 1.04);
        this.modes(out, t, [[2150 * p, 0.0045, 0.16], [4300 * p, 0.0025, 0.08]]);
        this.burst(out, t, 0.005, 0.1, 'bandpass', 3400 * p, 3.2);
        break;
      }
      case 'clack': {
        if (this.knock(out, t, size, 0.6)) break;
        // stone on stone: a hard contact click, then a few stiff, quickly damped modes; bigger stones ring
        // lower. Stones rarely meet just once, so it chatters a little as it settles.
        const k = 1 / Math.sqrt(clamp(size, 0.25, 4));
        const hit = (tt, s) => {
          const f0 = rand(1500, 2300) * k;
          this.burst(out, tt, 0.005, 0.55 * s, 'highpass', 3200, 0.7);
          this.modes(out, tt, [[f0, 0.011, 0.3 * s], [f0 * rand(1.45, 1.62), 0.008, 0.2 * s], [f0 * rand(2.2, 2.55), 0.006, 0.13 * s],
            [f0 * rand(3.1, 3.6), 0.004, 0.08 * s], [rand(420, 600) * k, 0.016, 0.22 * s]]);
        };
        hit(t, 1);
        let tt = t, s = 1;
        const n = Math.random() < 0.8 ? Math.floor(rand(1, 4)) : 0;
        for (let i = 0; i < n; i++) { tt += rand(0.035, 0.08) * (1 + i * 0.3); s *= rand(0.3, 0.55); hit(tt, s); }
        for (let i = 0; i < 4; i++) this.burst(out, t + rand(0.01, 0.12), 0.004, rand(0.02, 0.05), 'bandpass', rand(3000, 6000), 2); // grit
        break;
      }
      case 'thud': {
        // recorded: small stones and dirt for little things, a heavy rock impact for big ones
        const key = size > 0.7 && this.samples.thudL ? 'thudL' : 'thudS';
        if (this.sample(key, out, t, { rate: clamp(Math.pow(0.6 / size, 0.3), 0.75, 1.3) * rand(0.95, 1.05), gain: 0.85, fade: 0.2 })) break;
        // knocking on something too heavy to ring: low, dead modes and a gritty tail
        const k = 1 / Math.sqrt(clamp(size, 0.25, 4));
        this.modes(out, t, [[rand(110, 150) * k, 0.045, 0.5], [rand(260, 330) * k, 0.025, 0.25], [rand(800, 1000) * k, 0.008, 0.14]]);
        this.burst(out, t, 0.07, 0.3, 'lowpass', 600, 0.8, null, this.pink);
        for (let i = 0; i < 6; i++) this.burst(out, t + rand(0.01, 0.2), 0.005, rand(0.02, 0.06), 'bandpass', rand(2500, 5500), 2);
        break;
      }
      case 'scrape': {
        // grit grinding as a stone is levered over, ending in a knock as it rolls onto its side
        const d = 0.25 + size * 0.2, k = 1 / Math.sqrt(clamp(size, 0.25, 4));
        if (this.samples.rocks) {
          // the rattle of the stones it was bedded among, under a low grind
          this.burst(out, t, d, 0.07, 'bandpass', 700, 1.2, 1600, this.pink);
          for (let i = 0; i < 10; i++) this.burst(out, t + Math.random() * d, rand(0.003, 0.009), rand(0.02, 0.06), 'bandpass', rand(1500, 5200), rand(2, 4));
          this.knock(out, t + d * 0.6, size, 0.45, 0.55);
          break;
        }
        for (let i = 0; i < 26; i++) this.burst(out, t + Math.random() * d, rand(0.003, 0.009), rand(0.03, 0.1), 'bandpass', rand(1500, 5200), rand(2, 4));
        this.burst(out, t, d, 0.07, 'bandpass', 700, 1.2, 1600, this.pink);
        this.modes(out, t + d, [[rand(300, 420) * k, 0.03, 0.25], [rand(900, 1200) * k, 0.01, 0.15]]);
        this.burst(out, t + d, 0.006, 0.2, 'highpass', 2500, 0.7);
        break;
      }
      case 'plunk': {
        // a stone into deep water: the big cavity's low bloop climbing as it collapses, then a boil of bubbles
        this.bub(out, t + 0.01, rand(200, 280) / Math.sqrt(size), 0.5, 0.5);
        this.burst(out, t, 0.1, 0.22, 'bandpass', 1100, 0.8, 400, this.pink);
        for (let i = 0; i < 9; i++) this.bub(out, t + rand(0.06, 0.6), rand(400, 1600), rand(0.04, 0.12), rand(0.1, 0.25));
        break;
      }
      case 'rustle': {
        const ctx2 = ctx; const s = ctx2.createBufferSource(); s.buffer = this.white;
        const f = ctx2.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 3200; f.Q.value = 0.5;
        const hp = ctx2.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1200;
        const g = ctx2.createGain(); g.gain.setValueAtTime(0.0001, t);
        const dur = 1.2 * size + 0.4;
        for (let i = 0; i < 24; i++) { const tt = t + (i / 24) * dur; g.gain.linearRampToValueAtTime(rand(0.05, 0.4) * (1 - i / 24) * size, tt); }
        g.gain.linearRampToValueAtTime(0.0001, t + dur + 0.1);
        s.connect(hp).connect(f).connect(g).connect(out); s.start(t, Math.random()); s.stop(t + dur + 0.2);
        break;
      }
      case 'chime': {
        const scale = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.5];
        const base = Math.floor(rand(0, 4));
        [0, 2, 4].forEach((k, i) => { const f = scale[(base + k) % scale.length]; const tt = t + i * 0.07; this.tone(out, 'sine', f, f, tt, 1.6, 0.12, 0.004); this.tone(out, 'sine', f * 2, f * 2, tt, 0.6, 0.03, 0.004); });
        break;
      }
      case 'pop': this.tone(out, 'sine', 500, 900, t, 0.06, 0.15); break;
      case 'hopper': for (let i = 0; i < 10; i++) this.burst(out, t + i * 0.035, 0.012, 0.2, 'bandpass', 6500, 4); break;
      case 'frogeep': if (!this.sample('frogEep', out, t, { rate: rand(0.92, 1.1), gain: 0.8, fade: 0.1 })) this.tone(out, 'sine', 1400, 2600, t, 0.07, 0.15); break;
      case 'chorusfrog': {
        if (this.sample('frogTrill', out, t, { rate: rand(0.94, 1.08), gain: 0.7, fade: 0.3 })) break;
        const n = 14; const f0 = rand(1900, 2300);
        for (let i = 0; i < n; i++) this.burst(out, t + i * 0.035, 0.02, 0.25, 'bandpass', f0 + i * 60, 6);
        break;
      }
      case 'raven': {
        if (this.sample('raven', out, t, { rate: rand(0.95, 1.05), gain: 0.7, fade: 0.25 })) { this.heard('raven'); break; }
        const n = Math.random() < 0.5 ? 2 : 3;
        for (let i = 0; i < n; i++) {
          const tt = t + i * rand(0.38, 0.5);
          const o1 = ctx.createOscillator(); o1.type = 'sawtooth';
          const f0 = rand(280, 340); o1.frequency.setValueAtTime(f0, tt); o1.frequency.linearRampToValueAtTime(f0 * 0.82, tt + 0.3);
          const ws = ctx.createWaveShaper(); ws.curve = this.distCurve(30);
          const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1100; bp.Q.value = 2;
          const bp2 = ctx.createBiquadFilter(); bp2.type = 'peaking'; bp2.frequency.value = 700; bp2.gain.value = 8;
          const g = ctx.createGain(); this.env(g.gain, tt, 0.03, 0.35, 0.28);
          o1.connect(ws).connect(bp).connect(bp2).connect(g).connect(out); o1.start(tt); o1.stop(tt + 0.4);
        }
        this.heard('raven');
        break;
      }
      case 'hawk': {
        // the red-tail's long, hoarse scream, falling away
        if (!this.sample('hawk', out, t, { rate: rand(0.96, 1.04), gain: 0.8, fade: 0.3 })) {
          const o1 = ctx.createOscillator(); o1.type = 'sawtooth';
          o1.frequency.setValueAtTime(3000, t); o1.frequency.exponentialRampToValueAtTime(1900, t + 1.6);
          const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2600; bp.Q.value = 1.2;
          const g = ctx.createGain(); this.env(g.gain, t, 0.08, 0.16, 1.6);
          o1.connect(bp).connect(g).connect(out); o1.start(t); o1.stop(t + 1.8);
          this.burst(out, t, 1.6, 0.08, 'bandpass', 2600, 1.5, 1900);
        }
        this.heard('hawk');
        break;
      }
      case 'rattle': {
        // a kingfisher's dry, wooden rattle
        const n = Math.floor(rand(14, 22));
        for (let i = 0; i < n; i++) this.burst(out, t + i * rand(0.038, 0.046), 0.018, 0.22 * (1 - i / n * 0.4), 'bandpass', rand(2900, 3500), 4);
        break;
      }
      case 'toad': {
        // Woodhouse's toad: a nasal, buzzing "waaah" a second or two long
        const d = rand(1.2, 2.0), f0 = rand(210, 250);
        const o1 = ctx.createOscillator(); o1.type = 'sawtooth';
        o1.frequency.setValueAtTime(f0 * 0.9, t); o1.frequency.linearRampToValueAtTime(f0, t + 0.2); o1.frequency.linearRampToValueAtTime(f0 * 0.85, t + d);
        const am = ctx.createOscillator(); am.frequency.value = rand(28, 36); const ag = ctx.createGain(); ag.gain.value = 0.5;
        const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1300; bp.Q.value = 1.6;
        const trem = ctx.createGain(); trem.gain.value = 0.5; am.connect(ag).connect(trem.gain);
        const g = ctx.createGain(); this.env(g.gain, t, 0.12, 0.3, d);
        o1.connect(bp).connect(trem).connect(g).connect(out); o1.start(t); am.start(t); o1.stop(t + d + 0.2); am.stop(t + d + 0.2);
        break;
      }
      case 'heron': {
        const o1 = ctx.createOscillator(); o1.type = 'sawtooth';
        o1.frequency.setValueAtTime(190, t); o1.frequency.linearRampToValueAtTime(130, t + 0.55);
        const ws = ctx.createWaveShaper(); ws.curve = this.distCurve(60);
        const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 650; bp.Q.value = 1.5;
        const g = ctx.createGain(); this.env(g.gain, t, 0.04, 0.4, 0.55);
        o1.connect(ws).connect(bp).connect(g).connect(out); o1.start(t); o1.stop(t + 0.7);
        this.burst(out, t, 0.6, 0.15, 'bandpass', 500, 0.8); // wing whoosh
        break;
      }
      case 'whistle': {
        // player's bird call: a whistled note and a lower answer to it
        if (this.samples.whistle) {
          const r = rand(0.97, 1.06);
          this.sample('whistle', out, t, { rate: r, gain: 0.8, fade: 0.1 });
          this.sample('whistle', out, t + 0.62, { rate: r * 0.82, gain: 0.7, fade: 0.1 });
          break;
        }
        this.tone(out, 'sine', 1900, 2050, t, 0.32, 0.18, 0.04);
        this.tone(out, 'sine', 1500, 1450, t + 0.42, 0.4, 0.16, 0.04);
        break;
      }
      case 'thunder': {
        const s = ctx.createBufferSource(); s.buffer = this.brown;
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(900, t); lp.frequency.exponentialRampToValueAtTime(70, t + 5);
        const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(1.0, t + 0.08 + Math.random() * 0.3);
        for (let i = 0; i < 6; i++) g.gain.exponentialRampToValueAtTime(rand(0.2, 0.9), t + 0.5 + i * 0.6);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 6);
        s.connect(lp).connect(g).connect(out); s.start(t, Math.random()); s.stop(t + 6.2);
        break;
      }
      case 'tick': this.burst(out, t, 0.02, 0.15, 'bandpass', 2400, 3); break;
      case 'stoke': {
        // fresh air into the fire: a soft whoosh, then a flurry of crackles (recorded, under a low whoosh)
        this.burst(out, t, 0.75, 0.32, 'lowpass', 260, 0.7, 1300, this.pink);
        if (this.sample('stoke', out, t + 0.12, { rate: rand(0.95, 1.05), gain: 0.75, fade: 0.5 })) break;
        for (let i = 0; i < 16; i++) this.burst(out, t + rand(0.05, 1.1), rand(0.004, 0.014), rand(0.08, 0.35), 'bandpass', rand(1500, 5200), rand(1.5, 4));
        break;
      }
      case 'page': {
        if (this.sample('page', out, t, { rate: rand(0.94, 1.06), gain: 0.55 })) break;
        // a dry paper leaf turning: lifted with a crinkle, fanning air as it swings, set down with a soft pat
        this.flutter(out, t, 0.42, 0.11, 2400, 0.8, 55);
        this.burst(out, t + 0.04, 0.3, 0.06, 'bandpass', 900, 0.7, 2600, this.pink);
        this.burst(out, t + 0.4, 0.05, 0.07, 'lowpass', 1600, 0.7, null, this.pink);
        break;
      }
      // the field guide's stages (timed to the CSS in style.css / Folio.setOpen)
      case 'bookShut': this.sample('folioOpen', out, t, { from: 0.62, rate: 0.92, gain: 0.65, fade: 0.3 }); break;
      case 'bookOpen': {
        if (this.sample('folioOpen', out, t, { gain: 0.7, fade: 0.3 })) break;
        // the cover lifts against a stiff old spine (a slow creak), swings over with the leaves fluttering in
        // its draught, and comes to rest flat on the far side with a soft whump of air
        this.creak(out, t, 0.36, 0.09, 520);
        this.burst(out, t + 0.04, 0.4, 0.035, 'bandpass', 420, 2, 650, this.pink);
        this.flutter(out, t + 0.24, 0.48, 0.1, 2800, 0.8, 60);
        this.burst(out, t + 0.3, 0.42, 0.07, 'bandpass', 700, 0.7, 1800, this.pink);
        this.modes(out, t + 0.78, [[rand(85, 100), 0.035, 0.3], [rand(190, 220), 0.018, 0.12]]);
        this.burst(out, t + 0.77, 0.14, 0.16, 'lowpass', 700, 0.7, 200, this.pink);
        this.flutter(out, t + 0.8, 0.16, 0.05, 3200, 1, 70);
        break;
      }
      case 'zip': for (let i = 0; i < 16; i++) this.burst(out, t + i * 0.021, 0.012, 0.16, 'bandpass', 2400 + i * 110, 6); break;
      default: break;
    }
  }

  // a species counts as 'heard' only if its call could actually be heard: not while muted, with Effects at 0,
  // or with the sound suspended
  heard(id) { if (this.onHeard && this.audible()) this.onHeard(id); }

  // (cached: the shaper copies the curve, so one array serves every call)
  distCurve(k) {
    const cache = this._dist || (this._dist = {});
    if (cache[k]) return cache[k];
    const n = 1024, c = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = i / n * 2 - 1; c[i] = (1 + k) * x / (1 + k * Math.abs(x)); }
    return (cache[k] = c);
  }

  // ---- songs (scheduled by update) ----
  canyonWren(x, y, z) {
    if (this.voice('wren', x, y, z, { ref: 30, roll: 0.8, gain: 0.55, wet: 0.7, rate: rand(0.95, 1.06) })) { this.heard('canyonwren'); return; }
    const sp = this.spatial(x, y, z, 30, 0.8);
    const out = this.out(sp.pan, 0.9 * sp.g, 0.7);
    const t0 = this.ctx.currentTime + 0.05;
    let tt = t0, f = rand(3600, 4000);
    const n = Math.floor(rand(11, 15));
    for (let i = 0; i < n; i++) {
      const k = i / n;
      const dur = 0.06 + k * 0.05;
      this.tone(out, 'sine', f, f * 0.93, tt, dur, 0.12 * (1 - k * 0.3), 0.01);
      tt += 0.11 - Math.sin(k * Math.PI) * 0.03 + k * 0.04;
      f *= 0.935;
    }
    // closing buzzy notes
    for (let i = 0; i < 2; i++) { this.tone(out, 'triangle', f * 1.1, f * 0.8, tt, 0.12, 0.07, 0.01); tt += 0.18; }
    this.heard('canyonwren');
  }
  chickadee(x, y, z) {
    if (this.voice('chickadee', x, y, z, { ref: 25, roll: 0.9, gain: 0.5, wet: 0.35, rate: rand(0.97, 1.1) })) { this.heard('chickadee'); return; }
    const sp = this.spatial(x, y, z, 25, 0.9);
    const out = this.out(sp.pan, 0.7 * sp.g, 0.35);
    const t = this.ctx.currentTime + 0.05;
    this.tone(out, 'sine', 3300, 3250, t, 0.28, 0.12, 0.02);
    this.tone(out, 'sine', 2750, 2700, t + 0.36, 0.17, 0.1, 0.02);
    this.tone(out, 'sine', 2750, 2700, t + 0.6, 0.17, 0.1, 0.02);
    this.heard('chickadee');
  }
  woodpecker(x, y, z) {
    // the recorded drum, a touch faster and brighter
    if (this.voice('woodpecker', x, y, z, { ref: 25, roll: 0.9, gain: 0.7, wet: 0.45, rate: rand(1.35, 1.6) })) { this.heard('woodpecker'); return; }
    const sp = this.spatial(x, y, z, 25, 0.9);
    const out = this.out(sp.pan, 0.8 * sp.g, 0.45);
    const t = this.ctx.currentTime + 0.05;
    const n = Math.floor(rand(14, 22));
    let tt = t;
    for (let i = 0; i < n; i++) { this.burst(out, tt, 0.02, 0.35 * (1 - i / n * 0.5), 'bandpass', 1300, 5); tt += 0.05 + i * 0.0025; }
    this.heard('woodpecker');
  }
  owl(x, y, z) {
    if (this.voice('owl', x, y, z, { ref: 40, roll: 0.7, gain: 1.0, wet: 0.6, rate: rand(0.97, 1.03), fade: 0.3 })) { this.heard('owl'); return; }
    const sp = this.spatial(x, y, z, 40, 0.7);
    const out = this.out(sp.pan, 0.9 * sp.g, 0.6);
    const t = this.ctx.currentTime + 0.05;
    const pattern = [[0, 0.35], [0.55, 0.16], [0.75, 0.22], [1.25, 0.4], [1.85, 0.4]];
    for (const [o, d] of pattern) this.tone(out, 'sine', 330, 300, t + o, d, 0.22, 0.06);
    this.heard('owl');
  }
  coyotes(x, y, z) {
    if (this.voice('coyote', x, y, z, { ref: 60, roll: 0.6, gain: 1.2, wet: 0.85, rate: rand(0.97, 1.05), fade: 1.2 })) { this.heard('coyote'); return; }
    const sp = this.spatial(x, y, z, 60, 0.6);
    const out = this.out(sp.pan, 0.55 * sp.g, 0.85, this.sfx, 6.5);
    const t0 = this.ctx.currentTime + 0.05;
    for (let v = 0; v < 3; v++) {
      let t = t0 + v * rand(0.3, 1.2);
      for (let i = 0; i < 4; i++) {
        const o = this.ctx.createOscillator(); o.type = 'triangle';
        const f0 = rand(500, 750);
        o.frequency.setValueAtTime(f0, t); o.frequency.linearRampToValueAtTime(f0 * rand(1.5, 2.0), t + 0.25); o.frequency.linearRampToValueAtTime(f0 * 0.9, t + 0.6);
        const vib = this.ctx.createOscillator(); vib.frequency.value = rand(5, 8); const vg = this.ctx.createGain(); vg.gain.value = 25;
        vib.connect(vg).connect(o.frequency);
        const g = this.ctx.createGain(); this.env(g.gain, t, 0.05, 0.08, 0.55);
        o.connect(g).connect(out); o.start(t); vib.start(t); o.stop(t + 0.7); vib.stop(t + 0.7);
        t += rand(0.5, 0.9);
      }
    }
    this.heard('coyote');
  }
  // a bull elk bugling across the valley in the autumn rut: a rising whistle that holds, breaks, then a few grunts
  elk(x, y, z) {
    const sp = this.spatial(x, y, z, 70, 0.6);
    const out = this.out(sp.pan, 0.5 * sp.g, 0.85, this.sfx, 6.0);
    const ctx = this.ctx, t = ctx.currentTime + 0.05, top = rand(1300, 1600);
    for (const [k, a] of [[1, 0.16], [2, 0.04], [0.5, 0.05]]) {
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(330 * k, t); o.frequency.exponentialRampToValueAtTime(top * k, t + 0.9);
      o.frequency.setValueAtTime(top * k, t + 2.0); o.frequency.exponentialRampToValueAtTime(top * 0.55 * k, t + 2.6);
      const vib = ctx.createOscillator(); vib.frequency.value = 6; const vg = ctx.createGain(); vg.gain.value = 14 * k; vib.connect(vg).connect(o.frequency);
      const g = ctx.createGain(); this.env(g.gain, t, 0.5, a, 2.2);
      o.connect(g).connect(out); o.start(t); vib.start(t); o.stop(t + 2.9); vib.stop(t + 2.9);
    }
    this.burst(out, t, 2.4, 0.03, 'bandpass', 1400, 1.2, 900, this.pink); // breath through the whistle
    for (let i = 0; i < 3; i++) {
      const tt = t + 3.0 + i * rand(0.45, 0.6);
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(rand(95, 120), tt); o.frequency.linearRampToValueAtTime(70, tt + 0.25);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 500;
      const g = ctx.createGain(); this.env(g.gain, tt, 0.02, 0.25, 0.25);
      o.connect(lp).connect(g).connect(out); o.start(tt); o.stop(tt + 0.35);
    }
    this.heard('elk');
  }
  // The steady little sounds (cricket chirps, rain drips, fire crackles) come many times a second, so rather
  // than build a fresh node graph for each one they play on a few persistent voices, round robin, whose
  // envelopes are re-scheduled each time.
  voiceChain(src, pan, wet, bus) {
    const ctx = this.ctx;
    const g = ctx.createGain(); g.gain.value = 0;
    const p = ctx.createStereoPanner(); p.pan.value = pan;
    const w = ctx.createGain(); w.gain.value = wet;
    src.connect(g).connect(p).connect(bus); p.connect(w).connect(this.reverb);
    return { g, p };
  }
  // one cricket's chirp: three short pulses on its own always-running oscillator
  cricket(c, gain, rate) {
    const ctx = this.ctx;
    if (!c.v) {
      const o = ctx.createOscillator(); o.frequency.value = 4300; o.start();
      c.v = this.voiceChain(o, c.pan, 0.2, this.ambBus); c.v.o = o;
    }
    const t = ctx.currentTime + 0.02, f = rand(4100, 4500), peak = Math.max(fin(0.05 * gain), 0.0002), gp = c.v.g.gain;
    c.v.o.frequency.setValueAtTime(f, t);
    gp.cancelScheduledValues(t);
    let tp = t;
    for (let i = 0; i < 3; i++) {
      tp = t + i * 0.045 * rate;
      gp.setValueAtTime(0.0001, tp); gp.exponentialRampToValueAtTime(peak, tp + 0.003); gp.exponentialRampToValueAtTime(0.0001, tp + 0.028);
    }
    gp.setValueAtTime(0, tp + 0.03);
  }
  // a raindrop on the water: a tiny bubble whose pitch flicks up
  bubble(pan, gain) {
    const ctx = this.ctx;
    if (!this.drips) {
      this.drips = Array.from({ length: 8 }, () => {
        const o = ctx.createOscillator(); o.start();
        const v = this.voiceChain(o, 0, 0.1, this.ambBus); v.o = o;
        return v;
      });
      this.dripI = 0;
    }
    const v = this.drips[this.dripI++ % this.drips.length];
    const t = ctx.currentTime + 0.01, f = rand(350, 1300), dur = rand(0.02, 0.07);
    const peak = Math.max(fin(rand(0.15, 0.4) * gain), 0.0002), gp = v.g.gain, fp = v.o.frequency;
    v.p.pan.setValueAtTime(clamp(fin(pan), -1, 1), t);
    fp.cancelScheduledValues(t); fp.setValueAtTime(f, t); fp.exponentialRampToValueAtTime(f * rand(1.4, 2.6), t + dur);
    gp.cancelScheduledValues(t);
    gp.setValueAtTime(0.0001, t); gp.exponentialRampToValueAtTime(peak, t + 0.002); gp.exponentialRampToValueAtTime(0.0001, t + 0.002 + dur);
    gp.setValueAtTime(0, t + 0.004 + dur);
  }
  // one burst of filtered noise on a pooled crackle voice (a looping noise source -> filter -> gain)
  crackle(pan, t, dur, peak, type, freq, q) {
    const ctx = this.ctx;
    if (!this.crackles) {
      this.crackles = Array.from({ length: 5 }, () => {
        const s = this.noiseSrc(this.white, rand(0.9, 1.1));
        const f = ctx.createBiquadFilter();
        const v = this.voiceChain(f, 0, 0.12, this.sfx);
        s.connect(f); v.f = f;
        return v;
      });
      this.crackleI = 0;
    }
    const v = this.crackles[this.crackleI++ % this.crackles.length];
    if (v.f.type !== type) v.f.type = type;
    v.f.frequency.setValueAtTime(freq, t); v.f.Q.setValueAtTime(q, t);
    v.p.pan.setValueAtTime(clamp(fin(pan), -1, 1), t);
    const gp = v.g.gain, a = Math.min(0.004, dur * 0.2), pk = Math.max(fin(peak), 0.0002);
    gp.cancelScheduledValues(t);
    gp.setValueAtTime(0.0001, t); gp.exponentialRampToValueAtTime(pk, t + a); gp.exponentialRampToValueAtTime(0.0001, t + a + dur);
    gp.setValueAtTime(0, t + a + dur + 0.002);
  }

  // ---- campfire: a low roar with crackles and the odd pop, only while a camp is pitched (this.fire set by Camp) ----
  updateFire(dt, f) {
    const ctx = this.ctx, now = ctx.currentTime;
    if (!this.fireAmb) {
      if (!f) return;
      const s = this.noiseSrc(this.brown, 1);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 520; lp.Q.value = 0.6;
      const g = ctx.createGain(); g.gain.value = 0;
      const p = ctx.createStereoPanner();
      s.connect(lp).connect(g).connect(p).connect(this.ambBus);
      this.fireAmb = { g, p }; this.crackleAcc = 0;
    }
    const a = this.fireAmb;
    if (!f) { a.g.gain.setTargetAtTime(0, now, 0.3); return; }
    const sp = this.spatial(f.x, f.y, f.z, 3, 1.3);
    const fk = fin(f.k), sg = sp.g, span = sp.pan;
    this.tgt(a.g.gain, 0.16 * sg * fk, now, 0.2); this.tgt(a.p.pan, span, now, 0.2);
    if (!(sg * fk >= 0.01)) return;
    this.crackleAcc += dt * (5 + 8 * fk);
    while (this.crackleAcc > 1) {
      this.crackleAcc -= 1;
      const t = now + rand(0.01, 0.06), lvl = sg * Math.min(fk, 1.4), pan = span + rand(-0.15, 0.15);
      // the odd pop (a wood knot bursting) over the steady fine crackle
      if (Math.random() < 0.1) { this.crackle(pan, t, rand(0.01, 0.025), rand(0.3, 0.55) * lvl, 'bandpass', rand(700, 1400), 1.5); this.crackle(pan, t + 0.004, 0.006, 0.25 * lvl, 'highpass', 4000, 0.7); }
      else this.crackle(pan, t, rand(0.003, 0.012), rand(0.05, 0.25) * lvl, 'bandpass', rand(1800, 5200), rand(1.5, 4));
    }
  }

  // ---- ambience ----
  setupAmbience() {
    const ctx = this.ctx;
    const mk = (buf, type, freq, q, pan = 0, rate = 1, bus = this.ambBus) => {
      const s = this.noiseSrc(buf, rate);
      const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
      const g = ctx.createGain(); g.gain.value = 0;
      const p = ctx.createStereoPanner(); p.pan.value = pan;
      s.connect(f).connect(g).connect(p).connect(bus);
      return { s, f, g, p };
    };
    this.amb = {
      rumble: mk(this.brown, 'lowpass', 380, 0.5, 0, 1, this.waterBus),
      babble: mk(this.pink, 'bandpass', 900, 0.6, 0, 1, this.waterBus),
      sparkle: mk(this.pink, 'bandpass', 2400, 1.0, 0, 1, this.waterBus),
      fall: mk(this.pink, 'lowpass', 2400, 0.4, 0, 1, this.waterBus),
      fallHi: mk(this.white, 'bandpass', 5000, 0.5, 0, 1, this.waterBus),
      wind: mk(this.pink, 'bandpass', 500, 0.8),
      leaves: mk(this.white, 'highpass', 3800, 0.5),
      rain: mk(this.white, 'bandpass', 3000, 0.4),
      rainLow: mk(this.pink, 'lowpass', 800, 0.5),
    };
    // babble modulator
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.37; const lg = ctx.createGain(); lg.gain.value = 250;
    lfo.connect(lg).connect(this.amb.babble.f.frequency); lfo.start();
    const lfo2 = ctx.createOscillator(); lfo2.frequency.value = 0.11; const lg2 = ctx.createGain(); lg2.gain.value = 200;
    lfo2.connect(lg2).connect(this.amb.wind.f.frequency); lfo2.start();
    // running water, rendered once into loops of different lengths so their repeats never line up:
    // the brook's gurgle, the glassy chatter over the riffles, and the deep boil under the falls
    let delay = 50;
    const loop = (o) => {
      const g = ctx.createGain(); g.gain.value = 0;
      const p = ctx.createStereoPanner();
      g.connect(p).connect(this.waterBus);
      const n = { g, p, w: 1, wT: 1 };
      // rendering takes a moment (elsewhere: it is a worker's job), so each loop fades in when it's ready
      setTimeout(async () => {
        const { left, right } = await job('bubbles', bubbleLoop, { sr: this.sr, ...o });
        if (this.ctx !== ctx) return;
        const buf = ctx.createBuffer(2, left.length, this.sr);
        buf.copyToChannel(left, 0); buf.copyToChannel(right, 1);
        const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true;
        s.playbackRate.value = rand(0.97, 1.03); s.connect(g); s.start();
      }, delay);
      delay += 350; // one at a time, so no single frame takes the whole hit where there is no worker
      return n;
    };
    this.amb.brook = loop({ secs: 10.3, rate: 20, fLo: 260, fHi: 1700, cluster: 6, xi: 0.12 });
    this.amb.riffle = loop({ secs: 7.1, rate: 30, fLo: 850, fHi: 3400, cluster: 3, xi: 0.08 });
    this.amb.plunge = loop({ secs: 8.7, rate: 28, fLo: 130, fHi: 800, cluster: 5, xi: 0.15 });
    // the recorded creek, under all of it: the two takes crossfaded end to end, each a touch off-pitch
    {
      const g = ctx.createGain(); g.gain.value = 0;
      const p = ctx.createStereoPanner();
      g.connect(p).connect(this.waterBus);
      this.amb.bed = { g, p, w: 1, wT: 1, next: 0, take: 0 };
    }
    this.swells = [this.amb.brook, this.amb.riffle, this.amb.plunge, this.amb.bed];
    // equal-power crossfade ramps for the creek takes (the param copies them, so they're made once)
    const N = 32;
    this.xfUp = new Float32Array(N); this.xfDn = new Float32Array(N);
    for (let i = 0; i < N; i++) { this.xfUp[i] = Math.sin(i / (N - 1) * Math.PI / 2); this.xfDn[i] = Math.cos(i / (N - 1) * Math.PI / 2); }
    this.cricketAcc = 0; this.dripAcc = 0;
    // (the chickadee waits a while: a 'heard' card shouldn't pop up the moment you arrive)
    this.next = { wren: rand(6, 20), chick: rand(45, 120), wood: rand(20, 50), owl: rand(10, 40), coyote: rand(40, 120), elk: rand(30, 90), thunder: rand(15, 40) };
    this.crickets = Array.from({ length: 5 }, () => ({ pan: rand(-0.9, 0.9), gain: rand(0.25, 0.7), period: rand(0.45, 0.7), acc: Math.random() }));
  }

  // keep the creek recording going: start the next take a crossfade before the current one ends
  updateBed() {
    const b = this.amb.bed, set = this.samples && this.samples.creek;
    if (!set) return;
    const ctx = this.ctx, now = ctx.currentTime;
    if (b.next === 0) b.next = now + 0.1;
    if (now < b.next - 1) return;
    const sm = set[b.take++ % set.length], rate = rand(0.95, 1.04);
    const from = 0.15, len = (sm.buffer.duration - 0.3) / rate;
    // after a long stall (a hitch, a backgrounded tab) the planned start can already be in the past, and curves
    // scheduled there would overlap: start the take from now instead
    const t = Math.max(b.next, now + 0.05), X = Math.min(2.5, len / 3);
    if (!(len > 0.5)) { b.next = now + 1; return; }
    const s = ctx.createBufferSource(); s.buffer = sm.buffer; s.playbackRate.value = rate;
    const g = ctx.createGain(); g.gain.value = 0;
    try {
      // equal-power ramps, so the swap doesn't dip
      g.gain.setValueCurveAtTime(this.xfUp, t, X); g.gain.setValueCurveAtTime(this.xfDn, t + len - X, X);
      s.connect(g).connect(b.g); s.start(t, from, len * rate);
    } catch (e) {
      try { s.disconnect(); g.disconnect(); } catch {}
      b.next = now + 1; // try again in a moment
      return;
    }
    b.next = t + len - X;
  }

  // ---- music: recorded Native American flute, a few pieces shuffled, with long quiet spells between ----
  // Streamed through an <audio> element (no decoding whole tracks up front) into the music bus.
  setupMusic() {
    const ctx = this.ctx;
    const base = `${import.meta.env.BASE_URL}audio/music/`;
    this.titles = {
      northern: 'Northern', 'taos-traditional-song': 'Taos Traditional Song', 'taos-traditional-song-2': 'Taos Traditional Song II',
      'taos-round-dance': 'Taos Round Dance', 'the-eagles-bed': 'The Eagle\'s Bed', 'crow-traditional-song': 'Crow Traditional Song',
      'i-need-thee-every-hour': 'I Need Thee Every Hour', 'taos-moonlight-song': 'Taos Moonlight Song',
    };
    this.tracks = Object.keys(this.titles).map((n) => `${base}${n}.mp3`);
    this.bag = []; this.lastTrack = -1;
    const el = this.trackEl = new Audio();
    el.preload = 'auto';
    this.trackGain = ctx.createGain(); this.trackGain.gain.value = 0;
    ctx.createMediaElementSource(el).connect(this.trackGain).connect(this.musicBus);
    el.addEventListener('ended', () => { this.trackOn = false; this.musicT = rand(25, 55); });
    el.addEventListener('playing', () => { this.musicErrors = 0; });
    el.addEventListener('error', () => this.trackFailed());
    this.musicErrors = 0; this.musicBlocked = false; this.playTok = 0;
    // this runs inside the click that started the sound, so priming the element here lets it play later
    // without one (mobile browsers otherwise refuse)
    el.src = this.nextTrack();
    el.play().then(() => { if (!this.trackOn) el.pause(); }).catch(() => {});
    this.trackOn = false;
    this.musicT = 8;
  }

  // the loaded piece couldn't be fetched or decoded: move the playlist on to the next one rather than retry it.
  // If every piece fails in a row (offline, say), rest a few minutes before trying again.
  trackFailed() {
    const wasOn = this.trackOn;
    this.trackOn = false;
    this.musicErrors++;
    if (this.musicErrors >= this.tracks.length) {
      if (this.musicErrors === this.tracks.length) console.warn('[audio] no music track would load; trying again later');
      this.musicErrors = 0;
      this.musicT = 300;
      return;
    }
    this.trackEl.src = this.nextTrack();
    if (wasOn) this.musicT = 1.5; // it was meant to be playing: start the next one shortly
  }

  // shuffled without repeats until all have played, and never the same piece twice running
  nextTrack() {
    if (!this.bag.length) {
      this.bag = this.tracks.map((_, i) => i).sort(() => Math.random() - 0.5);
      if (this.bag[this.bag.length - 1] === this.lastTrack) this.bag.unshift(this.bag.pop());
    }
    this.lastTrack = this.bag.pop();
    return this.tracks[this.lastTrack];
  }

  // play the element. An autoplay refusal leaves the track waiting for the first gesture (see armUnlock); a play
  // interrupted by a pause or a new source is ignored; a broken file is handled by the element's error event.
  playTrack() {
    const tok = ++this.playTok;
    this.trackEl.play().then(() => { if (this.musicBlocked) { this.musicBlocked = false; this.disarmUnlock(); } }, (e) => {
      if (tok !== this.playTok || (e && e.name === 'AbortError')) return;
      this.trackOn = false;
      if (e && e.name === 'NotAllowedError') { this.musicBlocked = true; this.musicT = 10; this.armUnlock(); }
      else this.musicT = Math.max(this.musicT, 2);
    });
  }

  updateMusic(dt) {
    const now = this.ctx.currentTime, el = this.trackEl;
    this.musicBus.gain.setTargetAtTime(this.musicOn ? fin(this.musicVolume) * 1.8 : 0, now, this.musicOn ? 0.15 : MUSIC_FADE_TC);
    if (!this.musicOn) {
      // fade out, then pause where it was so it picks up from there (only once the fade is inaudible)
      this.offT = (this.offT ?? 0) + dt;
      if (this.trackOn && !el.paused && this.offT > MUSIC_PAUSE_AFTER) el.pause();
      return;
    }
    this.offT = 0;
    if (this.trackOn) {
      if (el.paused && !this.musicBlocked) this.playTrack();
      return;
    }
    this.musicT -= dt;
    if (this.musicT < 0) {
      if (!el.paused) el.pause();
      if (el.currentTime > 0.5 || el.ended) el.src = this.nextTrack();
      this.startTrack(3);
    }
  }

  // begin the loaded piece from the top, fading in over `fade` seconds
  startTrack(fade) {
    const now = this.ctx.currentTime, el = this.trackEl;
    try { el.currentTime = 0; } catch {}
    this.trackOn = true;
    this.trackGain.gain.cancelScheduledValues(now);
    this.trackGain.gain.setValueAtTime(0, now);
    this.trackGain.gain.linearRampToValueAtTime(1.4, now + fade);
    this.playTrack();
  }

  // jump to the next piece now, whether one is playing or we're in a quiet spell. Returns its title.
  skipTrack() {
    if (!this.ready) return null;
    const el = this.trackEl;
    el.pause();
    el.src = this.nextTrack();
    this.musicErrors = 0;
    this.startTrack(1.2);
    this.offT = 0;
    return this.titles[Object.keys(this.titles)[this.lastTrack]];
  }

  // seconds of audio since the last update. The audio timers (calls, crickets, drips, crackles, the music's
  // quiet spells) count these rather than the frame's dt, which the game clamps on slow frames: on a 10 fps
  // device they'd otherwise run at half speed. While the context is suspended nothing can be heard, so they
  // hold; with no usable clock at all, fall back to the frame's dt.
  audioDt(dt, now) {
    const last = this.lastT;
    this.lastT = now;
    if (this.ctx.state !== 'running') return 0;
    if (last === null || !Number.isFinite(now)) return clamp(fin(dt), 0, 0.5);
    const d = now - last;
    return Number.isFinite(d) && d >= 0 ? Math.min(d, 0.5) : clamp(fin(dt), 0, 0.5);
  }

  // move a level (and pan) toward its target; non-finite values are skipped, so a NaN from the world can never
  // reach an AudioParam
  set(n, v, pan, now) {
    if (Number.isFinite(v)) n.g.gain.setTargetAtTime(v, now, 0.25);
    if (pan !== undefined && Number.isFinite(pan)) n.p.pan.setTargetAtTime(clamp(pan, -1, 1), now, 0.25);
  }

  update(frameDt, st) {
    if (!this.ready) return;
    const ctx = this.ctx, now = ctx.currentTime;
    const dt = this.audioDt(frameDt, now);
    this.sweepOuts(now);
    const L = this.listener;
    L.x = st.camPos.x; L.y = st.camPos.y; L.z = st.camPos.z;
    L.rx = st.right.x; L.rz = st.right.z;
    // focus point drives "what you hear" more than camera height
    const fx = st.focus.x, fz = st.focus.z;
    const zoom = st.zoom; // camera distance
    const hearX = lerp(fx, L.x, 0.3), hearZ = lerp(fz, L.z, 0.3);
    const lat = Math.abs(lateral(hearX, hearZ));
    const hw = streamHalfW(hearZ);
    const dStream = Math.max(0, lat - hw * 0.6);
    const heightAbove = Math.max(0, L.y - waterLevel(hearZ));
    const distEff = Math.hypot(dStream, heightAbove * 0.5);
    const near = 1 / Math.pow(1 + distEff / 7, 1.4);
    const sx = streamCenter(hearZ);
    const panStream = clamp(((sx - L.x) * L.rx + (hearZ - L.z) * L.rz) / Math.max(1, Math.hypot(sx - L.x, hearZ - L.z)) * 0.6, -0.8, 0.8);
    const a = this.amb;
    const turb = st.turb ?? 0.3;
    // slow swells, so the creek breathes rather than drones
    for (const n of this.swells) {
      if (Math.random() < dt * 0.4) n.wT = rand(0.65, 1.25);
      n.w += (n.wT - n.w) * Math.min(1, dt * 0.8);
    }
    this.set(a.rumble, 0.1 * near + 0.02, panStream * 0.5, now);
    const rec = this.samples && this.samples.creek ? 1 : 0;
    this.set(a.babble, 0.1 * near * (0.6 + turb) * (1 - rec * 0.45), panStream, now);
    this.set(a.sparkle, 0.018 * near * (0.5 + turb), panStream, now);
    this.set(a.brook, 0.36 * near * (0.7 + turb * 0.6) * a.brook.w * (1 - rec * 0.35), panStream, now);
    this.set(a.bed, 0.45 * near * (0.75 + turb * 0.5) * (0.8 + a.bed.w * 0.2), panStream * 0.7, now);
    this.updateBed();
    this.set(a.riffle, 0.3 * near * (0.25 + turb) * a.riffle.w, panStream * 0.8, now);
    // waterfall point source
    const wf = this.spatial(streamCenter(WF_Z + 0.8), waterLevel(WF_Z + 0.8), WF_Z + 0.8, 10, 1.3);
    this.set(a.fall, 0.2 * wf.g, wf.pan, now); this.set(a.fallHi, 0.04 * wf.g, wf.pan, now);
    this.set(a.plunge, 0.38 * wf.g * a.plunge.w, wf.pan, now);
    // wind
    const wind = st.wind;
    const alt = smoothstep(10, 120, zoom);
    this.set(a.wind, (0.06 + wind * 0.25) * (0.5 + alt * 0.8 + st.gust * 0.6), 0, now);
    const bio = bioAt(fx, fz);
    this.set(a.leaves, (0.015 + bio.forest * 0.06) * (0.3 + st.gust * 1.4) * wind * (st.season < 1.6 ? 1 : 0.2), 0, now);
    // rain
    this.set(a.rain, st.rain * 0.22, 0, now); this.set(a.rainLow, st.rain * 0.3, 0, now);

    // rain drips on water
    if (st.rain > 0.1) { this.dripAcc += dt * fin(st.rain) * 25; while (this.dripAcc > 1) { this.dripAcc -= 1; this.bubble(rand(-0.9, 0.9), 0.05 * st.rain); } }
    this.updateFire(dt, this.fire);

    const day = 1 - st.night;
    const winter = st.season > 1.6;
    // crickets at night (not in winter)
    if (st.night > 0.3 && !winter && st.rain < 0.5) {
      for (const c of this.crickets) {
        c.acc += dt / c.period;
        if (c.acc > 1) { c.acc -= 1; this.cricket(c, c.gain * 0.25 * st.night, 1); }
      }
    }
    // birds & night calls
    const nx = this.next;
    for (const key in nx) nx[key] -= dt;
    const L2 = st.focus;
    // (the birds' gaps are stretched by 1 / 0.3: 40% fewer calls, then half as many again)
    if (nx.wren < 0) { nx.wren = rand(25, 70) / 0.3; if (day > 0.6 && st.rain < 0.4) this.canyonWren(L2.x + rand(40, 70), L2.y + rand(15, 35), L2.z + rand(-40, 40)); }
    if (nx.chick < 0) { nx.chick = rand(15, 45) / 0.3; if (day > 0.6 && st.rain < 0.4) this.chickadee(L2.x - rand(15, 40), L2.y + 6, L2.z + rand(-30, 30)); }
    if (nx.wood < 0) { nx.wood = rand(40, 100) / 0.3; if (day > 0.6) this.woodpecker(L2.x - rand(20, 50), L2.y + 8, L2.z + rand(-40, 40)); }
    if (nx.owl < 0) { nx.owl = rand(30, 80) / 0.3; if (st.night > 0.6) this.owl(L2.x - rand(30, 60), L2.y + 15, L2.z + rand(-50, 50)); }
    // elk bugle only in the autumn rut, from dusk through the night to dawn
    if (nx.elk < 0) { nx.elk = rand(80, 180); if (st.season > 0.6 && st.season < 1.4 && st.night > 0.25) this.elk(L2.x - rand(50, 110), L2.y + 20, L2.z + rand(-80, 80)); }
    if (nx.coyote < 0) { nx.coyote = rand(90, 220); if (st.night > 0.7) this.coyotes(L2.x + rand(60, 140), L2.y + 30, L2.z + rand(-100, 100)); }
    if (nx.thunder < 0) { nx.thunder = rand(18, 45); if (st.rain > 0.6) { this.play('thunder', { gain: 0.8, wet: 0.5 }); if (st.onThunder) st.onThunder(); } }

    this.updateMusic(dt);
  }
}
