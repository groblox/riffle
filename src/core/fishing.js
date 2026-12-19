// Fly fishing. You stand at the camera's focus with a rod.
//  Cast: press and hold to load the rod, aim with the pointer, let go to cast. Too little power falls short, too much
//    overshoots and slaps the water (spooking fish nearby). The bar's tick shows the power your aim needs.
//  Drift: the fly rides the current; once it has run out the line it drags across the current, and trout won't take
//    a dragging fly (click / tap to mend the line). Choose a dry fly (watch it on the surface) or a nymph (it drifts
//    deep under a strike indicator) with K or the fly button; trout prefer one or the other by kind and hour, and
//    feed a little more keenly round dawn and dusk.
//  Rise: a trout that notices the fly follows it to look, then takes it or turns away (bigger fish are warier).
//    Rings show before a dry-fly rise; a nymph take dips the indicator. Click / tap at once to set the hook.
//  Fight: hold to reel; let go when the line is tight. When it runs to one side, steer the rod the other way (pointer
//    left or right of centre) to turn it. When it leaps, let go. When it comes in tired, click / tap to net it (letting
//    go of a reel that brought it in does it in one).
// A landed fish goes into the field guide (with your best for that kind) and back into the water.
// The alpine tarn fishes too: its trout are borrowed from the creek for the length of a rise, taken off the line
// and swum back home afterwards (they only ever live in the creek's Fishes, which knows nothing of the tarn).
// Esc puts the rod away; the field guide being open holds everything still; moving off (a flight to a place, a long
// jump) lets the line slip and the fish go free.
import * as THREE from 'three';
import { loadJSON } from './storage.js';
import { U } from './env.js';
import { flowAt, waterLevel, isWater, groundAt, lateral, streamCenter, streamHalfW, streamSlope, LAKE, inLake } from '../world/shape.js';
import { splashFx } from '../fx/particles.js';
import { clamp, lerp, smoothstep } from '../noise.js';

const N = 24;          // points along the drawn line
const REACH = 24;      // longest cast, m from the angler
const ROD = 2.6;       // rod length, m
const FULL = 1.6;      // s of holding for a full-power cast
const JUMP = 15;       // m: the angler moving this far in one frame lets the line slip
const nth = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
// how keen each kind is on each fly, how hard it pulls, and how readily it leaps
const KIND = {
  rainbow: { dry: 1.0, nymph: 0.9, pull: 1.1, leap: 0.4 },
  brown: { dry: 0.6, nymph: 1.2, pull: 1.25, leap: 0.12 },
  cutthroat: { dry: 1.15, nymph: 0.8, pull: 0.9, leap: 0.15 },
  brook: { dry: 1.1, nymph: 0.85, pull: 0.85, leap: 0.12 },
  whitefish: { dry: 0.15, nymph: 1.3, pull: 0.7, leap: 0.05 },
};
const kindOf = (f) => KIND[f.pick.guide] || KIND.rainbow;

// ---- the water: the creek, or the tarn ----
const nearTarn = (x, z, pad = 6) => Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE.r + pad;
const wet = (x, z, m = 0) => isWater(x, z, m) || inLake(x, z, m);
const level = (x, z) => (nearTarn(x, z) ? LAKE.y : waterLevel(z));

const _c = new THREE.Vector3(), _t = new THREE.Vector3(), _n = new THREE.Vector3(), _b = new THREE.Vector3(), _up = new THREE.Vector3();
const _ta = new THREE.Vector3(), _tb = new THREE.Vector3();
function makeTubeGeo(n) {
  const geo = new THREE.BufferGeometry();
  const pos = new THREE.BufferAttribute(new Float32Array((n + 1) * 4 * 3), 3);
  pos.setUsage(THREE.DynamicDrawUsage);
  const idx = [];
  for (let j = 0; j < n; j++) {
    const a = j * 4, b = a + 4;
    for (let s = 0; s < 4; s++) {
      const s1 = (s + 1) & 3;
      idx.push(a + s, a + s1, b + s, a + s1, b + s1, b + s);
    }
  }
  geo.setAttribute('position', pos);
  geo.setIndex(idx);
  return geo;
}

// the fish's swimming wave, set after Fishes has set its hooked thrash (Fishing updates after Fishes each frame)
function swimAs(f, amp, freq, dt) {
  const u = f.mat && f.mat.userData && f.mat.userData.u;
  if (!u) return;
  u.uAmp.value = amp; u.uPhase.value += (freq - 22) * dt;
}

export class Fishing {
  constructor(app) {
    this.app = app;
    this.on = false;
    this.state = 'idle';   // idle · cast · drift · take · fight · net · show
    this.flyKind = app.ui.load('riffle.fly') === 'nymph' ? 'nymph' : 'dry';
    this.caught = parseInt(app.ui.load('riffle.catches') || '0', 10) || 0;
    this.best = loadJSON('riffle.bestCatch', {});
    // the line and the rod are thin pre-allocated tubes updated in-place each frame (a GL line is one pixel wide and vanishes against water)
    this.pts = Array.from({ length: N }, () => new THREE.Vector3());
    this.curve = new THREE.CatmullRomCurve3(this.pts);
    this.rodPts = Array.from({ length: 8 }, () => new THREE.Vector3());
    this.rodCurve = new THREE.CatmullRomCurve3(this.rodPts);
    this.line = new THREE.Mesh(makeTubeGeo(40), new THREE.MeshBasicMaterial({ color: 0xe6d690, side: THREE.DoubleSide }));
    this.rod = new THREE.Mesh(makeTubeGeo(24), new THREE.MeshBasicMaterial({ color: 0x2c2118, side: THREE.DoubleSide }));
    this.flyM = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 6), new THREE.MeshBasicMaterial({ color: 0xc9a46a }));
    this.indM = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff7a2a }));
    this.aim = new THREE.Mesh(new THREE.RingGeometry(0.8, 1, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xbff3ff, transparent: true, opacity: 0.6, depthWrite: false }));
    for (const m of [this.line, this.rod, this.flyM, this.indM, this.aim]) { m.frustumCulled = false; m.visible = false; app.overlay.add(m); }
    this.fly = { x: 0, y: 0, z: 0 };
    this.grip = new THREE.Vector3(); this.tipP = new THREE.Vector3();
    this.lastGrip = new THREE.Vector3(); this.gripSet = false;
    this.from = new THREE.Vector3();
    this.charge = null;     // { t } while the rod is being loaded
    this.chargeHud = { bar: 0, mark: null, text: null };
    this.fightHud = null;   // what the fight last said: { text, T, steer }
    this.rodBack = 0;       // how far the rod is drawn back (loading, then snapping through the cast)
    this.side = 0;          // the rod steered left (-1) or right (+1) during a fight
    this.note = null; this.noteT = 0; this.noteAt = 0;   // a passing remark in the readout ("It turned away")
    this.divers = [];       // tarn trout let go, swimming down and away before they go home to the creek
    this.tarnQuietT = 0;    // the tarn's fish are put down until then
    this.hold = { x0: 0, z0: 0, y0: 0, x: 0, z: 0, heading: 0 };   // a landed fish: where it came from, where it's held
    // per-frame scratch (nothing below allocates each frame)
    this._ptr = { x: 0, y: 0, z: 0, t: 0, water: false };
    this._end = { x: 0, y: 0, z: 0 };
    this._fl = { x: 0, z: 0 }; this._ff = { x: 0, z: 0 };
    const cam = app.camera.position;
    this.rodR = (s, p) => Math.max(lerp(0.014, 0.005, s), p.distanceTo(cam) * 0.0012);
    this.lineR = (s, p) => p.distanceTo(cam) * 0.0011;
  }

  setOn(on) {
    if (on === this.on) return;
    this.on = on;
    if (!on) { this.end(); this.rod.visible = this.aim.visible = false; this.app.controls.noPan = false; this.app.ui.setFishHud(null); return; }
    const tarn = this.approach();
    const w = tarn ? 'the tarn' : 'the creek';
    this.app.ui.toast(this.app.controls.touch
      ? `<div class="t-n">Fly fishing</div><div class="t-l">hold a finger on ${w} to load the rod, lift it to cast · the fly button changes the fly</div>`
      : `<div class="t-n">Fly fishing</div><div class="t-l">hold on ${w} to load the rod, let go to cast · K changes the fly · L or Esc puts the rod away</div>`, 'small', 4200);
  }

  // come down to a fishing view: at the tarn, if you're up there, on its shore facing out over the water; else on the
  // nearer bank of the creek if you're far from it, close in, facing the water and looking a little upstream.
  // Returns true at the tarn.
  approach() {
    const c = this.app.controls, t = c.target;
    if (nearTarn(t.x, t.z, 45)) {
      let ux = t.x - LAKE.x, uz = t.z - LAKE.z, L = Math.hypot(ux, uz);
      if (L < 1) { const cam = this.app.camera.position; ux = cam.x - LAKE.x; uz = cam.z - LAKE.z; L = Math.hypot(ux, uz) || 1; }
      ux /= L; uz /= L;
      let d = 1;
      while (d < LAKE.r + 8 && inLake(LAKE.x + ux * d, LAKE.z + uz * d, 0.05)) d += 0.5;
      c.flyTo(LAKE.x + ux * (d + 1.2), LAKE.z + uz * (d + 1.2), 8.5);
      this.ownFlight = c.flight;
      c.pitchOffsetT = 0.22;
      const yaw = Math.atan2(ux, uz);   // looking back in over the water
      c.yawT = c.yaw + Math.atan2(Math.sin(yaw - c.yaw), Math.cos(yaw - c.yaw));
      return true;
    }
    const z = t.z, hw = streamHalfW(z), lat = lateral(t.x, z), side = Math.sign(lat) || 1;
    let x = t.x;
    if (Math.abs(lat) > hw + 6) {
      const k = Math.sqrt(1 + streamSlope(z) ** 2);
      let d = hw + 1.5;
      while (d < hw + 6 && isWater(streamCenter(z) + side * d * k, z)) d += 0.5;
      x = streamCenter(z) + side * d * k;
    }
    c.flyTo(x, z, 8.5);
    this.ownFlight = c.flight;   // (our own glide down to the water is no reason to reel in)
    c.pitchOffsetT = 0.22; // looking down onto the water, over the bankside grass
    const yaw = Math.atan2(side * 0.8, 0.6);
    c.yawT = c.yaw + Math.atan2(Math.sin(yaw - c.yaw), Math.cos(yaw - c.yaw));
    return false;
  }

  atTarn() { return nearTarn(this.grip.x, this.grip.z, 30); }

  // a new fly only when the line is in (or drifting, when it means reeling in to tie it on), as the fly button allows
  toggleFly() {
    if (this.state !== 'idle' && this.state !== 'drift') {
      if (this.state === 'cast') this.say('Let the cast land first', 1.2);
      return;
    }
    this.flyKind = this.flyKind === 'dry' ? 'nymph' : 'dry';
    this.app.ui.save('riffle.fly', this.flyKind);
    if (this.state === 'drift') this.end(); // a new fly means reeling in to tie it on
    this.say(this.flyKind === 'dry' ? 'Dry fly tied on: watch it on the surface' : 'Nymph tied on: watch the orange indicator');
  }

  say(text, t = 1.8) { this.note = text; this.noteT = t; this.noteAt = performance.now(); }

  // whatever is going on stops: the fly comes in, a hooked or interested fish goes free
  end(why) {
    const f = this.fish;
    if (f) {
      if (f.tarn) this.letGo(f);
      else { if (f.state === 'hooked') { f.state = 'flee'; f.timer = 1.2; f.fleeDir = f.heading + Math.PI; } f.pitch = 0; }
    }
    this.fish = null; this.look = null;
    this.state = 'idle'; this.charge = null;
    this.line.visible = this.flyM.visible = this.indM.visible = false;
    if (why) this.say(why, 2.6);
  }

  now() { return U.uTime.value; }
  spook(x, z, r, secs) {
    if (nearTarn(x, z)) { this.tarnQuietT = Math.max(this.tarnQuietT, this.now() + secs * Math.min(1, r / 3.5) * 0.35); return; }
    for (const g of this.app.fish.list) if (g.state !== 'hooked' && Math.hypot(g.x - x, g.z - z) < r) { g.spookT = this.now() + secs; if (g.state === 'hold') { g.state = 'flee'; g.timer = 0.9; g.fleeDir = Math.atan2(g.x - x, g.z - z); } }
  }
  disturb(x, z, r, s) { this.app.interact.disturb(x, z, r, s); }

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
      f.mesh.position.set(f.x, f.y, f.z);
      this.divers.splice(i, 1);
    }
  }

  // the pointer's spot on the ground or water (a scratch object, read at once)
  pointer() { const I = this.app.interact; return I.marchGround(I.setRay(), 700, this._ptr); }

  // ---- input (routed from Interaction) ----
  press() {
    if (this.state === 'idle' || this.state === 'drift' || this.state === 'cast') this.charge = { t: 0 };
  }
  release() {
    const ch = this.charge;
    this.charge = null;
    if (!ch || ch.t < 0.2) return; // a short press is a click, handled there
    const hit = this.pointer();
    this.castAt = performance.now(); // the click that ends this press is not a click
    if (!hit) return;
    this.cast(hit, clamp(ch.t / FULL, 0, 1));
  }
  click() {
    const a = this.app;
    if (performance.now() - (this.castAt || 0) < 80) return;
    if (this.state === 'take') this.hook();
    else if (this.state === 'net') this.landed(this.fish);   // (a reel let go as the fish comes in nets it: one gesture)
    else if (this.state === 'drift') {
      // mend: flip a loop of line upstream, so the fly drifts free again
      this.lineLen = Math.min(REACH + 4, this.lineLen + 2.5); this.drag = 0;
      a.audio.play('cast', { x: this.tipP.x, y: this.tipP.y, z: this.tipP.z, gain: 0.14, pitch: 1.25 });
      this.say('Mended: the fly drifts free', 1.2);
    } else if (this.state === 'idle') {
      // a late click just after a miss leaves the miss in view rather than the casting help
      if (this.noteT > 0 && performance.now() - this.noteAt < 1500) return;
      const w = this.atTarn() ? 'the tarn' : 'the creek';
      this.say(a.controls.touch ? `Hold on ${w}, then lift your finger to cast` : 'Hold the button down to load the rod, let go to cast', 2.2);
    }
  }

  // power needed to land on a spot, 0..1 (more than 1: out of reach)
  need(x, z) { return Math.hypot(x - this.grip.x, z - this.grip.z) / REACH; }

  cast(hit, power) {
    const a = this.app, g = this.grip;
    if (this.fish) this.end();
    const dx = hit.x - g.x, dz = hit.z - g.z, D = Math.hypot(dx, dz) || 1, ux = dx / D, uz = dz / D;
    const need = D / REACH, over = power - need;
    // short of the mark, on it, or past it; the further off, the wider the scatter
    const dist = over < 0 ? power * REACH : D + Math.max(0, over - 0.08) * REACH * 0.6;
    const spread = 0.04 * dist + Math.abs(over) * 2.5, s = (Math.random() + Math.random() - 1) * spread;
    this.to = { x: g.x + ux * dist - uz * s, z: g.z + uz * dist + ux * s };
    this.slap = over > 0.25;
    this.from.copy(this.tipP);
    this.fly.x = this.from.x; this.fly.y = this.from.y; this.fly.z = this.from.z;   // (it leaves from the rod tip)
    this.state = 'cast'; this.t = 0; this.dur = 0.35 + dist / 30; this.driftText = 'Casting…';
    this.rodBack = -0.6; // snap forward
    a.audio.play('cast', { x: g.x, y: g.y, z: g.z, gain: 0.32, pitch: 0.9 + power * 0.25 });
  }

  hook() {
    const a = this.app, f = this.fish, k = kindOf(f);
    this.state = 'fight';
    // a bigger fish of a stronger kind pulls harder and lasts longer
    this.pull = k.pull * clamp(f.len / 0.4, 0.7, 1.4);
    this.T = 0.25; this.p = 0; this.slack = 0; this.run = 0; this.runT = 1.2; this.leap = 0; this.off = 0; this.tick = 0; this.over = 0;
    this.fightHud = { text: 'Fish on! Hold to reel in', T: this.T, steer: { side: this.side, run: 0 } };
    this.start = { x: f.x, z: f.z };
    // where it comes to hand: the water's edge on the angler's side (or your feet, if you're wading)
    const g = this.grip, dx = g.x - f.x, dz = g.z - f.z, L = Math.hypot(dx, dz) || 1;
    let s = 0;
    while (s < L - 0.6 && wet(f.x + dx / L * (s + 0.4), f.z + dz / L * (s + 0.4), 0.08)) s += 0.4;
    this.land = { x: f.x + dx / L * s, z: f.z + dz / L * s };
    const wl = level(f.x, f.z);
    splashFx(a.parts, f.x, wl, f.z, 0.4);
    this.disturb(f.x, f.z, 0.45, 0.06);
    a.audio.play('splash', { x: f.x, y: wl, z: f.z, gain: 0.7, size: 0.5 });
    this.spook(f.x, f.z, 6, 25); // the commotion puts the rest of the pool down
  }

  // how much the fish feel like feeding on this fly right now: a gentle swell round sunrise and sunset (the low sun),
  // steady through the day, quieter at night and in winter
  hatch() {
    const e = this.app.sky.sunDir.y, dry = this.flyKind === 'dry', winter = U.uSeason.value > 1.6;
    const golden = Math.exp(-(((e - 0.1) / 0.15) ** 2));   // 1 with the sun just up (or about to set), 0 by mid-morning
    const day = dry ? 0.8 + 0.7 * golden : 0.95 + 0.2 * golden;
    const v = lerp(day, dry ? 0.2 : 0.6, smoothstep(0.45, 0.8, U.uNight.value));
    return v * (winter ? (dry ? 0.25 : 0.9) : 1);
  }

  update(dt) {
    this.updateDivers(dt);
    if (!this.on) return;
    const a = this.app, ui = a.ui, c = a.controls;
    this.placeGrip();
    this.guardMove();
    // the field guide being open holds the moment still: no tension builds or slackens, no clock runs out (until the
    // book is fully away: while it closes it still covers the view and takes the clicks)
    const fo = ui.folio, frozen = !!fo && (fo.want || (!fo.warming && !!fo.el && fo.el.classList.contains('shown')));
    if (frozen) this.charge = null;
    else if (this.step(dt)) return;   // (the landed fish has just gone back: the readout is already away)
    c.noPan = this.state === 'fight' || this.state === 'net' || (!!this.charge && this.charge.t > 0.15);
    this.draw(dt);
    // the readout is read off the state as it now stands, after any change this frame, so it never lags a frame
    const h = this.hud();
    ui.setFishHud(h.text, h.bar, { mark: h.mark, steer: h.steer, fly: this.flyKind, canSwap: this.state === 'idle' || this.state === 'drift' });
  }

  // moving off mid-cast or mid-fight (a flight to a place, a long jump, sitting down) lets the line slip
  guardMove() {
    const g = this.grip, L = this.lastGrip, c = this.app.controls;
    const jump = this.gripSet ? Math.hypot(g.x - L.x, g.z - L.z) : 0;
    L.copy(g); this.gripSet = true;
    const flying = !!c.flight && c.flight !== this.ownFlight;
    if (flying && this.charge) this.charge = null;
    if (this.state === 'idle') return;
    const far = Math.hypot(this.fly.x - g.x, this.fly.z - g.z) > REACH + 15;
    if (!(jump > JUMP || flying || c.seat || far)) return;
    if (this.state === 'show') { this.t = Math.max(this.t, 1.8); return; }   // let it go at once
    const fishOn = this.state === 'take' || this.state === 'fight' || this.state === 'net';
    this.end(fishOn ? null : 'Reeled in as you moved off');
    if (fishOn) this.app.ui.toast('<div class="t-n">The line slipped free</div><div class="t-l">the fish swam off as you moved away</div>', 'small', 2600);
  }

  // one frame of the rod, the line and the fish; true when the landed fish has just been let go
  step(dt) {
    const a = this.app, c = a.controls, fly = this.fly, now = this.now();
    // loading the rod: it draws back as the power builds; a finger that starts dragging the land pans instead
    if (this.charge) {
      if (c.panning || c.touches.size > 1) this.charge = null;
      else {
        this.charge.t += dt;
        const pw = clamp(this.charge.t / FULL, 0, 1), hit = this.pointer(), H = this.chargeHud;
        H.bar = pw; H.mark = null; H.text = null; this.rodBack = pw;
        if (hit) {
          const n = this.need(hit.x, hit.z);
          H.mark = Math.min(n, 1);
          H.text = n > 1 ? 'Too far to reach from here' : pw < n - 0.05 ? 'Loading the rod… more' : pw > n + 0.25 ? 'Too much: it will slap down' : 'Let go to cast';
          this.aim.visible = this.charge.t > 0.15;
          this.aim.position.set(hit.x, hit.y + 0.03, hit.z);
          this.aim.scale.setScalar(0.25 + 0.04 * Math.hypot(hit.x - this.grip.x, hit.z - this.grip.z));
          this.aim.material.color.set(Math.abs(pw - n) < 0.08 ? 0x9fffb0 : 0xbff3ff);
        }
      }
    }
    if (!this.charge) { this.aim.visible = false; this.rodBack += (0 - this.rodBack) * Math.min(1, dt * 6); }

    if (this.state === 'cast') {
      this.t = Math.min(1, this.t + dt / this.dur);
      const k = this.t, e = 1 - (1 - k) * (1 - k);
      fly.x = lerp(this.from.x, this.to.x, e); fly.z = lerp(this.from.z, this.to.z, e);
      fly.y = lerp(this.from.y, level(fly.x, fly.z), k) + Math.sin(k * Math.PI) * (1 + this.dur * 2);
      if (k >= 1) this.landFly();
    } else if (this.state === 'drift') this.drift(dt, now);
    else if (this.state === 'take') {
      this.t += dt;
      const f = this.fish, wl = level(f.x, f.z), dry = this.flyKind === 'dry';
      if (dry) { f.y += (wl - 0.06 - f.y) * Math.min(1, dt * 8); fly.x = f.x + Math.sin(f.heading) * f.len * 0.45; fly.z = f.z + Math.cos(f.heading) * f.len * 0.45; fly.y = wl; }
      if (this.t > (dry ? 1.05 : 0.9)) {
        if (f.tarn) this.tarnQuietT = now + 6; else f.spookT = now + 20;
        this.end(dry ? 'Too slow: it spat the fly' : 'Too slow: it let go of the nymph');
      }
    } else if (this.state === 'fight') this.fight(dt);
    else if (this.state === 'net') {
      this.t += dt;
      const f = this.fish;
      f.heading += Math.sin(now * 9) * dt * 2;
      if (Math.random() < dt * 8) this.disturb(f.x, f.z, 0.2, 0.012);
      if (this.t > 2.6) { this.state = 'fight'; this.p = 0.72; this.run = Math.random() < 0.5 ? -1 : 1; this.runT = 1.4 * this.pull; this.say('It bolted from the net!'); }
    }
    if (this.noteT > 0) this.noteT -= dt;
    if (this.state === 'show' && this.show(dt)) return true;
    return false;
  }

  hud() {
    const touch = this.app.controls.touch, st = this.state, w = this.atTarn() ? 'the tarn' : 'the creek';
    let text = touch ? `Hold on ${w}, lift to cast` : `Hold on ${w} to load the rod, let go to cast`, bar = null, mark = null, steer = null;
    if (this.caught && st === 'idle') text += ` · ${this.caught} landed`;
    if (this.charge) { const H = this.chargeHud; bar = H.bar; mark = H.mark; if (H.text) text = H.text; }
    if (st === 'cast' || st === 'drift') { if (!this.charge) text = this.driftText ?? text; }
    else if (st === 'take') {
      const dry = this.flyKind === 'dry';
      text = touch ? (dry ? 'It rose to it! Tap!' : 'The indicator dipped! Tap!') : (dry ? 'It rose to it! Click!' : 'The indicator dipped! Click!');
    } else if (st === 'fight') { const F = this.fightHud; if (F) { text = F.text; bar = F.T; steer = F.steer; } }
    else if (st === 'net') text = touch ? 'It’s in close and tired: tap to net it!' : 'It’s in close and tired: click to net it!';
    else if (st === 'show') text = this.showText;
    if (this.noteT > 0 && !this.charge && st !== 'take' && st !== 'net' && st !== 'show') text = this.note;
    return { text, bar, mark, steer };
  }

  landFly() {
    const a = this.app, fly = this.fly;
    if (!wet(fly.x, fly.z, 0.02)) { this.driftText = null; this.end('Snagged in the grass. Cast again'); return; }
    this.state = 'drift'; this.t = 0; this.drag = 0; this.look = null; this.fish = null;
    this.driftText = this.flyKind === 'dry' ? 'Let it drift… watch the fly' : 'Let it drift… watch the indicator';
    this.lineLen = Math.hypot(fly.x - this.grip.x, fly.z - this.grip.z) + 1.0;
    fly.y = level(fly.x, fly.z);
    if (this.slap) {
      splashFx(a.parts, fly.x, fly.y, fly.z, 0.25); this.disturb(fly.x, fly.z, 0.4, 0.04);
      a.audio.play('plop', { x: fly.x, y: fly.y, z: fly.z, gain: 0.5 });
      this.spook(fly.x, fly.z, 3.5, 25);
      this.say('Slap! That put the fish down nearby');
    } else {
      this.disturb(fly.x, fly.z, 0.15, 0.008);
      a.audio.play('sip', { x: fly.x, y: fly.y, z: fly.z, gain: 0.3 });
      this.spook(fly.x, fly.z, 0.6, 15); // right on its nose
    }
  }

  drift(dt, now) {
    const a = this.app, fly = this.fly, dry = this.flyKind === 'dry', g = this.grip;
    const tarn = nearTarn(fly.x, fly.z);
    this.t += dt;
    const fl = flowAt(fly.x, fly.z, this._fl), wl = level(fly.x, fly.z);
    fly.x += fl.x * (dry ? 0.9 : 0.7) * dt; fly.z += fl.z * (dry ? 0.9 : 0.7) * dt;
    if (tarn) { const w = U.uWind.value; fly.x += w.x * w.z * 0.05 * dt; fly.z += w.y * w.z * 0.05 * dt; }   // the still tarn: only the breeze moves it
    // run out of line: the line pulls the fly across the current (it drags, and swings toward your bank)
    const dx = fly.x - g.x, dz = fly.z - g.z, D = Math.hypot(dx, dz);
    if (D > this.lineLen) { fly.x = g.x + dx / D * this.lineLen; fly.z = g.z + dz / D * this.lineLen; this.drag = Math.min(1, this.drag + dt * 2); }
    else this.drag = Math.max(0, this.drag - dt);
    const ride = a.water.surfaceOffset(fly.x, fly.z);   // over the pillows and troughs
    fly.y = dry ? wl + ride + 0.012 + Math.sin(now * 5) * 0.004 : wl - 0.28;
    this.driftText = this.drag > 0.3 ? (a.controls.touch ? 'It’s dragging: tap to mend the line' : 'It’s dragging: click to mend the line') : dry ? 'Let it drift… watch the fly' : 'Let it drift… watch the indicator';
    if (!wet(fly.x, fly.z, 0.03) || this.t > 22) { this.end(this.t > 22 ? 'Nothing this drift. Cast again' : 'The fly caught on the bank. Cast again'); return; }
    if (!this.fish) {
      const keen = this.hatch() * (1 - this.drag);
      if (tarn) {
        // a tarn trout cruising the deeper water may come up to it
        if (now < this.tarnQuietT) return;
        const depth = LAKE.y - groundAt(fly.x, fly.z), pref = (KIND.cutthroat[this.flyKind] + KIND.brook[this.flyKind]) / 2;
        if (Math.random() < dt * 0.32 * pref * keen * clamp(depth / 1.5, 0.25, 1)) {
          const f = this.borrow(fly.x, fly.z);
          if (f) { this.fish = f; this.look = { t: 0, dur: 0.8 + Math.random() * 1.4 }; this.driftText = 'A fish is following it…'; }
        }
        return;
      }
      // a trout holding within a few metres may notice it: likelier close by, when it comes down from upstream,
      // on the fly it prefers at this hour, and never while it drags
      for (const f of a.fish.list) {
        if (f.state !== 'hold' || (f.spookT || 0) > now) continue;
        const ddx = fly.x - f.x, ddz = fly.z - f.z, d = Math.hypot(ddx, ddz);
        if (d > 5) continue;
        const ff = flowAt(f.x, f.z, this._ff), fs = Math.hypot(ff.x, ff.z) || 1;
        const up = (ddx * -ff.x + ddz * -ff.z) / (d * fs || 1) > 0 ? 1 : 0.4;
        if (Math.random() < dt * 0.35 * kindOf(f)[this.flyKind] * keen * (1 - d / 5) * up) { this.fish = f; this.look = { t: 0, dur: 0.8 + Math.random() * 1.4 }; this.driftText = 'A fish is following it…'; break; }
      }
      return;
    }
    // following: it hangs just behind the fly, looking
    const f = this.fish, L = this.look;
    if (f.tarn) {
      // (we swim the borrowed trout ourselves: up from the deep water to just behind the fly)
      const ox = f.x - fly.x, oz = f.z - fly.z, od = Math.hypot(ox, oz) || 1;
      const tx = fly.x + ox / od * 0.25, tz = fly.z + oz / od * 0.25, mx = tx - f.x, mz = tz - f.z, md = Math.hypot(mx, mz);
      if (md > 0.02) { const s = Math.min(md, 1.3 * dt); f.x += mx / md * s; f.z += mz / md * s; }
      const want = Math.atan2(fly.x - f.x, fly.z - f.z), dh = Math.atan2(Math.sin(want - f.heading), Math.cos(want - f.heading));
      f.heading += dh * Math.min(1, dt * 4);
      f.y += (Math.max(groundAt(f.x, f.z) + 0.1, wl - 0.3) - f.y) * Math.min(1, dt * 1.5);
      swimAs(f, 0.06, 10, dt);
    } else {
      if (f.state !== 'hold') { this.fish = null; this.look = null; return; } // something else spooked it
      f.target.x = fly.x - fl.x * 0.15; f.target.z = fly.z - fl.z * 0.15; f.timer = 3;
    }
    L.t += dt;
    this.driftText = 'A fish is following it…';
    if (dry && L.t > L.dur - 0.5 && Math.random() < dt * 6) this.disturb(fly.x + (Math.random() - 0.5) * 0.3, fly.z + (Math.random() - 0.5) * 0.3, 0.12, 0.006);
    if (L.t < L.dur || Math.hypot(f.x - fly.x, f.z - fly.z) > 1.2) { if (L.t > L.dur + 3) this.refuse(f); return; }
    // the moment: take it, or turn away (bigger fish are warier; a dragging fly is always refused)
    const wary = clamp((f.len - 0.3) * 1.2, 0, 0.35);
    const pTake = this.drag > 0.2 ? 0 : clamp(0.2 + 0.25 * kindOf(f)[this.flyKind] * this.hatch() - wary + (dry ? 0 : 0.06), 0.06, 0.75);
    if (Math.random() > pTake) { this.refuse(f); return; }
    this.state = 'take'; this.t = 0; f.state = 'hooked'; this.look = null;
    this.charge = null; // a half-loaded recast is dropped: the press that follows sets the hook instead of casting away from the fish
    if (dry) { this.disturb(fly.x, fly.z, 0.3, 0.03); a.audio.play('plop', { x: fly.x, y: wl, z: fly.z, gain: 0.55 }); }
  }

  refuse(f) {
    if (f.tarn) { this.letGo(f); this.tarnQuietT = this.now() + 4; }
    else { f.spookT = this.now() + 15; f.target.x = f.home.x; f.target.z = f.home.z; f.timer = 2; }
    this.fish = null; this.look = null;
    this.say('It looked… and turned away');
  }

  fight(dt) {
    const a = this.app, f = this.fish, c = a.controls, holding = c.leftDown, k = kindOf(f);
    // the rod is steered by where the pointer is: left or right of the middle of the screen
    this.side = clamp((c.mouse.x - innerWidth / 2) / (innerWidth * 0.25), -1, 1);
    // runs: off to one side, taking line; steer the other way to turn it sooner
    this.runT -= dt;
    if (!this.run && this.runT < 0) { this.run = Math.random() < 0.5 ? -1 : 1; this.runT = (0.9 + Math.random() * 1.3) * this.pull; }
    const against = this.run && this.side * this.run < -0.3;
    let wl = level(f.x, f.z);
    if (this.run) {
      this.runT -= dt * (against ? 2.5 : 0);
      if (this.runT < 0) { this.run = 0; this.runT = (1.4 + Math.random() * 2.2) / this.pull; }
      // now and then it leaps clear of the water
      if (!this.leap && Math.random() < dt * k.leap) { this.leap = 0.9; a.audio.play('splash', { x: f.x, y: wl, z: f.z, gain: 0.6, size: 0.45 }); splashFx(a.parts, f.x, wl, f.z, 0.5); }
    }
    if (this.leap > 0) {
      this.leap -= dt;
      if (holding) this.T += dt * 2.2; // a tight line on a leaping fish tears the hook out
      if (this.leap <= 0) {
        this.leap = 0;
        splashFx(a.parts, f.x, wl, f.z, 0.6); a.audio.play('splash', { x: f.x, y: wl, z: f.z, gain: 0.7, size: 0.5 });
        if (this.T > 0.8) { this.end('It threw the hook mid-leap: let go when it jumps'); return; }
      }
    }
    if (holding) {
      this.T += dt * (0.3 + (this.run ? (against ? 0.45 : 1.2) * this.pull : 0));
      this.p += dt * (0.11 / this.pull) * (this.run ? (against ? 0.3 : -0.4) : 1);
      // the reel clicks as you wind; while the line is near breaking the drag screams (faster, higher)
      this.tick -= dt;
      if (this.tick < 0) { const strain = this.T > 0.8; this.tick = strain ? 0.045 : 0.095; a.audio.play('reel', { gain: strain ? 0.18 : 0.14, wet: 0, pitch: 0.9 + this.T * (strain ? 0.6 : 0.35) }); }
      this.slack = 0;
    } else {
      this.T -= dt * 0.75;
      this.p -= dt * 0.1 * Math.abs(this.run) * (against ? 0.3 : 1);
      this.slack = this.T < 0.1 ? this.slack + dt : 0;
    }
    this.T = clamp(this.T, 0, 1.2); this.p = clamp(this.p, 0, 1);
    // past breaking strain the line holds for a heartbeat (time to see the red bar and ease off), then parts
    this.over = this.T >= 1 ? (this.over || 0) + dt : Math.max(0, (this.over || 0) - dt * 2);
    if (this.over > 0.4) { a.audio.play('tick', { gain: 0.6, wet: 0.1 }); this.end('Snap! The line broke'); return; }
    if (this.slack > 4) { this.end('The line went slack and it threw the hook'); return; }
    // where it is: along the way in, off to the side it's running
    this.off = clamp(this.off + this.run * dt * 1.4 * this.pull * (against ? 0.4 : 1) - this.off * dt * 0.4, -3.5, 3.5);
    const px = lerp(this.start.x, this.land.x, this.p), pz = lerp(this.start.z, this.land.z, this.p);
    const dx = this.land.x - this.start.x, dz = this.land.z - this.start.z, L = Math.hypot(dx, dz) || 1;
    const wob = Math.sin(this.now() * 2.3) * 0.3 * (1 - this.p * 0.6);
    const nx = px - dz / L * (this.off + wob), nz = pz + dx / L * (this.off + wob);
    if (wet(nx, nz, 0.05)) { f.heading = Math.atan2(nx - f.x, nz - f.z) || f.heading; f.x = nx; f.z = nz; }
    else this.off *= 0.9;
    wl = level(f.x, f.z);
    if (this.leap > 0) { const s = 1 - this.leap / 0.9; f.y = wl + Math.sin(s * Math.PI) * (0.35 + f.len); f.pitch = (0.5 - s) * 2.2; }
    else { f.y = wl - 0.08 - Math.abs(this.run) * 0.1; f.pitch = 0; }
    this.fly.x = f.x; this.fly.z = f.z; this.fly.y = Math.max(wl, f.y);
    if (Math.random() < dt * 6) this.disturb(f.x, f.z, 0.25, 0.012 + Math.abs(this.run) * 0.02);
    if (this.p >= 1) { this.state = 'net'; this.t = 0; this.run = 0; this.leap = 0; return; }
    const dir = this.run < 0 ? 'left ◀' : 'right ▶', steerTo = this.run < 0 ? 'right' : 'left';
    const text = this.leap > 0 ? 'It’s leaping! Let go!' : this.over > 0 ? 'It’s about to break: let go!' : this.run ? (against ? `It’s turning… keep the rod ${steerTo}` : `It’s running ${dir}: steer the rod ${steerTo}`) : holding && this.T > 0.8 ? 'The line is tight: ease off!' : 'Fish on! Hold to reel in';
    const H = this.fightHud;
    H.text = text; H.T = this.T; H.steer.side = this.side; H.steer.run = this.run;
  }

  // the angler stands at the camera's focus, a little to the right of where you look
  placeGrip() {
    const a = this.app, f = a.controls.smoothTarget, cam = a.camera.position;
    const fx = f.x - cam.x, fz = f.z - cam.z, L = Math.hypot(fx, fz) || 1;
    const x = f.x - fz / L * 0.35 - fx / L * 0.4, z = f.z + fx / L * 0.35 - fz / L * 0.4;
    this.grip.set(x, a.interact.surfaceY(x, z) + 1.1, z);
  }

  draw() {
    const a = this.app, g = this.grip, fly = this.fly, live = this.state !== 'idle', I = a.interact;
    // the rod: from the grip toward the fly (or the aim), raised; drawn back while loading, bent by the line
    const to = live ? fly : this.charge ? (this.pointer() || fly) : null;
    let hx = 0, hz = -1;
    if (to) { const dx = to.x - g.x, dz = to.z - g.z, D = Math.hypot(dx, dz) || 1; hx = dx / D; hz = dz / D; }
    else { const cam = a.camera.position, dx = g.x - cam.x, dz = g.z - cam.z, D = Math.hypot(dx, dz) || 1; hx = dx / D; hz = dz / D; }
    const tension = this.state === 'fight' ? this.T : this.state === 'net' ? 0.5 : 0;
    const elev = 0.75 + this.rodBack * 1.0 + tension * 0.25;
    const yaw = this.state === 'fight' ? this.side * 0.6 : 0, cy = Math.cos(yaw), sy = Math.sin(yaw);
    const rx = hx * cy - hz * sy, rz = hx * sy + hz * cy;
    const bend = (0.06 + tension * 0.3 + Math.max(0, this.rodBack) * 0.15) * ROD;
    const ce = Math.cos(elev), se = Math.sin(elev);
    for (let i = 0; i < 8; i++) {
      const s = i / 7;
      this.rodPts[i].set(g.x + rx * ce * s * ROD, g.y + se * s * ROD - bend * s * s, g.z + rz * ce * s * ROD);
    }
    this.tipP.copy(this.rodPts[7]);
    this.rod.visible = true;
    this.tube(this.rod, this.rodCurve, 24, this.rodR);
    // the line: from the rod tip to the fly, sagging less the tighter it's pulled
    this.line.visible = this.flyM.visible = live;
    this.indM.visible = live && this.flyKind === 'nymph' && this.state !== 'fight' && this.state !== 'net' && this.state !== 'show';
    if (!live) return;
    const tip = this.tipP, L = Math.hypot(fly.x - tip.x, fly.y - tip.y, fly.z - tip.z), sag = L * 0.06 * (1 - Math.min(1, tension));
    const surfaced = this.flyKind === 'nymph' && this.state !== 'fight' && this.state !== 'net' && this.state !== 'show';
    let end = fly;
    if (surfaced) { end = this._end; end.x = fly.x; end.y = level(fly.x, fly.z) + 0.02; end.z = fly.z; }
    for (let i = 0; i < N; i++) {
      const k = i / (N - 1);
      const x = lerp(tip.x, end.x, k), z = lerp(tip.z, end.z, k);
      // a slack line lies on the water (or the bank) rather than sinking through it
      const floor = I.surfaceY(x, z) + 0.015;
      this.pts[i].set(x, Math.max(floor, lerp(tip.y, end.y, k) - Math.sin(k * Math.PI) * sag), z);
    }
    this.tube(this.line, this.curve, 40, this.lineR);
    this.flyM.position.set(fly.x, fly.y, fly.z);
    if (this.indM.visible) {
      // the strike indicator rides the surface over the nymph and dips when a fish takes it
      this.indM.position.set(fly.x, level(fly.x, fly.z) + this.app.water.surfaceOffset(fly.x, fly.z) + 0.03 - (this.state === 'take' ? 0.07 : 0) + Math.sin(this.now() * 4) * 0.005, fly.z);
    }
  }

  // update a pre-allocated 4-sided tube in-place along a curve; radius(s, point) sets each ring's size. (The tangent
  // is taken from two nearby points into scratch vectors: Curve.getTangent makes new vectors on every call.)
  tube(mesh, curve, n, radius) {
    const p = mesh.geometry.attributes.position, arr = p.array;
    for (let j = 0; j <= n; j++) {
      const u = j / n;
      curve.getPoint(u, _c);
      curve.getPoint(Math.max(0, u - 1e-3), _ta); curve.getPoint(Math.min(1, u + 1e-3), _tb);
      _t.subVectors(_tb, _ta);
      if (_t.lengthSq() < 1e-12) _t.set(0, 0, 1); else _t.normalize();
      if (j === 0) {
        _up.set(Math.abs(_t.y) < 0.9 ? 0 : 1, Math.abs(_t.y) < 0.9 ? 1 : 0, 0);
        _n.crossVectors(_t, _up).normalize();
      } else {
        _n.addScaledVector(_t, -_n.dot(_t));
        if (_n.lengthSq() < 1e-6) _n.set(1, 0, 0); else _n.normalize();
      }
      _b.crossVectors(_n, _t);
      const r = radius(u, _c), base = j * 12;
      arr[base]     = _c.x + _n.x * r; arr[base + 1]  = _c.y + _n.y * r; arr[base + 2]  = _c.z + _n.z * r;
      arr[base + 3] = _c.x + _b.x * r; arr[base + 4]  = _c.y + _b.y * r; arr[base + 5]  = _c.z + _b.z * r;
      arr[base + 6] = _c.x - _n.x * r; arr[base + 7]  = _c.y - _n.y * r; arr[base + 8]  = _c.z - _n.z * r;
      arr[base + 9] = _c.x - _b.x * r; arr[base + 10] = _c.y - _b.y * r; arr[base + 11] = _c.z - _b.z * r;
    }
    p.needsUpdate = true;
  }

  // held up in the hand for a moment (lifted from the water's edge to just in front of the angler, side-on to you,
  // steady), lowered back, and let go
  show(dt) {
    const f = this.fish, H = this.hold, g = this.grip;
    this.t += dt;
    const up = smoothstep(0, 0.35, this.t) * (1 - smoothstep(1.5, 1.8, this.t));
    const wl = level(H.x0, H.z0);
    f.x = lerp(H.x0, H.x, up); f.z = lerp(H.z0, H.z, up);
    f.y = lerp(wl - 0.05, g.y - 0.15, up);
    f.heading = H.heading; f.pitch = 0;
    swimAs(f, 0.04, 6, dt);
    this.fly.x = f.x; this.fly.z = f.z; this.fly.y = f.y;
    if (this.t < 1.8) return false;
    f.x = H.x0; f.z = H.z0;
    splashFx(this.app.parts, f.x, wl, f.z, 0.5);
    this.disturb(f.x, f.z, 0.4, 0.05);
    this.app.audio.play('splash', { x: f.x, y: wl, z: f.z, gain: 0.6, size: 0.45 });
    f.y = wl - 0.1;
    this.end();
    this.app.ui.setFishHud(null);
    return true;
  }

  landed(f) {
    const a = this.app, cm = Math.round(f.len * 100), id = f.pick.guide;
    this.caught++;
    a.ui.save('riffle.catches', String(this.caught));
    const prev = this.best[id];
    const best = !(Number.isFinite(prev) && prev >= cm);   // (a corrupt entry is simply replaced)
    if (best) { this.best[id] = cm; a.ui.save('riffle.bestCatch', JSON.stringify(this.best)); }
    const wl = level(f.x, f.z);
    splashFx(a.parts, f.x, wl, f.z, 0.6);
    a.audio.play('splash', { x: f.x, y: wl, z: f.z, gain: 0.8, size: 0.6 });
    a.audio.play('chime', { gain: 0.45, wet: 0.4 });
    a.ui.discover(id, 'caught');
    a.ui.renderGuide();
    a.ui.toast(`<div class="t-n">${f.pick.label}, ${cm} cm${best ? ' · your best yet' : ''}</div><div class="t-l">your ${nth(this.caught)} fish · back it goes</div>`, 'small', 3600);
    // where it's held: a step out from the angler toward where it came in, turned side-on to the view
    const g = this.grip, H = this.hold, cam = a.camera.position;
    const dx = f.x - g.x, dz = f.z - g.z, D = Math.hypot(dx, dz) || 1, r = Math.min(0.75, D);
    H.x0 = f.x; H.z0 = f.z; H.x = g.x + dx / D * r; H.z = g.z + dz / D * r;
    const vx = H.x - cam.x, vz = H.z - cam.z;
    H.heading = Math.atan2(-vz, vx);
    this.state = 'show'; this.t = 0; this.showText = `${f.pick.label}, ${cm} cm`;
  }
}
