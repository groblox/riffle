// DOM overlay: intro, HUD, controls dock, tooltip, discovery toasts, field guide.
import { GUIDE } from './guide.js';
import { Folio, SKETCH_DEFS, sketchSVG } from './folio.js';
import { loadJSON } from '../core/storage.js';

const ICONS = {
  sun: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.6M12 18.9v2.6M2.5 12h2.6M18.9 12h2.6M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/></svg>',
  cloud: '<svg viewBox="0 0 24 24"><path d="M7 18.5h10.2a4 4 0 0 0 .4-8 5.6 5.6 0 0 0-10.8 1.2A3.4 3.4 0 0 0 7 18.5z"/></svg>',
  rain: '<svg viewBox="0 0 24 24"><path d="M7 14.5h10.2a4 4 0 0 0 .4-8 5.6 5.6 0 0 0-10.8 1.2A3.4 3.4 0 0 0 7 14.5z"/><path d="M8.5 17.5l-1 2.5M12.5 17.5l-1 2.5M16.5 17.5l-1 2.5"/></svg>',
  leafS: '<svg viewBox="0 0 24 24"><path d="M5 19c0-8 5-13 14-14-1 9-6 14-14 14z"/><path d="M5 19l8-8"/></svg>',
  leafA: '<svg viewBox="0 0 24 24"><path d="M12 3l2 4 4-1-1 4 3 2-4 2 1 4-4-1-1 4-1-4-4 1 1-4-4-2 3-2-1-4 4 1z"/></svg>',
  snow: '<svg viewBox="0 0 24 24"><path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9M9.5 4.5L12 7l2.5-2.5M9.5 19.5L12 17l2.5 2.5"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z" class="fill"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13M16 5.5v13"/></svg>',
  sound: '<svg viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/></svg>',
  mute: '<svg viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/></svg>',
  music: '<svg viewBox="0 0 24 24"><path d="M9 17.5V6l10-2v11.5"/><circle cx="6.8" cy="17.5" r="2.3"/><circle cx="16.8" cy="15.5" r="2.3"/></svg>',
  water: '<svg viewBox="0 0 24 24"><path d="M2.5 9c2.2-1.6 4.3-1.6 6.5 0s4.3 1.6 6.5 0 4.3-1.6 6 0M2.5 14c2.2-1.6 4.3-1.6 6.5 0s4.3 1.6 6.5 0 4.3-1.6 6 0M2.5 19c2.2-1.6 4.3-1.6 6.5 0s4.3 1.6 6.5 0 4.3-1.6 6 0"/></svg>',
  pin: '<svg viewBox="0 0 24 24"><path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/></svg>',
  skip: '<svg viewBox="0 0 24 24"><path d="M6 6v12l8-6z" class="fill"/><path d="M17.5 6v12"/></svg>',
  book: '<svg viewBox="0 0 24 24"><path d="M4 5.5c3-1 6-1 8 1 2-2 5-2 8-1v13c-3-1-6-1-8 1-2-2-5-2-8-1z"/><path d="M12 6.5v13"/></svg>',
  camera: '<svg viewBox="0 0 24 24"><path d="M4 8h3.5L9 5.5h6L16.5 8H20v11H4z"/><circle cx="12" cy="13.2" r="3.4"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  tent: '<svg viewBox="0 0 24 24"><path d="M2.5 19.5L12 5l9.5 14.5z"/><path d="M12 5v2M9.2 19.5L12 14.5l2.8 5"/></svg>',
  chevron: '<svg viewBox="0 0 24 24"><path d="M6.5 9.5l5.5 5.5 5.5-5.5"/></svg>',
  wind: '<svg viewBox="0 0 24 24"><path d="M3 9h11a3 3 0 1 0-3-3M3 15h15a3 3 0 1 1-3 3M3 12h8"/></svg>',
  stone: '<svg viewBox="0 0 24 24"><ellipse cx="15" cy="13.5" rx="5.5" ry="3.2"/><path d="M3 11.5h4.5M4.5 15h3M2.5 18.5c3 1.2 6 1.2 9 0s6-1.2 9.5 0"/></svg>',
  flower: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="2"/><path d="M12 6c-.4-2.6 2.4-3.6 3.3-1.6.9 2-1.3 3.2-1.3 3.2s2.4-.4 2.5 1.8c.1 2.2-2.6 2-3.3.7M12 6c.4-2.6-2.4-3.6-3.3-1.6-.9 2 1.3 3.2 1.3 3.2s-2.4-.4-2.5 1.8c-.1 2.2 2.6 2 3.3.7M12 10.5V21M12 16c-2.5-2.2-5-1.8-6-.5 2 1.4 4 1.6 6 .5zM12 18c2-2 4.5-2 5.5-.8-2 1.4-3.8 1.6-5.5.8z"/></svg>',
  boat: '<svg viewBox="0 0 24 24"><path d="M5 13.5c4-6.5 10-8 14-8-.5 4-2.5 9-9.5 10.5z"/><path d="M8.5 14.5l7-6"/><path d="M2.5 19c2.2 1.2 4.3 1.2 6.5 0s4.3-1.2 6.5 0 4.3 1.2 6.5 0"/></svg>',
  whistle: '<svg viewBox="0 0 24 24"><path d="M4.5 13.5c0-3.2 2.6-5.5 5.6-5.5 2 0 3.5.9 4.4 2.1L20 8l1 2.6-5 2.2c0 3.4-2.6 5.7-5.7 5.7-3.2 0-5.8-2-5.8-5z"/><circle cx="10.2" cy="13.3" r="1.5"/><path d="M15.5 4.5l1.2-1.6M18.5 6l1.8-1"/></svg>',
  rod: '<svg viewBox="0 0 24 24"><path d="M3.5 20.5L19 4"/><path d="M19 4c1.5 4 1.5 9-1.5 13.5"/><path d="M17.5 17.5c-.6 1.6-2.2 2.4-3.4 1.5"/><circle cx="6.2" cy="17.8" r="1.6"/></svg>',
  compass: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M15.6 8.4l-2 5.2-5.2 2 2-5.2z"/></svg>',
  save: '<svg viewBox="0 0 24 24"><path d="M12 4.5v10M7.8 10.5l4.2 4.2 4.2-4.2M5 19.5h14"/></svg>',
  link: '<svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
  eye: '<svg viewBox="0 0 24 24"><path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/></svg>',
};

// the hint lines on the tools in the touch tray
const TOOLS = {
  stone: 'Tap the water to skip a stone',
  flower: 'Tap open ground to plant a flower',
  leaf: 'Tap the creek to float a leaf boat',
};

// devices whose main pointer is a finger start in touch mode (any mouse movement switches back)
const coarse = () => { try { return matchMedia('(pointer: coarse)').matches; } catch { return false; } };

// the same words for a finger: "click" becomes "tap", and keyboard shortcuts drop out
export function touchText(s) {
  if (!s) return s;
  return s
    .replace(/ · (R rotate|Esc cancel|C to move|X to pack up|Z to sleep till dawn|Esc to get up)/g, '')
    .replace('click to pitch', 'tap to move it')
    .replace('drag or A/D to look around', 'drag to look around')
    .replace('scroll to look closer', 'pinch to look closer')
    .replace('drag to carry', 'hold, then drag to carry')
    .replace(/\bclick\b/g, 'tap').replace(/\bClick\b/g, 'Tap');
}

export class UI {
  constructor(root, cb) {
    this.root = root; this.cb = cb;
    this.found = new Set(loadJSON('riffle.found', []).filter((id) => typeof id === 'string'));
    this.hidden = false;
    this.touch = false;
    this.tool = null;
    this.gestures = 0;
    root.innerHTML = `
      <div id="intro" class="intro">
        <div class="intro-inner">
          <div class="eyebrow">a nature toy</div>
          <h1>Riffle</h1>
          <p class="sub">A canyon creek where Colorado aspen meets Utah sandstone.</p>
          <div class="loader"><div class="bar"></div></div>
          <div class="status">Shaping the canyon…</div>
          <button class="enter" disabled>Enter the canyon</button>
          <div class="keys-intro for-mouse">
            <span><b>WASD</b> wander</span><span><b>Scroll</b> zoom</span><span><b>Right-drag</b> look around</span><span><b>Click</b> anything</span>
          </div>
          <div class="keys-intro for-touch">
            <span><b>Drag</b> wander</span><span><b>Pinch</b> zoom</span><span><b>Two fingers</b> look around</span><span><b>Tap</b> anything</span>
          </div>
          <div class="hp">Best with headphones</div>
        </div>
      </div>
      <div id="hud" class="hud hidden">
        <div class="brand"><span class="name">Riffle</span><span class="clock">5:00 pm</span><span class="dot">·</span><span class="season">Autumn</span></div>
        <button class="guide-btn glass" title="Field Guide (J)">${ICONS.book}<span>Field Guide</span><span class="count">0/0</span></button>
        <div class="dock glass">
          <div class="dock-head">
            <button class="ib play" title="Pause time (P)">${ICONS.pause}</button>
            <div class="tod-label">Golden hour</div>
            <button class="ib collapse" title="Collapse panel">${ICONS.chevron}</button>
          </div>
          <div class="dock-body"><div class="dock-inner">
            <input type="range" class="time" min="0" max="24" step="0.01" value="17" title="Time of day">
            <div class="row">
              <div class="seg weather">
                <button data-w="clear" class="on" title="Clear">${ICONS.sun}</button>
                <button data-w="cloudy" title="Cloudy">${ICONS.cloud}</button>
                <button data-w="rain" title="Rain">${ICONS.rain}</button>
              </div>
              <div class="seg season">
                <button data-s="0" title="Summer">${ICONS.leafS}</button>
                <button data-s="1" class="on" title="Autumn">${ICONS.leafA}</button>
                <button data-s="2" title="Winter">${ICONS.snow}</button>
              </div>
            </div>
            <div class="row slider-row">
              <span class="lbl" title="Wind">${ICONS.wind}</span><span class="name">Wind</span>
              <input type="range" class="wind" min="0" max="1.6" step="0.01" value="0.6">
            </div>
            <div class="sep"></div>
            <div class="row slider-row">
              <button class="ib mute" title="Mute everything (M)">${ICONS.sound}</button><span class="name">Effects</span>
              <input type="range" class="vol" min="0" max="1" step="0.01" value="0.7"><span class="val vol-val">70</span>
            </div>
            <div class="row slider-row">
              <span class="lbl" title="The creek and the falls">${ICONS.water}</span><span class="name">River</span>
              <input type="range" class="wvol" min="0" max="1" step="0.01" value="0.7"><span class="val wvol-val">70</span>
            </div>
            <div class="row slider-row">
              <button class="ib music on" title="Music on / off (N)">${ICONS.music}</button><span class="name">Music</span>
              <input type="range" class="mvol" min="0" max="1" step="0.01" value="0.7"><span class="val mvol-val">70</span>
              <button class="ib skip" title="Next piece of music">${ICONS.skip}</button>
            </div>
            <div class="sep"></div>
            <div class="row foot">
              <div class="seg quality" title="Graphics quality">
                <button data-q="0">Low</button><button data-q="1" class="on">High</button><button data-q="2">Ultra</button>
              </div>
              <button class="ib fish-d" title="Fly fishing (L)">${ICONS.rod}</button>
              <button class="ib camp" title="Pitch a camp (C)">${ICONS.tent}</button>
              <button class="ib visit" title="Fly to a campsite (V)">${ICONS.pin}</button>
              <button class="ib places-d" title="Places: fly to a landmark or campsite" aria-haspopup="true" aria-expanded="false" aria-controls="places">${ICONS.compass}</button>
              <button class="ib photo" title="Hide interface (H)">${ICONS.camera}</button>
            </div>
            <div class="fps"></div>
          </div></div>
        </div>
        <div class="hints hints-touch glass">
          <div class="hint"><b>Drag</b> to wander · <b>pinch</b> to zoom</div>
          <div class="hint"><b>Two fingers</b> turn and tilt the view</div>
          <div class="hint"><b>Tap</b> creatures, trees, flowers, rocks, water</div>
          <div class="hint"><b>Hold</b>, then drag, to carry a stone or trail a hand</div>
          <div class="hint"><b>Buttons</b> at the left: skip a stone, plant, float a leaf, fish, whistle, camp, fly to a campsite</div>
        </div>
        <div class="tray">
          <button class="tb" data-tool="stone">${ICONS.stone}<span>Skip a stone</span></button>
          <button class="tb" data-tool="flower">${ICONS.flower}<span>Plant</span></button>
          <button class="tb" data-tool="leaf">${ICONS.boat}<span>Leaf boat</span></button>
          <button class="tb" data-tool="fish">${ICONS.rod}<span>Fish</span></button>
          <button class="tb whistle">${ICONS.whistle}<span>Whistle</span></button>
          <button class="tb camp-t">${ICONS.tent}<span>Camp</span></button>
          <button class="tb visit-t">${ICONS.pin}<span>Campsites</span></button>
          <button class="tb places-t" aria-haspopup="true" aria-expanded="false" aria-controls="places">${ICONS.compass}<span>Places</span></button>
          <button class="tb fold-t" aria-expanded="true">${ICONS.chevron}<span>Hide</span></button>
        </div>
        <div class="fish-hud glass">
          <div class="fh-row"><div class="fh-t"></div><button class="fh-fly" type="button" title="Change the fly (K)"></button></div>
          <div class="fh-bar"><i></i><b></b></div>
          <div class="fh-steer"><span class="fh-run"></span><i class="fh-rod"></i></div>
        </div>
        <div class="tool-chip glass"></div>
        <div class="ctx"></div>
        <div class="places glass" id="places" role="group" aria-label="Places" hidden></div>
        <div class="photo-actions never-hide">
          <button class="pa pa-save glass" type="button" title="Save a PNG of this view">${ICONS.save}<span>Save photo</span></button>
          <button class="pa pa-link glass" type="button" title="Copy a link to this view">${ICONS.link}<span>Copy view link</span></button>
          <div class="pa-note glass" role="status" aria-live="polite"></div>
        </div>
        <button class="unhide never-hide glass" aria-label="Show the interface">${ICONS.eye}</button>
        <div class="hints hints-mouse">
          <div class="hint"><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> wander</div>
          <div class="hint"><kbd>Scroll</kbd> zoom · <kbd>Right-drag</kbd> / <kbd>Q</kbd><kbd>E</kbd> orbit</div>
          <div class="hint"><kbd>Click</kbd> creatures, trees, flowers, rocks, water</div>
          <div class="hint"><kbd>Drag</kbd> through water to trail your hand</div>
          <div class="hint"><kbd>Drag</kbd> a small stone to carry, stack or throw it · <kbd>Click</kbd> one to turn it over</div>
          <div class="hint"><kbd>F</kbd> skip a stone · <kbd>G</kbd> plant a flower · <kbd>B</kbd> float a leaf</div>
          <div class="hint"><kbd>L</kbd> fly fishing</div>
          <div class="hint"><kbd>C</kbd> pitch a camp · <kbd>R</kbd> rotate it · <kbd>X</kbd> pack it up · <kbd>V</kbd> fly to a campsite</div>
          <div class="hint"><kbd>Space</kbd> whistle · <kbd>H</kbd> hide UI · <kbd>?</kbd> hints</div>
        </div>
      </div>
      <div id="tooltip" class="tooltip"></div>
      <div id="toasts"></div>
      <div id="discoveries"></div>
      ${SKETCH_DEFS}
      <div id="guide" class="guide"></div>
      <div id="flash"></div>
    `;
    this.$ = (s) => root.querySelector(s);
    this.intro = this.$('#intro');
    this.hud = this.$('#hud');
    this.tooltip = this.$('#tooltip');
    this.toasts = this.$('#toasts');
    this.disc = this.$('#discoveries');
    this.discQueue = []; this.discBusy = false;
    this.guide = this.$('#guide');
    this.folio = new Folio(this, this.guide);
    this.bindControls();
    this.renderGuide();
    this.setTouch(coarse());
    addEventListener('resize', () => this.tool && this.setTool(this.tool));
  }

  // touch mode: finger-sized hints and the tool tray instead of the keyboard ones (CSS keys off body.touch)
  setTouch(on) {
    this.touch = on;
    document.body.classList.toggle('touch', on);
    if (!on && this.tool) this.cb.setTool(this.tool); // the tray is gone, so put its tool away
  }

  setTool(t) {
    this.root.querySelectorAll('.tray [data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
    this.$('.fish-d').classList.toggle('on', t === 'fish');
    const chip = this.$('.tool-chip');
    if (t && t !== 'fish') { // (fishing has its own readout)
      const r = this.$(`.tray [data-tool="${t}"]`).getBoundingClientRect();
      chip.textContent = TOOLS[t];
      chip.style.top = `${r.top + r.height / 2}px`; chip.style.left = `${r.right + 10}px`;
    }
    this.tool = t || null;
    chip.classList.toggle('on', !!t && t !== 'fish');
  }

  // the context bar: buttons for whatever you're in the middle of (pitching a camp, sitting by the fire),
  // standing in for Esc, R, X and Z on a touch screen
  setContext(key, buttons) {
    if (key === this.ctxKey) return;
    this.ctxKey = key;
    const el = this.$('.ctx');
    el.innerHTML = '';
    for (const [label, fn, cls] of buttons) {
      const b = document.createElement('button');
      b.className = `cb glass ${cls || ''}`;
      b.textContent = label;
      b.addEventListener('click', fn);
      el.appendChild(b);
    }
    el.classList.toggle('on', buttons.length > 0);
  }

  load(k) { try { return localStorage.getItem(k); } catch { return null; } }
  save(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } }

  setProgress(p, text) {
    this.$('.loader .bar').style.width = `${Math.round(p * 100)}%`;
    if (text) this.$('.status').textContent = text;
  }
  ready(onEnter) {
    const b = this.$('.enter');
    b.disabled = false; b.classList.add('ready');
    this.$('.status').textContent = 'Ready';
    this.$('.loader').classList.add('done');
    const go = () => {
      this.intro.classList.add('gone');
      this.hud.classList.remove('hidden');
      setTimeout(() => this.$('.hints-mouse').classList.add('faded'), 30000);
      setTimeout(() => this.$('.hints-touch').classList.add('faded'), 14000);
      onEnter();
    };
    b.addEventListener('click', go, { once: true });
  }

  bindControls() {
    const cb = this.cb;
    const time = this.$('.time');
    time.addEventListener('input', () => cb.setTime(parseFloat(time.value)));
    this.$('.play').addEventListener('click', () => cb.togglePause());
    this.root.querySelectorAll('.weather button').forEach((b) => b.addEventListener('click', () => { this.setSeg('.weather', b); cb.setWeather(b.dataset.w); }));
    this.root.querySelectorAll('.season button').forEach((b) => b.addEventListener('click', () => { this.setSeg('.season', b); cb.setSeason(parseFloat(b.dataset.s)); }));
    this.root.querySelectorAll('.quality button').forEach((b) => b.addEventListener('click', () => { this.setSeg('.quality', b); cb.setQuality(parseInt(b.dataset.q, 10)); }));
    const wind = this.$('.wind'); wind.addEventListener('input', () => cb.setWind(parseFloat(wind.value)));
    // the three levels (effects, river, music), remembered between visits. Each slider starts at 70, which plays
    // at the owner's preferred mix (effects 94, river 36, music 15 on the old scale), hence the factors below
    const level = (sel, key, set, max = 1) => {
      const el = this.$(sel), out = this.$(`${sel}-val`);
      const saved = parseFloat(this.load(key));
      if (saved >= 0 && saved <= max) el.value = saved;
      const apply = () => { const v = parseFloat(el.value); out.textContent = Math.round(v * 100); set(v); };
      el.addEventListener('input', () => { apply(); this.save(key, el.value); });
      apply();
    };
    level('.vol', 'riffle.fxLevel', (v) => cb.setVolume(v * 0.94 / 0.7));
    level('.mvol', 'riffle.musicLevel', (v) => cb.setMusicVolume(v * 0.15 / 0.7));
    level('.wvol', 'riffle.riverLevel', (v) => cb.setWaterVolume(v * 0.36 / 0.7));
    // the panel folds down to its header (remembered too)
    const dock = this.$('.dock');
    const fold = (on) => {
      dock.classList.toggle('collapsed', on);
      this.$('.collapse').title = on ? 'Show controls' : 'Collapse panel';
      this.save('riffle.dockFolded', on ? '1' : '0');
    };
    // on a phone it starts folded: open, it would cover half the view
    const folded = this.load('riffle.dockFolded');
    fold(folded === '1' || (folded === null && Math.min(innerWidth, innerHeight) < 560));
    this.$('.collapse').addEventListener('click', () => fold(!dock.classList.contains('collapsed')));
    this.$('.tod-label').addEventListener('click', () => fold(!dock.classList.contains('collapsed')));
    this.$('.mute').addEventListener('click', () => cb.toggleMute());
    this.$('.music').addEventListener('click', () => cb.toggleMusic());
    this.$('.skip').addEventListener('click', () => cb.skipMusic && cb.skipMusic());
    this.$('.photo').addEventListener('click', () => this.toggleHidden());
    this.$('.camp').addEventListener('click', () => cb.toggleCamp && cb.toggleCamp());
    this.$('.guide-btn').addEventListener('click', () => this.toggleGuide());
    // the touch tray
    this.root.querySelectorAll('.tray [data-tool]').forEach((b) => b.addEventListener('click', () => cb.setTool && cb.setTool(b.dataset.tool)));
    this.$('.tray .whistle').addEventListener('click', () => cb.whistle && cb.whistle());
    this.$('.fish-d').addEventListener('click', () => cb.setTool && cb.setTool('fish'));
    this.$('.fh-fly').addEventListener('click', () => cb.toggleFly && cb.toggleFly());
    // the tray folds down to its last button (remembered)
    const tray = this.$('.tray'), foldTray = (on) => {
      tray.classList.toggle('folded', on);
      this.$('.fold-t span').textContent = on ? 'Tools' : 'Hide';
      this.$('.fold-t').setAttribute('aria-expanded', String(!on));
      this.save('riffle.trayFolded', on ? '1' : '0');
    };
    foldTray(this.load('riffle.trayFolded') === '1');
    this.$('.fold-t').addEventListener('click', () => foldTray(!tray.classList.contains('folded')));
    this.$('.tray .camp-t').addEventListener('click', () => cb.toggleCamp && cb.toggleCamp());
    for (const b of [this.$('.visit'), this.$('.tray .visit-t')]) b.addEventListener('click', () => cb.visitCamp && cb.visitCamp());
    this.$('.tool-chip').addEventListener('click', () => this.tool && cb.setTool && cb.setTool(this.tool));
    this.$('.unhide').addEventListener('click', () => this.toggleHidden(false));
    this.bindPlaces();
    this.bindPhotoActions();
    // stop pointer events on UI from reaching the canvas
    for (const el of [this.hud.querySelector('.dock'), this.$('.guide-btn'), this.guide, this.$('.tray'), this.$('.tool-chip'), this.$('.ctx'), this.$('.unhide'), this.$('#places'), this.$('.photo-actions')]) {
      el.addEventListener('pointerdown', (e) => e.stopPropagation());
      el.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    }
  }
  // ---- Places: a small popover to fly straight to a landmark or campsite (V still steps through the campsites) ----
  bindPlaces() {
    const pop = this.$('#places');
    this.placesTriggers = [this.$('.places-d'), this.$('.places-t')];
    for (const b of this.placesTriggers) b.addEventListener('click', () => this.togglePlaces(true, b));
    pop.addEventListener('click', (e) => {
      const b = e.target.closest('.pl');
      if (!b) return;
      const p = this.placeList[+b.dataset.i];
      this.togglePlaces(false);
      if (p && this.cb.flyToPlace) this.cb.flyToPlace(p);
    });
    // outside click (a press anywhere that isn't the popover or its buttons) and Esc close it
    document.addEventListener('pointerdown', (e) => {
      if (!this.placesOpen) return;
      if (pop.contains(e.target) || this.placesTriggers.some((b) => b.contains(e.target))) return;
      this.togglePlaces(false);
    }, true);
    window.addEventListener('keydown', (e) => {
      if (e.code !== 'Escape' || !this.placesOpen) return;
      e.stopPropagation(); // this Esc only closes the popover (it doesn't also cancel a camp or close the book)
      this.togglePlaces(false);
    }, true);
    addEventListener('resize', () => this.placesOpen && this.togglePlaces(false));
  }

  // `from`: the trigger that was pressed, so the popover sits by it. A second press on the same trigger closes it.
  togglePlaces(open = !this.placesOpen, from) {
    const pop = this.$('#places');
    if (open && this.placesOpen && from === this.placesFrom) open = false;
    if (!open) {
      if (pop.contains(document.activeElement)) document.activeElement.blur();
      this.placesOpen = false; pop.hidden = true;
      for (const b of this.placesTriggers) { b.classList.remove('on'); b.setAttribute('aria-expanded', 'false'); }
      return;
    }
    if (this.hidden || !this.cb.places) return;
    if (this.folio.want) this.toggleGuide(false);
    this.placeList = this.cb.places();
    const row = (p, i) => `<button class="pl" type="button" data-i="${i}"><span class="pl-n">${p.name}</span><span class="pl-l">${p.note || ''}</span></button>`;
    const group = (title, kind) => {
      const rows = this.placeList.map((p, i) => (p.group === kind ? row(p, i) : '')).join('');
      return rows ? `<div class="pl-h">${title}</div>${rows}` : '';
    };
    pop.innerHTML = group('Landmarks', 'landmark') + group('Campsites', 'camp');
    pop.hidden = false;
    this.placesOpen = true; this.placesFrom = from;
    for (const b of this.placesTriggers) { const on = b === from; b.classList.toggle('on', on); b.setAttribute('aria-expanded', String(on)); }
    // sit beside the tray's button (a column of them) or to the left of the dock; failing that, above the button / dock
    const dock = from.closest('.dock'), r = (dock || from).getBoundingClientRect(), tray = from.closest('.tray');
    const w = pop.offsetWidth;
    const right = tray && getComputedStyle(tray).flexDirection === 'column';
    const left = !right && dock && r.left - w - 12 >= 8;
    const beside = right || left;
    pop.style.maxHeight = `${Math.max(140, (beside ? r.bottom : r.top - 10) - 12)}px`;
    const x = right ? r.right + 10 : left ? r.left - w - 12 : Math.min(Math.max(8, r.right - w), innerWidth - w - 8);
    pop.style.left = `${Math.max(8, x)}px`;
    pop.style.top = 'auto';
    pop.style.bottom = `${Math.max(8, innerHeight - (beside ? r.bottom : r.top - 10))}px`;
  }

  // ---- photo mode actions: save a PNG of the view, copy a link back to it ----
  bindPhotoActions() {
    this.$('.pa-save').addEventListener('click', async () => {
      if (!this.cb.savePhoto) return;
      const ok = await this.cb.savePhoto();
      this.photoNote(ok ? 'Photo saved' : 'Couldn’t save the photo');
    });
    this.$('.pa-link').addEventListener('click', async () => {
      if (!this.cb.viewLink) return;
      let url;
      try { url = this.cb.viewLink(); } catch { url = null; }
      if (!url) { this.photoNote('Couldn’t make a link'); return; }
      if (await this.copyText(url)) this.photoNote('View link copied');
      else this.photoNote('Copy blocked: press Ctrl+C', url);
    });
  }

  // the clipboard API where the page may use it, a hidden text field where it may not; false if neither works
  async copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* blocked, or not a secure page */ }
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    let ok = false;
    try { ta.select(); ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }

  // a quiet confirmation by the photo buttons (the usual toasts are hidden in photo mode). With `url`, the link
  // itself is shown selected so it can be copied by hand when the clipboard is blocked.
  photoNote(text, url) {
    const el = this.$('.pa-note');
    el.textContent = text;
    if (url) {
      const inp = document.createElement('input');
      inp.className = 'pa-url'; inp.readOnly = true; inp.value = url; inp.setAttribute('aria-label', 'View link');
      el.appendChild(inp);
      inp.focus(); inp.select();
    }
    el.classList.add('on');
    clearTimeout(this.noteTimer);
    this.noteTimer = setTimeout(() => { el.classList.remove('on'); if (el.contains(document.activeElement)) document.activeElement.blur(); }, url ? 9000 : 2200);
  }

  setSeg(sel, btn) { this.root.querySelectorAll(`${sel} button`).forEach((b) => b.classList.toggle('on', b === btn)); }
  selectSeg(sel, attr, val) { this.root.querySelectorAll(`${sel} button`).forEach((b) => b.classList.toggle('on', b.dataset[attr] === String(val))); }

  setPaused(p) { this.$('.play').innerHTML = p ? ICONS.play : ICONS.pause; }
  setMuted(m) { this.$('.mute').innerHTML = m ? ICONS.mute : ICONS.sound; }
  setMusic(on) { this.$('.music').classList.toggle('on', on); }
  setCamp(on) { this.$('.camp').classList.toggle('on', on); this.$('.camp-t').classList.toggle('on', on); }
  toggleHidden(force) {
    this.hidden = force ?? !this.hidden;
    if (this.hidden) this.togglePlaces(false);
    else this.$('.pa-note').classList.remove('on');
    this.hud.classList.toggle('photo', this.hidden);
    this.toasts.classList.toggle('photo', this.hidden);
    this.disc.classList.toggle('photo', this.hidden);
  }
  toggleHints() { this.$('.hints-mouse').classList.toggle('faded'); }
  // the touch hints step aside once the fingers have found their way (a few gestures in)
  touched() { if (++this.gestures >= 4) this.$('.hints-touch').classList.add('faded'); }

  setClock(hours, season) {
    const h = Math.floor(hours), m = Math.floor((hours - h) * 60);
    const ap = h >= 12 ? 'pm' : 'am';
    const hh = ((h + 11) % 12) + 1;
    this.$('.clock').textContent = `${hh}:${String(m).padStart(2, '0')} ${ap}`;
    this.$('.season').textContent = season < 0.5 ? 'Summer' : season < 1.5 ? 'Autumn' : 'Winter';
    this.clockStr = `${hh}:${String(m).padStart(2, '0')} ${ap}, ${this.$('.season').textContent.toLowerCase()}`;
    const t = this.$('.time');
    if (document.activeElement !== t) t.value = hours;
    let label = 'Night';
    if (hours >= 5 && hours < 6.5) label = 'Dawn';
    else if (hours >= 6.5 && hours < 8.5) label = 'Morning light';
    else if (hours >= 8.5 && hours < 15.5) label = 'Day';
    else if (hours >= 15.5 && hours < 18.2) label = 'Golden hour';
    else if (hours >= 18.2 && hours < 19.5) label = 'Dusk';
    this.$('.tod-label').textContent = label;
  }
  setFps(f) { this.$('.fps').textContent = f ? `${f} fps` : ''; }

  // above: for a finger, the label sits above the touch point (centred, kept on screen) so the finger doesn't hide it
  showTooltip(text, x, y, hint, above) {
    if (!text) { this.tooltip.classList.remove('on'); return; }
    if (this.touch) hint = touchText(hint);
    const key = text + (hint || '');
    if (this.tooltipKey !== key) {
      this.tooltipKey = key;
      this.tooltip.textContent = text;
      if (hint) { const h = document.createElement('span'); h.className = 'tt-hint'; h.textContent = hint; this.tooltip.appendChild(h); }
    }
    if (above) {
      const w = this.tooltip.offsetWidth, h = this.tooltip.offsetHeight;
      const tx = Math.min(Math.max(x - w / 2, 8), innerWidth - w - 8), ty = Math.max(y - h - 56, 8);
      this.tooltip.style.transform = `translate(${tx}px, ${ty}px)`;
    } else this.tooltip.style.transform = `translate(${x + 16}px, ${y + 14}px)`;
    this.tooltip.classList.add('on');
  }

  toast(html, cls = '', ms = 4200) {
    const el = document.createElement('div');
    el.className = `toast ${cls}`;
    el.innerHTML = this.touch ? touchText(html) : html;
    this.toasts.appendChild(el);
    requestAnimationFrame(() => el.classList.add('in'));
    setTimeout(() => { el.classList.remove('in'); el.classList.add('out'); setTimeout(() => el.remove(), 600); }, ms);
    while (this.toasts.children.length > 3) this.toasts.firstChild.remove();
  }

  discover(id, how = 'seen') {
    if (!id || this.found.has(id)) return false;
    const e = GUIDE.find((g) => g.id === id);
    if (!e) return false;
    this.found.add(id);
    this.save('riffle.found', JSON.stringify([...this.found]));
    this.folio.record(id, how, this.clockStr);
    this.discQueue.push(`${sketchSVG(id, 'toast-sk')}<div class="t-k">${how === 'heard' ? 'Heard' : how === 'caught' ? 'Caught' : 'New'} · ${e.cat} <span class="t-c">${this.found.size}/${GUIDE.length}</span></div><div class="t-n">${e.name}</div><div class="t-l">${e.latin}</div><div class="t-f">${e.fact}</div>`);
    this.pumpDiscoveries();
    this.renderGuide();
    this.$('.guide-btn').classList.add('pulse');
    setTimeout(() => this.$('.guide-btn').classList.remove('pulse'), 1600);
    return true;
  }

  pumpDiscoveries() {
    if (this.discBusy || !this.discQueue.length) return;
    this.discBusy = true;
    const el = document.createElement('div');
    el.className = 'toast discover';
    el.innerHTML = this.discQueue.shift();
    this.disc.appendChild(el);
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('in')));
    let gone = false;
    const done = (ms) => { if (gone) return; gone = true; clearTimeout(timer); setTimeout(() => { el.remove(); this.discBusy = false; this.pumpDiscoveries(); }, ms); };
    const timer = setTimeout(() => { el.classList.remove('in'); el.classList.add('out'); done(700); }, 6500);
    // flick it away: up, or off to either side
    let p = null;
    el.addEventListener('pointerdown', (e) => { p = { x: e.clientX, y: e.clientY }; el.setPointerCapture(e.pointerId); el.style.transition = 'none'; });
    el.addEventListener('pointermove', (e) => {
      if (!p) return;
      const dx = e.clientX - p.x, dy = Math.min(0, e.clientY - p.y);
      el.style.transform = `translate(${dx}px, ${dy}px)`;
      el.style.opacity = String(1 - Math.min(0.7, Math.hypot(dx, dy) / 250));
    });
    const up = (e) => {
      if (!p) return;
      const dx = e.clientX - p.x, dy = Math.min(0, e.clientY - p.y);
      p = null;
      el.style.transition = 'transform .25s ease-out, opacity .25s ease-out';
      if (Math.abs(dx) > 60 || dy < -40) {
        const k = 400 / (Math.hypot(dx, dy) || 1);
        el.style.transform = `translate(${dx * k}px, ${dy * k}px)`; el.style.opacity = '0';
        done(260);
      } else { el.style.transform = ''; el.style.opacity = ''; }
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }

  renderGuide() {
    this.$('.guide-btn .count').textContent = `${this.found.size}/${GUIDE.length}`;
    this.folio.render();
  }
  toggleGuide(force) {
    const open = force ?? !this.folio.want;
    if (open === this.folio.want) return;
    if (open) this.togglePlaces(false);
    this.folio.setOpen(open);
    document.body.classList.toggle('guide-open', open);
    if (open && this.touch && innerHeight > innerWidth && innerWidth < 900) this.toast('Turn your phone sideways for a bigger book', 'small', 2600);
    // the book has the keyboard while it's open (A / D turn its pages instead of walking)
    this.cb.setControls && this.cb.setControls(!open);
  }

  // the fly-fishing readout: what is happening; a bar (the cast's power, with a tick at the power your aim needs, or
  // the line's tension); the rod and the fish's run while playing one; and the fly on the line. No text hides it.
  setFishHud(text, bar, o = {}) {
    const el = this.$('.fish-hud');
    el.classList.toggle('on', !!text);
    if (!text) return;
    if (this.fhText !== text) { this.fhText = text; this.$('.fh-t').textContent = this.touch ? touchText(text) : text; }
    const fb = this.$('.fh-fly');
    fb.textContent = o.fly === 'nymph' ? 'Nymph' : 'Dry fly'; fb.disabled = !o.canSwap;
    this.$('.fh-bar').style.display = bar == null ? 'none' : '';
    if (bar != null) {
      const i = this.$('.fh-bar i'), b = this.$('.fh-bar b'), cast = o.mark != null;
      i.style.width = `${Math.round(Math.min(1, bar) * 100)}%`;
      i.classList.toggle('hot', cast ? bar > o.mark + 0.25 : bar > 0.8);
      b.style.display = cast ? '' : 'none';
      if (cast) b.style.left = `${Math.round(o.mark * 100)}%`;
    }
    const st = this.$('.fh-steer');
    st.style.display = o.steer ? '' : 'none';
    if (o.steer) {
      this.$('.fh-rod').style.left = `${50 + o.steer.side * 45}%`;
      const r = this.$('.fh-run');
      r.textContent = o.steer.run < 0 ? '◀ fish' : o.steer.run > 0 ? 'fish ▶' : '';
      r.className = `fh-run ${o.steer.run < 0 ? 'l' : 'r'}`;
    }
  }

  flash(strength = 1) {
    const f = this.$('#flash');
    f.style.transition = 'none'; f.style.opacity = String(0.5 * strength);
    requestAnimationFrame(() => { f.style.transition = 'opacity 0.8s ease-out'; f.style.opacity = '0'; });
  }
}
