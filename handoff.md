# Riffle: handoff

Notes for whoever picks this project up next, whether a person or an agent. `README.md` covers what Riffle is and how to play it. This file covers how it is built, where things live, what to watch out for, and how to check your work.

*As of 2026-10-22. Repo: https://github.com/groblox/riffle (public, `main`).*

---

## 1. State of play

- **Status:** feature-complete for the current scope. It builds cleanly and has no known bugs. Every change listed below was checked visually in a headless browser.
- **Stack:**
  - three.js r186 (`three@^0.186.1`) and Vite 8, plain ES modules.
  - No framework, no TypeScript, no tests, no 3D model files. All geometry, textures and sketches are procedural, and most of the sound is synthesized.
- **Size:** about 13k lines of JS/GLSL in `src/`, plus about 18 MB of audio in `public/audio/`.
- **Runs on:** desktop browsers with WebGL 2, and phones and tablets with touch controls. High quality targets a high-end GPU (it was tuned on roughly an RTX 4070 Ti); touch devices start on Low.
- **Hosting:** none. The project is not deployed anywhere public. See §8 before changing that.

### Recent work (newest first)

1. **10.22.26 batch:**
   - fly fishing (`core/fishing.js`, the L key, the rod button and a tray button)
   - 13 new species (see §3, *Critter specs*)
   - more aspens; walking and zooming 40% slower (`PACE` in `controls.js`)
   - fewer, more varied stars; ravens call 30% less
   - recorded coyote, great horned owl, raven and red-tailed hawk
   - the volume sliders start at 70, mapped onto the owner's mix (see §4)
   - camping fix: `isWater` only counts the creek's channel (`waterExt`), and a camp item's edges may overhang the waterline
   - phones: a labelled, foldable tray, and the desktop folio zoomed down to fit when upright
2. **Audio:**
   - separate Effects, River and Music sliders (music starts at 30%); a skip button for the music
   - the dipper call and chipmunk chip sounds removed
   - leftover folio sounds removed, leaving only the recorded open and shut
3. **Control dock:** rebuilt to be collapsible, with its settings remembered in localStorage.
4. **Folio:** picking an entry in the same category swaps the right page without turning a leaf; changing category turns one.
5. **Look:**
   - the trail made fainter and half-grassed
   - the tarn rewritten: deeper, with refraction, absorption, caustics and a planar mirror
   - sunrise and sunset split-toning
   - winter snow cover over the whole Colorado side
6. **Assets:** recorded sound effects and six music tracks added in `public/audio`. `Launch Riffle.bat` added.
7. **Earlier passes:**
   - granite waterfall rebuilt from scratch
   - mountain, trail and switchbacks, tarn, spruce variety
   - campsites with sitting and tent views
   - fossils and critters under stones
   - heron and dragonflies
   - field-guide folio
   - camera bounds
   - arid desert side

---

## 2. Running it

```bash
npm install
npm run dev          # http://localhost:5199, also on the LAN (vite.config.js: host: true)
npm run build        # static site → dist/
npm run preview
```

- **Windows:** `Launch Riffle.bat` checks for Node, installs dependencies on the first run, reuses a server that's already running, and opens the browser.
- **Network:** other devices on the same network can use the "Network" address Vite prints at startup.
- **Debug URL parameters** (parsed in `main.js` / `controls.js`):

  | Parameter | Effect |
  |---|---|
  | `play` | skip the intro |
  | `pause` | freeze time |
  | `t=14.75` | hour of the day |
  | `season=0\|1\|2` | summer, autumn or winter |
  | `rain` | start rain |
  | `q=0\|1\|2` | quality; also disables the auto-fallback to Low |
  | `x= z= d= yaw= p=` | camera position |

- **Debug handle:** `window.__riffle` is the whole `app` object: `controls`, `sky`, `water`, `lake`, `rocks`, `camp`, `interact`, `ui`, `pipeline`, `shape`, critters and more.

---

## 3. Architecture

### Boot (`src/main.js`)
1. Creates the renderer, scene, an `overlay` scene (for transparent things drawn after the water) and the camera.
2. Builds the UI and audio engine, then awaits `boot()`.
3. `boot()` builds the world in order (terrain grid, terrain, rocks, sky, water, waterfall, lake, vegetation, critters, camp, fossils), yielding to the browser between steps so the progress bar moves.
4. Shaders start linking as each batch of materials exists (`precompile`), and `boot()` waits for them once, at the end. Anything new that draws in the first frame belongs in one of those batches, including passes `compile()` doesn't reach by itself (post passes, the creek solver, shadow depth materials). The light count is part of every lit program, so a zero-intensity stand-in holds the camp fire's place until the camp exists.

### Frame loop (`frame()` in `main.js`)
1. **Timing:** `dt` is clamped to 50 ms. An FPS check drops to Low once if the first seconds on High average under 32 fps; it is skipped when `q` is in the URL.
2. **Season and wind:** `U.uSeason` eases toward `app.seasonTarget` (0 to 2), and `U.uSnow = smoothstep(1.4, 2.0, season)`. Wind is a slowly rotating direction with gusts.
3. **Updates:** `sky`, `interact`, `water` (creek solver, caustic map), `rocks` (physics), `veg`, every critter system, `camp`, `fossils`, particles and leaves.
4. **Audio:** `audio.update(dt, {...})` gets camera, focus, zoom, wind, rain, night, season and creek turbulence.
5. **Render:**
   - one planar reflection per frame: the tarn's plane when `lake.wantsReflection(camera)`, otherwise the creek's
   - `water.bindFrame`
   - sun screen position for the light shafts
   - exposure, night tint and golden-hour split tone
   - `pipeline.render`

### Shared state (`src/core/env.js`)
- **`U`:** the global uniform bag (time, sun, sky ambient, wind, season, snow, rain, night, cloud, camera position, …). Every material shares these by reference.
- **`commonGLSL` / `fogGLSL` / `contactGLSL`:** GLSL chunks shared by most shaders. `snowCover()` is here (see §5).
- **`patchMaterial(mat, hooks, key)`:** injects GLSL into three.js built-in materials through `onBeforeCompile`. Most terrain, foliage and rock shading goes through it.

### The creek solver (`src/world/hydro.js`)
- **Grid:** channel space `(lat, z)`, 256 × 2752 cells of about 0.11 m, `lat` ±14 m across the meander, `z` ±150 m (`SIM`).
- **What it solves:** the surface's height *above* `waterLevel(z)`, plus the velocity. The designed water level never changes, so fish, camera and wet rock still agree with it. The flow is driven toward the undisturbed stream profile (`flowTex`), and emergent rocks are walls.
- **`bedTex` (RGBA float, read with `texelFetch` only):** bed elevation, rock-top elevation (-100 where none), signed distance to emergent boulders (±2 m), water depth over bed or rock. `water.refreshFlow(zA, zB)` rebuilds the affected rows and uploads just those.
- **State:** an MRT ping-pong: face velocities, vorticity and foam in one target; height, divergence and speed in the other. Two passes a step at 60 Hz. Active waterfall chutes (`tChuteCov`) inject pulsating outflow jets, radial eddy shear, and plunge-pool foam directly into the solver, and `uSeason`/`uSnow` subtly shift discharge energy. The wave depth is capped at 0.45 m to stay inside the stability limit; keep that cap if you raise the step or shrink the cells.
- **CPU side:** every few frames a window round the focus is read back asynchronously. `flowAt` (in `shape.js`) and `water.surfaceOffset` use it, and fall back to the analytic profile outside it.
- **Caustics:** a second pass turns the surface's curvature into a map (`U.uCaustic`). Terrain and rocks scale *direct* light by it, so the sun's shadow map masks it.
- **Note:** the mirror pass hides small objects, so a shadow map that is due waits for the main pass.

### The sun's shadows (`src/world/sky.js`)
- **Two maps, one shadow.** `sky.sun` has a sharp map that follows the focus; `sky.canyon` has one of the whole near land, fitted to the land and the sun's direction only. `riffleSunShadow()` reads the sharp one and dissolves into the other over its outer 14%. Never let anything outside the sharp map count as lit: that is what made the canyon's shadows slide about with the view.
- **One depth range** (`canyonBox`) for both, so a ridge far up the ray is never clipped off.
- **The canyon's map holds only what stands still** (`userData.still`). It is redrawn when the sun has stepped (`SHADOW_SUN_STEP`), and when a stone, the camp or the leaves have settled: set `sky.canyonDirty` if you move something else that is still.
- **Your own shaders** (water, falls, mist) use `sunShadowGLSL` and `SUN_SHADOW` from `env.js`: `sunShadowAt(worldPos, spread, bias)`.

### World shape (`src/world/shape.js`)
This is the single source of truth for the land, and everything else samples it. It holds:
- the stream profile, sampled along z: `streamCenter`, `waterLevel`, `streamHalfW`, `streamSpeed`, `streamTurb` and friends. It is also uploaded as a texture (`getProfileTexture`, `profileGLSL`) so shaders get the same numbers.
- `terrainBase` / `terrainSample`, which combine biomes (canyon, forest, riparian, arid), the mountain (`PEAK`), the tarn cirque (`LAKE`, `CIRQUE`), the granite outcrop band at the falls and the erratic.
- `heightGrid` / `bioGrid`: a 400×400 cached grid that `groundAt`, `bioAt` and `normalAt` read from.
- `TRAIL`, `trailNear`, `trailDist`, `CAMPSITES`, `campsiteAt`, `ERRATIC`.
- Constants: `WORLD = 160`, `BOUNDS = 118`, `VIEW` (camera bounds), and `WF_Z = -38` / `WF_DROP` / `WF_LEN` (the waterfall).
- **Coordinates:** +y is up, z runs along the valley (−z is upstream and the falls), −x is the Colorado and mountain side, +x is the desert side.

### Rendering (`src/gfx/pipeline.js`)
1. MSAA scene target
2. fog composite
3. water pass: reads `tScene` and `tDepth` for refraction
4. bloom and god-rays
5. final grade (exposure, S-curve, `uTint`, `uShadowTint`/`uHighTint` split tone)

`QUALITY` presets are at the top of `main.js` (DPR, MSAA, shadow size, grass density and distance, reflection scale, SSAO).

### Systems

| Area | Files | Notes |
|---|---|---|
| Water | `world/water.js` | ribbon mesh in 8 m pieces (coarse, plus fine ones near the eye), planar reflection (`renderReflection(scene, cam, focusZ, planeY)`) with a screen-space fallback, shading, buoyant plunge-pool bubble plumes, vorticity foam, and winter ice: shelves along the banks and thin clear collars round the stones. `Rocks.detail` draws the boulders a level coarser in the mirror, and a new shadow map always waits for the main pass (the mirror leaves small animals out) |
| Creek solver | `world/hydro.js` | shallow-water (virtual pipes) solver with vorticity confinement, plunge-pool chute jets, seasonal flow scaling, bed / boulder-distance / rock-top field, caustic map, CPU readback behind `flowAt` (see *The creek solver* below) |
| Waterfall | `world/waterfall.js` | volumetric multi-layer chutes with smooth rolling crest, 3D surge displacement, rock-clinging trickle veils, rock-deflected secondary cascades, 4-tap PCF shadows, depth-checked refraction, and winter icicles hung from each rock's widest edge (`dripLine`) as solid tapered ice |
| Particles | `fx/particles.js` | depth-softened, shadow-sampled, Henyey-Greenstein sun-backlit mist/spray (`Particles`) and instanced velocity-stretched rock-bouncing droplet arcs (`DropletStreaks`) |
| Tarn | `world/lake.js` | its own mesh and shader, but shares the creek's uniforms (`tScene`, `tDepth`, the reflection) |
| Terrain | `world/terrain.js` | terrain mesh (near land in 5×5 tiles, far land in 8 sectors, all sharing one vertex buffer; drawn after everything opaque that covers it) and shading: rock strata, varnish, trail tread, snow, lake bed. Near and far are two programs (`FAR_LAND`): the far one has the relief of the great walls (`wallRelief`) and the painted woods, the near one the trail, the falls' rock and the tarn |
| Beyond the play area | `world/farland.js`, `world/fartrees.js`, `world/distance.js` | heights and biomes of the far grid and the creek strips; where the far trees stand (`farTreePlan`) and the pictures of them, painted from the real tree models; the four instanced draws that show them |
| Worker jobs | `core/jobs.js`, `core/jobs.worker.js` | `job(name, fallback, args)` runs a plain function on a worker, or here if there is none: noise textures, half of the height grid, the far land, the far trees, the bubble loops |
| Rocks | `world/rockgen.js`, `world/rocks.js` | fractured-boulder generator; layout; carry, stack, throw and flip physics |
| Glacial erratic | `world/erratic.js` | the one rock drawn by hand, in metres: joint planes, chips, sprung sheets and open joints on a bed cut to the hill's slope (`SEAT`), plus the sky it shuts out of the ground and the stones at its foot. `rockgen.js` meshes and shades it (`ERRATIC` in the shader; `aFoot` is height above the ground), `rocks.js` places it |
| Vegetation | `world/vegetation.js` (the largest file) | aspens, spruce variants, shrubs, desert plants, about 190k grass tufts (instanced), flowers |
| Sky | `world/sky.js` | sun and moon, time-of-day key frames with separate morning and evening tints, clouds, rain, stars |
| Camp | `world/camp.js` | placement ghost and validity check (`camp.check`), tent, chairs, fire, lantern, sitting and tent views |
| Fossils | `world/fossils.js` | six fossil types under about 3% of liftable stones; collected via `riffle.fossils` |
| Critters | `critters/*.js` | `kit.js` has shared helpers and the coats (`critterMaterial({ coat })`: fur, down, plume, scales…; shade from cliffs and trees is looked up 1.2 m sunward, see `takeShade`); fish, butterflies and dragonflies are instanced and posed in their vertex shaders; `motion.js` has the rules of moving they all share (speed, turning, gait, legs, wings, temper; plain functions, tested in Node) and `pose.js` the skins that bend (see *How the animals move* below); `contact.js` draws the soft patch under each standing animal in one call; `model.js` builds the bodies (`loft` sweeps a painted skin along a spine, with a `color(q)` callback that gets the angle `q.a` around the body, 0 on the spine; `limb`, `pair`, `eyes`, `wingGeo` for feathered wings with separated primaries). Thin markings need a high `rad` (30–40) or they fall between vertices; `under.js` is life under turned stones (about 50%); see *Critter specs* below |
| Fly fishing | `core/fishing.js`, `core/angling.js`, `fx/tackle.js` | armed as the `fish` tool (`Interaction.setTool`). `angling.js` holds the rules with no page or three.js in them (the four `FLIES`, each `KIND`'s taste, `hatch()` by hour/season/weather, `takeChance`, the cast's `stepLoad`/`castQuality`, the fight's `stepFight`), tested in `tests/minigames.test.mjs`; `fishing.js` plays them out; `tackle.js` is what you see (rod and line are `Tube`s rewritten in place, in the overlay; flies, indicator and net are lit meshes in the scene). `Interaction.pressDown/pressUp` call `press/release`; under `TAP` ms is a tap (mend, strip), longer loads the rod. The angler is the camera (`stance()`); `approach()` picks a clear spot on the bank. States idle → cast → drift → take → fight → net. A fish that is looking gets `f.watch` (`Fishes` turns and lifts it toward the fly); a hooked one gets `state = 'hooked'` and is left to `Fishing`; `spookT` keeps it off the fly for a while. `controls.noPan` stops a finger from panning while loading or fighting. `cancel(true)` (season change) lets everything go, `cancel()` (resize, blur) only a half-made cast |
| Leaf boats | `world/boats.js`, `core/sailing.js` | up to six, instanced; `sailing.js` has the physics (float, knock, work loose, over the falls, under, up). `boats.ride(b)` keeps the view with one until you steer |
| Skipping stones | `core/skipping.js`, `Interaction.throwStone` | wind up with F or the held stone tool; `touchWater` decides each hop from speed, angle and how calm the water is |
| Interaction | `core/interact.js` | picking, hover tooltips, clicks, drags, throwing stones, planting; `ripple()` draws the clear rings on the water, `cancel()` drops a half-made gesture |
| Camera | `core/controls.js` | orbit and walk, Shift for fine movement, soft bounds (`VIEW`), `sit(eye, yaw, pitch)` / `stand()`, touch gestures (see §5), `setAspect` widens the FOV on portrait screens (`baseFov`) |
| Audio | `audio/audio.js` | see §4 |
| UI | `ui/ui.js`, `ui/folio.js`, `ui/guide.js`, `ui/sketches/*`, `style.css` | dock, toasts, tooltips, hints, the touch tray and context bar; the folio field guide; entry data; SVG ink-and-wash sketches |

### Critter specs
Close relatives share one class with a spec object: `Ravens` (+`HAWK`), `Dippers` (+`KINGFISHER`), `Chipmunks` (+`GROUND_SQUIRREL`, `COTTONTAIL`), `Lizards` (+`WHIPTAIL`), `Frogs` (+`TOAD`). `Deer` and `Snakes` are new classes in `ground.js`. Every pick carries `sys` (the system it belongs to), and `Interaction.clickObject` calls `p.sys.scare / poke / flyAway / jump`, so a new species needs no new case. Brook trout and whitefish are species 3 and 4 in the fish shader. The elk is heard only (`AudioEngine.elk`, autumn nights). Gambel oak is a shrub set (`oak`); prickly pear was already growing and is now clickable (`kind: 'cactus'`). Sketches for all of these are in `ui/sketches/more.js` (recoloured relatives plus a few drawn or generated ones).

### How the animals move
- **Turning:** every heading goes through `steerYaw(o, …)`, which caps the turn rate and how fast a turn builds up (`o.yawV`). Set `yawV = 0` whenever you place an animal or refuse it a turn. The head goes first (`leadHead`).
- **Feet:** the gait's phase runs on with the metres covered, never with time, and `strideOf` keeps sweep = duty × stride, so a planted foot goes back exactly as fast as the body goes forward. Deer solve hip and knee (`kneeBend`); a hop's height only exists between the hind feet leaving and the fronts touching.
- **Bending skins:** `posedMaterial(opts, neck)` turns the head, arches and curves the body in the vertex shader (`uHead`, `uBend`, `uTail`). All of these share one program. three's `Vector4()` starts with w = 1, so pass zeros. `aLeap`/`aLeapN` blend a frog from sitting to stretched.
- **Taking notice:** `interact.noticeAll(x, z, r, k)` tells every system with a `notice` that something happened near by (a splash, a slapped fly, a leaf boat): a look, not a flight, unless it is right beside them. `scareAll` is still the one that sends them off.
- **Room:** frogs and toads share `ctx.frogKin` and keep `FROG_ROOM` apart, counting where a leap will land; lizards share `ctx.lizardKin`, herons `ctx.heronKin`.
- **Fish:** `Fishes.swim` works out the water it has to swim through (where it wants to go, less the current), and heading, speed and tail beat (`tailBeat`) follow from that. `fishing.js` still owns a hooked fish and steers an interested one through `f.watch`; leave `f.phase += 22 * dt` for `hooked` alone, since `swimAs` counts on it.
- **Temper:** `temper(rng)` gives each animal its own boldness, briskness and clock. Add `o.beat` to the time in any idle sine, or a whole kind will move in step.

Vertex colours are linear: values around 0.5 render nearly white. Match the existing critters (fur around 0.2–0.3).

### Persisted state (localStorage)

| Key | Holds |
|---|---|
| `riffle.found`, `riffle.foundMeta` | field-guide discoveries: when and how they were made, and the seasons (`in`: 0–2) each has been seen in |
| `riffle.fossils` | collected fossils |
| `riffle.fxLevel`, `riffle.riverLevel`, `riffle.musicLevel` | the slider positions (0–1); the old `riffle.vol` / `waterVol` / `musicVol` keys are no longer read |
| `riffle.dockFolded`, `riffle.trayFolded` | whether the dock and the touch tray are folded |
| `riffle.catches`, `riffle.bestCatch`, `riffle.fly` | fish landed, the best (cm) per species (shown in the field guide), the fly on the line (`dry`, `hopper`, `nymph`, `streamer`) |
| `riffle.log` | the creek log at the foot of the field guide: `{ skip, boat, cairn }`, your most skips, furthest leaf boat (m) and tallest cairn |
| `riffle.quality` | `{ "q": 0–2 }`, a hand-picked graphics preset; a saved (or `?q=`) quality also turns off the first-run auto-fallback to Low, which itself is never saved |
| `riffle.season`, `riffle.weather`, `riffle.wind` | JSON: season `0` / `1` / `2`, weather `"clear"` / `"cloudy"` / `"rain"`, the wind slider (0–1.6) |
| `riffle.musicOn`, `riffle.muted` | JSON booleans: music on, mute-all |
| `riffle.camp` | the pitched camp, `{ x, z, rot, lantern }`: written by `camp.confirm()` and lantern clicks, removed by `camp.packUp()`; **not** written by the `camp.place()` debug hook or by a cancelled move. Restored quietly at boot only if well-formed and `camp.check()` passes (otherwise the camp stays unpitched and the entry is kept) |

All of these go through `core/storage.js` (`loadJSON` / `saveJSON` / `removeKey`), so corrupt or unavailable storage just means defaults. URL parameters (`?q=`, `?season=`, `?rain`, ...) win over saved dock settings for that visit and are never written back; the dock buttons show whatever is in effect.

---

## 4. Audio

- **Graph:** `sfx`, `ambBus`, `musicBus` and `reverb` feed `master` and a compressor.
  - The sliders start at 70. 70 plays the owner's preferred mix (effects 0.94, river 0.36, music 0.15 on the engine's scale); the factors are in `UI.bindControls`.
  - The **Effects** slider sets the `sfx` and `ambBus` gains (one-shots, birds, wind, rain, fire).
  - The **River** slider sets `waterBus`, which feeds `master` directly, so it is independent of Effects: the bubble loops, the recorded bed, rumble/babble/sparkle and the falls all route through it.
  - The **Music** slider sets `musicBus` to `musicVolume × 1.8`.
  - **Mute** sets `master` to 0.
  - `skipTrack()` jumps to the next piece now (the skip button in the Music row).
- **Samples:** `public/audio/sfx/*.mp3` are decoded at start (the `files` map in `loadSamples()`). `onsets()` finds individual hits inside the rock recordings, and `knock()` plays a single onset pitched by the stone's size (large stones drop to 0.4×; only `large-rocks-1` is used).
- **Recorded calls and impacts** (added 10.22.26): thuds (`thudS`/`thudL`, from the Warner Bros. cartoon library), the stoke (`stoke`, a real wood-fire recording), frog, whistle, wren, chickadee, woodpecker. The raven, great horned owl, coyote and red-tailed hawk are the owner's own recordings (phone videos), cut and loudness-normalised to about −14 LUFS. Synthesized only: the kingfisher's `rattle`, the `toad` and the `elk` bugle. `voice()` plays a recording at a world position. Every one keeps its synthesized version as a fallback until the file loads. Sources: the owner's local nature-sound collection (frogs, owl, wolves, cardinal whistles, woodpecker-like drum) and sound-effects folder (rookery, wood fire), and the Warner Bros. library. Several are stand-ins (the collection has no canyon wren or chickadee, and the “coyote” is wolves); swap the files in `public/audio/sfx/` to improve them.
- **Creek bed:** two recorded creek takes play as an equal-power crossfade loop (`updateBed`), under the synthesized bubble model.
- **Music:**
  - Tracks stream through an `HTMLAudioElement` into `createMediaElementSource`. The list is `tracks` in `setupMusic()`.
  - The order is shuffled, with 25–55 s of quiet between tracks.
  - Turning music off fades it out and pauses the element after 4 s (`offT`).
  - The tracks were loudness-matched to about −20 LUFS with ffmpeg before being added.
- **Folio sounds:**
  - `bookOpen` and `page` are recorded, with synthesized fallbacks.
  - `bookShut` is the tail of the open recording (`from: 0.62`), timed 380 ms into the close.
  - There are deliberately no strap, clasp or set-down sounds.
- **Removed on request (don't bring them back):** the dipper call, the chipmunk chip and the old synthesized folio sounds.
- **Sound report** (`docs/sound-report.html`, untracked, local only):
  - Lists every sound in use: 26 recorded sfx and 8 music tracks with `<audio>` players, and all synthesized one-shots, songs and ambience layers with the source lines that fire them.
  - The synthesized rows have ▶ buttons that run the real `AudioEngine`, so it must be opened through the dev server (`http://localhost:5199/docs/sound-report.html`), not as a file. Its module script imports `/src/audio/audio.js` and `/src/world/shape.js`; without the dev server the buttons grey out and a notice shows.
  - One-shots call `play(name, opts)`. Songs call `canyonWren`, `chickadee`, `woodpecker`, `owl`, `coyotes` at a fixed spot near the listener. The cricket and raindrop-bubble rows loop `cricket()` and `bubble()` themselves.
  - Ambience buttons set a fake state (listener position, wind, rain) and call `update(0.05, st)` every 50 ms.
  - The report sets `musicOn = false` and pushes the `next` bird and thunder timers out, so only what you press is heard.
  - It is generated, not hand-edited. There's no generator in the repo (it lived in a session scratchpad), so edit the HTML directly or rebuild it from this description.
  - It stays local because it links the unlicensed music and sfx. Don't publish it.

---

## 5. Gotchas

**Version stamp**: `src/version.js` holds `VERSION` (`MM.DD.YY.HHMM`-style, e.g. `10.04.26.1823`) and the `NOTES` list. Bump `VERSION` and add a line to the top of `NOTES` with every change; the stamp shows faintly bottom-left and clicking it opens the notes.

These cost real time before. Read them before touching the related code.

**Shaders**
- `patch` is a reserved word in GLSL and makes the shader fail to compile. Don't use it as a variable name.
- Anything that decides "water or land" in a shader has to match `shape.js`. It reads the profile texture, so change both together.

**Snow and terrain**
- The winter floodplain sits only about 5 cm above `waterLevel` (the centreline level). To tell bank from channel, use distance from the edge, `|x − profileA.x| − profileA.z`, not height. `snowCover()` in `env.js` works this way.
- Desert snow uses three noise scales. A single scale gave a blotchy "cow print" look.

**Reflections**
- There is one planar reflection per frame, shared by the creek and the tarn.
- If the tarn looks unreflective, the mirror is probably fine: the cause last time was too bright a water body and too much cat's-paw sky mixed in.
- To inspect it, read `water.reflRT` with `renderer.readRenderTargetPixels` into a `Uint16Array` (the target is HalfFloat) and decode the values.

**Camera**
- Camera bounds come from `VIEW` in `shape.js`: focus |z| ≤ 98, lateral −60 to +62 from the creek, eye within ±126. Targets outside these get pulled back.
- When positioning the camera from code, set `yaw`, `dist` and `smoothTarget` directly, not only the `*T` targets.
- Cliffs: when the eye would end up inside terrain (a wall behind it), `rayBlocked()` / `occP` tip the camera up over it by the least pitch that clears, and `floorY` keeps the eye above the ground by a floor that climbs fast but sinks gently (and looks a little ahead), so riding off a ledge doesn't snap the view.
- `flyTo(x, z, dist)` glides the focus somewhere (the **V** key / campsite button, `app.visitCamp`); any steering of your own ends it. `sit(eye, yaw, pitch, wide)` takes a lens multiplier: the tent sits at the door with `wide = 1.7`.
- The creek's water mesh runs to z = ±340 (the stream is defined to ±340) and the far terrain's valley corridor is wide (`valley` in `farHeight`), so the ends of the world are lost in haze, not a visible edge or a slit.

**The trail**
- `UTAH_PATH` / `pathNear` in `shape.js` is a separate short path on the Utah bench east of the stepping stones. It is only a mark on the ground (the trail texture and thinner grass), not benched and not part of `TRAIL`, and each point's `f` fades it out toward its end.
- `TRAIL` is a list of control points that was routed offline once:
  - a Dijkstra search over 0.5 m cells × 32 headings
  - a hard 20% grade on each leg, teardrop switchbacks (≤ 32%, ≤ 1.3 m of cut and fill)
  - a 22% grade limiter applied to `TRAIL.y` at load
- If you change the mountain, re-route the trail and re-check it: grade, cross-slope, and distance to the other legs.
- Pitfalls hit last time:
  - a Float32 distance array compared against Float64 heap values silently drops states
  - 22.5° heading steps can't climb slopes steeper than about 0.5
  - judge U-turns by rise over arc length, not by the terrain slope along the arc

**Touch**
- Touch mode is `body.touch`, set from `(pointer: coarse)` at load and flipped by `Controls.setTouch` whenever the last input was a finger or a mouse. CSS shows `.for-touch` / `.for-mouse` copies of the hint text off it.
- Gestures live in `Controls.touchDown/Move/Up`: one finger pans by keeping the ground point under it (`planeHit` on the focus plane), two fingers pinch/orbit/tilt/twist, a still press of 0.32 s becomes a hold (`held`, `'hold'` event, wall-clock so slow frames don't stretch it). A tap emits the normal `click`.
- A finger has no hover: `Interaction.update` keeps the cursor live only while `held` or for `tapT` after a tap. Carrying a stone and the hand in the water need `held` on touch, so a quick drag always pans.
- The touch tray arms `Interaction.tool` (stone, flower, leaf); the next tap calls `useTool` there. While placing a camp, taps move `Interaction.pin` instead of pitching; the context bar (`syncContext` in `main.js`, `UI.setContext`) has the Rotate / Pitch here / Cancel / Get up / Sleep buttons.
- `touchText()` in `ui.js` rewrites toasts and tooltip hints for touch ("click" to "tap", key shortcuts dropped). New hint strings with key names should fit its patterns.
- **Folio layouts** (`style.css`, `folio.js`): every screen gets the two-page spread (the owner asked for the phone book to match the desktop). Upright phones and tablets lay it out at 760 px and zoom it down with CSS `zoom` (`--fz`, set in `Folio.fit()`); opening it there toasts a hint to turn the phone sideways. Short landscape phones keep the spread but trim the left page (two-column index, no stamp) and size the book to the screen's height. On touch, a tap on the book's right half turns a leaf forward and on the left half back (sketch cells still pick entries), and a swipe does the same; both always turn a leaf (`step(dir, true)`). Discovery cards can be flicked away up or sideways. `body.guide-open` hides the game's touch buttons behind the book.
- A finger fires `pointerleave` on every lift, so `app.pointerInside` ignores touch pointers.
- To test in headless Chrome, open a Playwright context with `hasTouch: true, isMobile: true` and send `Input.dispatchTouchEvent` through a CDP session (Playwright's `tap` only does single taps).

**Workflow**
- Headless Chrome runs requestAnimationFrame at about 1 fps. Animated critters barely move, and the auto-quality check can wrongly drop to Low, so always pass `q=1` when testing.
- The project lives in a synced folder, which has produced sync-conflict copies such as `src/critters/birds (# Edit conflict …).js`. `.gitignore` excludes `*# Edit conflict*`. Nothing imports those files; delete them locally if you like.
- Git on Windows warns about LF/CRLF on commit. It's harmless; there's no `.gitattributes`.

---

## 6. How to check changes visually

The automated checks (below) cover logic and errors, not looks. Those are checked by eye with the Playwright MCP against the dev server:

1. Load `http://localhost:5199/?play&pause&t=10.5&season=0&q=1`.
2. Frame the camera from `page.evaluate`:
   ```js
   const r = __riffle, c = r.controls;
   r.ui.toggleHidden(true);
   for (const k of ['target', 'smoothTarget']) { c[k].x = 0.9; c[k].z = -36.3; }
   c.dist = c.distT = 8; c.yaw = c.yawT = 0; c.pitchOffset = c.pitchOffsetT = 0;
   ```
   `yaw = 0` looks toward −z (upstream). To hide the hover tooltip as well, inject the CSS `.tooltip{display:none!important}`.
3. Wait about 4 s, then screenshot. Playwright can only save inside the project root, so delete the screenshots and `.playwright-mcp/` afterwards.
4. For comparisons (times of day, before and after), take several shots and tile them with ffmpeg `hstack`/`vstack`. Use `vstack=inputs=3` for three rows. ffmpeg is at `/c/userscripts/ffmpeg/bin` on the owner's machine.

**Useful camera positions:**

| View | Settings |
|---|---|
| Waterfall front | x 0.9, z −36.3, d 8, yaw 0 |
| Falls and pool (README shot) | x 0.9, z −33, d 13, yaw 0.25, t 14.75 |
| Valley (README hero) | x −5, z 40, d 45, yaw 0.9, pitch offset −0.35, t 14.75 (the western ridge shades the valley floor from about 15:15) |
| Camp at night | `__riffle.camp.place(-18, -12, 0.6)`, then x −18, z −12, d 8, yaw 2.4, pitch offset 0.25, t 21.5 |
| World edge | x 0, z 98, d 14, yaw π |

**Other hooks:**
- Free camera: `controls.sit(eyeVec3, yaw, pitch)` then `controls.blend = 1`; `controls.stand()` returns to orbit.
- Camp spot validity: `camp.check({x, z, rot})` returns the reason a spot is invalid.
- Rocks: `__riffle.rocks.grab/holdAt/release/flip`, `__riffle.interact.clickRock(rk)`.
- Toys: `__riffle.fishing` (`.state`, `.strike()` with `.fish` set), `__riffle.interact.throwStone({x, y, z, water}, power)`, `__riffle.boats.launch(x, z)` / `.ride(b)`.
- Critters: to pose them, wrap `heron.update` / `dragonflies.update` in a freeze flag and step the original by hand (e.g. 1/30 s × N).
- Spruce variants: move instance `t.index` of each distinct `t.leafIM` (and the trunk instance that shares its `aShake`) into a row to compare them.

Automated checks (also CI, `.github/workflows/ci.yml`): `npm test` (plain Node, `tests/`), then `npm run build` and `npm run smoke`. Run them before pushing.

---

## 7. Owner's taste and preferences

These are inferred from many rounds of feedback.

- **Art direction:** "Breath of the Wild, but 15% more realistic". Painterly, warm and readable, never photoreal-grim or cartoonish.
- **Calm over busy.** The owner has repeatedly turned things *down*:
  - fish jumps cut 60%, then removed entirely
  - fireflies cut 60%
  - less glint on the river, a quieter river, a fainter trail
  - small bird chirps removed

  When adding life or effects, start subtle.
- **Geology should look real:** the waterfall rocks should read as part of the bedrock, not props. Colorado granite on the west, Utah sandstone on the east. Desert stays arid, with snow only up high or in winter.
- **Requests come as dense lists,** often with exact percentages ("60% less", "50% brighter"). Treat the numbers literally, do every item, then report back item by item.
- **The owner likes seeing results:** screenshots of visual changes are welcome.

---

## 8. Constraints and open decisions

- **Music licensing:**
  - The six tracks in `public/audio/music/` come from a commercial CD (*Spiritual Songs, Traditional Chants & Flute Music of the American Indian*, The Gold Collection).
  - The owner chose to include them in the public repo, knowing the risk, and the README credits them as personal-use only.
  - **Do not deploy the site publicly (Netlify, GitHub Pages, …) without the owner's explicit go-ahead.** If a deploy happens, consider replacing the music with licensed or CC0 tracks first. Swapping music means dropping files into `public/audio/music/` and editing `tracks` in `audio.js`.
- **Sound-effect recordings** in `public/audio/sfx/` came from the owner's own sfx folder, and their source and licence aren't recorded. Ask before any public deploy.
- **No license:** the repo has none, so it is all-rights-reserved by default. Adding one (e.g. MIT for the code only) is the owner's call.
- **Commit identity:** use the name and email already set repo-locally; never put an email address in a tracked file. The GitHub account is `groblox`, and the `gh` CLI is installed on the owner's Windows PC.

---

## 9. Ideas not yet done

None of these have been requested. They're simply the obvious next steps if the owner asks "what next?":

- a hosted, playable build (blocked on §8)
- a favicon: the browser currently logs a 404 for `/favicon.ico`, which is harmless
- a quick-look shortcut to the tarn and upper trail, since they're a long walk from the start
- a small `.gitattributes` to quiet the CRLF warnings
