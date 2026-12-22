import * as THREE from 'three';
import { U, initEnv } from './core/env.js';
import { Controls } from './core/controls.js';
import { Interaction } from './core/interact.js';
import { Pipeline } from './gfx/pipeline.js';
import { sharedTexturesAsync } from './gfx/textures.js';
import { buildTerrainAsync } from './world/terrain.js';
import { farLand } from './world/farland.js';
import { job } from './core/jobs.js';
import { prepareDistance, buildDistance } from './world/distance.js';
import { layoutRocks, makeRockVariants, Rocks } from './world/rocks.js';
import { Sky } from './world/sky.js';
import { Water } from './world/water.js';
import { Waterfall } from './world/waterfall.js';
import { Lake } from './world/lake.js';
import { Vegetation } from './world/vegetation.js';
import { Particles, DropletStreaks } from './fx/particles.js';
import { Leaves } from './fx/leaves.js';
import { Fishes } from './critters/fish.js';
import { Butterflies, Dragonflies } from './critters/bugs.js';
import { Ravens, Dippers, Heron, HAWK, KINGFISHER } from './critters/birds.js';
import { Chipmunks, Lizards, Frogs, Grasshoppers, Deer, Snakes, GROUND_SQUIRREL, COTTONTAIL, WHIPTAIL, TOAD } from './critters/ground.js';
import { Fishing } from './core/fishing.js';
import { takeShade } from './critters/kit.js';
import { ContactShadows } from './critters/contact.js';
import { UnderRock } from './critters/under.js';
import { Camp } from './world/camp.js';
import { Fossils } from './world/fossils.js';
import { Boats } from './world/boats.js';
import { AudioEngine } from './audio/audio.js';
import { UI } from './ui/ui.js';
import { loadJSON, saveJSON, isPlainObject } from './core/storage.js';
import { mountVersion } from './version.js';
import * as shapeModule from './world/shape.js';
import { smoothstep, clamp } from './noise.js';
import { WF_Z, WF_LEN, VIEW, PZ1, buildGridAsync, getProfileTexture, streamCenter, waterLevel, groundAt, streamTurb, streamHalfW } from './world/shape.js';

const params = new URLSearchParams(location.search);
// a numeric URL param, or `dflt` when it is missing, empty or not a finite number; in range it is returned untouched
const num = (name, lo, hi, dflt) => {
  const s = params.get(name);
  if (s == null || s.trim() === '') return dflt;
  const v = Number(s);
  return Number.isFinite(v) ? clamp(v, lo, hi) : dflt;
};
const canvas = document.getElementById('c');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
  // the scene, the creek solver and the reflections all draw into half-float targets: without them the canyon
  // would just be black, so say so instead
  if (!renderer.extensions.has('EXT_color_buffer_float') && !renderer.extensions.has('EXT_color_buffer_half_float')) throw new Error('no half-float render targets');
} catch (e) {
  document.getElementById('ui').innerHTML = '<div style="position:fixed;inset:0;display:grid;place-items:center;font-family:Inter,sans-serif;color:#f6efe4;text-align:center;padding:24px">Riffle needs WebGL 2 with hardware acceleration.<br><span style="opacity:.6;font-size:13px">Try a recent Chrome, Edge, Firefox or Safari with graphics acceleration enabled.</span></div>';
  throw e;
}
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
// compile-status checks force a synchronous program link on every first use (and log empty VALIDATE_STATUS noise
// on some drivers): keep them for development only (TR-091, TR-035)
renderer.debug.checkShaderErrors = import.meta.env.DEV;
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;

// a lost graphics context (a driver reset, the GPU process restarting) freezes the view: say so quietly until the
// browser hands it back (TR-095). preventDefault asks for that restore; the water re-seeds its own simulation then.
// (outside #ui, so it shows in photo mode too; it never takes a click)
const glNote = document.createElement('div');
glNote.className = 'gl-note glass';
glNote.setAttribute('role', 'status');
glNote.textContent = 'Graphics reset, restoring…';
Object.assign(glNote.style, {
  position: 'fixed', left: '50%', top: '50%', transform: 'translate(-50%, -50%)', zIndex: '5', padding: '10px 18px',
  color: '#f6efe4', font: '14px/1.4 Inter, system-ui, sans-serif', pointerEvents: 'none', display: 'none',
});
document.body.appendChild(glNote);
canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); glNote.style.display = ''; });
canvas.addEventListener('webglcontextrestored', () => { glNote.style.display = 'none'; });

const scene = new THREE.Scene();
scene.matrixWorldAutoUpdate = false; // the frame loop does it, once, for the mirror and the main view alike
const overlay = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 1, 0.15, 7000);
camera.layers.enable(1);

const tick = () => new Promise((r) => setTimeout(r, 16));
// hand the main thread back between boot steps without waiting a whole frame, so no single task holds it for long
// (TR-090) and the loading bar can still paint
const breathe = () => (globalThis.scheduler && scheduler.yield ? scheduler.yield() : new Promise((r) => setTimeout(r, 0)));

// High is the default and is meant to keep a current mid/high-end GPU (e.g. an RTX 4070 Ti) busy;
// if it runs badly on first load we fall back to Low (see the frame-rate check in frame()). High's sun shadow is
// 4096 (about 5 ms of GPU cheaper than 8192 in the spruce); Ultra keeps 8192.
const QUALITY = [
  { name: 'Low', dpr: 0.75, msaa: 2, shadow: 2048, shadowR: 1.5, canyon: 2048, grass: 0.3, grassFar: 100, refl: 0.35, ao: null, waveDist: 16, ssr: { steps: 12, dist: 18 }, causticEvery: 2 },
  { name: 'High', dpr: 1.0, msaa: 4, shadow: 4096, shadowR: 2.5, canyon: 4096, grass: 1.0, grassFar: 165, refl: 1.0, ao: { scale: 1.0, samples: 16 }, waveDist: 30, ssr: { steps: 28, dist: 45 }, causticEvery: 1 },
  { name: 'Ultra', dpr: 1.5, msaa: 4, shadow: 8192, shadowR: 3, canyon: 4096, grass: 1.0, grassFar: 200, refl: 1.0, ao: { scale: 1.0, samples: 24 }, waveDist: 45, ssr: { steps: 44, dist: 75 }, causticEvery: 1 },
];

// a quality preset the player picked by hand is remembered, and then the first-run frame-rate check leaves it alone
const QUALITY_KEY = 'riffle.quality';
const savedQuality = (() => {
  const v = loadJSON(QUALITY_KEY, null, (o) => isPlainObject(o) && Number.isInteger(o.q) && o.q >= 0 && o.q < QUALITY.length);
  return v ? v.q : null;
})();

// the rest of the dock (season, weather, wind, music, mute) is remembered the same way, as plain JSON under its own
// key; a missing or malformed value is simply "not saved" and the usual default applies. A URL parameter always wins
// for that visit and is never written back: only the visitor's own changes (the dock, M, N) are saved.
const WEATHERS = ['clear', 'cloudy', 'rain'];
const PREF_KEYS = { season: 'riffle.season', weather: 'riffle.weather', wind: 'riffle.wind', musicOn: 'riffle.musicOn', muted: 'riffle.muted' };
const prefChecks = {
  season: (v) => Number.isInteger(v) && v >= 0 && v <= 2,
  weather: (v) => WEATHERS.includes(v),
  wind: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1.6,
  musicOn: (v) => typeof v === 'boolean',
  muted: (v) => typeof v === 'boolean',
};
const loadPref = (name) => loadJSON(PREF_KEYS[name], null, prefChecks[name]);
const savePref = (name, v) => saveJSON(PREF_KEYS[name], v);

// the sharp shadow map is redrawn at once when the sun or the shadow camera moves or a big caster is being moved, and
// otherwise every SHADOW_EVERY frames (so wind-swayed foliage and critters still cast live shadows; TR-002)
const SHADOW_EVERY = 3;
// with the field guide open the scene behind the book is drawn every FOLIO_EVERY frames, without shadow or
// reflection passes (TR-085)
const FOLIO_EVERY = 3;

// The sun's shadow pass draws its casters with depth materials of its own, which compile() never sees: left alone
// they link one after another inside the first frame. Each caster wears its shadow material (set up the way three's
// shadow map does it) just long enough to be compiled; the stand-ins are kept, so their programs are too.
const SHADOW_SIDE = { [THREE.FrontSide]: THREE.BackSide, [THREE.BackSide]: THREE.FrontSide, [THREE.DoubleSide]: THREE.DoubleSide };
const depthStandIns = new Map();
function shadowMaterial(object, m) {
  const side = m.shadowSide ?? SHADOW_SIDE[m.side];
  const alphaTest = m.alphaToCoverage === true ? 0.5 : m.alphaTest;
  let d = object.customDepthMaterial;
  if (!d) {
    const key = `${side}|${alphaTest}|${m.map ? 1 : 0}|${m.alphaMap ? 1 : 0}`;
    d = depthStandIns.get(key);
    if (!d) depthStandIns.set(key, (d = new THREE.MeshDepthMaterial()));
  }
  d.side = side; d.alphaTest = alphaTest; d.map = m.map; d.alphaMap = m.alphaMap;
  return d;
}

const audio = new AudioEngine();
const app = { scene, overlay, camera, renderer, canvas, audio, U, pointerInside: true };
window.__riffle = app;
app.shape = shapeModule;

mountVersion();
const ui = new UI(document.getElementById('ui'), {
  setTime: (t) => { app.sky.time = t; },
  togglePause: () => { app.sky.paused = !app.sky.paused; ui.setPaused(app.sky.paused); },
  setWeather: (w) => { applyWeather(w); savePref('weather', w); },
  setSeason: (s) => { app.seasonTarget = s; savePref('season', s); if (app.fishing) app.fishing.cancel(true); },
  setWind: (v) => { app.windUser = v; app.windBase = v; savePref('wind', v); },
  setVolume: (v) => audio.setVolume(v),
  setMusicVolume: (v) => audio.setMusicVolume(v),
  setWaterVolume: (v) => audio.setWaterVolume(v),
  skipMusic: () => {
    if (!audio.ready) return;
    if (!audio.musicOn) setMusic(true);
    const title = audio.skipTrack();
    if (title) ui.toast(`<span class="em">♪</span> ${title}`, '', 2600);
  },
  toggleMute: () => setMuted(!audio.muted),
  toggleMusic: () => setMusic(!audio.musicOn),
  setQuality: (q) => {
    app.setQuality(q);
    app.qualityManual = true;
    saveJSON(QUALITY_KEY, { q }); // (private mode: just not remembered)
  },
  pageSound: () => audio.play('page', { gain: 0.6, wet: 0.05 }),
  noteSound: () => audio.play('pencil', { gain: 0.5, wet: 0.05 }),
  bookSound: (name) => audio.play(name, { gain: 0.8, wet: 0.04 }),
  setControls: (on) => { const c = app.controls; if (!c) return; c.enabled = on; c.keys.clear(); c.velocity.set(0, 0, 0); if (!on) app.interact.cancel(); },
  toggleCamp: () => app.camp && app.camp.toggle(),
  visitCamp: () => app.visitCamp(),
  places: () => app.places(),
  flyToPlace: (p) => app.flyToPlace(p),
  savePhoto: () => app.savePhoto(),
  viewLink: () => app.viewLink(),
  setTool: (t) => app.interact && app.interact.setTool(t),
  setFly: (id) => app.fishing && app.fishing.setFly(id),
  whistle: () => app.interact && app.interact.whistle(),
});
app.ui = ui;

// the dock's own changes (buttons, the M and N keys, the skip button turning music on) all come through these, so each
// one is applied, shown and remembered the same way
const setMuted = (m) => { audio.setMuted(m); ui.setMuted(audio.muted); savePref('muted', audio.muted); };
const setMusic = (on) => { audio.setMusic(on); ui.setMusic(audio.musicOn); savePref('musicOn', audio.musicOn); };
// the weather presets; `now` jumps the sky straight there instead of easing (the first frame of a visit)
function applyWeather(w, now = false) {
  app.sky.cloudTarget = w === 'clear' ? 0.28 : w === 'cloudy' ? 0.82 : 0.95;
  app.sky.rainTarget = w === 'rain' ? 1 : 0;
  app.windBase = w === 'rain' ? Math.max(1.0, app.windUser) : app.windUser;
  if (now) { U.uCloud.value = app.sky.cloudTarget; U.uRain.value = app.sky.rainTarget; }
}

// the campsites, with your own camp leading the list once it's pitched
function campList() {
  const sites = [...shapeModule.CAMPSITES];
  const mine = app.camp && app.camp.placed;
  if (mine) sites.unshift({ name: 'Your camp', x: mine.x, z: mine.z, r: 5, mine: true });
  return sites;
}

// fly to a campsite: your own camp first once it's pitched (owner Q12), otherwise the nearest, then on round the
// others in turn (from where you stand, the next one along)
let campStop = null;
app.visitCamp = () => {
  const c = app.controls;
  if (!c || !c.enabled) return;
  if (c.seat) { app.interact.seatedHint('fly off'); return; }
  const sites = campList();
  const t = c.target, d = (s) => Math.hypot(s.x - t.x, s.z - t.z);
  let i;
  if (campStop !== null && campStop < sites.length && (c.flight || d(sites[campStop]) < 18)) i = (campStop + 1) % sites.length;
  else {
    i = 0;
    if (!sites[0].mine) sites.forEach((s, k) => { if (d(s) < d(sites[i])) i = k; });
    if (d(sites[i]) < 6 && sites.length > 1) i = (i + 1) % sites.length;
  }
  campStop = i;
  const s = sites[i];
  c.flyTo(s.x, s.z, s.mine ? 12 : 20);
  ui.toast(`<div class="t-n">${s.name}</div><div class="t-l">${s.mine ? 'your camp' : 'a level campsite'} · V for the next one</div>`, 'small', 2600);
};

// the Places picker: your camp (once pitched), the scenic landmarks, then the campsites
app.places = () => {
  const camps = campList().map((s) => ({ name: s.name, note: s.mine ? 'where you pitched' : 'a level campsite', group: 'camp', camp: true, x: s.x, z: s.z, dist: s.mine ? 12 : 20, mine: !!s.mine }));
  const mine = camps.filter((p) => p.mine), rest = camps.filter((p) => !p.mine);
  return [...mine, ...shapeModule.LANDMARKS.map((l) => ({ ...l, group: 'landmark' })), ...rest];
};
app.flyToPlace = (p) => {
  const c = app.controls;
  if (!c || !p) return;
  if (c.seat) { ui.toast('Get up first, then you can fly somewhere', 'small', 2400); return; }
  c.flyTo(p.x, p.z, p.dist, p.yaw, p.pitch);
  if (p.camp) { const i = campList().findIndex((s) => s.name === p.name); if (i >= 0) campStop = i; } // V carries on from here
  ui.toast(`<div class="t-n">${p.name}</div><div class="t-l">${p.note || ''}</div>`, 'small', 2600);
};

// photo mode: a PNG of exactly what the canvas shows. The frame loop grabs it right after it renders (the drawing
// buffer isn't kept between frames, so there is no cost to every frame for this); the interface isn't in it.
app.savePhoto = () => new Promise((resolve) => {
  if (app.shotReq) { resolve(false); return; }
  const req = (blob) => {
    clearTimeout(timer);
    if (!blob) { resolve(false); return; }
    const season = U.uSeason.value < 0.5 ? 'summer' : U.uSeason.value < 1.5 ? 'autumn' : 'winter';
    const h = Math.floor(app.sky.time) % 24, m = Math.floor((app.sky.time % 1) * 60);
    const a = document.createElement('a'), url = URL.createObjectURL(blob);
    a.href = url; a.download = `riffle-${season}-${String(h).padStart(2, '0')}${String(m).padStart(2, '0')}.png`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    resolve(true);
  };
  const timer = setTimeout(() => { if (app.shotReq === req) app.shotReq = null; resolve(false); }, 3000); // (a hidden tab draws no frames)
  app.shotReq = req;
});

// a link back to this view: the camera, the time, the season, the weather and whether time is paused
app.viewLink = () => {
  const c = app.controls;
  if (!c) return null;
  const v = c.viewState(), q = new URLSearchParams();
  q.set('play', '');
  for (const k of ['x', 'z', 'd', 'yaw', 'p']) q.set(k, String(v[k]));
  const t = app.sky.time;
  q.set('t', String(Number.isFinite(t) ? Math.round(t * 100) / 100 : 17));
  const season = app.seasonTarget;
  q.set('season', String(Number.isFinite(season) ? Math.round(season * 100) / 100 : 1));
  if (app.sky.rainTarget > 0.5) q.set('rain', '');
  if (app.sky.paused) q.set('pause', '');
  return `${location.origin}${location.pathname}?${q.toString().replace(/=(&|$)/g, '$1')}`;
};

async function boot() {
  ui.setProgress(0.05, 'Weaving noise…');
  await tick();
  // (initEnv's two builders, one at a time; both keep what they make, so initEnv just picks them up)
  getProfileTexture();
  // workers start on what doesn't need this thread while it carves the near land
  const texels = sharedTexturesAsync(), farNumbers = job('farLand', farLand);
  await breathe();
  ui.setProgress(0.15, 'Carving the canyon…');
  await tick();
  // (each step runs in the same order as ever, only with pauses between them: the seeded layouts are unchanged)
  await buildGridAsync(breathe, job);
  await texels;
  initEnv();
  await breathe();
  const rockData = layoutRocks();
  await breathe();
  await buildTerrainAsync(scene, breathe, await farNumbers);
  ui.setProgress(0.35, 'Placing boulders…');
  await tick();
  app.rocks = new Rocks(scene, rockData, await makeRockVariants(breathe));
  await breathe();
  app.sky = new Sky(scene);
  // phones and tablets start on Low (High is tuned for a desktop graphics card)
  // (a ?q= link wins, then the player's own saved choice, then the device default)
  app.qualityManual = savedQuality !== null;
  const qIdx = Math.round(num('q', 0, QUALITY.length - 1, savedQuality ?? (ui.touch ? 0 : 1)));
  app.quality = QUALITY[qIdx];
  // Shaders take the driver a second or more to link, on its own threads: each batch is started as soon as its
  // materials exist and the boot carries on building meanwhile; it only waits for them at the end.
  const linking = [];
  const warn = (e) => console.warn('precompile', e);
  // (the camp adds its firelight later, and the light count is part of every lit shader: stand one in until then, or
  // everything compiled early would be for a light count that is never drawn)
  const fireStandIn = new THREE.PointLight(0xffffff, 0);
  const precompile = (s) => {
    const standIn = s === scene && !app.camp;
    if (standIn) scene.add(fireStandIn);
    camera.updateMatrixWorld();
    linking.push(renderer.compileAsync(s, camera).catch(warn));
    if (standIn) scene.remove(fireStandIn);
  };
  const precompileShadows = () => {
    const worn = [];
    scene.traverse((o) => {
      if (!o.isMesh || !o.castShadow) return;
      const m = o.material;
      worn.push([o, m]);
      o.material = Array.isArray(m) ? m.map((x) => shadowMaterial(o, x)) : shadowMaterial(o, m);
    });
    precompile(scene);
    for (const [o, m] of worn) o.material = m;
  };
  app.pipeline = new Pipeline(renderer);
  linking.push(app.pipeline.compile(app.quality.ao).catch(warn));
  // the creek and its fish have the slowest shaders after the land: they come before the plants, so the driver works on
  // them while the plants grow
  app.water = new Water(renderer, rockData);
  overlay.add(app.water.mesh);
  await breathe();
  app.parts = new Particles(5000, false, true, { shadow: true, softDepth: true }); app.parts.water = app.water;
  const ctx = { water: app.water, parts: app.parts, audio, onEvent: null };
  app.fish = new Fishes(scene, ctx, 30);
  precompile(scene); precompile(overlay); // the land, the boulders, the sky, the creek and the fish
  ui.setProgress(0.45, 'Growing aspens and grass…');
  await tick();
  const woods = prepareDistance(); // the trees beyond the play area, painted on a worker meanwhile
  await breathe();
  // grass is built at full (High) density; lower presets draw a fraction of each chunk
  const planted = scene.children.length;
  app.veg = await new Vegetation(scene, rockData, 1, 1.6, { defer: true }).buildAsync(breathe);
  app.veg.meshes = scene.children.slice(planted);
  precompile(scene); // the plants
  ui.setProgress(0.7, 'Filling the creek…');
  await tick();
  app.falls = new Waterfall(app.water, rockData);
  overlay.add(app.falls.mesh);
  app.lake = new Lake(overlay, app.water.uniforms);
  app.parts.bindWaterUniforms(app.water.uniforms);
  app.streaks = new DropletStreaks(750); app.streaks.water = app.water; app.streaks.setRocks(rockData);
  app.streaks.bindWaterUniforms(app.water.uniforms);
  app.sparks = new Particles(2500, true, false);
  overlay.add(app.parts.points, app.streaks.mesh, app.sparks.points);
  // silt stirred off the creek bed lives in the main scene so the water refracts and tints it
  // (opaque pass renders into rtScene, so do not sample rtScene.depthTexture or shadow depth here)
  app.silt = new Particles(600, false, true);
  scene.add(app.silt.points);
  app.leaves = new Leaves(scene, app.water);
  ui.setProgress(0.82, 'Waking the critters…');
  await tick();
  precompile(scene); precompile(overlay); // the water, the falls, the tarn and the particles
  linking.push(app.water.compile().catch(warn));
  await breathe();
  app.butterflies = new Butterflies(scene, ctx, app.veg.flowers, 16);
  app.dragonflies = new Dragonflies(scene, ctx, 15);
  precompile(scene); // insects
  await breathe();
  app.ravens = new Ravens(scene, ctx, 2);
  app.hawks = new Ravens(scene, ctx, 2, HAWK);
  app.dippers = new Dippers(scene, ctx, rockData, 3);
  app.kingfishers = new Dippers(scene, ctx, rockData, 2, KINGFISHER);
  app.herons = [new Heron(scene, ctx, 2468, 66), new Heron(scene, ctx, 1357, -8)];
  precompile(scene); // birds
  await breathe();
  app.chipmunks = new Chipmunks(scene, ctx, 8);
  app.squirrels = new Chipmunks(scene, ctx, 5, GROUND_SQUIRREL);
  app.cottontails = new Chipmunks(scene, ctx, 4, COTTONTAIL);
  app.deer = new Deer(scene, ctx, 2);
  app.lizards = new Lizards(scene, ctx, rockData, 7);
  app.whiptails = new Lizards(scene, ctx, rockData, 5, WHIPTAIL);
  app.snakes = new Snakes(scene, ctx, 4);
  app.frogs = new Frogs(scene, ctx, 8);
  app.toads = new Frogs(scene, ctx, 4, TOAD);
  app.hoppers = new Grasshoppers(scene, ctx);
  app.under = new UnderRock(scene, ctx);
  takeShade(scene);
  const atRest = { y: (o) => o.y }, down = { y: (o) => o.y, on: (o) => o.state === 'sit' || o.state === 'crouch' }, perched = { y: (o) => o.y, on: (o) => o.state === 'perch' };
  app.contact = new ContactShadows(scene, [
    { list: app.chipmunks.list, len: 0.36, wid: 0.2 }, { list: app.squirrels.list, len: 0.46, wid: 0.26 }, { list: app.cottontails.list, len: 0.56, wid: 0.34 },
    { list: app.deer.list, len: 1.7, wid: 0.8 }, { list: app.herons, len: 0.6, wid: 0.36 },
    { list: app.lizards.list, len: 0.3, wid: 0.12, ...atRest }, { list: app.whiptails.list, len: 0.36, wid: 0.13, ...atRest },
    { list: app.frogs.list, len: 0.1, wid: 0.1, ...down }, { list: app.toads.list, len: 0.2, wid: 0.18, ...down },
    { list: app.dippers.list, len: 0.22, wid: 0.18, ...perched }, { list: app.kingfishers.list, len: 0.24, wid: 0.18, ...perched },
  ]);
  app.critterList = [app.fish, app.butterflies, app.dragonflies, app.ravens, app.hawks, app.dippers, app.kingfishers, ...app.herons, app.chipmunks, app.squirrels, app.cottontails, app.deer,
    app.lizards, app.whiptails, app.snakes, app.frogs, app.toads, app.under];
  await breathe();

  app.water.onMirror = (on) => app.rocks.detail(camera.position, on);
  app.controls = new Controls(camera, canvas);
  const c0 = app.controls;
  app.interact = new Interaction(app);
  app.fishing = new Fishing(app);
  app.boats = new Boats(scene, app);
  app.critterList.push(app.boats);   // (picked like anything else that moves about)
  app.camp = new Camp(scene, app);
  app.camp.restore();
  await breathe();
  app.fossils = new Fossils(scene, app);
  app.fossils.seed(app.rocks.rocks, (r) => app.rocks.canCarry(r));
  // the orbiting eye never dips inside a boulder (the erratic is big enough to swallow it)
  c0.solidAt = (x, z) => app.rocks.supportAt(x, z);
  await breathe();
  app.far = buildDistance(scene, await woods);
  // what is left: the animals, the camp and the fossils (programs already linking are reused), then the shadows
  precompile(scene); precompile(overlay);
  precompileShadows();
  await breathe();
  // what never moves needn't have its matrices worked out again every frame (stones and trees move by their instances)
  const still = (o) => o.traverse((m) => { m.updateMatrix(); m.matrixAutoUpdate = false; });
  for (const o of scene.children) if (o.userData.treeChunk || /^(terrain|farTerrain|creekStrip)$/.test(o.name)) still(o);
  for (const o of [...app.rocks.meshes, ...app.veg.grassChunks]) still(o);
  // ...and what stands still belongs in the canyon's shadow map; everything else would leave its shadow behind there
  for (const o of [...scene.children.filter((o) => /^(terrain)$/.test(o.name)), ...app.rocks.meshes, ...app.veg.meshes, app.camp.root]) o.userData.still = true;
  scene.updateMatrixWorld(true);
  audio.onHeard = (id) => ui.discover(id, 'heard');

  // initial state
  app.windUser = 0.6; app.windBase = 0.6;
  app.seasonTarget = 1; U.uSeason.value = 1;
  const c = app.controls;
  // (garbage is ignored and out-of-range values are clamped; a Copy view link's own values pass through unchanged)
  const t0 = num('t', -Infinity, Infinity, app.sky.time) % 24;
  app.sky.time = t0 < 0 ? t0 + 24 : t0;
  c.target.x = c.smoothTarget.x = num('x', -PZ1, PZ1, c.target.x);
  c.target.z = c.smoothTarget.z = num('z', -PZ1, PZ1, c.target.z);
  c.dist = c.distT = num('d', 3.5, VIEW.maxDist, c.distT);
  const yaw0 = num('yaw', -1e4, 1e4, c.yawT);
  c.yaw = c.yawT = Math.abs(yaw0) > Math.PI ? Math.atan2(Math.sin(yaw0), Math.cos(yaw0)) : yaw0;
  c.pitchOffset = c.pitchOffsetT = num('p', -0.5, 0.6, c.pitchOffsetT);
  if (params.has('pause')) { app.sky.paused = true; ui.setPaused(true); }
  // the saved dock settings first, then the URL on top of them (the URL wins and is never saved), and the dock shows
  // whatever ended up in effect
  const sWind = loadPref('wind'), sWeather = loadPref('weather'), sSeason = loadPref('season');
  if (sWind !== null) { app.windUser = app.windBase = sWind; ui.setWind(sWind); }
  if (sWeather !== null) applyWeather(sWeather, true);
  if (sSeason !== null) app.seasonTarget = U.uSeason.value = sSeason;
  app.seasonTarget = U.uSeason.value = num('season', 0, 2, app.seasonTarget);
  if (params.has('rain')) { app.sky.rainTarget = U.uRain.value = 1; app.sky.cloudTarget = U.uCloud.value = 0.95; }
  ui.selectSeg('.season', 's', Math.round(app.seasonTarget));
  ui.selectSeg('.weather', 'w', app.sky.rainTarget > 0.5 ? 'rain' : app.sky.cloudTarget > 0.6 ? 'cloudy' : 'clear');
  const sMuted = loadPref('muted'), sMusic = loadPref('musicOn');
  if (sMuted !== null) audio.setMuted(sMuted);
  if (sMusic !== null) audio.setMusic(sMusic);
  ui.setMuted(audio.muted); ui.setMusic(audio.musicOn);

  // (a finger "leaves" every time it lifts; touch tracks its own presence in Controls)
  canvas.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') app.pointerInside = true; });
  canvas.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') app.pointerInside = false; });
  c.onTouchMode = (on) => ui.setTouch(on);
  canvas.addEventListener('pointerup', (e) => { if (e.pointerType === 'touch') ui.touched(); });
  if (ui.touch) c.touch = true;

  const dprScale = num('dpr', 0.5, 3, 1);
  function resize() {
    const q = app.quality;
    const dpr = Math.min(window.devicePixelRatio || 1, 2) * q.dpr * dprScale;
    const w = Math.max(2, Math.floor(window.innerWidth * dpr)), h = Math.max(2, Math.floor(window.innerHeight * dpr));
    renderer.setPixelRatio(1);
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    canvas.width = w; canvas.height = h;
    renderer.setViewport(0, 0, w, h);
    camera.aspect = w / h; c.setAspect(w / h); camera.updateProjectionMatrix();
    app.pipeline.setSize(w, h, q.msaa);
    app.water.setSize(w, h);
    app.height = h;
  }
  app.setQuality = (q) => {
    app.quality = QUALITY[q];
    app.veg.lodScale = app.quality.grass;
    app.veg.grassFar = app.quality.grassFar;
    app.sky.setShadowQuality(app.quality.shadow, app.quality.shadowR, app.quality.canyon);
    app.water.reflScale = app.quality.refl;
    app.water.setQuality(app.quality);
    const ao = app.quality.ao;
    app.pipeline.ao.on = !!ao;
    if (ao) Object.assign(app.pipeline.ao, ao);
    resize();
  };
  window.addEventListener('resize', () => { resize(); app.interact.cancel(); });
  window.addEventListener('blur', () => app.interact.cancel());
  app.setQuality(qIdx);
  ui.selectSeg('.quality', 'q', qIdx);

  // ---- what the keyboard is talking to (TR-082) ----
  // One answer, in this order: the field guide has the keyboard to itself (it takes J, Esc and the page keys, and
  // the camera is off); seated in a chair or the tent the hands are for looking about; the Places list; photo mode
  // (the interface hidden); the rod out; otherwise free.
  app.inputMode = () => {
    if (ui.folio && ui.folio.want) return 'folio';
    if (c.seat) return 'seated';
    if (ui.placesOpen) return 'places';
    if (ui.hidden) return 'photo';
    if (app.fishing.on) return 'fishing';
    return 'free';
  };
  // the keys that need your feet (a stone, a flower, a leaf boat, the rod, a whistle): held back while seated
  const SEATED_BLOCK = { KeyF: 'skip a stone', KeyG: 'plant a flower', KeyB: 'float a leaf', KeyL: 'fish', Space: 'whistle' };
  // the keys that fly you off or change what the Places list shows: it closes first, rather than going stale
  const CLOSES_PLACES = new Set(['KeyC', 'KeyV', 'KeyL']);
  c.keyGate = (e) => {
    if (!c.enabled) return true;
    if (ui.placesOpen && CLOSES_PLACES.has(e.code)) ui.togglePlaces(false);
    const mode = app.inputMode();
    if (mode === 'seated' && SEATED_BLOCK[e.code]) {
      if (e.code === 'Space') e.preventDefault();
      if (!e.repeat) app.interact.seatedHint(SEATED_BLOCK[e.code]);
      return false;
    }
    // Esc in photo mode brings the interface back first (a second Esc then puts the rod away, gets up, ...)
    if (ui.hidden && e.code === 'Escape') { ui.toggleHidden(false); return false; }
    return true;
  };

  // keyboard shortcuts (UI-level)
  c.on('key', (e) => {
    if (!c.enabled) return;
    if (e.code === 'KeyH') ui.toggleHidden();
    if (e.code === 'KeyJ') ui.toggleGuide();
    if (e.code === 'KeyP') { app.sky.paused = !app.sky.paused; ui.setPaused(app.sky.paused); }
    if (e.code === 'KeyM') setMuted(!audio.muted);
    if (e.code === 'KeyN') setMusic(!audio.musicOn);
    if (e.code === 'KeyT') app.sky.time = (app.sky.time + 1) % 24;
    if (e.code === 'Slash') ui.toggleHints();
    if (e.code === 'Escape') ui.toggleGuide(false);
  });

  // the touch context bar: on-screen stand-ins for R, Esc, X and Z while pitching a camp or sitting
  function syncContext() {
    const cp = app.camp;
    if (cp.placing) {
      const b = [['Rotate', () => cp.rotate()], ['Pitch here', () => cp.confirm(), 'go'], ['Cancel', () => cp.cancel()]];
      if (cp.prev) b.push(['Pack up', () => cp.packUp()]);
      ui.setContext(`place${!!cp.prev}`, b);
    } else if (cp.seated) {
      const tentNight = cp.seated.id === 'tent' && U.uNight.value > 0.5;
      ui.setContext(`seat${tentNight}`, tentNight ? [['Sleep till dawn', () => cp.sleep(), 'go'], ['Get up', () => cp.getUp()]] : [['Get up', () => cp.getUp()]]);
    } else ui.setContext('', []);
  }

  // ---- intro: slow cinematic orbit until the player enters ----
  let entered = false;
  if (!params.has('d')) { c.dist = c.distT = 46; }
  ui.setProgress(0.9, 'Tuning the light…');
  await tick();
  await Promise.all(linking);
  // warm the PNG encoder off the critical path, so the first Save photo doesn't also pay for it (TR-086)
  const warmPng = () => { try { const w = document.createElement('canvas'); w.width = w.height = 2; w.getContext('2d'); w.toBlob(() => {}, 'image/png'); } catch { /* optional */ } };
  if (window.requestIdleCallback) requestIdleCallback(warmPng, { timeout: 4000 }); else setTimeout(warmPng, 1500);
  ui.setProgress(1, 'Ready');
  ui.ready(() => {
    entered = true;
    audio.init();
    c.enabled = true;
    if (!params.has('d')) c.distT = 30;
  });
  if (params.has('play')) document.querySelector('.enter').click();

  // ---- ambient effect spawners ----
  const acc = { mist: 0, fly: 0, rain: 0, leaf: 0, midge: 0 };
  function ambientFx(dt) {
    const f = c.smoothTarget;
    // waterfall: churning aerated mist, velocity-stretched ballistic spray & rock-deflected droplets,
    // and drifting valley-breeze mist plumes
    const wfz = WF_Z + WF_LEN + 0.25, wfx = streamCenter(wfz);
    if (Math.hypot(f.x - wfx, f.z - wfz) < 110 && app.falls.chutes.length) {
      const fp = acc.fp || (acc.fp = {});
      const W = app.falls.totalW;
      const qScale = app.quality === QUALITY[0] ? 0.65 : (app.quality === QUALITY[2] ? 1.15 : 1.0);
      const seasonE = U.uSeason.value < 1 ? (1.06 - 0.10 * U.uSeason.value) : (0.96 - 0.18 * U.uSnow.value);
      const mistTint = U.uSnow.value > 0.2 ? [0.90, 0.95, 1.0] : [0.94, 0.97, 0.99];
      acc.mist += dt * (18 + W * 13) * qScale * seasonE;
      while (acc.mist > 1) {
        acc.mist -= 1;
        app.falls.footPoint(fp);
        // boiling aerated churn right at the plunge impact (depth-softened & shadowed)
        app.parts.spawn({
          x: fp.x + (Math.random() - 0.5) * 0.3, y: fp.y + 0.04, z: fp.z + Math.random() * 0.42,
          vx: (Math.random() - 0.5) * 0.6, vy: 0.35 + Math.random() * 0.55, vz: 0.25 + Math.random() * 0.65,
          life: 0.75 + Math.random() * 0.5, size: 0.22, size1: 0.68,
          color: [...mistTint, 0.11], gravity: 0.65, drag: 1.5, shape: 3, fadeIn: 0.14, wind: 0.2,
        });
        // velocity-stretched ballistic spray erupting from the plunge foot
        // (mostly fine spray, a fat drop now and then)
        for (let k = 0; k < 3; k++) {
          app.falls.footPoint(fp);
          app.streaks.spawn({
            x: fp.x + (Math.random() - 0.5) * 0.16, y: fp.y + 0.05, z: fp.z - 0.05 + Math.random() * 0.38,
            vx: (Math.random() - 0.5) * 1.5, vy: 1.2 + Math.random() * 2.2, vz: 0.25 + Math.random() * 1.7,
            life: 0.95 + Math.random() * 0.35, radius: 0.0045 + 0.013 * Math.random() ** 3, stretch: 0.028,
            color: [0.92, 0.97, 1.0, 0.78], drag: 0.28, ripple: true,
          });
        }
        // lively bouncing spray fans off mid-drop & foot boulders struck by falling jets
        if (Math.random() < 0.75) {
          const h = app.falls.hitPoint(fp);
          if (h) {
            app.streaks.spawn({
              x: h.x, y: h.y, z: h.z, vx: h.vx, vy: h.vy, vz: h.vz,
              life: 0.85, radius: 0.0045 + 0.013 * Math.random() ** 3, stretch: 0.026,
              color: [0.94, 0.98, 1.0, 0.82], drag: 0.26, ripple: true,
            });
            if (Math.random() < 0.38) {
              app.parts.spawn({
                x: h.x, y: h.y + 0.06, z: h.z + 0.08,
                vx: h.vx * 0.25, vy: 0.25 + Math.random() * 0.35, vz: 0.2 + Math.random() * 0.45,
                life: 1.1 + Math.random() * 0.5, size: 0.22, size1: 0.72,
                color: [...mistTint, 0.075], gravity: 0.15, drag: 1.4, shape: 3, fadeIn: 0.2, wind: 0.3,
              });
            }
          }
        }
        // drifting valley-breeze mist plumes catching backlit sun across the plunge pool
        if (Math.random() < 0.55) {
          app.falls.footPoint(fp);
          app.parts.spawn({
            x: fp.x + (Math.random() - 0.5) * 0.9, y: fp.y + 0.22 + Math.random() * 0.48, z: fp.z + 0.3 + Math.random() * 0.85,
            vx: (Math.random() - 0.5) * 0.34, vy: 0.18 + Math.random() * 0.26, vz: 0.4 + Math.random() * 0.52,
            life: 3.6 + Math.random() * 1.5, size: 0.65, size1: 2.35,
            color: [...mistTint, 0.044], gravity: -0.03, drag: 0.52, shape: 3, fadeIn: 0.6, wander: 0.24, wind: 0.48,
          });
        }
        // drops tearing off the sides of the falling jets
        if (Math.random() < 0.65) {
          const d = app.falls.edgeDrop(fp);
          if (d) app.streaks.spawn({
            x: d.x, y: d.y, z: d.z, vx: d.vx, vy: d.vy, vz: d.vz,
            life: 0.85, radius: 0.0045 + 0.012 * Math.random() ** 2, stretch: 0.024,
            color: [0.90, 0.96, 1.0, 0.84], drag: 0.15, ripple: true,
          });
        }
      }
      if (Math.random() < dt * 18 * seasonE) { app.falls.footPoint(fp); app.water.disturb(fp.x, fp.z + Math.random() * 0.55, 0.32, 0.022 + fp.w * 0.01); }
    }
    // fireflies at night, midges by day near water
    const night = U.uNight.value;
    if (night > 0.5 && U.uSeason.value < 1.5 && U.uRain.value < 0.3) {
      acc.fly += dt * 3 * night;
      while (acc.fly > 1) {
        acc.fly -= 1;
        const x = f.x + (Math.random() - 0.5) * 60, z = f.z + (Math.random() - 0.5) * 60;
        const g = Math.max(groundAt(x, z), waterLevel(z));
        app.sparks.spawn({ x, y: g + 0.3 + Math.random() * 1.8, z, life: 6 + Math.random() * 6, size: 0.12, color: [0.75, 1.0, 0.35, 1], gravity: 0, drag: 1, shape: 0, wander: 0.9, flicker: 2.2 + Math.random() * 2, fadeIn: 1.5 });
      }
    }
    if (night < 0.3 && U.uRain.value < 0.3 && U.uSeason.value < 1.6) {
      acc.midge += dt * 14;
      while (acc.midge > 1) {
        acc.midge -= 1;
        const z = f.z + (Math.random() - 0.5) * 40;
        const x = streamCenter(z) + (Math.random() - 0.5) * streamHalfW(z) * 2.6;
        const y = Math.max(groundAt(x, z), waterLevel(z)) + 0.4 + Math.random() * 1.5;
        app.sparks.spawn({ x, y, z, life: 4 + Math.random() * 3, size: 0.025, color: [1, 0.95, 0.8, 0.5], gravity: 0, drag: 2, wander: 3, flicker: 9, fadeIn: 1 });
      }
    }
    // rain / snow around the camera
    const cp = camera.position;
    const rain = U.uRain.value;
    const snowing = U.uSeason.value > 1.6;
    if (rain > 0.05) {
      acc.rain += dt * rain * (snowing ? 220 : 650);
      while (acc.rain > 1) {
        acc.rain -= 1;
        const x = cp.x + (Math.random() - 0.5) * 50, z = cp.z + (Math.random() - 0.5) * 50;
        const y = cp.y + 6 + Math.random() * 14;
        if (snowing) app.parts.spawn({ x, y, z, vx: U.uWind.value.x * 1.2, vy: -1.1, vz: U.uWind.value.y * 1.2, life: 14, size: 0.05, color: [1, 1, 1, 0.9], gravity: 0, drag: 0, shape: 4, wander: 1.2, water: 'die' });
        else app.parts.spawn({ x, y, z, vx: U.uWind.value.x * 2, vy: -14, vz: U.uWind.value.y * 2, life: 2.5, size: 0.35, color: [0.75, 0.8, 0.9, 0.28], gravity: 0, drag: 0, shape: 1, water: 'die' });
      }
    }
    // autumn leaves drifting from aspens in the wind
    if (U.uSeason.value > 0.5 && U.uSeason.value < 1.7) {
      acc.leaf += dt * (0.4 + U.uWind.value.z * 2.5 * (0.5 + app.gust));
      while (acc.leaf > 1) {
        acc.leaf -= 1;
        const near = acc.near || (acc.near = []);
        near.length = 0;
        for (const tr of app.veg.deciduousTrees) if (Math.abs(tr.x - f.x) < 45 && Math.abs(tr.z - f.z) < 45) near.push(tr);
        if (near.length) {
          const tr = near[Math.floor(Math.random() * near.length)];
          const a = Math.random() * 6.28;
          app.leaves.spawn(tr.x + Math.cos(a) * tr.r * 0.8, tr.y + tr.h * (0.5 + Math.random() * 0.4), tr.z + Math.sin(a) * tr.r * 0.8);
        }
      }
    }
  }

  // ---- frame loop ----
  let last = performance.now();
  const sunScreen = new THREE.Vector3();
  let fpsAcc = 0, fpsN = 0, flash = 0, frameErrors = 0;
  let shadowWait = 0, folioSkip = 0, stirred = false;
  app.gust = 0;
  // render-loop counters, for the perf harness (frames drawn, shadow-map redraws, reflection passes)
  app.renderStats = { frames: 0, drawn: 0, shadows: 0, reflections: 0 };
  const right = new THREE.Vector3(), camFwd = new THREE.Vector3();
  const groundCritters = [app.chipmunks, app.squirrels, app.cottontails, app.lizards, app.whiptails, app.snakes, app.frogs, app.toads];
  // per-frame argument objects, reused rather than rebuilt every frame
  const onThunder = () => { flash = 1; ui.flash(0.8); };
  const audioState = { camPos: camera.position, right, focus: c.smoothTarget, zoom: 0, wind: 0, gust: 0, rain: 0, night: 0, season: 0, turb: 0, onThunder };
  const sunUv = { x: 0, y: 0, vis: 0 };
  const renderHooks = { sunUv, beforeOverlay: () => app.sky.bindShadows() };
  function frame(now) {
    requestAnimationFrame(frame);
    const wall = Math.max((now - last) / 1000, 0);
    const dt = Math.min(wall, 0.05);
    last = now;
    // a single bad frame (a NaN somewhere, a critter in an odd state) must never freeze the canyon: log it, skip the
    // rest of this update and still draw
    try {
      // the fps readout and the fallback check use real wall-clock time: dt is clamped to 50 ms for the simulation,
      // which would hide anything below 20 fps (TR-088). A long gap (a hidden tab, a debugger pause) restarts the
      // window rather than counting as one dreadful frame.
      if (wall > 0.5) { fpsAcc = 0; fpsN = 0; } else { fpsAcc += wall; fpsN++; }
      if (fpsAcc > 1) {
        const fps = fpsN / fpsAcc;
        ui.setFps(Math.round(fps));
        fpsAcc = 0; fpsN = 0;
        // first-run safety net: if the default preset is struggling, step down once and say so (never over a
        // preset the player chose, or one a ?q= link asked for)
        if (entered && !params.has('q') && !app.qualityManual && app.quality === QUALITY[1] && !app.qualityChecked) {
          app.fpsLog = (app.fpsLog || []).concat(fps);
          if (app.fpsLog.length >= 6) {
            app.qualityChecked = true;
            const avg = app.fpsLog.slice(2).reduce((a, b) => a + b, 0) / (app.fpsLog.length - 2);
            if (avg < 32) { app.setQuality(0); ui.selectSeg('.quality', 'q', 0); ui.toast('Switched to Low quality for a smoother frame rate', '', 3500); }
          }
        }
      }
      U.uTime.value += dt;
      const t = U.uTime.value;

      if (!entered) c.yawT += dt * 0.04;
      c.update(dt);
      camera.updateMatrixWorld();
      U.uCamPos.value.copy(camera.position);

      // season & wind
      U.uSeason.value += (app.seasonTarget - U.uSeason.value) * Math.min(1, dt * 0.6);
      U.uSnow.value = smoothstep(1.4, 2.0, U.uSeason.value);
      app.gust = smoothstep(0.3, 0.9, 0.5 + 0.5 * Math.sin(t * 0.21) * Math.sin(t * 0.13 + 1.3));
      const wv = U.uWind.value;
      const wa = 0.7 + Math.sin(t * 0.017) * 0.3;
      wv.x = Math.cos(wa); wv.y = Math.sin(wa);
      wv.z += ((app.windBase ?? 0.6) * (0.75 + app.gust * 0.5) - wv.z) * Math.min(1, dt * 0.8);

      app.sky.update(dt, c.smoothTarget, c.dist * 1.1 + 22);
      app.sky.follow(camera.position);
      ui.setClock(app.sky.time, U.uSeason.value);

      app.interact.update(dt);
      app.water.update(dt, c.smoothTarget, app.rocks.bodies);
      app.falls.update();
      app.rocks.update(dt);
      camera.getWorldDirection(camFwd);
      app.veg.update(dt, camera.position, camFwd);
      const cur = app.interact.cursor;
      app.fish.update(dt, camera.position);
      app.fishing.update(dt);
      app.fish.sync(camera.position, camFwd);
      app.butterflies.update(dt, c.smoothTarget);
      app.dragonflies.update(dt);
      app.ravens.update(dt);
      app.hawks.update(dt);
      app.dippers.update(dt);
      app.kingfishers.update(dt);
      for (const h of app.herons) h.update(dt, camera.position);
      for (const s of groundCritters) s.update(dt, cur);
      app.deer.update(dt, cur, camera.position);
      app.hoppers.update(dt);
      app.contact.update(camera.position);
      app.under.update(dt);
      app.camp.update(dt);
      syncContext();
      app.fossils.update(dt);
      ambientFx(dt);
      app.leaves.update(dt);
      app.boats.update(dt);
      const light = app.parts.uniforms.uLight.value;
      const sl = U.uSunIntensity.value * 0.18 + 0.05;
      light.set(U.uSkyAmb.value.r * 1.4 + sl * U.uSunColor.value.r, U.uSkyAmb.value.g * 1.4 + sl * U.uSunColor.value.g, U.uSkyAmb.value.b * 1.4 + sl * U.uSunColor.value.b);
      app.parts.update(dt, camera, app.height);
      app.streaks.update(dt);
      app.silt.uniforms.uLight.value.copy(light);
      app.silt.update(dt, camera, app.height);
      app.sparks.update(dt, camera, app.height);

      // audio
      right.copy(camFwd).cross(camera.up).normalize();
      const as = audioState;
      as.zoom = c.dist; as.wind = wv.z; as.gust = app.gust; as.rain = U.uRain.value;
      as.night = U.uNight.value; as.season = U.uSeason.value; as.turb = clamp(streamTurb(c.smoothTarget.z) + 0.3, 0, 1.5);
      audio.update(dt, as);
    } catch (e) {
      if (frameErrors++ % 100 === 0) console.error(`frame update failed (${frameErrors}×)`, e);
    }

    // render
    const rs = app.renderStats;
    rs.frames++;
    flash *= Math.exp(-dt * 6);
    const shot = !!app.shotReq;
    // the field guide covers the view: draw the scene behind it only every few frames, with no shadow or reflection
    // passes (the canvas keeps showing the last frame drawn in between)
    const folio = !!(ui.folio && ui.folio.want) && !shot;
    if (folio && (folioSkip = (folioSkip + 1) % FOLIO_EVERY) !== 0) return;
    if (!folio) folioSkip = 0;
    rs.drawn++;
    // the sun's shadows (sky.js): the sharp map at once when it is out of date (the sun stepped, the snapped shadow
    // camera moved, the map was resized) or a big caster is moving (a carried stone, the camp ghost, the trees losing or
    // regaining their leaves as the season turns), otherwise every few frames for swaying foliage and critters. The
    // canyon's own map waits for a caster to come to rest.
    const sk = app.sky;
    shadowWait++;
    const seasonTurning = Math.abs(app.seasonTarget - U.uSeason.value) > 0.002;
    const casterMoving = !!(app.interact.carrying || app.camp.placing) || seasonTurning;
    const stirring = casterMoving || app.rocks.bodies.length > 0;
    if (stirred && !stirring) sk.canyonDirty = true;
    stirred = stirring;
    if (!folio && !shot && sk.drawShadows(renderer, casterMoving || shadowWait >= SHADOW_EVERY)) { shadowWait = 0; rs.shadows++; }
    scene.updateMatrixWorld();
    // one planar reflection a frame: the tarn's when it's in view up close, otherwise the creek's. Skipped behind
    // the book, and on a photo frame (last frame's reflection is still bound, and the readback waits on less work)
    if (!folio && !shot) {
      if (app.water.renderReflection(scene, camera, c.smoothTarget.z, app.lake.wantsReflection(camera) ? app.shape.LAKE.y : undefined)) rs.reflections++;
    }
    app.water.bindFrame(app.pipeline, camera);
    sunScreen.copy(app.sky.sunDir).multiplyScalar(1000).add(camera.position).project(camera);
    const inFront = sunScreen.z < 1;
    const edge = Math.max(Math.abs(sunScreen.x), Math.abs(sunScreen.y));
    const vis = inFront ? (1 - smoothstep(0.9, 1.5, edge)) * smoothstep(-0.03, 0.08, app.sky.sunDir.y) * (1 - U.uCloud.value * 0.75) : 0;
    app.pipeline.exposure = (0.82 + U.uNight.value * 0.75) * (1 + flash * 1.5);
    const nt = U.uNight.value;
    app.pipeline.finalMat.uniforms.uTint.value.set(1 - nt * 0.22, 1 - nt * 0.1, 1 + nt * 0.18);
    // golden hours: sunlit things warm, shadows cool; dawn rosier and paler, evening deeper gold
    {
      const e = app.sky.sunDir.y, low = smoothstep(-0.12, 0.03, e) * (1 - smoothstep(0.14, 0.4, e)) * (1 - U.uCloud.value * 0.5);
      const am = app.sky.time < 12;
      const fu = app.pipeline.finalMat.uniforms;
      fu.uHighTint.value.set(1 + low * (am ? 0.045 : 0.07), 1 + low * (am ? 0.0 : -0.01), 1 - low * (am ? 0.03 : 0.1));
      fu.uShadowTint.value.set(1 - low * (am ? 0.06 : 0.04), 1 - low * 0.02, 1 + low * (am ? 0.09 : 0.08));
    }
    sunUv.x = sunScreen.x * 0.5 + 0.5; sunUv.y = sunScreen.y * 0.5 + 0.5; sunUv.vis = vis;
    app.pipeline.render(scene, overlay, camera, renderHooks);
    sk.shadowsDrawn();
    // a photo was asked for: copy the canvas now, while this frame is still in the drawing buffer
    if (app.shotReq) { const done = app.shotReq; app.shotReq = null; canvas.toBlob(done, 'image/png'); }
  }
  requestAnimationFrame(frame);
}
boot().catch((e) => { console.error(e); ui.setProgress(1, 'Something went wrong: ' + e.message); });
