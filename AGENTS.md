# Riffle

Interactive procedural 3D nature toy where Colorado aspen country meets Utah sandstone, with a shallow-water creek sim, critters, fly fishing, camping, and a field guide.
**Visibility:** Public (`groblox/riffle`) — **never commit personal paths, LAN IPs, Tailscale hostnames, emails, tokens, `.env`, or local-only files.**

## Stack & Key Layout
- Three.js (`^0.186.1`), Vite 8, plain ES modules, procedural shaders/geometry/sketches, WebAudio + recordings, `playwright-core`.
- `src/main.js` — boot, loop, quality presets, URL params (`?play`, `?t=`, `?season=`, `?rain`, `?q=`, `?pause`, `?x=&z=&d=&yaw=&p=`).
- `src/core/` (`env.js`, `controls.js`, `interact.js`, `fishing.js`, the toys' rules in `angling.js` / `skipping.js` / `sailing.js`, `creeklog.js`, `storage.js`, `jobs.js` + `jobs.worker.js`), `src/gfx/pipeline.js`.
- `src/world/` — `shape.js` (terrain/stream/trail source of truth), `hydro.js` (creek solver), `water.js`, `waterfall.js`, `lake.js`, `terrain.js`, `farland.js` / `fartrees.js` / `distance.js` (beyond the play area), `rocks.js`, `erratic.js` (the glacial erratic), `vegetation.js`, `sky.js`, `boats.js`, `camp.js`, `fossils.js`.
- `src/critters/` (`motion.js` shared movement rules, `pose.js` bending skins), `src/fx/`, `src/audio/audio.js`, `src/ui/` (dock, folio, SVG sketches), `public/audio/`.
- `scripts/smoke-ci.mjs` — headless Chromium/SwiftShader smoke test. Docs: `README.md`, `handoff.md`.

## Commands
- `npm run dev` — Vite on `http://localhost:5199` (env `RIFFLE_ALLOWED_HOSTS`).
- `npm run build` / `npm run preview` — build `dist/` / preview on `:5199`.
- `npm test` — Node unit tests for creek, waterfall, land, animal and plant logic, and the fishing, stone-skipping and leaf-boat rules (`tests/`).
- CI smoke check (`.github/workflows/ci.yml`, Node `22`):
  - `npx playwright-core install --only-shell chromium` (once)
  - `npm run build`
  - `npm run smoke` (PNGs to `smoke-artifacts/`; fails on any console/WebGL/shader/page error; also plays a winter stone drag at the falls and a 390 px screen)

## Important Rules & Gotchas
- **Public repo hygiene:** Scrub personal paths, LAN IPs, Tailscale hostnames, and local artifacts (`smoke-artifacts/`, untracked docs) before committing.
- **Stay procedural:** No external 3D models. Use `window.__riffle` for debugging.
- **Hydro stability:** Keep the `0.45 m` wave-depth cap when tuning step/grid size; call `water.refreshFlow(zA, zB)` when moving boulders.
- **Shadows:** the canyon's shadow map is fitted to the land and the sun, never the camera; tag scenery that casts and stands still `userData.still`, and set `sky.canyonDirty` when it moves (see `handoff.md`).
- **Audio & shaders:** Do not re-add removed sounds (dipper call, chipmunk chip, old folio synths). Put frame-1 materials in `boot()` precompile batches.
- **Worker jobs:** modules imported by `core/jobs.worker.js` (`texgen.js`, `shape.js`, `farland.js`, `fartrees.js`, `bubbles.js`) must not need the page; keep `three` out of what they use so the worker stays small.
- **Animal movement:** turn with `steerYaw`, time gaits by distance covered (`strideOf`), never by the clock; `tests/critters.test.mjs` runs every kind on the real land.
- **Storage:** Use `core/storage.js` for fault-tolerant `localStorage`; URL params override without persisting.
