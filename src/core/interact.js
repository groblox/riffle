// Picking & interaction: hover labels, clicks on creatures/plants/rocks/water/ground,
// dragging a hand through the water, carrying / stacking / throwing / turning over stones,
// skipping stones, planting flowers, floating leaves, whistling.
import * as THREE from 'three';
import { U } from './env.js';
import { groundAt, waterLevel, isWater, bioAt, normalAt, flowAt, streamTurb, WF_Z, LAKE } from '../world/shape.js';
import { splashFx, dustFx } from '../fx/particles.js';
import { waterRing } from '../fx/tackle.js';
import { rockTopAt } from '../world/rocks.js';
import { TREE_IDS, FLOWER_IDS } from '../ui/guide.js';
import { flowerWilt } from '../critters/bugs.js';
import { clamp } from '../noise.js';
import { windPower, flatThrow, lob, touchWater, skipWords, G } from './skipping.js';
import { creekLog, logBest } from './creeklog.js';

const TREE_LABEL = { aspen: 'Quaking Aspen', spruce: 'Engelmann Spruce', juniper: 'Utah Juniper', sage: 'Big Sagebrush', rabbit: 'Rubber Rabbitbrush', willow: 'Willow & Red-osier Dogwood', oak: 'Gambel Oak' };
const FLOWER_LABEL = ['Colorado Blue Columbine', 'Indian Paintbrush', 'Purple Aster', 'Blanketflower'];
// things that never move or flee: an animal just behind one of these (a lizard behind a sagebrush) is still the pick
const STILL = new Set(['tree', 'cactus', 'rock', 'flower', 'camp', 'fossil']);
const ANIMAL_LEAD = 3;     // m: how far behind a bush or boulder an animal may sit and still be the one picked
const TARN_REACH = LAKE.r + 4;
// open water in the tarn's basin (the creek's own water is isWater); g is the ground height there
const tarnAt = (x, z, g) => Math.hypot(x - LAKE.x, z - LAKE.z) < TARN_REACH && g < LAKE.y;

export class Interaction {
  constructor(app) {
    this.app = app;
    this.ray = new THREE.Raycaster();
    this.cursor = { x: 0, y: 0, z: 0, active: false, water: false };
    this.hovered = null;
    this.seatHintT = -1e9;
    this.dragAcc = 0;
    this.stones = [];
    this.lastHoverT = 0;
    this.windup = null;     // { t, key } while a skipping stone is wound up (F held, or a finger with the stone tool)
    this.skipLog = null;    // the last throw: { skips, dist }
    // skipping stones: a few flat pebbles, used over and over
    const pebble = new THREE.SphereGeometry(1, 14, 9), pp = pebble.attributes.position;
    for (let i = 0; i < pp.count; i++) { const x = pp.getX(i), y = pp.getY(i), z = pp.getZ(i); pp.setXYZ(i, x * (1 + 0.1 * Math.sin(Math.atan2(z, x) * 2 + 0.6)), Math.sign(y) * Math.abs(y) ** 0.8 * 0.3, z * 0.84); }
    pebble.computeVertexNormals();
    this.pebbles = [0x77706a, 0x8a6f5c, 0x5f6468, 0x948a7a, 0x6b5f58].map((color) => {
      const m = new THREE.Mesh(pebble, new THREE.MeshStandardMaterial({ color, roughness: 0.45 }));
      m.castShadow = true; m.visible = false;
      app.scene.add(m);
      return m;
    });
    this.nextPebble = 0;
    // soft cursor ring that hugs the ground / water
    const ringGeo = new THREE.RingGeometry(0.82, 1.0, 48).rotateX(-Math.PI / 2);
    this.ringMat = new THREE.MeshBasicMaterial({ color: 0xfff1dc, transparent: true, opacity: 0.0, depthWrite: false, blending: THREE.AdditiveBlending });
    this.ring = new THREE.Mesh(ringGeo, this.ringMat);
    this.ring.renderOrder = 5; this.ring.frustumCulled = false;
    app.overlay.add(this.ring);
    this.ringPulse = 0;
    const c = app.controls;
    c.on('click', (e) => { this.ringPulse = 1; this.click(e); });
    c.on('down', () => { this.dragging = true; this.pressDown(); });
    c.on('up', (e) => { this.dragging = false; this.pressUp(e); });
    this.press = null;      // stone under the pointer when the button went down
    this.carrying = null;   // stone being carried
    app.rocks.onImpact = (rk, x, y, z, speed, water, what) => this.rockImpact(rk, x, y, z, speed, water, what);
    app.rocks.onMoved = (rk, from) => this.rockMoved(rk, from);
    c.on('key', (e) => this.key(e));
    // touch: there is no hover, so a tap shows the name of what it touched for a moment, and a hold
    // (press, keep still) shows it while the finger stays down and turns the finger into the hand
    c.on('hold', () => { this.ringPulse = 1; this.tapT = 0; try { navigator.vibrate && navigator.vibrate(8); } catch { /* not allowed */ } });
    this.tapT = 0;          // a tap's label and ring linger this long
    this.tapPick = null;
    this.tool = null;       // armed from the touch tray: the next tap skips a stone, plants or floats a leaf there
    this.pin = null;        // touch, placing a camp: the spot last tapped (the ghost waits there)
    this._up = new THREE.Vector3(0, 1, 0);
    this._curV = new THREE.Vector3();
    this._pv = new THREE.Vector3();
    this._hit = { x: 0, y: 0, z: 0, t: 0, water: false };   // the per-frame cursor march, filled in place
    this._sw = false;          // surfaceY's last answer: water or not
    // the pickables that never move (trees, shrubs, flowers, stones) are gathered once, and again only when one of
    // those sets changes; animals, the camp and fossils are asked at each pick, as they move and come and go
    this.still = []; this.stillKey = '';
    // rings drawn on the water: they stand in for a splash on the tarn, which has no ripple simulation of its own, and
    // sharpen the ones worth noticing on the creek (a skip, a rise)
    this.rings = [];
    for (let i = 0; i < 24; i++) {
      const m = waterRing();
      app.overlay.add(m);
      this.rings.push({ m, t: 1, life: 1, r: 1, a: 0, tarn: true });
    }
    this._rf = { x: 0, z: 0 };
  }

  // ---- water anywhere: the creek, or the alpine tarn ----
  // the water's surface at (x, z), or null on dry land
  waterY(x, z) {
    const g = groundAt(x, z);
    if (tarnAt(x, z, g)) return LAKE.y;
    return isWater(x, z) ? waterLevel(z) : null;
  }
  nearTarn(x, z, pad = 2) { return Math.hypot(x - LAKE.x, z - LAKE.z) < TARN_REACH + pad; }
  // stir the water: the creek's ripple simulation, or rings spreading on the tarn
  disturb(x, z, radius = 0.4, strength = 0.06) {
    if (this.nearTarn(x, z)) this.ripple(x, z, radius, strength);
    else this.app.water.disturb(x, z, radius, strength);
  }
  ripple(x, z, radius = 0.4, strength = 0.06, y = LAKE.y) {
    let R = null;   // a free ring, or else the one nearest its end
    for (const q of this.rings) {
      if (!q.m.visible) { R = q; break; }
      if (!R || q.t / q.life > R.t / R.life) R = q;
    }
    R.t = 0; R.life = 1.1 + Math.min(1.4, strength * 14); R.r = radius; R.a = clamp(0.25 + strength * 5, 0.25, 0.75);
    R.tarn = y === LAKE.y; R.y = y;
    R.m.position.set(x, y + (R.tarn ? 0.02 : 0.03 + this.app.water.surfaceOffset(x, z)), z);
    R.m.scale.setScalar(radius * 0.5);
    R.m.material.uniforms.uA.value = R.a;
    R.m.visible = true;
  }
  updateRings(dt) {
    for (const R of this.rings) {
      if (!R.m.visible) continue;
      R.t += dt;
      const k = R.t / R.life;
      if (k >= 1) { R.m.visible = false; continue; }
      R.m.scale.setScalar(R.r * (0.5 + k * 3.2));
      R.m.material.uniforms.uA.value = R.a * (1 - k) * (1 - k);
      if (R.tarn) continue;
      // on the creek a ring goes along with the current, on whatever the surface is doing
      const p = R.m.position, f = flowAt(p.x, p.z, this._rf);
      p.x += f.x * dt * 0.85; p.z += f.z * dt * 0.85;
      if (Math.abs(p.z - WF_Z) < 1.5) { R.m.visible = false; continue; }
      p.y = waterLevel(p.z) + 0.03 + this.app.water.surfaceOffset(p.x, p.z);
    }
  }
  setTool(t) {
    // seated in a chair or the tent the hands are only for looking about (TR-082, GP-038-5): no tool, a word instead
    if (t && this.tool !== t && this.app.controls.seat) { this.seatedHint(t === 'fish' ? 'fish' : 'do that'); return; }
    this.cancel();
    this.tool = this.tool === t ? null : t;
    this.app.ui.setTool(this.tool);
    this.app.fishing.setOn(this.tool === 'fish');
  }

  // a gesture half made is dropped (the window changed, the field guide came up, another tool was picked): a stone being
  // wound up goes back in the pocket, a loaded cast comes down
  cancel() {
    if (this.windup) { this.windup = null; this.app.controls.noPan = false; }
    if (this.app.fishing) this.app.fishing.cancel();
  }

  // what a key or a tool button that needs your feet says while you sit (at most every couple of seconds)
  seatedHint(what = 'do that') {
    const now = performance.now();
    if (now - this.seatHintT < 2500) return;
    this.seatHintT = now;
    this.app.ui.toast(`<div class="t-n">Get up first</div><div class="t-l">then you can ${what} · Esc to get up</div>`, 'small', 2400);
  }

  // ---- ray helpers ----
  setRay() {
    this.ray.setFromCamera(this.app.controls.mouseNdc, this.app.camera);
    return this.ray.ray;
  }
  // the height of whatever is underfoot: the creek's or the tarn's water, else the ground (this._sw says which)
  surfaceY(x, z) {
    const g = groundAt(x, z);
    if (tarnAt(x, z, g)) { this._sw = true; return LAKE.y; }
    if (isWater(x, z)) { this._sw = true; return waterLevel(z); }
    this._sw = false; return g;
  }
  surfaceAt(x, z) { const y = this.surfaceY(x, z); return { y, water: this._sw }; }
  // where a ray meets the ground or the water; `out`, if given, is filled in place of a new object
  marchGround(ray, maxT = 700, out) {
    const o = ray.origin, d = ray.direction;
    let t = 0.3, prevT = 0;
    while (t < maxT) {
      const x = o.x + d.x * t, y = o.y + d.y * t, z = o.z + d.z * t;
      if (y < this.surfaceY(x, z)) {
        let a = prevT, b = t;
        for (let i = 0; i < 14; i++) {
          const m = (a + b) / 2;
          const mx = o.x + d.x * m, my = o.y + d.y * m, mz = o.z + d.z * m;
          if (my < this.surfaceY(mx, mz)) b = m; else a = m;
        }
        const x2 = o.x + d.x * b, z2 = o.z + d.z * b;
        const y2 = this.surfaceY(x2, z2), r = out || {};
        r.x = x2; r.y = y2; r.z = z2; r.t = b; r.water = this._sw;
        return r;
      }
      prevT = t;
      t += Math.max(0.12, t * 0.012);
    }
    return null;
  }

  // the pickables that stay put, gathered again only when one of their sets grows or shrinks (a planted flower)
  stillPickables() {
    const a = this.app, v = a.veg, rk = a.rocks.rocks;
    const key = `${v.trees.length}/${v.shrubs.length}/${v.flowers.length}/${rk.length}`;
    if (key === this.stillKey) return this.still;
    this.stillKey = key;
    const list = this.still; list.length = 0;
    for (const t of v.trees) {
      if (!t.pick) {
        // sagebrush and rabbitbrush are low and wide: a snug volume round the bush itself (no taller than the bush),
        // so what shelters behind it can still be picked
        const small = ['sage', 'rabbit'].includes(t.kind);
        t.pick = { x: t.x, y: t.y + t.h * (small ? 0.45 : 0.62), z: t.z, r: small ? Math.max(0.4, Math.min(t.r * 0.45, t.h * 0.8)) : t.r * 1.05, label: TREE_LABEL[t.kind], guide: TREE_IDS[t.kind], kind: 'tree', obj: t, lowPri: true };
      }
      list.push(t.pick);
    }
    for (const s of v.shrubs) {
      if (s.kind !== 'pear') continue;
      if (!s.pick) s.pick = { x: s.x, y: s.y + 0.25, z: s.z, r: Math.max(0.35, s.r), label: 'Plains Prickly Pear', guide: 'pricklypear', kind: 'cactus', obj: s, lowPri: true };
      list.push(s.pick);
    }
    for (const f of v.flowers) {
      if (!f.pick) f.pick = { x: f.x, y: f.y + f.s * 0.7, z: f.z, r: 0.38, label: FLOWER_LABEL[f.type], guide: FLOWER_IDS[f.type], kind: 'flower', obj: f };
      list.push(f.pick);
    }
    for (const r of rk) {
      if (r.r < 0.16) continue;
      if (!r.pick) {
        const small = a.rocks.canCarry(r);
        const name = r.erratic ? 'Glacial Erratic' : r.stepping ? 'Stepping Stone' : r.kind === 0 ? (small ? 'Sandstone Chunk' : 'Sandstone Boulder') : (small ? 'Granite Cobble' : 'Granite Boulder');
        r.pick = { x: r.center.x, y: r.center.y, z: r.center.z, r: Math.max(r.radius * 0.85, 0.28), label: name, hint: small ? 'drag to carry · click to turn over' : null, guide: r.kind === 0 ? 'sandstone' : 'granite', kind: 'rock', obj: r, lowPri: !small };
      }
      list.push(r.pick);
    }
    return list;
  }

  // everything pickable as one list (for tools and tests: picking itself walks the parts without joining them)
  allPickables() {
    const a = this.app, list = [];
    for (const c of a.critterList) list.push(...c.pickables());
    if (a.camp) list.push(...a.camp.pickables());
    if (a.fossils) list.push(...a.fossils.pickables());
    for (const p of this.stillPickables()) if (!(p.kind === 'rock' && p.obj.moving)) list.push(p);
    return list;
  }

  // the nearest pickable along the ray, short of maxT (just past the ground or water it meets); fish may be picked
  // as far as wetT (the bed under the water), so a trout deep in a pool can still be clicked
  pickObject(ray, maxT, wetT = maxT) {
    const a = this.app;
    this._best = null; this._bestS = Infinity;
    for (const c of a.critterList) this.pickFrom(c.pickables(), ray, maxT, wetT);
    if (a.camp) this.pickFrom(a.camp.pickables(), ray, maxT, wetT);
    if (a.fossils) this.pickFrom(a.fossils.pickables(), ray, maxT, wetT);
    this.pickFrom(this.stillPickables(), ray, maxT, wetT);
    const best = this._best; this._best = null;
    return best;
  }
  pickFrom(list, ray, maxT, wetT) {
    const o = ray.origin, d = ray.direction, v = this._pv;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p.kind === 'rock') {
        const rk = p.obj;
        if (rk.moving) continue;
        p.x = rk.center.x; p.y = rk.center.y; p.z = rk.center.z;   // a stone that was moved is picked where it lies now
      }
      v.set(p.x - o.x, p.y - o.y, p.z - o.z);
      const tc = v.dot(d);
      if (tc < 0) continue;
      const d2 = v.lengthSq() - tc * tc;
      // small things get a forgiving, distance-scaled radius
      const r = p.lowPri ? p.r : Math.max(p.r, tc * 0.012);
      if (d2 > r * r) continue;
      const th = tc - Math.sqrt(r * r - d2);
      if (th >= (p.kind === 'fish' ? wetT : maxT)) continue;
      // a flower gone over with the season (browned to a stalk, or gone) is no longer there to name or to bloom
      if (p.kind === 'flower' && flowerWilt(p.obj, U.uSeason.value) > 0.8) continue;
      // small things win over big ones just in front of them, and animals over a bush or boulder they sit behind
      const score = th - (p.lowPri ? 0 : STILL.has(p.kind) ? 0.8 : ANIMAL_LEAD);
      if (score < this._bestS) { this._bestS = score; this._best = p; }
    }
  }

  // how far along the ray picking may reach: just past the ground or water it meets, and for fish, down through the
  // water to the bed beneath it
  pickReach(ray, hit) {
    if (!hit) return [800, 800];
    const near = hit.t + 0.5;
    if (!hit.water) return [near, near];
    const depth = Math.max(0, hit.y - groundAt(hit.x, hit.z));
    return [near, hit.t + Math.min(10, depth / Math.max(0.12, -ray.direction.y)) + 0.6];
  }

  update(dt) {
    const a = this.app, c = a.controls, touch = c.touch;
    const placing = a.camp && a.camp.placing, angling = this.tool === 'fish';
    const ray = this.setRay();
    const cur = this.cursor;
    this.tapT = c.panning || c.touches.size > 1 ? 0 : Math.max(0, this.tapT - dt);
    if (touch && placing) {
      // the ghost camp waits where it was last tapped (first, the middle of the view)
      if (!this.pin) {
        this.ray.setFromCamera({ x: 0, y: -0.15 }, a.camera);
        this.pin = this.marchGround(this.ray.ray);
        this.setRay();
      }
      if (this.pin) { cur.x = this.pin.x; cur.y = this.pin.y; cur.z = this.pin.z; cur.water = this.pin.water; }
      cur.active = !!this.pin && c.enabled;
    } else {
      if (!placing) this.pin = null;
      const hit = this.marchGround(ray, 700, this._hit);
      const inside = touch ? c.held || this.tapT > 0 : a.pointerInside;
      this.hitOk = !!hit;
      if (hit) { cur.x = hit.x; cur.y = hit.y; cur.z = hit.z; cur.water = hit.water; cur.active = c.enabled && inside; this.hitT = hit.t; }
      else cur.active = false;
    }
    // hover pick (throttled)
    this.lastHoverT -= dt;
    if (this.lastHoverT < 0) {
      this.lastHoverT = 0.06;
      const m = c.mouse;
      if (touch) {
        let reach = null;
        if (!placing && !this.carrying && !angling && c.held && cur.active) reach = this.pickReach(ray, this.hitOk ? this._hit : null);
        this.hovered = placing || this.carrying || angling ? null : reach ? this.pickObject(ray, reach[0], reach[1]) : this.tapT > 0 ? this.tapPick : null;
        if (placing) a.ui.showTooltip(cur.active ? a.camp.placeLabel : null, m.x, m.y, a.camp.placeHint, true);
        else a.ui.showTooltip(this.hovered && !c.panning ? this.hovered.label : null, m.x, m.y, this.hovered && this.hovered.hint, true);
      } else {
        let hov = null;
        // (riding a leaf boat, the world goes by under a still pointer: only name what is pointed at)
        const idle = a.boats && a.boats.riding && m.x === this.hoverX && m.y === this.hoverY;
        this.hoverX = m.x; this.hoverY = m.y;
        if (c.enabled && a.pointerInside && !this.carrying && !placing && !angling && !idle) {
          const reach = this.pickReach(ray, cur.active && this.hitOk ? this._hit : null);
          hov = this.pickObject(ray, reach[0], reach[1]);
        }
        this.hovered = hov;
        const grabbable = this.hovered && this.hovered.kind === 'rock' && a.rocks.canCarry(this.hovered.obj);
        a.canvas.classList.toggle('hover', !!this.hovered || (cur.active && cur.water));
        a.canvas.classList.toggle('grab', !!grabbable && !this.carrying);
        a.canvas.classList.toggle('grabbing', !!this.carrying);
        if (placing) a.ui.showTooltip(cur.active && !c.dragging ? a.camp.placeLabel : null, m.x, m.y, a.camp.placeHint);
        else a.ui.showTooltip(this.hovered && !c.dragging ? this.hovered.label : null, m.x, m.y, this.hovered && this.hovered.hint);
      }
    }
    // carrying a stone: lift it once the pointer starts to drag (a finger has to hold first), then it follows the cursor
    if (this.press && !this.carrying && c.leftDown && c.moved > 6 && (!touch || c.held)) {
      const rk = this.carrying = this.press; this.press = null;
      const x0 = rk.cx, z0 = rk.cz, wet = this.stoneWet(rk), fresh = !rk.lifted;
      a.rocks.grab(rk);
      a.audio.play('scrape', { x: x0, y: rk.y, z: z0, gain: 0.35, size: rk.r });
      this.lifted(rk);
      this.uncover(x0, z0, rk.r, wet, fresh, rk);
    }
    if (this.carrying && cur.active) a.rocks.holdAt(this.carrying, cur.x, cur.z);
    // cursor parts the grass
    const P = U.uPushers.value;
    if (cur.active && !cur.water) P[0].set(cur.x, cur.y, cur.z, a.controls.leftDown ? 1.4 : 0.85);
    else P[0].set(0, -1000, 0, 0);
    // hand in the water
    if (this.dragging && !this.carrying && !this.press && !placing && this.tool !== 'fish' && !c.seat && c.leftDown && cur.active && cur.water && c.moved > 4 && (!touch || c.held)) {
      this.dragAcc += dt;
      if (this.dragAcc > 0.035) {
        this.dragAcc = 0;
        this.disturb(cur.x, cur.z, 0.32, 0.018);
        a.fish.scare(cur.x, cur.z, 2.5);
        if (Math.random() < 0.08) a.audio.play('plop', { x: cur.x, y: cur.y, z: cur.z, gain: 0.25 });
      }
    }
    if (this.windup) this.wind(dt);
    this.updateStones(dt);
    this.updateRings(dt);
    // cursor ring
    const show = cur.active && !c.dragging || (cur.active && c.leftDown);
    const wound = this.windup ? windPower(this.windup.t) : 0;
    const target = show && !a.ui.hidden && !angling ? (wound ? 0.3 + wound * 0.45 : this.hovered || this.carrying ? 0.55 : 0.22) : 0;
    this.ringMat.opacity += (target - this.ringMat.opacity) * Math.min(1, dt * 10);
    if (cur.active) {
      const n = cur.water ? this._up : normalAt(cur.x, cur.z, this._nrm || (this._nrm = new THREE.Vector3()));
      const camD = a.camera.position.distanceTo(this._curV.set(cur.x, cur.y, cur.z));
      this.ringPulse = Math.max(0, this.ringPulse - dt * 2.5);
      const s = clamp(camD * 0.012, 0.18, 1.6) * (1 + this.ringPulse * 0.8) * (wound ? 1.5 - wound : this.hovered ? 1.15 + Math.sin(U.uTime.value * 6) * 0.06 : 1);
      this.ring.position.set(cur.x, cur.y + 0.03, cur.z);
      this.ring.quaternion.setFromUnitVectors(this._up, n);
      this.ring.scale.setScalar(s);
      this.ringMat.color.set(this.carrying || wound ? 0xffe2a8 : this.hovered ? 0xffc27a : cur.water ? 0xbff3ff : 0xfff1dc);
    }
  }

  scareAll(x, z, r) {
    for (const c of this.app.critterList) if (c.scare) c.scare(x, z, r);
  }
  // Something worth a look, not worth running from (unless it is right on top of them): a splash, a boat going by. Each
  // kind has its own way of taking notice, within r metres; k 0..1, how startling it is
  noticeAll(x, z, r, k = 0.5) {
    for (const c of this.app.critterList) if (c.notice) c.notice(x, z, r, k);
  }

  discover(p, how) { if (p && p.guide) this.app.ui.discover(p.guide, how); }

  click() {
    const a = this.app, touch = a.controls.touch;
    const ray = this.setRay();
    const hit = this.marchGround(ray);
    if (a.camp && a.camp.placing) {
      // a finger moves the ghost camp to the tapped spot; pitching it is a button (see UI context bar)
      if (touch) { if (hit) this.pin = hit; } else a.camp.confirm();
      return;
    }
    if (this.tool === 'fish' || performance.now() - (this.thrownAt || 0) < 80) return;   // (the press and its release have done it all)
    if (this.tool && hit) { this.useTool(hit); return; }
    const reach = this.pickReach(ray, hit);
    const p = this.pickObject(ray, reach[0], reach[1]);
    if (touch) { this.tapPick = p; this.tapT = p ? 1.8 : 0.5; this.lastHoverT = 0; }
    if (p) { this.clickObject(p, hit); return; }
    if (!hit) return;
    if (hit.water) {
      splashFx(a.parts, hit.x, hit.y, hit.z, 0.7);
      this.disturb(hit.x, hit.z, 0.55, 0.09);
      a.audio.play('splash', { x: hit.x, y: hit.y, z: hit.z, gain: 0.9, size: 0.7 });
      this.scareAll(hit.x, hit.z, 4);
      this.noticeAll(hit.x, hit.z, 8, 0.4);
    } else {
      const b = bioAt(hit.x, hit.z);
      const n = normalAt(hit.x, hit.z);
      if (n.y > 0.8 && b.canyon < 0.7) {
        a.hoppers.burst(hit.x, hit.z, 3 + Math.floor(Math.random() * 3));
        a.audio.play('rustle', { x: hit.x, y: hit.y, z: hit.z, gain: 0.35, size: 0.4 });
      } else {
        dustFx(a.parts, hit.x, hit.y, hit.z, b.canyon > 0.5 ? [0.75, 0.48, 0.32] : [0.55, 0.48, 0.38]);
        a.audio.play('tick', { x: hit.x, y: hit.y, z: hit.z, gain: 0.6 });
      }
      this.scareAll(hit.x, hit.z, 2.5);
    }
  }

  clickObject(p, hit) {
    const a = this.app;
    const o = p.obj;
    this.discover(p);
    switch (p.kind) {
      case 'fish':
        a.fish.scare(p.x, p.z, 1.5);
        this.disturb(p.x, p.z, 0.4, 0.04);
        a.audio.play('plop', { x: p.x, y: this.waterY(p.x, p.z) ?? waterLevel(p.z), z: p.z, gain: 0.4 });
        break;
      case 'butterfly': a.butterflies.scare(p.x, p.z, 1.5); a.audio.play('pop', { x: p.x, y: p.y, z: p.z, gain: 0.25 }); break;
      case 'dragonfly': a.dragonflies.scare(p.x, p.z, 1.5); break;
      case 'raven': p.sys.poke(o); break;
      case 'dipper': p.sys.flyAway(o, true); break;
      case 'heron': o.takeOff(); break;
      case 'chipmunk': case 'deer': case 'snake': p.sys.scare(p.x, p.z, 1); break;
      case 'lizard': if (o.state === 'bask' && Math.random() < 0.5) { o.push = 1; } else p.sys.scare(p.x, p.z, 1); break;
      case 'frog': p.sys.jump(o); break;
      case 'cactus': a.audio.play('tick', { x: p.x, y: p.y, z: p.z, gain: 0.4 }); break;
      case 'tree': {
        a.veg.shakeTree(o, ['sage', 'rabbit'].includes(o.kind) ? 0.6 : 1);
        a.audio.play('rustle', { x: o.x, y: o.y + o.h * 0.6, z: o.z, gain: 1.0, size: o.kind === 'spruce' ? 0.7 : 1 });
        const leafy = (o.kind === 'aspen' || o.kind === 'willow' || o.kind === 'oak') && U.uSeason.value < 1.7;
        const n = leafy ? 26 : o.kind === 'rabbit' ? 0 : 4;
        for (let i = 0; i < n; i++) {
          const ang = Math.random() * 6.28, rr = Math.random() * o.r;
          a.leaves.spawn(o.x + Math.cos(ang) * rr, o.y + o.h * (0.45 + Math.random() * 0.45), o.z + Math.sin(ang) * rr, o.kind === 'spruce' ? [0.25, 0.3, 0.15] : null);
        }
        if (o.kind === 'rabbit' || o.kind === 'sage') this.pollen(o.x, o.y + o.h * 0.6, o.z, o.kind === 'rabbit' ? [1, 0.85, 0.3] : [0.85, 0.9, 0.8], 20);
        this.scareAll(o.x, o.z, 4);
        break;
      }
      case 'flower': {
        a.veg.bloomFlower(o);
        a.audio.play('chime', { x: o.x, y: o.y, z: o.z, gain: 0.7, wet: 0.5 });
        this.pollen(o.x, o.y + o.s * 0.8, o.z, [1, 0.9, 0.45], 26);
        // invite the nearest butterfly
        let best = null, bd = 1e9;
        for (const b of a.butterflies.list) { const d = Math.hypot(b.x - o.x, b.z - o.z); if (d < bd) { bd = d; best = b; } }
        if (best && bd < 40) { best.state = 'fly'; best.target = { x: o.x, z: o.z, y: o.y + o.s * 0.85, flower: o }; best.timer = 12; }
        break;
      }
      case 'rock': this.clickRock(o); break;
      case 'under': a.under.poke(o); break;
      case 'camp': a.camp.click(o); break;
      case 'fossil': a.fossils.collect(o); break;
      case 'boat': a.boats.ride(o); break;
      default: break;
    }
  }

  // ---- stones: knock, nudge, turn over, carry ----
  clickRock(o) {
    const a = this.app;
    const top = o.center.y + o.h * 0.4;
    if (a.rocks.canCarry(o)) {
      // turn it over: it rolls away from you and whatever lived beneath is caught in the open
      const dir = new THREE.Vector3(o.cx - a.camera.position.x, 0, o.cz - a.camera.position.z);
      const x0 = o.cx, z0 = o.cz;
      const wet = this.stoneWet(o), fresh = !o.lifted;
      if (!a.rocks.flip(o, dir)) return;
      a.audio.play('scrape', { x: x0, y: top, z: z0, gain: 0.6, size: o.r });
      this.lifted(o);
      this.uncover(x0, z0, o.r, wet, fresh, o);
    } else if (o.r < 1.3 && !o.sill && !o.hoodoo && !o.fixed) {
      a.rocks.wobble(o);
      a.audio.play('clack', { x: o.cx, y: top, z: o.cz, gain: 0.9, size: o.r * 1.5 });
      dustFx(a.parts, o.cx, top, o.cz, o.kind === 0 ? [0.7, 0.5, 0.36] : [0.6, 0.55, 0.5]);
    } else {
      // too big to budge: a dull knock, and sandstone sheds a trickle of grains
      a.audio.play('thud', { x: o.cx, y: top, z: o.cz, gain: 0.8, size: o.r });
      if (o.kind === 0) this.sandTrickle(o);
      else dustFx(a.parts, o.cx, top, o.cz, [0.6, 0.56, 0.52]);
    }
    this.scareAll(o.cx, o.cz, 3);
  }

  stoneWet(o) { return isWater(o.cx, o.cz) && o.y < waterLevel(o.cz) - 0.03; }

  // whatever lived under a stone is caught in the open (only where it had lain undisturbed)
  uncover(x, z, r, wet, fresh, rk) {
    const a = this.app;
    if (wet) this.silt(x, z, r);
    else dustFx(a.parts, x, groundAt(x, z), z, [0.42, 0.34, 0.25]);
    // about one stone in thirty hides a fossil
    if (rk && rk.fossil != null && a.fossils) {
      const fo = a.fossils.reveal(rk.fossil, x, z, rk);
      setTimeout(() => a.ui.toast(`<div class="t-n">A fossil!</div><div class="t-l">${fo.f.name} · click it to collect</div>`, 'small', 3000), 650);
    }
    if (!fresh) return;
    // only about half the stones have anything living under them; the rest just leave a damp print
    if (rk && rk.life == null) rk.life = Math.random() < 0.5;
    if (rk && !rk.life) { if (!wet) a.under.addPatch(x, z, r); return; }
    const found = a.under.reveal(x, z, r, wet, 0.25);
    if (found) setTimeout(() => {
      if (!a.ui.discover(found.guide, 'found')) a.ui.toast(`<div class="t-n">${found.label}</div><div class="t-l">under the stone</div>`, 'small', 2200);
    }, 700);
  }

  // a stone leaves the ground: anything near is disturbed, stones stacked on it drop
  lifted(rk) {
    const a = this.app;
    rk.lifted = true;
    this.scareAll(rk.cx, rk.cz, 2.5);
    // the creek closes over where it lay at once (the stone in hand pushes the water about by itself)
    if (rk.stream) a.water.refreshFlow(rk.z, rk.z);
    for (const r of a.rocks.rocks) if (r.restOn === rk && !r.moving) { r.restOn = null; a.rocks.begin(r, 'fly'); }
  }

  pressDown() {
    const a = this.app;
    this.press = null;
    if ((a.camp && a.camp.placing) || a.controls.seat) return;
    if (this.tool === 'fish') { a.fishing.press(); return; }
    const ray = this.setRay(), hit = this.marchGround(ray, 700, this._hit);
    // the stone tool: a finger down on the water winds up, and lifts to throw
    if (this.tool === 'stone' && hit && hit.water) { this.windup = { t: 0, key: false }; a.controls.noPan = true; return; }
    const reach = this.pickReach(ray, hit);
    const p = this.pickObject(ray, reach[0], reach[1]);
    if (p && p.kind === 'rock' && a.rocks.canCarry(p.obj) && !p.obj.moving) this.press = p.obj;
  }

  pressUp(e) {
    const a = this.app;
    this.press = null;
    if (this.tool === 'fish') a.fishing.release(e);
    if (this.windup && !this.windup.key) {
      const c = a.controls, off = (e && e.type === 'pointercancel') || (c.touch && c.multi);
      this.thrownAt = performance.now();
      if (off) this.cancel(); else this.letFly();
    }
    if (this.carrying) { a.rocks.release(this.carrying); this.carrying = null; }
  }

  rockImpact(rk, x, y, z, speed, water, what) {
    const a = this.app;
    const size = rk.r;
    if (water && what === 'surface') {
      const k = clamp(speed * size * 0.35, 0.08, 1);
      splashFx(a.parts, x, y, z, k);
      this.disturb(x, z, 0.25 + size * 0.8, 0.03 + k * 0.12);
      a.audio.play(speed > 1.2 ? 'plunk' : 'plop', { x, y, z, gain: 0.4 + k * 0.5, size: size * 2 });
      a.fish.scare(x, z, 3 + k * 3);
      this.noticeAll(x, z, 4 + k * 5, 0.4 + k * 0.5);
      return;
    }
    const g = clamp(speed / 5, 0.2, 1);
    if (water) {
      a.audio.play('plop', { x, y: waterLevel(z), z, gain: 0.25 * g });
      this.silt(x, z, size * 0.7);
    } else {
      // landing on another stone rings; landing on soil thumps
      const onRock = a.rocks.supportAt(x, z, rk) > groundAt(x, z) + 0.04;
      a.audio.play(onRock ? 'clack' : 'thud', { x, y, z, gain: (onRock ? 0.9 : 0.6) * g, size: size * 1.6 });
      dustFx(a.parts, x, y, z, rk.kind === 0 ? [0.68, 0.5, 0.36] : [0.55, 0.5, 0.42]);
    }
    this.scareAll(x, z, 2 + speed * 0.4);
    this.noticeAll(x, z, 4 + speed * 0.5, 0.4);
  }

  rockMoved(rk, from) {
    const a = this.app;
    // what is it resting on? (a stack of three or more makes a cairn)
    let under = null, best = groundAt(rk.cx, rk.cz) + 0.04;
    for (const r of a.rocks.near(rk.cx, rk.cz)) {
      if (r === rk) continue;
      const t = rockTopAt(r, rk.cx, rk.cz);
      if (t > best && t < rk.center.y) { best = t; under = r; }
    }
    rk.restOn = under;
    let n = 1;
    for (let r = rk.restOn; r && n < 12; r = r.restOn) n++;
    if (n >= 3 && n > Math.max(2, creekLog().cairn)) {
      logBest('cairn', n);
      a.ui.toast(`<div class="t-n">A cairn of ${n}</div><div class="t-l">${n >= 5 ? 'remarkably steady hands' : 'steady hands'}</div>`, 'small', 2600);
      a.audio.play('chime', { x: rk.cx, y: rk.center.y, z: rk.cz, gain: 0.5, wet: 0.5 });
    }
    // stones in the creek change how it flows
    if (from.stream || rk.stream) a.water.refreshFlow(from.z, rk.z);
    // a stone set on (or taken off) the lip re-splits the falls
    if (Math.abs(from.z - WF_Z) < 2.5 || Math.abs(rk.z - WF_Z) < 2.5) {
      a.falls.rebuild();
      if (a.streaks) a.streaks.refreshRocks();
    }
    a.dippers.refreshPerches();
    a.kingfishers.refreshPerches();
  }

  // a cloud of silt kicked up off the bed, drifting downstream
  silt(x, z, r) {
    const a = this.app;
    const f = flowAt(x, z);
    const y = groundAt(x, z) + 0.05;
    for (let i = 0; i < 26; i++) {
      const ang = Math.random() * 6.28, rr = Math.random() * r;
      a.silt.spawn({ x: x + Math.cos(ang) * rr, y: y + Math.random() * 0.12, z: z + Math.sin(ang) * rr, vx: f.x * 0.45 + Math.cos(ang) * 0.2, vy: 0.05 + Math.random() * 0.08, vz: f.z * 0.45 + Math.sin(ang) * 0.2, life: 5 + Math.random() * 4, size: 0.3, size1: 1.0 + r * 1.5, color: [0.5, 0.42, 0.3, 0.5], gravity: 0.012, drag: 0.4, shape: 3, fadeIn: 0.3 });
    }
  }

  sandTrickle(o) {
    const a = this.app;
    for (let i = 0; i < 22; i++) {
      const ang = Math.random() * 6.28;
      const x = o.cx + Math.cos(ang) * o.r * 0.7, z = o.cz + Math.sin(ang) * o.r * 0.7 * o.zs;
      const top = rockTopAt(o, x, z);
      a.parts.spawn({ x, y: (top > -Infinity ? top : o.center.y) + 0.02, z, vx: Math.cos(ang) * 0.25, vy: 0.1 + Math.random() * 0.3, vz: Math.sin(ang) * 0.25, life: 1.2, size: 0.018, color: [0.78, 0.58, 0.42, 0.9], drag: 0.6, shape: 4, gravity: 9.8 });
    }
    dustFx(a.parts, o.cx, o.center.y, o.cz, [0.72, 0.52, 0.38]);
  }

  pollen(x, y, z, color, n) {
    for (let i = 0; i < n; i++) {
      this.app.sparks.spawn({
        x: x + (Math.random() - 0.5) * 0.3, y, z: z + (Math.random() - 0.5) * 0.3,
        vx: (Math.random() - 0.5) * 0.8, vy: 0.3 + Math.random() * 0.8, vz: (Math.random() - 0.5) * 0.8,
        life: 2 + Math.random() * 2, size: 0.05 + Math.random() * 0.05, color: [...color, 0.9], gravity: -0.05, drag: 1.4, shape: 2, wander: 0.8, flicker: 6,
      });
    }
  }

  // ---- the little gifts: a skipped stone, a planted flower, a leaf boat, a whistle ----
  // each takes a point { x, y, z, water } (the cursor from the keyboard, a tapped spot from the touch tray)
  useTool(p) {
    const ok = this.tool === 'stone' ? this.throwStone(p) : this.tool === 'flower' ? this.plant(p) : this.tool === 'leaf' ? this.floatLeaf(p) : false;
    this.cursor.x = p.x; this.cursor.y = p.y; this.cursor.z = p.z; this.cursor.water = p.water;
    this.tapPick = null; this.tapT = 0.5;
    if (!ok) this.app.audio.play('tick', { x: p.x, y: p.y, z: p.z, gain: 0.35 });
  }

  plant(p) {
    if (p.water || normalAt(p.x, p.z).y <= 0.7) return false;
    this.app.veg.plantFlower(p.x, p.z, Math.floor(Math.random() * 4));
    this.app.audio.play('chime', { x: p.x, y: p.y, z: p.z, gain: 0.5, wet: 0.4 });
    this.pollen(p.x, p.y + 0.2, p.z, [0.7, 1, 0.6], 14);
    return true;
  }

  floatLeaf(p) { return p.water && this.app.boats.launch(p.x, p.z); }

  whistle() {
    const a = this.app, f = a.controls.smoothTarget;
    a.audio.play('whistle', { gain: 0.6, wet: 0.5 });
    a.ui.toast('<div class="t-n">You whistle</div><div class="t-l">listen for an answer</div>', 'small', 2200);
    setTimeout(() => {
      if (U.uNight.value < 0.5) {
        if (Math.random() < 0.6) a.audio.chickadee(f.x - 15 - Math.random() * 20, f.y + 6, f.z + (Math.random() - 0.5) * 30);
        else a.audio.canyonWren(f.x + 40, f.y + 20, f.z + (Math.random() - 0.5) * 40);
      } else a.audio.owl(f.x - 40, f.y + 15, f.z + (Math.random() - 0.5) * 40);
    }, 1400 + Math.random() * 900);
    // chipmunks near where you're looking sit up to listen
    const cur = this.cursor.active ? this.cursor : f;
    a.chipmunks.listen(cur.x, cur.z, 25); a.squirrels.listen(cur.x, cur.z, 25);
  }

  // ---- skipping stones (core/skipping.js has the physics) ----
  // winding up: the ring under the pointer draws in as the arm goes back
  wind(dt) {
    const c = this.app.controls, w = this.windup;
    w.t += dt;
    if (c.touches.size > 1 || c.seat || !c.enabled) { this.cancel(); return; }
    if (w.key && !c.keys.has('KeyF')) this.letFly();
  }
  letFly() {
    const w = this.windup;
    this.windup = null; this.app.controls.noPan = false;
    if (w && !this.throwStone(this.cursor, windPower(w.t))) this.app.audio.play('tick', { gain: 0.3 });
  }

  // throw at a point: flat and spinning over water, so that it first touches down about there; a lob onto land
  throwStone(p = this.cursor, power = windPower(0)) {
    const a = this.app;
    if (p === this.cursor && !p.active) return false;
    const cam = a.camera.position, L = Math.hypot(p.x - cam.x, p.z - cam.z) || 1, ux = (p.x - cam.x) / L, uz = (p.z - cam.z) / L;
    let s = null;
    if (p.water) {
      // it leaves from low over the water, a few metres short of the mark
      const lead = Math.min(L - 0.8, (7 + 5.2 * power) * 0.44);
      let d = lead;
      while (d > 1 && this.waterY(p.x - ux * d, p.z - uz * d) === null) d -= 0.25;
      if (lead > 0.9 && a.rocks.supportAt(p.x - ux * d, p.z - uz * d) < p.y + 0.5) s = flatThrow(p.x - ux * d, p.z - uz * d, p.x, p.z, p.y, power);
    }
    if (!s) {
      const back = clamp(L - 1.5, 0.5, 12), sx = p.x - ux * back, sz = p.z - uz * back;
      s = lob(sx, this.surfaceY(sx, sz) + 1.4, sz, p.x, p.y, p.z);
    }
    const m = this.pebbles[this.nextPebble]; this.nextPebble = (this.nextPebble + 1) % this.pebbles.length;
    const old = this.stones.findIndex((q) => q.m === m);
    if (old >= 0) this.stones.splice(old, 1);
    m.visible = true;
    Object.assign(s, { m, x0: s.x, z0: s.z, state: 'air', life: 0, turn: 0, knocks: 0, tilt: 0.12 });
    this.stones.push(s);
    a.audio.play('throw', { x: s.x, y: s.y, z: s.z, gain: 0.35 + power * 0.3 });
    return true;
  }

  updateStones(dt) {
    const a = this.app, cam = a.camera.position;
    for (let i = this.stones.length - 1; i >= 0; i--) {
      const s = this.stones[i];
      s.life += dt;
      if (s.state === 'air') { for (let k = 0; k < 2 && s.state === 'air'; k++) this.flyStone(s, dt / 2); s.turn += s.hand * dt * (14 + 26 * s.spin); }
      else if (s.state === 'sink') { s.y -= dt * 0.55; s.x += s.vx * dt * 0.12; s.z += s.vz * dt * 0.12; s.tilt += dt * 0.8; }
      if ((s.state === 'sink' && (s.life > 3 || s.y < groundAt(s.x, s.z))) || (s.state === 'rest' && s.life > 30)) { s.m.visible = false; this.stones.splice(i, 1); continue; }
      const d = Math.hypot(s.x - cam.x, s.y - cam.y, s.z - cam.z);
      s.m.scale.setScalar(Math.max(0.06, s.state === 'air' ? d * 0.0065 : 0));   // (big enough to follow across a pool)
      s.m.position.set(s.x, s.y, s.z);
      s.m.rotation.set(s.tilt * Math.sin(s.turn), s.turn, s.tilt);
    }
  }
  flyStone(s, dt) {
    const a = this.app;
    s.vy -= G * dt;
    s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt;
    const top = a.rocks.supportAt(s.x, s.z), wy = this.waterY(s.x, s.z);
    if (s.y <= top && (wy === null || top > wy - 0.02)) {
      // stone on stone: it cracks off the boulder and tumbles away, or comes to rest on the ground
      const boulder = top > groundAt(s.x, s.z) + 0.05, hard = Math.hypot(s.vx, s.vy, s.vz);
      a.audio.play('clack', { x: s.x, y: top, z: s.z, gain: 0.3 + Math.min(0.4, hard * 0.04), size: 0.4 });
      dustFx(a.parts, s.x, Math.max(s.y, top - 0.3), s.z);
      if (s.knocks++ < 2 && hard > 2.5) {
        const e = 0.3, gx = a.rocks.supportAt(s.x + e, s.z) - a.rocks.supportAt(s.x - e, s.z), gz = a.rocks.supportAt(s.x, s.z + e) - a.rocks.supportAt(s.x, s.z - e), l = Math.hypot(gx, gz) || 1;
        const into = (s.vx * gx + s.vz * gz) / l;
        if (boulder && into > 0) { s.vx -= gx / l * into * 1.45; s.vz -= gz / l * into * 1.45; s.x -= gx / l * 0.12; s.z -= gz / l * 0.12; } else s.y = top + 0.02;
        s.vx *= 0.45; s.vz *= 0.45; s.vy = Math.max(1.1, Math.abs(s.vy) * 0.35); s.spin *= 0.5; s.tilt = 0.6;
      } else { s.y = top + 0.02; s.state = 'rest'; s.life = 0; s.tilt = 0.05; this.scareAll(s.x, s.z, 3); this.noticeAll(s.x, s.z, 6, 0.3); this.thrown(s); }
      return;
    }
    if (wy === null || s.y > wy) return;
    s.y = wy;
    const calm = this.nearTarn(s.x, s.z) ? 1 : clamp(1.15 - streamTurb(s.z) * 1.1, 0, 1), n = s.skips, u = Math.hypot(s.vx, s.vz);
    if (touchWater(s, calm)) {
      // it planes off: a crisp ring, a fan of drops thrown on ahead, and a note a little higher each time
      const k = clamp(1 - n * 0.06, 0.35, 1);
      this.disturb(s.x, s.z, 0.26, 0.03 * k);
      if (!this.nearTarn(s.x, s.z)) this.ripple(s.x, s.z, 0.15 + 0.12 * k, 0.03 + 0.04 * k, wy);
      for (let i = 0; i < 9 * k + 2; i++) a.streaks.spawn({ x: s.x, y: wy + 0.02, z: s.z, vx: s.vx * (0.15 + Math.random() * 0.3) + (Math.random() - 0.5) * 1.3, vy: (0.7 + Math.random() * 1.5) * k, vz: s.vz * (0.15 + Math.random() * 0.3) + (Math.random() - 0.5) * 1.3, life: 0.6, radius: 0.004 + Math.random() * 0.006, ripple: false });
      a.audio.play('skip', { x: s.x, y: wy, z: s.z, gain: 0.35 + 0.4 * k, pitch: 1 + Math.min(n, 14) * 0.055 });
      a.fish.scare(s.x, s.z, 1);
      this.noticeAll(s.x, s.z, 3.5, 0.2);
      return;
    }
    const k = clamp(u / 9 + Math.abs(s.vy) / 8, 0.2, 1);
    this.disturb(s.x, s.z, 0.35, 0.03 + 0.04 * k);
    if (!this.nearTarn(s.x, s.z)) this.ripple(s.x, s.z, 0.3, 0.06, wy);
    splashFx(a.parts, s.x, wy, s.z, 0.12 + 0.28 * k);
    a.audio.play('plop', { x: s.x, y: wy, z: s.z, gain: 0.45 + 0.4 * k });
    a.fish.scare(s.x, s.z, 3);
    this.noticeAll(s.x, s.z, 4 + 4 * k, 0.4 + 0.3 * k);
    s.state = 'sink'; s.life = 0;
    this.thrown(s);
  }
  // the throw is over: say how many, if it was any good, and keep the best
  thrown(s) {
    const n = s.skips;
    this.skipLog = { skips: n, dist: Math.hypot(s.x - s.x0, s.z - s.z0) };
    if (!n) return;
    const w = skipWords(n, logBest('skip', n));
    if (w) this.app.ui.toast(`<div class="t-n">${w.count}</div>${w.note ? `<div class="t-l">${w.note}</div>` : ''}`, 'small skips', 2200);
  }

  key(e) {
    const a = this.app;
    if (!a.controls.enabled) return;
    if (e.repeat) { if (e.code === 'Space') e.preventDefault(); return; }
    const cur = this.cursor;
    switch (e.code) {
      case 'KeyF': if (!this.windup && this.tool !== 'fish' && cur.active) this.windup = { t: 0, key: true }; break;   // (thrown when the key comes up)
      case 'KeyL': this.setTool('fish'); break;
      case 'KeyK': if (this.tool === 'fish') a.fishing.toggleFly(); break;
      case 'KeyC': if (a.camp && !this.carrying) a.camp.toggle(); break;
      case 'KeyR': if (a.camp) a.camp.rotate(); break;
      case 'KeyX': if (a.camp) a.camp.packUp(); break;
      case 'KeyV': if (a.visitCamp) a.visitCamp(); break;
      case 'Escape':
        // Esc closes the field guide first (main.js); otherwise it puts the rod away, then gets up or cancels a camp
        if (this.tool === 'fish' && !(a.ui.folio && a.ui.folio.want)) { this.setTool(null); break; }
        if (a.boats && a.boats.riding) a.boats.letGo();
        if (a.camp && !a.camp.getUp()) a.camp.cancel();
        break;
      case 'KeyZ': if (a.camp) a.camp.sleep(); break;
      case 'KeyG': if (cur.active) this.plant(cur); break;
      case 'KeyB': if (cur.active) this.floatLeaf(cur); break;
      case 'Space': e.preventDefault(); this.whistle(); break;
      default: break;
    }
  }
}
