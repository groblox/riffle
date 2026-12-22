// CI smoke check: boot the production build (vite preview) in headless Chromium on SwiftShader and fail on any
// console error, WebGL error, shader compile/link error or uncaught page error. The low-quality boot then plays on:
// the view panned under a stopped sun (the canyon's shadows must not follow it), winter, a creek stone dragged onto the
// waterfall's lip and dropped, a trout caught, a stone skipped and a leaf boat floated, then a narrow phone screen (with
// the trout still in the net).
// Run `npm run build` first, then `npm run smoke`.
//   SMOKE_PORT  preview port (default 5240)
//   SMOKE_OUT   where the verification PNGs go (default smoke-artifacts/, git-ignored)
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.SMOKE_PORT ?? 5240);
const HOST = '127.0.0.1';
const BASE = `http://${HOST}:${PORT}/`;
const OUT = path.resolve(root, process.env.SMOKE_OUT ?? 'smoke-artifacts');
const BOOT_TIMEOUT = 150_000;
const SHOT_TIMEOUT = 120_000;
const WATCHDOG = 8 * 60_000;

// warnings that mean something is really broken (driver performance chatter is left alone)
const BAD_WARNING = /WebGL: INVALID|GL_INVALID|program not valid|shader error|THREE\.WebGL(Program|Shader)|^precompile|^patch: missing|context lost/i;

// every localStorage key Riffle reads, each holding something unparseable or the wrong shape
const CORRUPT = {
  'riffle.quality': '{"q":99}',
  'riffle.season': '{not json',
  'riffle.weather': '"hail"',
  'riffle.wind': '-4000',
  'riffle.musicOn': '"yes"',
  'riffle.muted': '[1,2',
  'riffle.camp': '{"x":"a","z":null}',
  'riffle.found': '{"not":"an array"}',
  'riffle.foundMeta': '[]',
  'riffle.bestCatch': 'undefined',
  'riffle.fly': '{{{',
  'riffle.catches': 'many',
  'riffle.log': '{"skip":"far","boat":null}',
  'riffle.fossils': 'NaN?',
  'riffle.fxLevel': 'loud',
  'riffle.musicLevel': '{}',
  'riffle.riverLevel': '',
  'riffle.dockFolded': 'maybe',
  'riffle.trayFolded': 'maybe',
};

const SCENARIOS = [
  { name: 'low', query: '?play&q=0', shot: 'boot-q0.png', play: true },
  { name: 'high', query: '?play&q=1', shot: 'boot-q1.png' },
  // (the warnings prove the bad values were really read; a failure here would otherwise pass unnoticed)
  { name: 'corrupt-storage', query: '?play&q=0', storage: CORRUPT, expectWarnings: ['riffle.quality', 'riffle.season', 'riffle.camp'] },
];

// runs in the page before the app:
// - remembers every program it links, so the link status can be checked afterwards (the production build turns
//   three's own shader checks off)
// - lets the render loop run for three frames and then holds it: a SwiftShader frame takes seconds (the cost is
//   geometry, so a small viewport doesn't help), and the checks and screenshot would queue behind more of them.
//   (frame() asks for the next frame before it draws, so the third one is the one that sees drawn == 2)
//   __smokeDraw(n) lets the held loop draw n more.
function instrument(storage) {
  const raf = window.requestAnimationFrame.bind(window);
  let limit = 2;
  const held = [];
  window.requestAnimationFrame = (cb) => {
    if (!(window.__riffle?.renderStats?.drawn >= limit)) return raf(cb);
    held.push(cb);
    return 0;
  };
  window.__smokeDraw = (n) => {
    const target = window.__riffle.renderStats.drawn + n;
    limit = target - 1;
    for (const cb of held.splice(0)) raf(cb);
    return target;
  };
  if (storage) for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, v);
  const programs = (window.__smokePrograms = []);
  const proto = WebGL2RenderingContext.prototype;
  const link = proto.linkProgram;
  proto.linkProgram = function (program) {
    programs.push({ gl: this, program, shaders: this.getAttachedShaders(program) ?? [] });
    return link.call(this, program);
  };
}

// the frames are only queued when they count as drawn; reading one pixel back blocks until the GPU has finished them
function drainGpu() {
  const gl = window.__riffle?.renderer?.getContext();
  if (!gl) return;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
}

function checkPrograms() {
  const bad = [];
  let checked = 0, lost = false;
  for (const { gl, program, shaders } of window.__smokePrograms) {
    if (gl.isContextLost()) { lost = true; continue; }
    if (!gl.isProgram(program)) continue; // disposed since
    checked++;
    if (gl.getProgramParameter(program, gl.LINK_STATUS)) continue;
    const logs = shaders.filter((s) => gl.isShader(s) && !gl.getShaderParameter(s, gl.COMPILE_STATUS)).map((s) => gl.getShaderInfoLog(s));
    bad.push([gl.getProgramInfoLog(program), ...logs].join('\n').slice(0, 2000));
  }
  return { bad, checked, lost };
}

// Winter, and the creek stone nearest the falls dragged onto the lip and dropped. The game is stepped by hand
// (no frames are drawn here), so it costs a few solver passes rather than dozens of SwiftShader frames.
function dragStoneOverLip() {
  const r = window.__riffle, { rocks, water, falls, interact, controls, shape } = r, z = shape.WF_Z, dt = 1 / 30;
  r.seasonTarget = r.U.uSeason.value = 2; // (the snow and icicles follow on the next frame drawn)
  const rk = rocks.rocks.filter((k) => k.stream && rocks.canCarry(k)).sort((a, b) => Math.abs(a.z - z) - Math.abs(b.z - z))[0];
  if (!rk) return { error: 'no creek stone to lift' };
  const before = falls.chuteMesh.geometry.uuid;
  const solve = () => water.update(dt, controls.smoothTarget, rocks.bodies);
  let wakes = 0;
  interact.lifted(rk);
  rocks.grab(rk);
  for (let i = 0; i < 60; i++) { rocks.holdAt(rk, shape.streamCenter(z) + 0.2, z - 0.2); rocks.update(dt); }
  solve();
  rocks.release(rk);
  for (let i = 0; i < 900 && rk.moving; i++) {
    rocks.update(dt);
    water.hydro.setMovers(rocks.bodies, dt); // falling into the creek, it pushes the water about
    wakes = Math.max(wakes, water.hydro.movers.size);
  }
  solve();
  return { moved: !rk.moving, wakes, rebuilt: falls.chuteMesh.geometry.uuid !== before, chutes: falls.chutes.length };
}

// The creek's toys, stepped by hand too: the rod taken up, a cast, a trout that takes, the fight and the net; a stone
// skipped; a leaf boat set down.
function playToys() {
  const r = window.__riffle, { fishing: f, interact, controls, camera, boats, shape } = r, dt = 1 / 30, out = {};
  const step = () => { controls.update(dt); camera.updateMatrixWorld(); r.fish.update(dt, camera.position); f.update(dt); };
  interact.setTool('fish');
  for (let i = 0; i < 90; i++) step();
  for (let D = 12; D > 3 && !f.aimP.ok; D -= 0.5) f.aimAt({ x: f.grip.x + f.F.x * D, z: f.grip.z + f.F.z * D });
  if (!f.aimP.ok) return { error: 'no water in front of the angler' };
  f.cast({ t: 1, out: f.aimP.D, sweet: 0.1, over: 0 });
  for (let i = 0; i < 90 && f.state !== 'drift'; i++) step();
  out.drift = f.state === 'drift';
  if (!f.fish) f.interest(r.fish.list.find((q) => q.state === 'hold'), f.fly.y);
  f.fish.x = f.fly.x; f.fish.z = f.fly.z;
  f.strike(); f.press();
  out.fight = f.state === 'fight';
  for (let i = 0; i < 1800 && f.state === 'fight'; i++) { controls.leftDown = f.fight.T < 0.85; step(); }
  controls.leftDown = false;
  for (let i = 0; i < 45; i++) step();
  out.net = f.state === 'net' && f.logged;
  const z = 20, x = shape.streamCenter(z), y = shape.waterLevel(z);
  interact.throwStone({ x, y, z, water: true }, 1);
  for (let i = 0; i < 600 && interact.stones.some((s) => s.state === 'air'); i++) interact.updateStones(dt);
  out.stone = !!interact.skipLog;
  out.launched = boats.launch(shape.streamCenter(-4), -4);
  for (let i = 0; i < 120; i++) boats.update(dt);
  out.sailing = boats.list.length > 0 && boats.list[0].mode === 'sail';
  return out;
}

// half-float texels whose exponent is all ones are NaN or infinity: either means the creek solver has blown up
function badSolverTexels() {
  const { renderer, water } = window.__riffle, rt = water.hydro.stateA;
  let bad = 0;
  for (let i = 0; i < rt.textures.length; i++) {
    const texels = new Uint16Array(rt.width * rt.height * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, texels, undefined, i);
    for (const v of texels) if ((v & 0x7c00) === 0x7c00) bad++;
  }
  return bad;
}

// what of the interface hangs off the side of a narrow screen
function offScreen() {
  const out = [];
  for (const sel of ['.hud .brand', '.hud .clock', '.dock', '.guide-btn']) {
    const b = document.querySelector(sel)?.getBoundingClientRect();
    if (!b || !b.width) out.push(`${sel} is missing`);
    else if (b.left < -1 || b.right > window.innerWidth + 1) out.push(`${sel} spans ${Math.round(b.left)}..${Math.round(b.right)} of ${window.innerWidth}`);
  }
  if (document.documentElement.scrollWidth > window.innerWidth) out.push(`page scrolls sideways (${document.documentElement.scrollWidth} px)`);
  const c = document.querySelector('canvas#c');
  if (Math.abs(c.width / c.height - window.innerWidth / window.innerHeight) > 0.02) out.push(`canvas ${c.width}x${c.height} is stretched`);
  return out;
}

// Two pictures from one fixed eye at one stopped hour, with the focus (what a pan moves, and what the sharp shadow map
// follows) in the meadow and then away up the canyon: how much of the picture changed? Shadows belong to the land and
// the sun, so next to nothing should. The hour is a late one, with the mountain's shadow well up the sandstone.
async function shadowsStayPut(page, failures) {
  const draw = async (n) => {
    const target = await page.evaluate((n) => window.__smokeDraw(n), n);
    await page.waitForFunction((n) => window.__riffle.renderStats.drawn >= n, target, { timeout: BOOT_TIMEOUT, polling: 100 });
  };
  await page.evaluate(() => {
    const r = window.__riffle, c = r.controls, update = c.update;
    window.__clock = { time: r.sky.time, paused: r.sky.paused };
    r.sky.time = 16.3; r.sky.paused = true;
    c.update = (dt) => {
      for (const v of [c.target, c.smoothTarget]) { v.x = window.__focus[0]; v.z = window.__focus[1]; }
      update.call(c, dt);
      r.camera.position.set(-40, 62, 40); r.camera.lookAt(40, 10, -10);
    };
    window.__letGo = () => { c.update = update; Object.assign(r.sky, window.__clock); };
  });
  let changed = 0;
  // (frames before each picture: one shadow map is drawn a frame, and at the new hour both are due)
  for (const [focus, frames] of [[[0, 0], 2], [[10, -90], 1]]) {
    await page.evaluate((f) => { window.__focus = f; }, focus);
    await draw(frames);
    await page.evaluate(() => { window.__photo = new Promise((done) => { window.__riffle.shotReq = done; }); });
    await draw(1);
    changed = await page.evaluate(async () => {
      const img = await createImageBitmap(await window.__photo), g = new OffscreenCanvas(320, 180).getContext('2d');
      g.drawImage(img, 0, 0, 320, 180);
      const px = g.getImageData(0, 0, 320, 180).data, luma = new Float32Array(320 * 180), last = window.__luma;
      let n = 0;
      for (let i = 0; i < luma.length; i++) { luma[i] = px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11; if (last && Math.abs(luma[i] - last[i]) > 12) n++; }
      window.__luma = luma;
      return n / luma.length;
    });
  }
  await page.evaluate(() => window.__letGo());
  const pc = `${(changed * 100).toFixed(1)}%`;
  console.log(`  panning under a stopped sun changed ${pc} of the picture`);
  if (changed > 0.05) failures.push(`the canyon's shadows move with the view: ${pc} of the picture changed when only the focus did`);
}

async function play(page, failures) {
  await shadowsStayPut(page, failures);
  const stone = await page.evaluate(dragStoneOverLip);
  if (stone.error) failures.push(stone.error);
  else {
    if (!stone.moved) failures.push('the dropped stone never came to rest');
    if (!stone.wakes) failures.push('the carried stone made no wake');
    if (!stone.rebuilt) failures.push('dropping a stone at the lip did not rebuild the falls');
    if (!stone.chutes) failures.push('the falls ran dry');
  }
  const toys = await page.evaluate(playToys);
  if (toys.error) failures.push(toys.error);
  else for (const [k, ok] of Object.entries(toys)) if (!ok) failures.push(`the creek's toys: '${k}' did not happen`);
  await page.setViewportSize({ width: 390, height: 844 });
  const target = await page.evaluate(() => window.__smokeDraw(2));
  await page.waitForFunction((n) => window.__riffle.renderStats.drawn >= n, target, { timeout: BOOT_TIMEOUT, polling: 250 });
  await page.evaluate(drainGpu);
  if (!(await page.evaluate(() => window.__riffle.falls.iceMesh.visible))) failures.push('no icicles in winter');
  const bad = await page.evaluate(badSolverTexels);
  if (bad) failures.push(`${bad} NaN/infinite values in the creek solver`);
  failures.push(...await page.evaluate(offScreen));
}

const portFree = () => new Promise((resolve) => {
  const s = createServer().once('error', () => resolve(false));
  s.listen(PORT, HOST, () => s.close(() => resolve(true)));
});

async function startPreview() {
  if (!existsSync(path.join(root, 'dist', 'index.html'))) throw new Error('dist/ is missing: run `npm run build` first');
  if (!(await portFree())) throw new Error(`port ${PORT} is already in use`);
  // what `npm run preview` runs, started directly so it can be stopped cleanly on every platform
  const vite = path.join(path.dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'bin', 'vite.js');
  const server = spawn(process.execPath, [vite, 'preview', '--port', String(PORT), '--strictPort', '--host', HOST], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] });
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw new Error(`vite preview exited with code ${server.exitCode}`);
    try { if ((await fetch(BASE)).ok) return server; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  server.kill();
  throw new Error('vite preview did not answer in time');
}

async function run(browser, { name, query, shot, storage, expectWarnings = [], play: playOn }) {
  const started = Date.now();
  const failures = [], warnings = [];
  const times = [];
  let mark = Date.now();
  const lap = (label) => { times.push(`${label} ${((Date.now() - mark) / 1000).toFixed(1)}`); mark = Date.now(); };
  const context = await browser.newContext({ viewport: { width: 640, height: 360 } });
  try {
    // web fonts are optional to the app; stubbed so a slow or blocked font host can't fail the run
    await context.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    await context.addInitScript(instrument, storage ?? null);
    const page = await context.newPage();
    page.on('console', (m) => {
      const text = m.text();
      if (m.type() === 'error') failures.push(`console.error: ${text} ${m.location().url ?? ''}`);
      else if (m.type() === 'warning') {
        warnings.push(text);
        if (BAD_WARNING.test(text)) failures.push(`console.warn: ${text}`);
      }
    });
    page.on('pageerror', (e) => failures.push(`page error: ${e.stack ?? e.message}`));
    page.on('crash', () => failures.push('page crashed'));

    await page.goto(BASE + query, { waitUntil: 'domcontentloaded', timeout: BOOT_TIMEOUT });
    try {
      const outcome = await page.waitForFunction(() => {
        const status = document.querySelector('.loader .status')?.textContent ?? '';
        if (status.startsWith('Something went wrong')) return status;
        return window.__riffle?.renderStats?.drawn >= 3 ? 'ok' : false;
      }, null, { timeout: BOOT_TIMEOUT, polling: 250 });
      const value = await outcome.jsonValue();
      if (value !== 'ok') failures.push(value);
    } catch (e) {
      failures.push(`never reached 3 drawn frames: ${e.message.split('\n')[0]}`);
    }

    lap('boot');
    await page.evaluate(drainGpu);
    lap('gpu');

    const info = await page.evaluate(() => {
      const gl = window.__riffle?.renderer?.getContext();
      const ext = gl?.getExtension('WEBGL_debug_renderer_info');
      return { drawn: window.__riffle?.renderStats?.drawn ?? 0, gpu: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown' };
    });
    for (const key of expectWarnings) {
      if (!warnings.some((w) => w.includes(`unreadable saved data in ${key} `))) failures.push(`expected a warning about the corrupt ${key}`);
    }
    if (shot) {
      await page.waitForTimeout(2000); // let the intro finish fading (the last frame stays on the canvas)
      try {
        await page.screenshot({ path: path.join(OUT, shot), timeout: SHOT_TIMEOUT });
      } catch (e) {
        failures.push(`screenshot failed: ${e.message.split('\n')[0]}`);
      }
      lap('shot');
    }
    if (playOn && !failures.length) {
      try {
        await play(page, failures);
        await page.screenshot({ path: path.join(OUT, 'phone-winter.png'), timeout: SHOT_TIMEOUT });
      } catch (e) {
        failures.push(`play-through failed: ${e.message.split('\n')[0]}`);
      }
      lap('play');
    }

    // after any playing on, so what it linked and any WebGL error it left are counted too
    const programs = await page.evaluate(checkPrograms);
    for (const log of programs.bad) failures.push(`shader error: ${log}`);
    if (programs.lost) failures.push('WebGL context lost');
    if (!programs.checked) failures.push('no WebGL programs were checked');
    const glError = await page.evaluate(() => window.__riffle?.renderer?.getContext().getError() ?? 0);
    if (glError) failures.push(`gl.getError() returned 0x${glError.toString(16)}`);
    lap('checks');
    console.log(`${failures.length ? 'FAIL' : 'PASS'} ${name} ${query}: ${info.drawn} frames drawn, ${programs.checked} programs linked, ${warnings.length} warnings, ${((Date.now() - started) / 1000).toFixed(1)} s [${times.join(', ')}] (${info.gpu})`);
    for (const f of failures) console.log(`  ${f}`);
  } finally {
    await context.close();
  }
  return failures.length;
}

const started = Date.now();
setTimeout(() => { console.error('smoke check timed out'); process.exit(1); }, WATCHDOG).unref();
mkdirSync(OUT, { recursive: true });
let server, browser, failed = 0;
try {
  server = await startPreview();
  browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  for (const scenario of SCENARIOS) failed += await run(browser, scenario);
} catch (e) {
  console.error(e);
  failed++;
} finally {
  await browser?.close();
  server?.kill();
}
console.log(`smoke check ${failed ? 'FAILED' : 'passed'} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
process.exitCode = failed ? 1 : 0;
