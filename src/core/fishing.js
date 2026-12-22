// Fly fishing. You are the angler: the rod comes up from the lower edge of your view and the line goes out from its tip.
//  Cast    hold on the water: the line works back and forth overhead while a bead runs out across the water to the ring
//          under your pointer. Let go once it is there. Early falls short; much too late slaps down and puts fish off.
//  Drift   the fly rides the current. Where the line runs faster than the fly it bellies downstream and drags it, and
//          trout won't have a dragging fly: tap to mend (flip the belly back upstream). A streamer is swum home instead,
//          a tap at a time.
//  Fish    a trout that notices turns, comes up under the fly and hangs there looking, then takes it or turns away.
//          Four flies suit different hours, seasons, depths and fish (core/angling.js has the rules).
//  Strike  a ring, a splash, the rod tip pulled down: press at once (a press a moment early counts too).
//  Fight   hold to wind; let up when the rod bends hard; lean the rod away from a run to turn it. It comes to the net by
//          itself when it is done, is held up in the hoop for a moment, and goes back.
// The alpine tarn fishes too: its trout are borrowed from the creek for the length of a rise, taken off the line and swum
// back home afterwards (they only ever live in the creek's Fishes, which knows nothing of the tarn).
// Esc puts the rod away; the field guide being open holds everything still; moving off (a flight to a place, a long
// jump) or the season turning lets the line slip and the fish go free.
import * as THREE from 'three';
import { loadJSON } from './storage.js';
import { U } from './env.js';
import { flowAt, waterLevel, waterDepthAt, isWater, groundAt, lateral, streamCenter, streamHalfW, streamSlope, LAKE, VIEW, WF_Z, inLake } from '../world/shape.js';
import { splashFx } from '../fx/particles.js';
import { Tackle } from '../fx/tackle.js';
import { clamp, lerp, smoothstep } from '../noise.js';
import {
  REACH, NEAR, FLIES, flyById, nextFly, kindOf, appeal, hatch, readWater, noticeRange, takeChance, STRIKE, newLoad, stepLoad, castQuality,
  newFight, stepFight, LEAP, nth,
} from './angling.js';

const ROD = 2.6;       // rod length, m
const TAP = 220;       // ms: a shorter press is a tap (a mend, a strip), a longer one loads the rod
const EARLY = 450;     // ms: a press this long before the take still sets the hook
const JUMP = 15;       // m: the angler moving this far in one frame lets the line slip
const STROKE = 0.42;   // s for the line to go once over your head while you load
const SHOW = 3.6;      // s a landed fish is held up
const VIEW_D = 7;      // m: how close in the view comes to fish

// ---- the water: the creek, or the tarn ----
const nearTarn = (x, z, pad = 6) => Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE.r + pad;
const wet = (x, z, m = 0) => isWater(x, z, m) || inLake(x, z, m);
const level = (x, z) => (nearTarn(x, z) ? LAKE.y : waterLevel(z));
const angle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler();

// the fish's swimming wave, set after Fishes has set its hooked thrash (Fishing updates after Fishes each frame)
function swimAs(f, amp, freq, dt) { f.amp = amp; f.phase += (freq - 22) * dt; }

export class Fishing {
  constructor(app) {
    this.app = app;
    this.on = false;
    this.state = 'idle';   // idle · cast · drift · take · fight · net (lifted out, held up, and put back)
    this.flyKind = flyById(app.ui.load('riffle.fly')).id;
    this.caught = parseInt(app.ui.load('riffle.catches') || '0', 10) || 0;
    this.best = loadJSON('riffle.bestCatch', {});
    this.tk = new Tackle(app);
    this.fly = { x: 0, y: 0, z: 0 };
    // the angler, in the frame of the view
    this.R = new THREE.Vector3(1, 0, 0); this.Up = new THREE.Vector3(0, 1, 0); this.F = new THREE.Vector3(0, 0, -1);
    this.halfH = 0.47; this.halfW = 0.75;
    this.grip = new THREE.Vector3(); this.tip = new THREE.Vector3(); this.lastGrip = new THREE.Vector3(); this.gripSet = false;
    this.elev = 0.4; this.yaw = 0;                                     // how the rod is held
    this.flex = new THREE.Vector3(); this.flexV = new THREE.Vector3(); // and how far its tip is bent from straight
    this.sway = new THREE.Vector3(); this.swayV = new THREE.Vector3(); // the fly hanging from it, swinging
    this.lastTip = new THREE.Vector3();
    this.charge = null;      // { ...newLoad(), at } while the button is down over the water
    this.aimP = { x: 0, y: 0, z: 0, D: NEAR, ok: false };
    this.to = { x: 0, z: 0 };
    this.belly = 0; this.belly0 = 0; this.mendT = 0;                   // the line's bow across the current (m, downstream)
    this.feed = 0; this.lineLen = 0; this.drag = 0; this.moving = 0; this.strip = 0; this.wakeT = 0;
    this.pressAt = -1e9; this.tapAt = -1e9;
    this.turn = 0;                                                     // how far the view has come round after the fly
    this.snubs = 0; this.rising = false; this.readT = 0;
    this.note = null; this.noteT = 0;                                  // a passing remark in the readout
    this.divers = [];        // tarn trout let go, swimming down and away before they go home to the creek
    this.tarnQuietT = 0;     // the tarn's fish are put down until then
    this.home = { x: 0, z: 0, heading: 0, bank: 0 };                   // where a landed fish goes back in
    this.advice = { fly: 'dry', why: '' };
    // per-frame scratch (nothing below allocates each frame)
    this._ptr = { x: 0, y: 0, z: 0, t: 0, water: false };
    this._fl = { x: 0, z: 0 }; this._ff = { x: 0, z: 0 };
    this._w = { sun: 0, night: 0, season: 0, cloud: 0, rain: 0 };
    this._env = { gx: 0, gz: 0, fx: 0, fz: 0, edge: 2, ok: (x, z) => this.open(x, z) };
    this._in = { reel: false, side: 0 };
    this._hud = { text: '', sub: '', bar: null, hot: false, fly: 'dry', swap: true, why: '', best: '' };
  }

  // ---- taking up the rod, and putting it down ----
  setOn(on) {
    if (on === this.on) return;
    const a = this.app, c = a.controls;
    this.on = on;
    if (!on) {
      this.end(); this.tk.hide(); c.noPan = false; c.distMax = VIEW.maxDist; a.ui.setFishHud(null);
      a.fish.riseRate = 1; this.gripSet = false;
      return;
    }
    c.distMax = 13; this.turn = 0;
    this.elev = -0.6; this.flex.set(0, 0, 0); this.flexV.set(0, 0, 0);   // (it comes up into view)
    this.readT = 0; this.noteT = 0;
    const tarn = this.approach();
    if (this.caught < 2) {
      const w = tarn ? 'the tarn' : 'the creek';
      a.ui.toast(`<div class="t-n">Fly fishing</div><div class="t-l">hold on ${w} until the line reaches the ring, then let go${c.touch ? '' : ' · L or Esc puts the rod away'}</div>`, 'small', 5200);
    }
  }

  // Come down to the water's edge: at the tarn, if you're up there, on its shore facing out; else on the nearer bank of
  // the creek, looking across and a little upstream, at a spot with some water in front and nothing in the way.
  // Returns true at the tarn.
  approach() {
    const c = this.app.controls, t = c.target;
    const go = (ex, ez, ox, oz) => {   // the eye's spot, and which way it stands from what it looks at
      const back = VIEW_D * 0.93, yaw = Math.atan2(ox, oz);
      c.flyTo(ex - ox * back, ez - oz * back, VIEW_D);
      this.ownFlight = c.flight;       // (our own glide down to the water is no reason to reel in)
      c.pitchOffsetT = 0.22;
      c.yawT = c.yaw + angle(yaw - c.yaw);
    };
    if (nearTarn(t.x, t.z, 45)) {
      let ux = t.x - LAKE.x, uz = t.z - LAKE.z, L = Math.hypot(ux, uz);
      if (L < 1) { const cam = this.app.camera.position; ux = cam.x - LAKE.x; uz = cam.z - LAKE.z; L = Math.hypot(ux, uz) || 1; }
      // round the shore a little either way, if that gets clear of the trees (the far shores are out of bounds, so ask
      // where the view would really come to rest)
      const a0 = Math.atan2(ux, uz), back = VIEW_D * 0.93;
      let bx = 0, bz = 0, ba = a0, bs = -1e9;
      for (let i = 0; i < 25; i++) {
        const da = Math.ceil(i / 2) * (i % 2 ? 0.2 : -0.2), sx = Math.sin(a0 + da), sz = Math.cos(a0 + da);
        let d = 1;
        while (d < LAKE.r + 8 && inLake(LAKE.x + sx * d, LAKE.z + sz * d, 0.05)) d += 0.5;
        const t = c.within(LAKE.x + sx * (d + 1 - back), LAKE.z + sz * (d + 1 - back)), ex = t.x + sx * back, ez = t.z + sz * back;
        let s = -this.trees(ex, ez, sx, sz) * 2.5 - Math.abs(da) * 0.6;
        for (let r = 4; r <= 10; r += 2) if (inLake(ex - sx * r, ez - sz * r, 0.2)) s += 0.8;
        if (s > bs) { bs = s; bx = ex; bz = ez; ba = a0 + da; }
      }
      go(bx, bz, Math.sin(ba), Math.cos(ba));
      return true;
    }
    const side = Math.sign(lateral(t.x, t.z)) || 1;
    let best = null, bs = -1e9;
    for (const dz of [0, 2, -2, 4, -4, 6, -6, 9, -9, 12, -12]) {
      const z = clamp(t.z + dz, -VIEW.z + 6, VIEW.z - 6), k = Math.sqrt(1 + streamSlope(z) ** 2);
      let d = streamHalfW(z) + 0.4;
      while (d < streamHalfW(z) + 5 && isWater(streamCenter(z) + side * d * k, z, 0.12)) d += 0.4;
      const ex = streamCenter(z) + side * (d + 0.3) * k, s = this.standing(ex, z, side) - Math.abs(dz) * 0.12;
      if (s > bs) { bs = s; best = { x: ex, z }; }
    }
    go(best.x, best.z, side * 0.8, 0.6);
    this.stock(best.x - side * 5, best.z - 4);
    return false;
  }

  // how good a place this is to stand and fish: water in front, fish in it, and a clear view
  standing(ex, ez, side) {
    const a = this.app, ox = side * 0.8, oz = 0.6, g = groundAt(ex, ez);
    let s = 0;
    for (const d of [4, 6, 8, 10]) s += isWater(ex - ox * d, ez - oz * d) ? Math.min(1, waterDepthAt(ex - ox * d, ez - oz * d) / 0.6) : 0;
    s -= Math.max(0, a.rocks.supportAt(ex, ez) - g) * 4;
    for (let d = 1.5; d < 8; d += 1) s -= Math.max(0, a.rocks.supportAt(ex - ox * d, ez - oz * d) - (g + 1.1)) * 3;
    s -= this.trees(ex, ez, ox, oz) * 2.5;
    for (const f of a.fish.list) if (Math.hypot(f.x - (ex - ox * 7), f.z - (ez - oz * 7)) < 7) s += 0.5;
    if (Math.abs(ez - oz * 6 - WF_Z) < 5) s -= 3;
    return s;
  }

  // trees and tall brush standing in the view from (ex, ez), looking away from (ox, oz)
  trees(ex, ez, ox, oz) {
    let n = 0;
    for (const t of this.app.veg.trees) {
      const dx = t.x - ex, dz = t.z - ez;
      if (Math.abs(dx) > 9 || Math.abs(dz) > 9) continue;
      const along = -(dx * ox + dz * oz), off = Math.abs(dx * oz - dz * ox);
      if (along > -1.5 && along < 7 && off < Math.min(2.6, t.r * 0.85) + Math.max(0, along) * 0.35) n++;
    }
    return n;
  }

  // Bring a trout or two to water that has none, so there is always something to fish for: from far off, to a spot out
  // of the view or too far down it to be seen arriving.
  stock(x, z) {
    const a = this.app, cam = a.camera.position, list = a.fish.list;
    if (nearTarn(x, z, 20)) return;
    let near = 0;
    for (const f of list) if (Math.hypot(f.x - x, f.z - z) < 8) near++;
    for (let need = 3 - near; need > 0; need--) {
      let far = null, fd = 32;
      for (const f of list) {
        if (f.state !== 'hold' || f.tarn || f.watch) continue;
        const d = Math.hypot(f.x - cam.x, f.z - cam.z);
        if (d > fd) { fd = d; far = f; }
      }
      if (!far) return;
      for (let i = 0; i < 30; i++) {
        const pz = z + (Math.random() - 0.6) * 12, px = streamCenter(pz) + (Math.random() - 0.5) * 1.3 * streamHalfW(pz) * Math.sqrt(1 + streamSlope(pz) ** 2);
        if ((pz - WF_Z) * (z - WF_Z) < 0 || Math.abs(pz - WF_Z) < 2) continue;
        _v.set(px, waterLevel(pz), pz);
        const d = _v.distanceTo(cam);
        _v.project(a.camera);
        if (d < 10 && _v.z < 1 && Math.abs(_v.x) < 1.1 && Math.abs(_v.y) < 1.1) continue;
        if (a.fish.settle(far, px, pz)) break;
      }
    }
  }

  atTarn() { return nearTarn(this.grip.x, this.grip.z, 30); }
  now() { return U.uTime.value; }
  say(text, t = 2) { this.note = text; this.noteT = t; }

  // ---- the fly box ----
  setFly(id) {
    if (id === this.flyKind || !FLIES.some((f) => f.id === id)) return;
    if (this.state !== 'idle' && this.state !== 'drift') return;
    if (this.state === 'drift') this.end();   // a new fly means reeling in to tie it on
    this.flyKind = id; this.snubs = 0;
    this.app.ui.save('riffle.fly', id);
    this.app.audio.play('tick', { gain: 0.3, wet: 0.05 });
    this.swayV.x += 0.8; this.kick(0, -0.6);
    this.say(`${flyById(id).name}: ${flyById(id).note}`, 3);
  }
  toggleFly() { this.setFly(nextFly(this.flyKind)); }

  // the hour and the weather, as the fish feel them
  conditions() {
    const w = this._w;
    w.sun = this.app.sky.sunDir.y; w.night = U.uNight.value; w.season = U.uSeason.value; w.cloud = U.uCloud.value; w.rain = U.uRain.value;
    return w;
  }

  // ---- letting go ----
  // whatever is going on stops: the fly comes in, a hooked or interested fish goes free
  end(why) {
    this.letFish();
    this.state = 'idle'; this.charge = null; this.fight = null;
    this.belly = this.mendT = this.drag = this.moving = this.strip = 0;
    this.tk.net.visible = false;
    if (why) this.say(why, 2.6);
  }
  letFish() {
    const f = this.fish;
    this.fish = null; this.look = null;
    if (!f) return;
    f.watch = null;
    if (this.state === 'net') { f.x = this.home.x; f.z = this.home.z; f.y = level(f.x, f.z) - 0.25; f.bank = 0; }
    if (f.tarn) { this.letGo(f); return; }
    if (f.state === 'hooked') { f.state = 'flee'; f.timer = 1; f.fleeDir = f.heading; f.y = Math.min(f.y, level(f.x, f.z) - 0.15); }
  }
  // something else happened in the world (the season turned, the window changed shape): a half-made gesture is dropped,
  // and if `all`, so is the cast
  cancel(all = false) {
    this.charge = null;
    if (all && this.on && this.state !== 'idle' && this.state !== 'net') this.end();
  }

  spook(x, z, r, secs) {
    if (nearTarn(x, z)) { this.tarnQuietT = Math.max(this.tarnQuietT, this.now() + secs * Math.min(1, r / 3.5) * 0.35); return; }
    for (const g of this.app.fish.list) {
      if (g.state === 'hooked' || Math.hypot(g.x - x, g.z - z) >= r) continue;
      g.spookT = this.now() + secs; g.watch = null;
      if (g.state === 'hold') { g.state = 'flee'; g.timer = 0.9; g.fleeDir = Math.atan2(g.x - x, g.z - z); }
    }
  }
  // stir the water, with a clear ring spreading on it if `ring` (the tarn rings by itself)
  stir(x, z, r, s, ring = 0) {
    this.app.interact.disturb(x, z, r, s);
    if (ring && !nearTarn(x, z)) this.app.interact.ripple(x, z, r, ring, level(x, z));
  }
  sound(name, p, o) { o.x = p.x; o.y = p.y; o.z = p.z; this.app.audio.play(name, o); }
  buzz(ms) { if (this.app.controls.touch) try { navigator.vibrate && navigator.vibrate(ms); } catch { /* not allowed */ } }
  // a knock on the rod tip, across and up the view (m/s)
  kick(x, y) { this.flexV.addScaledVector(this.R, x).addScaledVector(this.Up, y); }

  // ---- the tarn's trout ----
  // one of the creek's trout stands in for a tarn fish: a cutthroat or brook if there's one to spare, the one furthest
  // from the view, set down in deeper water a few metres off the fly
  borrow(x, z) {
    const cam = this.app.camera.position;
    let best = null, bs = -1;
    for (const f of this.app.fish.list) {
      if (f.state !== 'hold' || f.tarn || f.species === 4) continue;
      const s = (f.species === 2 || f.species === 3 ? 1e4 : 0) + Math.hypot(f.x - cam.x, f.z - cam.z);
      if (s > bs) { bs = s; best = f; }
    }
    if (!best) return null;
    let px = x, pz = z, pd = -1;
    const a0 = Math.random() * Math.PI * 2;
    for (let i = 0; i < 8; i++) {
      const a = a0 + i * Math.PI / 4, r = 2.6 + Math.random() * 1.2, qx = x + Math.sin(a) * r, qz = z + Math.cos(a) * r;
      const d = inLake(qx, qz, 0.5) ? LAKE.y - groundAt(qx, qz) : -1;
      if (d > pd) { pd = d; px = qx; pz = qz; }
    }
    if (pd < 0) return null;
    best.tarn = { x: best.x, y: best.y, z: best.z };
    best.state = 'hooked';   // (Fishes only draws a hooked fish; we move it)
    best.x = px; best.z = pz; best.y = LAKE.y - clamp(pd * 0.5, 0.45, 1.5);
    best.heading = Math.atan2(x - px, z - pz); best.pitch = 0;
    return best;
  }
  // a tarn trout let go: it swims down and away, then goes home to the creek
  letGo(f) {
    if (this.divers.some((d) => d.f === f)) return;
    f.heading = Math.atan2(LAKE.x - f.x, LAKE.z - f.z) + (Math.random() - 0.5) * 1.2;
    f.pitch = -0.3;
    this.divers.push({ f, t: 0 });
  }
  updateDivers(dt) {
    for (let i = this.divers.length - 1; i >= 0; i--) {
      const d = this.divers[i], f = d.f;
      d.t += dt;
      const nx = f.x + Math.sin(f.heading) * 1.6 * dt, nz = f.z + Math.cos(f.heading) * 1.6 * dt;
      if (inLake(nx, nz, 0.3)) { f.x = nx; f.z = nz; } else f.heading += dt * 3;
      f.y = Math.max(groundAt(f.x, f.z) + 0.1, f.y - dt * 0.9);
      swimAs(f, 0.09, 16, dt);
      if (d.t < 1.4) continue;
      const h = f.tarn;
      f.x = h.x; f.y = h.y; f.z = h.z; f.tarn = null;
      f.state = 'hold'; f.timer = 2; f.target.x = f.home.x; f.target.z = f.home.z; f.pitch = 0; f.spookT = this.now() + 8;
      this.divers.splice(i, 1);
    }
  }

  // ---- input (routed from Interaction) ----
  // the pointer's spot on the ground or water (a scratch object, read at once)
  pointer() { const I = this.app.interact; return I.marchGround(I.setRay(), 90, this._ptr); }

  // the pointer, as somewhere a fly could land: on the water and within reach (off the water, the last good spot stands)
  aimAt(hit) {
    if (!hit) return;
    const g = this.grip, A = this.aimP, D0 = Math.hypot(hit.x - g.x, hit.z - g.z) || 1, D = clamp(D0, NEAR, REACH);
    const x = g.x + (hit.x - g.x) / D0 * D, z = g.z + (hit.z - g.z) / D0 * D;
    if (!wet(x, z, 0.04)) return;
    A.x = x; A.z = z; A.y = level(x, z); A.D = D; A.ok = true;
  }

  press() {
    const c = this.app.controls;
    if (this.frozen()) return;
    this.pressAt = performance.now();
    this.loaded = false;
    if (this.state === 'take') { this.hook(); return; }
    if (this.state === 'net') { if (this.t > 1) this.t = Math.max(this.t, SHOW); return; }
    if (this.state !== 'idle' && this.state !== 'drift') return;
    // on dry land the press is left to the view (a finger drags the land along), though a tap still works the line
    const hit = this.pointer();
    this.aimP.ok = false;
    if (hit) { if (!hit.water) this.shoreward(hit); if (hit.water) this.aimAt(hit); }
    if (!this.aimP.ok) { if (hit && hit.water) this.say('Too far off from here', 1.6); this.tapAt = this.pressAt; return; }
    this.charge = newLoad(); this.charge.at = this.pressAt; this.stroke = -1;
    c.noPan = true;
  }
  // a press just past the water's edge (the far bank, a stone in the way) means the water this side of it
  shoreward(hit) {
    const g = this.grip, dx = g.x - hit.x, dz = g.z - hit.z, d = Math.hypot(dx, dz) || 1;
    for (let s = 0.3; s <= Math.min(3, d - NEAR); s += 0.3) {
      const x = hit.x + dx / d * s, z = hit.z + dz / d * s;
      if (wet(x, z, 0.06)) { hit.x = x; hit.z = z; hit.water = true; return; }
    }
  }
  release(e) {
    const ch = this.charge, c = this.app.controls, tapped = performance.now() - this.tapAt < TAP;
    this.charge = null; this.tapAt = -1e9;
    // a second finger, or the browser taking the pointer away, calls it off
    if ((e && e.type === 'pointercancel') || (c.touch && (c.multi || c.panning))) return;
    if (this.state === 'take') { if (this.loaded) this.hook(); return; }   // (it took while a new cast was being loaded)
    if (!ch) { if (tapped && this.state === 'drift') this.tap(); return; }
    if (performance.now() - ch.at < TAP) this.tap();
    else this.cast(ch);
  }

  tap() {
    const a = this.app, fly = this.fly;
    if (this.state === 'idle') { this.say(a.controls.touch ? 'Hold on the water, then lift your finger to cast' : 'Hold the button down, then let go to cast', 2.4); return; }
    if (this.state !== 'drift') return;
    if (this.flyKind === 'streamer') {
      // strip: a hand's pull of line, and the little fish darts
      this.strip = Math.min(0.9, this.strip + 0.5); this.moving = 1;
      this.kick(0, -1.2);
      a.audio.play('strip', { gain: 0.3, wet: 0.05 });
    } else if (this.still) {
      // no current to mend against: a twitch of the fly
      this.strip = 0.08; this.moving = 1; this.kick(0, 1.2);
      this.stir(fly.x, fly.z, 0.14, 0.008, 0.02);
      a.audio.play('strip', { gain: 0.14, wet: 0.05, pitch: 1.4 });
    } else {
      // mend: flip the belly of the line back upstream, so the fly drifts free again
      this.belly0 = this.belly; this.mendT = 0.6; this.feed += 2.2; this.drag = 0;
      this.kick(0, 2.6);
      this.sound('cast', this.tip, { gain: 0.14, pitch: 1.25 });
    }
  }

  // let go: the loop unrolls out over the water and the fly comes down where the bead had got to
  cast(ch) {
    const g = this.grip, A = this.aimP, ux = (A.x - g.x) / A.D, uz = (A.z - g.z) / A.D, how = castQuality(ch, A.D);
    let D = how === 'short' ? ch.out : how === 'slap' ? A.D + Math.min(2, ch.over * 0.5) : A.D;
    const s = (Math.random() + Math.random() - 1) * (how === 'true' ? 0.12 : 0.05 * D);
    while (D > NEAR && !wet(g.x + ux * D - uz * s, g.z + uz * D + ux * s, 0.04)) D -= 0.25;   // (never past the far bank)
    if (this.state === 'drift') this.end();
    this.to.x = g.x + ux * D - uz * s; this.to.z = g.z + uz * D + ux * s;
    this.slap = how === 'slap'; this.short = how === 'short' && A.D - D > 2.5;
    this.state = 'cast'; this.t = 0; this.dur = 0.62 + D / 34;
    this.sound('cast', this.tip, { gain: 0.34, pitch: 1.05 - D / 80 });
  }

  // ---- one frame ----
  frozen() {
    const fo = this.app.ui.folio;
    return !!fo && (fo.want || (!fo.warming && !!fo.el && fo.el.classList.contains('shown')));
  }

  update(dt) {
    this.updateDivers(dt);
    if (!this.on) return;
    const c = this.app.controls;
    this.stance();
    this.guardMove();
    // the field guide being open holds the moment still: no tension builds or slackens, no clock runs out (until the
    // book is fully away: while it closes it still covers the view and takes the clicks)
    const frozen = this.frozen();
    if (frozen) this.charge = null;
    else this.step(dt);
    c.noPan = this.state === 'fight' || this.state === 'take' || this.state === 'net' || !!this.charge;
    this.draw(frozen ? 0 : dt);
    this.hud();
  }

  // the view's own axes, and the hand that holds the rod: low and to the right, just out of sight
  stance() {
    const cam = this.app.camera, e = cam.matrixWorld.elements;
    this.R.set(e[0], e[1], e[2]); this.Up.set(e[4], e[5], e[6]); this.F.set(-e[8], -e[9], -e[10]);
    this.halfH = Math.tan(cam.fov * Math.PI / 360); this.halfW = this.halfH * cam.aspect;
    this.grip.copy(cam.position).addScaledVector(this.F, 0.95).addScaledVector(this.R, Math.min(0.5, 0.59 * this.halfW)).addScaledVector(this.Up, -(0.95 * this.halfH + 0.07));
  }

  // moving off mid-cast or mid-fight (a flight to a place, a long jump, sitting down) lets the line slip
  guardMove() {
    const g = this.grip, L = this.lastGrip, c = this.app.controls;
    const jump = this.gripSet ? Math.hypot(g.x - L.x, g.z - L.z) : 0;
    L.copy(g); this.gripSet = true;
    const flying = !!c.flight && c.flight !== this.ownFlight;
    if (flying && this.charge) this.charge = null;
    if (this.state === 'idle') return;
    const far = this.state !== 'net' && this.state !== 'cast' && Math.hypot(this.fly.x - g.x, this.fly.z - g.z) > REACH + 9;
    if (!(jump > JUMP || flying || c.seat || far)) return;
    this.end(this.state === 'take' || this.state === 'fight' ? 'The line slipped free as you moved off' : null);
  }

  step(dt) {
    const c = this.app.controls;
    if (this.noteT > 0) this.noteT -= dt;
    if ((this.readT -= dt) < 0) this.readNow();
    const ch = this.charge;
    if (ch) {
      if (c.panning || c.touches.size > 1) this.charge = null;
      else {
        const hit = this.pointer();
        if (hit && !hit.water) this.shoreward(hit);
        this.aimAt(hit);
        stepLoad(ch, this.aimP.D, dt);
        // held longer than a tap, with a fly out: it is picked up off the water
        if (this.state === 'drift' && performance.now() - ch.at > TAP) { this.stir(this.fly.x, this.fly.z, 0.2, 0.012); this.end(); this.charge = ch; }
      }
    }
    switch (this.state) {
      case 'cast': this.t += dt / this.dur; if (this.t >= 1) this.landFly(); break;
      case 'drift': this.drift(dt); break;
      case 'take': this.taking(dt); break;
      case 'fight': this.play(dt); break;
      case 'net': this.netting(dt); break;
      default: if (!ch) this.lookBack(dt); break;
    }
  }

  // twice a second or so: what the water says (for the fly box), and how readily the creek's fish are rising
  readNow() {
    this.readT = 0.6;
    const w = this.conditions(), now = this.now(), g = this.grip;
    this.app.fish.riseRate = clamp(hatch('dry', w) * 1.4, 0.3, 2.2);
    this.rising = false;
    for (const f of this.app.fish.list) if (now - (f.roseAt ?? -99) < 25 && Math.hypot(f.x - g.x, f.z - g.z) < 18) this.rising = true;
    this.advice = readWater(w, this.rising && hatch('dry', w) > 0.6);
  }

  // ---- the fly on the water ----
  landFly() {
    const a = this.app, fly = this.fly;
    fly.x = this.to.x; fly.z = this.to.z;
    if (!wet(fly.x, fly.z, 0.02)) { this.end('Caught in the grass. Cast again'); return; }
    fly.y = level(fly.x, fly.z);
    this.state = 'drift'; this.t = 0; this.drag = 0; this.look = null; this.fish = null; this.moving = 0; this.strip = 0;
    this.belly = this.belly0 = 0; this.mendT = 0; this.feed = 3.5;
    this.lineLen = Math.hypot(fly.x - this.grip.x, fly.z - this.grip.z) + 0.5;
    this.sink = 0; this.side = fly.z - WF_Z;   // (which side of the falls we are fishing)
    if (this.slap) {
      splashFx(a.parts, fly.x, fly.y, fly.z, 0.2);
      this.stir(fly.x, fly.z, 0.4, 0.04, 0.05);
      this.sound('plop', fly, { gain: 0.5 });
      this.spook(fly.x, fly.z, 3.2, 14);
      a.interact.noticeAll(fly.x, fly.z, 5, 0.4);
      this.say('It slapped down, and the fish felt it', 2.2);
    } else {
      this.stir(fly.x, fly.z, 0.17, 0.012, 0.03);
      this.sound('flylay', fly, { gain: flyById(this.flyKind).top ? 0.5 : 0.7, size: this.flyKind === 'dry' ? 0.6 : 1 });
      if (this.short) this.say('That fell short', 1.6);
    }
    this.stock(fly.x, fly.z);
  }

  drift(dt) {
    const a = this.app, fly = this.fly, g = this.grip, kind = this.flyKind, top = flyById(kind).top, tarn = nearTarn(fly.x, fly.z), now = this.now();
    this.t += dt;
    const fl = flowAt(fly.x, fly.z, this._fl), speed = tarn ? 0 : Math.hypot(fl.x, fl.z), wl = level(fly.x, fly.z);
    this.still = tarn || speed < 0.05;
    const ride = top ? 0.94 : kind === 'nymph' ? 0.82 : 0.5;
    if (tarn) { const w = U.uWind.value; fly.x += w.x * w.z * 0.05 * dt; fly.z += w.y * w.z * 0.05 * dt; }   // the still tarn: only the breeze moves it
    else { fly.x += fl.x * ride * dt; fly.z += fl.z * ride * dt; }

    // the line lies across faster and slower water; where it outruns the fly it bows downstream, until it is tight
    let dx = fly.x - g.x, dz = fly.z - g.z, D = Math.hypot(dx, dz) || 1;
    if (this.mendT > 0) this.mendT = Math.max(0, this.mendT - dt);
    this.lineLen = Math.max(D + 0.25, Math.min(this.lineLen, D + 1.6));   // slack is gathered in as the fly comes back to you
    const room = Math.min(2.4, Math.sqrt(Math.max(0, (this.lineLen + Math.min(this.feed, 2) * 0.35 - D) * D * 0.375)) + 0.15);
    if (!this.still) {
      const mx = g.x + dx * 0.55, mz = g.z + dz * 0.55, mf = isWater(mx, mz) ? flowAt(mx, mz, this._ff) : null;
      const fast = mf ? Math.hypot(mf.x, mf.z) - speed * ride : 0;
      if (this.mendT <= 0) this.belly += (Math.max(0, fast) * 0.45 + 0.1 * speed) * dt; else this.belly = -0.55 * room;
    }
    let pull = 0;
    if (this.belly > room) { this.belly = room; pull = 1; }
    if (kind === 'streamer') pull *= 0.4;
    // drifting off downstream takes line, while there is some to give
    if (D > this.lineLen - 0.3 && this.feed > 0) { const k = Math.min(this.feed, D - this.lineLen + 0.3); this.lineLen += k; this.feed -= k; }
    if (this.feed <= 0 && D > this.taut) { fly.x = g.x + dx / D * this.taut; fly.z = g.z + dz / D * this.taut; pull = 1; } else this.taut = Math.max(2, D);
    if (pull) { fly.x -= dx / D * speed * 0.35 * dt; fly.z -= dz / D * speed * 0.35 * dt; }
    this.drag = clamp(this.drag + (pull ? dt * 1.3 : -dt * 1.5), 0, 1);
    // a strip of line: the fly darts toward you
    if (this.strip > 0) { const k = Math.min(this.strip, dt * 1.9); this.strip -= k; fly.x -= dx / D * k; fly.z -= dz / D * k; }
    this.moving = Math.max(0, this.moving - dt * 0.75);
    dx = fly.x - g.x; dz = fly.z - g.z; D = Math.hypot(dx, dz);

    this.sink = Math.min(1, this.sink + dt * 0.9);
    const deep = Math.max(0.12, Math.min(kind === 'nymph' ? 0.6 : 0.26, (wl - groundAt(fly.x, fly.z)) * 0.7));
    fly.y = top ? wl + a.water.surfaceOffset(fly.x, fly.z) + 0.012 + Math.sin(now * 5) * 0.003 : wl - deep * this.sink;   // (over the pillows and troughs)
    // dragging, it leaves a little wake
    if (top && this.drag > 0.3 && (this.wakeT -= dt) < 0) { this.wakeT = 0.13; this.stir(fly.x, fly.z, 0.12, 0.007); }

    if (!tarn && Math.abs(fly.z - WF_Z) < 1.5 && (fly.z - WF_Z) * this.side < 0.3) { this.end('Over the falls it goes. Cast again'); return; }
    if (!wet(fly.x, fly.z, 0.02)) { this.end(this.t > 3 ? null : 'It came in to the bank. Cast again'); return; }
    if (a.rocks.supportAt(fly.x, fly.z) > wl + 0.02) { fly.x += (fl.x || 0.2) * dt; this.belly += dt * 0.5; }
    if ((kind === 'streamer' && D < 3 && !this.look) || this.t > 34 || D < 2) { this.end(); return; }

    this.keepInView(fly.x, fly.z, dt);
    const w = this.conditions();
    if (!this.fish) this.notice(dt, w, wl, tarn, now); else this.follow(dt, w, wl);
  }

  // does anything see it? Likelier close by, when it comes down from upstream, on the fly that suits, and hardly at all
  // while it drags
  notice(dt, w, wl, tarn, now) {
    const fly = this.fly, kind = this.flyKind;
    const keen = kind === 'streamer' ? 0.35 + 1.2 * this.moving : 1 - 0.9 * smoothstep(0.2, 0.7, this.drag);
    if (tarn) {
      if (now < this.tarnQuietT) return;
      const depth = LAKE.y - groundAt(fly.x, fly.z), k = (appeal(kind, 'cutthroat', w, depth) + appeal(kind, 'brook', w, depth)) / 2;
      if (Math.random() < dt * 0.3 * k * (keen + this.moving * 0.5) * clamp(depth / 1.5, 0.3, 1)) { const f = this.borrow(fly.x, fly.z); if (f) this.interest(f, wl); }
      return;
    }
    const R = noticeRange(this.t), depth = waterDepthAt(fly.x, fly.z);
    for (const f of this.app.fish.list) {
      if (f.state !== 'hold' || f.watch || (f.spookT || 0) > now) continue;
      const dx = fly.x - f.x, dz = fly.z - f.z, d = Math.hypot(dx, dz);
      if (d > R || (f.z - WF_Z) * this.side < 0) continue;
      const ff = flowAt(f.x, f.z, this._ff), up = dx * ff.x + dz * ff.z < 0.2 ? 1 : 0.5;
      const k = appeal(kind, f.pick.guide, w, depth, now - (f.roseAt ?? -99) < 30);
      if (Math.random() < dt * (this.caught ? 0.75 : 1.3) * k * keen * (1.15 - d / R) * up) { this.interest(f, wl); return; }
    }
  }
  interest(f, wl) {
    this.fish = f;
    this.look = { t: 0, near: 0, dur: this.flyKind === 'streamer' ? 0.1 + Math.random() * 0.5 : 0.7 + Math.random() * 1.2, go: 0 };
    if (!f.tarn) f.watch = { x: this.fly.x, y: wl - 0.3, z: this.fly.z, off: 0.3 + f.len * 0.55, dash: false };
  }

  // it comes up behind the fly and hangs there, looking
  follow(dt, w, wl) {
    const f = this.fish, L = this.look, fly = this.fly, top = flyById(this.flyKind).top;
    if (!f.tarn && (f.state !== 'hold' || !f.watch)) { this.fish = null; this.look = null; return; }   // something else spooked it
    L.t += dt;
    const chase = this.flyKind === 'streamer';   // (a streamer is run down, and often taken right at your feet)
    const off = L.go ? f.len * 0.42 : 0.3 + f.len * 0.55, y = top ? wl - (L.go ? 0.06 : 0.2) : fly.y;
    if (f.tarn) {
      // (we swim the borrowed trout ourselves: up from the deep water to just behind the fly)
      const dx = fly.x - f.x, dz = fly.z - f.z, d = Math.hypot(dx, dz) || 1, s = clamp((d - off) * 1.8, -0.2, L.go || chase ? 2.4 : 1.2) * dt;
      f.x += dx / d * s; f.z += dz / d * s;
      f.heading += angle(Math.atan2(dx, dz) - f.heading) * Math.min(1, dt * 4);
      f.y += (Math.max(groundAt(f.x, f.z) + 0.1, y - f.len * 0.12) - f.y) * Math.min(1, dt * (L.go ? 5 : 1.6));
      swimAs(f, 0.06, L.go ? 18 : 10, dt);
    } else { const W = f.watch; W.x = fly.x; W.z = fly.z; W.y = y; W.off = off; W.dash = !!L.go || (chase && Math.hypot(fly.x - f.x, fly.z - f.z) > off + 0.5); }
    const nx = f.x + Math.sin(f.heading) * f.len * 0.5, nz = f.z + Math.cos(f.heading) * f.len * 0.5, gap = Math.hypot(nx - fly.x, nz - fly.z);
    if (L.go) { L.go += dt; if (gap < 0.13 || L.go > 0.75) this.strike(); return; }
    const near = chase && Math.hypot(fly.x - this.grip.x, fly.z - this.grip.z) < 3.6;
    if (gap < (chase ? 0.95 : 0.62)) {
      L.near += dt;
      if (top && Math.random() < dt * 1.6) this.stir(fly.x + (Math.random() - 0.5) * 0.3, fly.z + (Math.random() - 0.5) * 0.3, 0.1, 0.004);
    }
    if (L.t > 6.5) { this.refuse(); return; }
    if (L.near < L.dur && !(near && gap < 1.4)) return;
    // the moment: take it, or turn away
    const k = appeal(this.flyKind, f.pick.guide, w, f.tarn ? LAKE.y - groundAt(fly.x, fly.z) : waterDepthAt(fly.x, fly.z), this.now() - (f.roseAt ?? -99) < 30);
    if (Math.random() < takeChance({ fly: this.flyKind, appeal: k, len: f.len, drag: this.drag, moving: this.moving, snubs: this.snubs + (this.caught ? 0 : 2) })) L.go = 1e-3;
    else this.refuse();
  }
  refuse() {
    const f = this.fish;
    this.snubs++;
    this.fish = null; this.look = null;
    this.stir(f.x, f.z, 0.2, 0.012);
    if (f.tarn) { this.letGo(f); this.tarnQuietT = this.now() + 3; }
    else {
      f.watch = null; f.spookT = this.now() + 9; f.target.x = f.home.x; f.target.z = f.home.z;
      f.state = 'flee'; f.timer = 0.35; f.fleeDir = f.heading + (Math.random() < 0.5 ? 1.9 : -1.9);
    }
    this.say(this.drag > 0.35 ? 'It saw the fly dragging, and turned away' : this.advice.fly !== this.flyKind && this.snubs > 1 ? `It turned away. ${this.advice.why}` : 'It looked, and turned away', 2.4);
  }

  // ---- the take ----
  strike() {
    const a = this.app, f = this.fish, fly = this.fly, wl = level(f.x, f.z), top = flyById(this.flyKind).top;
    this.state = 'take'; this.t = 0; this.look = null;
    f.state = 'hooked'; f.watch = null;
    // a half-loaded recast is dropped: letting go of it sets the hook just as a press does
    this.loaded = !!this.charge; this.charge = null;
    this.eager = performance.now() - (this.pressAt || 0) < EARLY;
    if (top) {
      splashFx(a.parts, fly.x, wl, fly.z, 0.1 + f.len * 0.25);
      this.stir(fly.x, fly.z, 0.42, 0.05, 0.075);
      this.sound('rise', fly, { gain: 0.95, size: f.len * 2 });
    } else {
      this.stir(fly.x, fly.z, 0.26, 0.022, this.flyKind === 'streamer' ? 0.05 : 0.035);
      this.sound(this.flyKind === 'streamer' ? 'rise' : 'plop', fly, { gain: 0.6, size: f.len });
    }
    this.kick(0, this.flyKind === 'streamer' ? -4.5 : -3);
    this.buzz(25);
  }
  // it has the fly and is turning down with it: a moment to set the hook
  taking(dt) {
    this.keepInView(this.fly.x, this.fly.z, dt);
    const f = this.fish, fly = this.fly, wl = level(f.x, f.z), t0 = this.t;
    this.t += dt;
    const g = this.grip, ax = f.x - g.x, az = f.z - g.z, L = Math.hypot(ax, az) || 1;
    f.heading += angle(Math.atan2(ax / L + az / L * 0.7, az / L - ax / L * 0.7) - f.heading) * Math.min(1, dt * 4);
    f.y += (wl - 0.16 - Math.min(0.3, this.t * 0.35) - f.y) * Math.min(1, dt * 5);
    f.pitch = lerp(f.pitch, -0.35, Math.min(1, dt * 5));
    const nx = f.x + Math.sin(f.heading) * 0.35 * dt, nz = f.z + Math.cos(f.heading) * 0.35 * dt;
    if (this.open(nx, nz)) { f.x = nx; f.z = nz; }
    swimAs(f, 0.08, 14, dt);
    this.mouth(f, fly);
    this.belly *= Math.exp(-dt * 3);
    if (Math.floor(this.t / 0.42) !== Math.floor(t0 / 0.42)) { this.kick(0, -2); this.stir(fly.x, fly.z, 0.16, 0.01, 0.02); }
    if (this.eager && this.t > 0.14) { this.hook(); return; }
    if (this.t <= STRIKE[this.flyKind]) return;
    // too slow: it spits the fly, which drifts on
    this.fish = null; this.state = 'drift'; this.snubs++;
    if (f.tarn) { this.letGo(f); this.tarnQuietT = this.now() + 4; }
    else { f.spookT = this.now() + 12; f.state = 'flee'; f.timer = 0.7; f.fleeDir = f.heading; }
    this.stir(fly.x, fly.z, 0.24, 0.02, 0.03);
    this.say('It let go of the fly', 2);
  }
  mouth(f, out) {
    const k = f.len * 0.48, cp = Math.cos(f.pitch);
    out.x = f.x + Math.sin(f.heading) * k * cp; out.z = f.z + Math.cos(f.heading) * k * cp; out.y = f.y + Math.sin(f.pitch) * k;
  }

  hook() {
    const a = this.app, f = this.fish, g = this.grip, wl = level(f.x, f.z);
    this.state = 'fight'; this.t = 0; this.loaded = this.eager = false; this.charge = null; this.snubs = 0;
    this.fight = newFight({ kind: f.pick.guide, len: f.len, x: f.x, z: f.z, gx: g.x, gz: g.z });
    this.reelT = 0; this.zingT = 0; this.edgeT = 0; this._in.side = 0;
    splashFx(a.parts, f.x, wl, f.z, 0.3);
    this.stir(f.x, f.z, 0.5, 0.06, 0.08);
    this.sound('splash', { x: f.x, y: wl, z: f.z }, { gain: 0.7, size: 0.45 });
    this.sound('cast', this.tip, { gain: 0.2, pitch: 1.5 });
    this.kick(0, 5);
    this.buzz(40);
    this.spook(f.x, f.z, 5, 10);   // the commotion puts the rest of the pool down for a little
  }

  // open water a fish can be in: deep enough, not inside a boulder, and on this side of the falls
  open(x, z) {
    if (nearTarn(x, z)) return inLake(x, z, 0.15);
    if (!isWater(x, z, 0.1) || (z - WF_Z) * this.side < 0 || Math.abs(z - WF_Z) < 1) return false;
    return this.app.rocks.supportAt(x, z) < waterLevel(z) - 0.1;
  }

  // ---- the fight ----
  play(dt) {
    const a = this.app, f = this.fish, c = a.controls, g = this.grip, F = this.fight, E = this._env, I = this._in;
    this.t += dt;
    E.gx = g.x; E.gz = g.z;
    if (nearTarn(f.x, f.z)) E.fx = E.fz = 0; else { const fl = flowAt(f.x, f.z, this._fl); E.fx = fl.x; E.fz = fl.z; }
    // how near it can be brought along the way it lies now
    if ((this.edgeT -= dt) < 0) {
      this.edgeT = 0.2;
      const d = Math.hypot(F.x - g.x, F.z - g.z) || 1, ux = (F.x - g.x) / d, uz = (F.z - g.z) / d;
      let e = d;
      while (e > 1.6 && this.open(g.x + ux * (e - 0.3), g.z + uz * (e - 0.3))) e -= 0.3;
      E.edge = e;
    }
    // the rod leans with the pointer: left or right of the middle of the view
    I.reel = c.leftDown;
    const want = c.touch && !c.leftDown ? 0 : clamp((c.mouse.x - innerWidth / 2) / (innerWidth * 0.26), -1, 1);
    I.side += (want - I.side) * Math.min(1, dt * 9);
    const strain0 = F.strain, ev = stepFight(F, I, E, dt), wl = level(F.x, F.z), at = _v.set(F.x, wl, F.z);
    if (ev === 'run') { this.kick(F.run * 1.5, -2.5); this.stir(F.x, F.z, 0.35, 0.03, 0.04); this.sound('plop', at, { gain: 0.4 }); }
    else if (ev === 'leap') { splashFx(a.parts, F.x, wl, F.z, 0.45); this.stir(F.x, F.z, 0.4, 0.05, 0.06); this.sound('splash', at, { gain: 0.6, size: 0.4 }); this.kick(0, 2); }
    else if (ev === 'land') { splashFx(a.parts, F.x, wl, F.z, 0.65); this.stir(F.x, F.z, 0.55, 0.08, 0.09); this.sound('splash', at, { gain: 0.75, size: 0.55 }); this.kick(0, -4); }

    // the fish itself: driving along on a run, wallowing on its side as it tires, clear of the water in a leap
    const sp = Math.hypot(F.vx, F.vz), tired = 1 - F.stam;
    f.x = F.x; f.z = F.z;
    if (sp > 0.05) f.heading += angle(Math.atan2(F.vx, F.vz) - f.heading) * Math.min(1, dt * (F.run ? 7 : 3));
    if (F.leap > 0) {
      const s = 1 - F.leap / LEAP;
      f.y = wl + Math.sin(s * Math.PI) * (0.4 + f.len * 0.9) - 0.05; f.pitch = Math.cos(s * Math.PI) * 1.05; f.bank = Math.sin(this.t * 26) * 0.5;
      swimAs(f, 0.17, 30, dt);
    } else {
      const roll = tired > 0.55 && !F.run ? smoothstep(0.55, 0.9, tired) * (0.7 + 0.4 * Math.sin(this.t * 1.7)) : 0;
      f.y += (wl - lerp(0.3, 0.09, tired) - (F.run ? 0.1 : 0) - f.y) * Math.min(1, dt * 5);
      f.pitch *= Math.exp(-dt * 6);
      f.bank += (roll - f.bank) * Math.min(1, dt * 4);
      swimAs(f, F.run ? 0.13 : 0.07, F.run ? 24 : 11, dt);
      if ((this.wakeT -= dt) < 0) {
        this.wakeT = F.run ? 0.09 : 0.3;
        this.stir(f.x, f.z, F.run ? 0.24 : 0.2, 0.01 + Math.min(0.025, sp * 0.008), F.run && Math.random() < 0.3 ? 0.02 : 0);
      }
    }
    this.mouth(f, this.fly);

    // the reel clicks as you wind; line going out makes it sing
    if (I.reel && (this.reelT -= dt) < 0) { this.reelT = 0.085 + 0.09 * F.T; a.audio.play('reel', { gain: 0.13, wet: 0, pitch: 0.95 + F.T * 0.25 }); }
    if (F.slip > 0.5 && (this.zingT -= dt) < 0) { this.zingT = 0.1; a.audio.play('zing', { gain: 0.1 + Math.min(0.16, F.slip * 0.05), wet: 0.04, pitch: 0.85 + Math.min(0.6, F.slip * 0.14) }); }
    if (F.strain > 0.4 && strain0 <= 0.4) this.buzz(15);

    this.keepInView(F.x, F.z, dt);

    if (ev === 'in') { this.toNet(); return; }
    if (ev === 'pulled' || ev === 'slipped') {
      splashFx(a.parts, F.x, wl, F.z, 0.35); this.stir(F.x, F.z, 0.4, 0.04, 0.05);
      this.sound('splash', at, { gain: 0.5, size: 0.4 });
      this.kick(0, 5);
      this.end(ev === 'pulled' ? 'The hook pulled free. Ease off when the rod bends hard' : 'It slipped the hook on a slack line');
    }
  }

  // the view comes round if the fly (or the fish) is leaving it, and back again once the line is in, unless you are turning
  // it yourself
  steering() { const c = this.app.controls, k = c.keys; return (c.dragging && c.dragButton === 2) || c.touches.size > 1 || c.multi || !!c.flight || k.has('KeyQ') || k.has('KeyE'); }
  keepInView(x, z, dt) {
    if (this.steering()) { this.turn = 0; return; }
    // how far round to the right it is, against how far the view reaches (a phone held upright sees only a narrow slice)
    const cam = this.app.camera.position, dx = x - cam.x, dz = z - cam.z, R = this.R, F = this.F;
    const at = Math.atan2(dx * R.x + dz * R.z, (dx * F.x + dz * F.z) / (Math.hypot(F.x, F.z) || 1)), edge = Math.atan(this.halfW) * 0.5;
    const over = Math.max(0, Math.abs(at) - edge) * Math.sign(at), k = clamp(over * 3, -1.1, 1.1) * dt;
    if (k && Math.abs(this.turn + k) < 2.2) this.turnHead(k);
  }
  // turn the head by k (to the right), standing where you are: the view orbits its focus, so the focus swings round too
  turnHead(k) {
    const c = this.app.controls, cam = this.app.camera.position, r = Math.hypot(cam.x - c.smoothTarget.x, cam.z - c.smoothTarget.z), y = c.yawT;
    c.yawT -= k; this.turn += k;
    c.target.x += r * (Math.sin(y) - Math.sin(c.yawT)); c.target.z += r * (Math.cos(y) - Math.cos(c.yawT));
  }
  lookBack(dt) {
    if (!this.turn) return;
    if (this.steering() || Math.abs(this.turn) < 0.01) { this.turn = 0; return; }
    this.turnHead(-this.turn * Math.min(1, dt * 1.6));
  }

  // ---- the net ----
  // it comes up in the hoop, is held side-on in front of you, and goes back where it came out
  toNet() {
    const a = this.app, f = this.fish, H = this.home, wl = level(f.x, f.z);
    this.state = 'net'; this.t = 0; this.logged = false; this.splashed = false; this.fight = null;
    H.x = f.x; H.z = f.z; H.heading = f.heading; H.bank = f.bank;
    this.flip = Math.sin(f.heading) * this.R.x + Math.cos(f.heading) * this.R.z < 0 ? -1 : 1;
    splashFx(a.parts, f.x, wl, f.z, 0.45);
    this.stir(f.x, f.z, 0.5, 0.06, 0.07);
    this.sound('splash', { x: f.x, y: wl, z: f.z }, { gain: 0.7, size: 0.5 });
    a.audio.play('net', { gain: 0.5, wet: 0.15 });
    this.buzz(30);
  }
  netting(dt) {
    const a = this.app, f = this.fish, H = this.home, cam = a.camera, net = this.tk.net;
    this.t += dt;
    const up = smoothstep(0, 0.75, this.t) * (1 - smoothstep(SHOW, SHOW + 0.7, this.t)), away = this.t > SHOW;
    // where it is held: near enough to see its markings, small enough to fit an upright phone
    const d = Math.max(1.45, f.len / (this.halfW * 0.92)), k = d / 1.45, bob = Math.sin(this.now() * 1.6) * 0.008;
    _w.copy(cam.position).addScaledVector(this.F, d).addScaledVector(this.Up, -this.halfH * d * 0.16 + bob).addScaledVector(this.R, -this.halfW * d * 0.04);
    const wl = level(H.x, H.z);
    f.x = lerp(H.x, _w.x, up); f.z = lerp(H.z, _w.z, up); f.y = lerp(wl - 0.12, _w.y, up) + Math.sin(up * Math.PI) * 0.12;
    // a wriggle now and then
    const w = Math.max(0, Math.sin(this.t * 2.6 + 0.6)) ** 6, side = Math.atan2(this.R.x * this.flip, this.R.z * this.flip);
    f.heading = H.heading + angle(side + Math.sin(this.t * 21) * 0.09 * w - H.heading) * Math.min(1, up * 1.6);
    f.bank = lerp(H.bank, -this.flip * 0.34, up); f.pitch = 0.05 * Math.sin(this.t * 1.3) * up;
    swimAs(f, 0.03 + 0.09 * w * up, 8 + 16 * w, dt);
    this.mouth(f, this.fly);
    // the hoop comes up under it from below, a little behind
    net.visible = up > 0.02;
    const drop = (1 - up) * (away ? 0.5 : 0.75) * this.halfH * d, s = k * Math.max(0.92, f.len / 0.46);
    net.position.copy(_w).addScaledVector(this.F, 0.07 * s).addScaledVector(this.Up, -0.035 * s - drop);
    net.quaternion.copy(cam.quaternion).multiply(_q.setFromEuler(_e.set(-0.5, 0.1, 0.42)));
    net.scale.setScalar(s);
    // it drips
    if (up > 0.8 && Math.random() < dt * (14 - this.t * 3)) a.parts.spawn({ x: f.x + (Math.random() - 0.5) * 0.3, y: f.y - 0.1, z: f.z + (Math.random() - 0.5) * 0.1, vy: -0.2, life: 0.9, size: 0.012, color: [0.85, 0.95, 1, 0.85], drag: 0.2, shape: 4, gravity: 9.8 });
    if (!this.logged && this.t > 0.7) { this.logged = true; this.landed(f); }
    if (away && !this.splashed && up < 0.12) {
      this.splashed = true;
      splashFx(a.parts, H.x, wl, H.z, 0.22);
      this.stir(H.x, H.z, 0.4, 0.04, 0.05);
      this.sound('plop', { x: H.x, y: wl, z: H.z }, { gain: 0.55 });
    }
    if (this.t < SHOW + 0.75) return;
    // back in the water; it gathers itself and swims off
    f.x = H.x; f.z = H.z; f.y = wl - 0.2; f.bank = 0; f.pitch = 0;
    this.fish = null; this.state = 'idle'; net.visible = false;
    if (f.tarn) this.letGo(f);
    else { f.state = 'flee'; f.timer = 1; f.fleeDir = f.heading = Math.atan2(H.x - this.grip.x, H.z - this.grip.z); f.spookT = this.now() + 30; }
  }

  landed(f) {
    const a = this.app, cm = Math.round(f.len * 100), id = f.pick.guide;
    this.caught++;
    a.ui.save('riffle.catches', String(this.caught));
    const prev = this.best[id], had = Number.isFinite(prev);
    const best = !(had && prev >= cm);   // (a corrupt entry is simply replaced)
    if (best) { this.best[id] = cm; a.ui.save('riffle.bestCatch', JSON.stringify(this.best)); }
    this.showText = `${f.pick.label}, ${cm} cm`;
    a.audio.play('chime', { gain: 0.4, wet: 0.4 });
    this.showSub = `${kindOf(id).mark} · ${best && had ? 'your best yet' : `your ${nth(this.caught)} fish`}`;
    a.ui.discover(id, 'caught');   // (the first of its kind gets a page in the field guide)
    a.ui.renderGuide();
  }

  // ---- the readout ----
  // Quiet by default: which fly is on, and a word when there is something to say. Someone who has landed a couple of fish
  // is left to watch the water.
  hud() {
    const H = this._hud, st = this.state, touch = this.app.controls.touch, novice = this.caught < 2, ch = this.charge, F = this.fight;
    let text = '';
    H.bar = null; H.hot = false; H.sub = '';
    if (ch && performance.now() - ch.at > TAP) { if (ch.over > 1.2) text = 'Let go, or it will slap down'; else if (novice) text = ch.sweet > 0 ? 'Now let go' : 'The line runs out to the ring…'; }
    else if (st === 'take') text = touch ? 'Tap!' : 'Strike!';
    else if (st === 'fight') {
      H.bar = clamp(F.T, 0, 1); H.hot = F.T > 0.85;
      if (F.strain > 0.5) text = 'Ease off!';
      else if (F.leap > 0) text = novice ? 'It leaps: let up' : '';
      else if (novice) text = F.run ? `It’s running ${F.run < 0 ? 'left' : 'right'}: lean ${F.run < 0 ? 'right' : 'left'}` : this._in.reel ? 'Winding in…' : 'Hold to wind it in';
      else if (F.idle > 5) text = 'Keep winding';
    } else if (st === 'net') { if (this.logged) { text = this.showText; H.sub = this.showSub; } }
    else if (this.noteT > 0) text = this.note;
    else if (st === 'drift') {
      if (this.look) text = 'Something is looking at it…';
      else if (this.drag > 0.45 && this.flyKind !== 'streamer') text = touch ? 'It’s dragging: tap to mend' : 'It’s dragging: click to mend';
      else if (this.flyKind === 'streamer') text = this.moving < 0.1 && (novice || this.t < 4) ? (touch ? 'Tap, tap to swim it home' : 'Click, click to swim it home') : '';
      else if (novice) text = this.flyKind === 'nymph' ? 'Watch the orange indicator' : 'Watch the fly';
    } else if (st === 'idle') text = novice ? 'Hold on the water to cast' : this.advice.why;
    H.text = text; H.fly = this.flyKind; H.swap = st === 'idle' || st === 'drift'; H.why = this.advice.why; H.best = this.advice.fly;
    this.app.ui.setFishHud(H);
  }

  // ---- drawing ----
  // how the rod is raised to put its tip at height h in the view (a share of the half-height)
  hold(h) { const y = h * this.halfH, dn = 0.95 * this.halfH + 0.07; return Math.atan(y) + Math.asin(clamp((dn + 0.95 * y) / (ROD * Math.sqrt(1 + y * y)), -1, 1)); }

  draw(dt) {
    const a = this.app, tk = this.tk, g = this.grip, fly = this.fly, st = this.state, eye = a.camera.position, now = this.now();
    const loading = !!this.charge && performance.now() - this.charge.at > TAP, fight = this.fight;
    let want = this.hold(0.4), rate = 5, yaw = 0, k = 0, back = false;
    if (loading) {
      const n = this.charge.t / STROKE;
      back = Math.floor(n) % 2 === 0; k = n % 1;
      want = back ? 1.75 : this.hold(0.72); rate = 13;
      if (Math.floor(n) !== this.stroke) { this.stroke = Math.floor(n); this.sound('cast', this.tip, { gain: back ? 0.06 : 0.12, pitch: back ? 1.2 : 1.1 }); }
    } else if (st === 'cast') { want = this.hold(this.t < 0.4 ? 0.1 : 0.32); rate = 15; }
    else if (st === 'fight') { want = this.hold(0.62) + fight.T * 0.1; yaw = this._in.side * 0.42; }
    else if (st === 'take') want = this.hold(0.3);
    else if (st === 'net') { want = this.hold(0.85); yaw = 0.35; }
    // it points the way the line goes
    if (loading || (st !== 'idle' && st !== 'net')) {
      const to = loading ? this.aimP : st === 'cast' ? this.to : fly, dx = to.x - g.x, dz = to.z - g.z, D = Math.hypot(dx, dz) || 1;
      yaw += clamp((dx * this.R.x + dz * this.R.z) / D, -0.6, 0.6) * 0.75;
    }
    const e0 = this.elev;
    this.elev += (want - this.elev) * (1 - Math.exp(-dt * rate));
    this.yaw += (yaw - this.yaw) * (1 - Math.exp(-dt * 8));
    const ce = Math.cos(this.elev), se = Math.sin(this.elev), cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    const dir = _v.set(0, 0, 0).addScaledVector(this.F, ce * cy).addScaledVector(this.R, sy * ce).addScaledVector(this.Up, se).normalize();
    // the tip lags a swing, bends to the pull of the line, and shivers when it is knocked
    if (dt > 0) {
      const V = this.flexV, X = this.flex, swing = (this.elev - e0) * 5.5, h = Math.min(dt, 0.034);
      V.addScaledVector(this.F, se * swing).addScaledVector(this.Up, -ce * swing);
      const T = st === 'fight' ? 0.22 + fight.T * 0.95 : st === 'take' ? 0.3 : st === 'drift' ? 0.05 + this.drag * 0.12 : st === 'net' ? 0.1 : 0.03;
      if (st === 'idle' || loading || st === 'cast') _w.set(0, -1, 0); else _w.set(fly.x - this.tip.x, fly.y - this.tip.y, fly.z - this.tip.z).normalize();
      _w.addScaledVector(dir, -_w.dot(dir)).multiplyScalar(T);
      V.addScaledVector(_w.sub(X), 190 * h).multiplyScalar(Math.exp(-9 * h));
      X.addScaledVector(V, h);
      if (X.length() > 1.15) X.setLength(1.15);
    }
    const bent = this.flex.lengthSq() * 0.3, P = tk.rod.pts;
    for (let i = 0; i < P.length; i++) { const s = i / (P.length - 1), b = s ** 2.3; P[i].copy(g).addScaledVector(dir, s * ROD - b * bent).addScaledVector(this.flex, b); }
    const tip = this.tip.copy(P[P.length - 1]);
    tk.rod.write(eye, tk.rodR); tk.rod.mesh.visible = true;

    // the line
    const L = tk.line.pts, n = L.length - 1;
    if (loading) this.aerial(L, n, tip, Math.min(8.5, 2.2 + this.charge.out * 0.55), k, back ? -1 : 1, this.aimP);
    else if (st === 'cast') this.deliver(L, n, tip);
    else if (st === 'idle') this.dangle(L, n, tip, dt);
    else if (st === 'fight' || st === 'net') {
      const len = Math.hypot(fly.x - tip.x, fly.y - tip.y, fly.z - tip.z), sag = fight ? len * 0.05 * Math.max(0, 0.75 - fight.T) : 0.25, hum = fight && fight.T > 0.6 ? 0.006 : 0;
      for (let i = 0; i <= n; i++) { const s = i / n, b = Math.sin(s * Math.PI); L[i].set(lerp(tip.x, fly.x, s) + Math.sin(now * 90 + i) * hum * b, lerp(tip.y, fly.y, s) - b * sag, lerp(tip.z, fly.z, s)); }
    } else this.lieOut(L, n, tip);
    tk.line.write(eye, tk.lineR); tk.line.mesh.visible = !(st === 'net' && this.t > SHOW);   // (unhooked, and let go)

    this.drawFly(loading, L[n], L[n - 1], dt, now);
    this.drawMarks(loading, dt, now);
  }

  // the line in the air, going forward (way 1) or back (-1): a loop travels along it, the near leg level with the rod tip,
  // the far leg following over the top. A: how much of it is out, k: how far through the stroke
  aerial(L, n, tip, A, k, way, to) {
    const dx = to.x - tip.x, dz = to.z - tip.z, D = Math.hypot(dx, dz) || 1, ux = dx / D * way, uz = dz / D * way, a = A * k, H = 0.3 + A * 0.045;
    for (let i = 0; i <= n; i++) {
      const u = A * i / n, past = smoothstep(-0.35, 0.35, u - a), x = u < a ? u : 2 * a - u;
      L[i].set(tip.x + ux * x, tip.y + H * past * (1 - k * k) + Math.abs(x) * 0.1 - u * u * 0.004, tip.z + uz * x);
    }
  }
  // the same loop let go: it unrolls to its full length, and lies down
  deliver(L, n, tip) {
    const t = this.t, k = 0.25 + 0.75 * smoothstep(0, 0.72, t), dx = this.to.x - tip.x, dz = this.to.z - tip.z, A = Math.hypot(dx, dz) || 1;
    const ux = dx / A, uz = dz / A, a = A * k, H = (0.35 + A * 0.05) * (1 - k * 0.6), wl = level(this.to.x, this.to.z), I = this.app.interact;
    const fall = smoothstep(this.slap ? 0.45 : 0.6, 1, t);
    for (let i = 0; i <= n; i++) {
      const s = i / n, u = A * s, past = smoothstep(-0.4, 0.4, u - a), x = u < a ? u : 2 * a - u, px = tip.x + ux * x, pz = tip.z + uz * x;
      const air = tip.y + H * past + 0.12 * Math.sin(s * Math.PI) - 0.3 * s * k, lie = x > 0 ? Math.max(this.hang(tip.y, wl, s, A), I.surfaceY(px, pz) + 0.015) : air;
      L[i].set(px, lerp(air, lie, fall), pz);
    }
    this.fly.x = L[n].x; this.fly.y = L[n].y; this.fly.z = L[n].z;
  }
  // the height of a line that leaves the tip, falls away, and lies down on the water
  hang(y0, wl, s, D) { const u = Math.min(1, s / clamp(0.44 + 1.8 / D, 0.5, 0.92)); return lerp(y0, wl + 0.015, 1 - (1 - u) ** 1.7); }

  // on the water: bowed by the current, a mend rolling out along it
  lieOut(L, n, tip) {
    const a = this.app, I = a.interact, fly = this.fly, nymph = this.flyKind === 'nymph', dx = fly.x - tip.x, dz = fly.z - tip.z, D = Math.hypot(dx, dz) || 1;
    const wl = level(fly.x, fly.z), tarn = nearTarn(fly.x, fly.z), end = nymph && this.state !== 'take' ? wl + 0.02 : fly.y, f = this.mendT > 0 ? 1.2 * (1 - this.mendT / 0.6) : 2;
    // the current's direction along the way (the creek runs down its own slope)
    let cx = 0, cz = 0;
    if (!tarn) { const s = streamSlope(fly.z), k = Math.sqrt(1 + s * s); cx = s / k; cz = 1 / k; }
    for (let i = 0; i <= n; i++) {
      const s = i / n, bow = Math.sin(Math.PI * s ** 0.85), b = f > 1.3 ? this.belly : lerp(this.belly, this.belly0, smoothstep(f - 0.22, f, s));
      const x = tip.x + dx * s + cx * b * bow, z = tip.z + dz * s + cz * b * bow, y = this.hang(tip.y, wl, s, D);
      const floor = I.surfaceY(x, z) + (I._sw && !tarn ? a.water.surfaceOffset(x, z) : 0) + 0.012;
      const lift = f > 1.3 ? 0 : 0.55 * Math.exp(-(((s - f + 0.12) / 0.1) ** 2)) * (1 - s);
      L[i].set(x, Math.max(floor, y) + lift, z);
    }
    L[n].set(fly.x, end, fly.z);
    if (!nymph && !flyById(this.flyKind).top) L[n - 1].y = Math.min(L[n - 1].y, lerp(wl, fly.y, 0.4));
  }

  // at rest: a bit of line hanging from the tip with the fly on the end, swinging a little
  dangle(L, n, tip, dt) {
    const S = this.sway, V = this.swayV, len = 0.62;
    if (dt > 0) {
      const h = Math.min(dt, 0.034), w = U.uWind.value;
      _w.subVectors(tip, this.lastTip); this.lastTip.copy(tip);
      if (_w.lengthSq() > 1) _w.set(0, 0, 0);
      V.x += (-S.x * 15 + w.x * w.z * 0.5) * h; V.z += (-S.z * 15 + w.y * w.z * 0.5) * h; V.y = 0; V.multiplyScalar(Math.exp(-1.4 * h));
      S.addScaledVector(V, h); S.x -= _w.x * 0.9; S.z -= _w.z * 0.9; S.y = 0;
      const r = Math.hypot(S.x, S.z); if (r > 0.45) S.multiplyScalar(0.45 / r);
    }
    const y = Math.sqrt(len * len - S.x * S.x - S.z * S.z);
    for (let i = 0; i <= n; i++) { const s = i / n, q = s * s; L[i].set(tip.x + S.x * q, tip.y - y * s, tip.z + S.z * q); }
    this.fly.x = L[n].x; this.fly.y = L[n].y; this.fly.z = L[n].z;
  }

  drawFly(loading, p, before, dt, now) {
    const tk = this.tk, st = this.state, top = flyById(this.flyKind).top, eye = this.app.camera.position;
    const m = tk.showFly(st === 'fight' || st === 'net' || (st === 'take' && top) ? null : this.flyKind);   // (in its mouth, else)
    if (m) {
      const at = st === 'idle' || loading || st === 'cast' ? p : this.fly, d = eye.distanceTo(at);
      const s = Math.max(this.flyKind === 'hopper' ? 0.075 : 0.06, d * (top ? 0.0125 : 0.011));   // (never too small to make out)
      m.scale.setScalar(s);
      m.position.set(at.x, at.y + (st === 'drift' && top ? s * 0.06 : 0), at.z);
      if (st === 'idle' && !loading) m.rotation.set(-1.1, now * 0.35 + Math.sin(now * 0.8) * 0.6, 0);   // hung by the eye, turning on the leader
      else if (st === 'drift') {
        // it faces up the line, and bobs
        const h = Math.atan2(this.tip.x - at.x, this.tip.z - at.z);
        this.flyH = (this.flyH ?? h) + angle(h - (this.flyH ?? h)) * Math.min(1, dt * 4);
        m.rotation.set(top ? Math.sin(now * 3.1) * 0.07 : -0.15 - this.moving * 0.2 * Math.sin(now * 14), this.flyH + (top ? Math.sin(now * 0.7) * 0.5 : 0), Math.sin(now * 2.3) * 0.08);
      } else m.rotation.set(0, Math.atan2(before.x - at.x, before.z - at.z), 0);
    }
    // the strike indicator rides the surface over the nymph, and goes under when a fish has it
    const bob = tk.bob;
    bob.visible = this.flyKind === 'nymph' && !loading && (st === 'drift' || st === 'take');
    if (!bob.visible) return;
    const f = this.fly, wl = level(f.x, f.z), r = Math.max(0.028, eye.distanceTo(f) * 0.0062);
    const dip = st === 'take' ? smoothstep(0, 0.12, this.t) * (2.1 + 0.9 * Math.sin(this.t * 13)) : this.look && this.look.near > 0 ? Math.max(0, Math.sin(now * 9)) * 0.35 : 0;
    bob.scale.setScalar(r);
    bob.position.set(f.x, wl + this.app.water.surfaceOffset(f.x, f.z) + r * (0.25 - dip) + Math.sin(now * 4) * 0.004, f.z);
    bob.rotation.set(Math.sin(now * 2.1) * 0.15, 0, Math.sin(now * 1.7) * 0.15 + (st === 'take' ? 0.5 : 0));
  }

  // where the fly should land (the ring), and how far the line has run out toward it (the bead)
  drawMarks(loading, dt, now) {
    const { aim, mark } = this.tk, A = this.aimP, ch = this.charge, on = loading && A.ok, ease = 1 - Math.exp(-dt * 12);
    aim.material.opacity += ((on ? 0.62 : 0) - aim.material.opacity) * ease;
    mark.material.opacity += ((on ? 0.85 : 0) - mark.material.opacity) * ease;
    aim.visible = aim.material.opacity > 0.02; mark.visible = mark.material.opacity > 0.02;
    if (!on) return;
    const g = this.grip, ready = ch.sweet > 0 && ch.over < 1.2, r = 0.2 + 0.022 * A.D, x = g.x + (A.x - g.x) / A.D * ch.out, z = g.z + (A.z - g.z) / A.D * ch.out;
    aim.position.set(A.x, A.y + 0.05, A.z); aim.scale.setScalar(r * (ready ? 1 + 0.08 * Math.sin(now * 9) : 1));
    mark.position.set(x, this.app.interact.surfaceY(x, z) + 0.055, z); mark.scale.setScalar(r * 0.34);
    const col = ch.over > 1.2 ? 0xffb37a : ready ? 0xa8f0b4 : 0xf4f7ee;
    aim.material.color.set(col); mark.material.color.set(col);
  }
}
