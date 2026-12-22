# Riffle

**A small, hand-built world where Colorado aspen country meets Utah sandstone, with a creek running through it.**
Wander, listen, and poke at things. There's no goal and no score: turn over stones, skip rocks, pitch a camp by the water and watch the light change.

![An autumn evening on the creek: aspens and spruce on the Colorado side, red sandstone on the desert side](docs/valley.jpg)

<table>
  <tr>
    <td><img src="docs/falls.jpg" alt="The granite boulder-step waterfall and its plunge pool"></td>
    <td><img src="docs/camp.jpg" alt="A campsite at night: fire ring, folding chairs, lantern and tent"></td>
    <td><img src="docs/winter.jpg" alt="The same reach of creek in winter, snow on the meadow and spruce"></td>
  </tr>
  <tr>
    <td align="center"><sub>The falls</sub></td>
    <td align="center"><sub>Camp at night</sub></td>
    <td align="center"><sub>Winter</sub></td>
  </tr>
</table>

Built with [three.js](https://threejs.org) and [Vite](https://vite.dev). Everything is procedural: there are no 3D model files. The art direction is roughly *Breath of the Wild, a little more realistic*.

## Quick start

Riffle needs [Node.js](https://nodejs.org) and a browser with WebGL 2. Headphones are recommended.

```bash
git clone https://github.com/groblox/riffle.git
cd riffle
npm install
npm run dev        # http://localhost:5199
```

On Windows you can just double-click **`Launch Riffle.bat`**. It installs dependencies on the first run, starts the server and opens your browser. The server also listens on your local network, so a phone or another computer can join at the "Network" address it prints.

`npm run build` writes a static site to `dist/` that you can host anywhere.

## Checks

GitHub Actions runs on every pull request and on pushes to `main`: it runs the Node tests, builds the site, then boots the build in headless Chromium on SwiftShader (software WebGL) at Low and High quality, and once more with every saved setting corrupted. The Low boot then plays on: winter, a creek stone dragged onto the waterfall’s lip and dropped, and a 390 px phone screen. Any console error, WebGL error, shader error or uncaught exception fails the run, as does a NaN in the creek solver. The screenshots are attached to the run for 7 days.

To run the same checks locally (the smoke check takes two to three minutes and uses port 5240):

```bash
npm test             # creek, waterfall, land, animal and plant logic in plain Node, about ten seconds
npx playwright-core install --only-shell chromium   # once
npm run build
npm run smoke        # PNGs go to smoke-artifacts/
```

## Controls

**Getting around**

| Input | Action |
|---|---|
| **WASD** / arrows | wander (hold **Shift** for slow, fine movement) |
| **Scroll** / **+ −** | zoom (the camera flattens out as you get closer) |
| **Right-drag** / **Q E** | orbit and tilt |

**Playing**

| Input | Action |
|---|---|
| **Click** | interact with creatures, trees, flowers, rocks, water and grass |
| **Drag in the water** | trail your hand through the creek |
| **Drag a small stone** | carry it: stack a cairn, set it in the creek, or flick it to throw |
| **Click a stone** | turn it over to see what lives underneath; nudge or knock the big ones |
| **F** | skip a stone toward the cursor: hold it a moment for a harder throw. Flat, calm water skips best |
| **G** | plant a wildflower |
| **B** | float a leaf boat downstream; click one to ride along with it (**W A S D** steps ashore) |
| **L** | fly fishing. **Cast:** hold on the water, and let go when the line has run out to the ring (there is plenty of time; early falls short, very late slaps down). **Drift:** the fly rides the current; if the line drags it, click to mend. A streamer is swum home instead, click by click. **Strike:** when a trout takes (a ring, a splash, the rod tip goes down), press. **Fight:** hold to wind, let up when the rod bends hard, and move the pointer away from a run to turn the fish. It is netted, held up and let go by itself. **K**, or the fly in the readout, changes the fly: the box marks the one the water is asking for. **L** or **Esc** puts the rod away |
| **Space** | whistle (the birds sometimes answer) |

**Camp**

| Input | Action |
|---|---|
| **C** | pitch a camp: a ghost follows the cursor, green where the ground is flat and dry, and snaps onto the marked campsites. Click to pitch, **R** rotates, **Esc** cancels, **C** again moves it, **X** packs it up |
| **V** | fly to the nearest campsite (your own camp first once it's pitched); press again for the next one |
| **Places** (compass button by the pin in the panel) | open a small list and fly straight to the **Stepping Stones**, **The Falls**, the **Glacial Erratic**, the **Alpine Tarn** or any campsite (**Your camp** leads once it's pitched). Landmarks also turn the view to a framing that suits them. **Esc**, a click elsewhere, picking a place, the field guide or photo mode closes it |
| **Click a chair or the tent** | sit down or crawl in, then drag or use **A D Q E W S** to look around. **Z** in the tent at night sleeps until dawn; **Esc** gets up |

**Everything else**

| Input | Action |
|---|---|
| **J** | open the field guide (**A D** turn pages, **W S** jump sections, **J** or **Esc** close it) |
| **T** / **P** | advance an hour / pause time |
| **H** | hide the interface (photo mode). Two quiet buttons stay at the top right: **Save photo** downloads a PNG of the view (`riffle-<season>-<hhmm>.png`, no interface in it) and **Copy view link** copies a URL that reopens the same camera, time of day, season, rain and pause (the `?x=&z=&d=&yaw=&p=&t=&season=` parameters below). Sitting in a camp chair or the tent saves a link to the nearest standing view of the same spot |
| **M** / **N** | mute everything / music on or off |
| **?** | hints |

**On a phone or tablet**

| Gesture | Action |
|---|---|
| **Drag** | wander (the land moves with your finger and glides a little when you let go) |
| **Pinch** | zoom |
| **Two fingers** | drag sideways or twist to orbit, drag up or down to tilt |
| **Tap** | the same as a click; the name of whatever you tapped shows for a moment |
| **Hold, then drag** | carry a small stone, or trail your hand through the water. Holding still shows what's under your finger |
| **Tool buttons** (down the left side; along the bottom with the phone on its side) | skip a stone (hold on the water, lift to throw), plant a flower, float a leaf boat (tap one, then tap where), fish (hold on the water and lift to cast, tap when a fish takes, hold to wind in and slide away from its runs), whistle, pitch a camp, fly to a campsite, **Places** (landmarks and campsites). **Hide** folds them away |
| **Tap or swipe** in the field guide | turn a leaf: the right half forward, the left half back (the ribbons switch sections) |
| **Flick** a discovery card | send it away, up or to the side. On a phone the card is compact and lets taps through to the world; its **×** closes it |

While pitching a camp, tap to move the ghost and use the **Rotate / Pitch here / Cancel** buttons. Sitting down brings up **Get up** (and **Sleep till dawn** in the tent at night). In photo mode, **Save photo** and **Copy view link** sit beside the faint eye at the top right, which brings the interface back. Phones and tablets start on Low quality, and the view widens when the phone is held upright.

The panel in the lower right sets the time of day, weather (clear, cloudy, rain), season (summer, autumn, winter), wind, the sound, creek and music levels (with a button to skip to the next piece of music), and graphics quality. Its arrow folds it down to just the clock, and your settings are remembered.

**Quality:** High is the default and is tuned to keep a current high-end GPU busy (two 4K sun shadow maps, full-resolution reflections, SSAO, dense grass). If the first few seconds run below about 32 fps, it drops to Low automatically. Ultra is there if you have headroom.

## What's in it

**The creek.** The water runs on a shallow-water simulation over the real bed and boulders. It piles up against the upstream face of a stone, draws down behind it and sheds swirls, and leaves and flies follow that current. Set a stone in the creek, or lift one out, and the flow changes around it. The shading has:

- planar reflections, with screen-space ones where the sloping creek leaves the mirror behind
- lacy whitewater drawn out along the current and swirling out from the plunge pool
- refraction with emerald depth absorption and buoyant turquoise bubble plumes under the falls
- caustics on the streambed, worked out from the moving surface and absent in shade
- sun glints that respect shadows
- wind cat's-paws on the surface
- seasonal optics and winter shelf ice along shallow margins and quiet rock collars (leaving the turbulent center channel open)

**The falls.** The creek drops over a band of jointed granite that crosses the valley floor, modelled on Colorado cascades like Boulder Falls. Multi-layered chutes roll smoothly over the glassy brink before breaking into 3D aerated ropes, with delicate trickle veils along the rock shoulders, velocity-stretched bouncing droplet streaks, depth-softened sun-backlit mist, and sculpted translucent icicles along the granite ledges in winter. Moving a stone near the lip reshapes the chutes and deflections live. Around the foot are churning boils and a flood-washed spruce log lying in the pool.

**The land.**

- **Desert side (east):** red sand, slickrock, and terraced, cross-bedded sandstone mesas with desert varnish.
- **Colorado side (west):** rises from an aspen meadow, past a glacial erratic (one granite boulder four times the size of a house), to a granite mountain about 170 m above the creek. The spruce forest on its slopes thins to krummholz at timberline. Above that are alpine turf and scree, with snow in the gullies.
- **The tarn:** a small, clear lake in a cirque near the top of the mountain.
- **The trail:** a faint footpath leaves the stepping stones and climbs to the tarn in traverses and switchbacks. It was laid out by a grade-limited path search, so no stretch is steeper than about 22%. Six level campsites sit along the way. On the Utah side a fainter path climbs from the stones onto the bench and peters out in the sage.

**Seasons and weather.**

- **Summer, autumn and winter.** In winter, snow blankets the Colorado side, while the desert side gets ragged drifts that whiten with height.
- **Clear, cloudy and rain**, plus adjustable wind.
- **A full day/night cycle** with tuned sunrise and sunset light, stars, fireflies and firelight.

**Life.**

| | |
|---|---|
| **Fish** | rainbow, brown, cutthroat and brook trout and mountain whitefish that hold in the current and rise to sip insects |
| **Birds** | American dippers, a great blue heron that flies the creek, a belted kingfisher, ravens and red-tailed hawks overhead; heard more than seen: the canyon wren, mountain chickadee, red-naped sapsucker and great horned owl |
| **Insects** | western tiger swallowtail, mourning cloak and painted lady butterflies, meadowhawk and darner dragonflies, grasshoppers, fireflies, midges |
| **Mammals** | least chipmunks, golden-mantled ground squirrels, desert cottontails and mule deer; elk bugling and coyotes after dark |
| **Reptiles and amphibians** | sagebrush lizards, western whiptails, terrestrial garter snakes, boreal chorus frogs and Woodhouse's toads |
| **Under the stones** | about half the stones hide something: ground beetles, millipedes and tiger salamanders on land; mottled sculpin, stonefly nymphs and caddisfly larvae in the creek |
| **Fossils** | six kinds from the rocks of Colorado and Utah (trilobite, ammonite, Knightia, Florissant leaf, brachiopod, crinoid), under about 3% of the liftable stones |

**Plants.**

- **Colorado side:** quaking aspens that drop gold leaves when shaken, Engelmann spruce in several growth forms, Gambel oak, red-osier dogwood and willow, reeds, and wildflowers that bloom when clicked (Colorado blue columbine, Indian paintbrush, purple aster, blanketflower).
- **Desert side:** juniper, sagebrush, rabbitbrush, yucca, prickly pear and Mormon tea.
- **Grass:** about 190k tufts.

**Camp.** A dome tent, two folding chairs, a stone fire ring with a live fire and drifting smoke, a table with a lantern that comes on at dusk, and a woodpile with an axe in the stump. Stoke the fire, toggle the lantern, sit by the fire, or crawl into the tent and look out through the door.

**Field guide.** A worn leather folio with a cloth ribbon for each section: Fish, Birds, Insects, Mammals, Herps, Plants, Rocks and Fossils. Its 56 entries fill in as you click on, hear or uncover things (the millipede, no insect, is filed with the other invertebrates on the Insects ribbon). A find made while the book is open doesn't turn the page you're reading; the book opens at it next time. Each entry has a pen-and-watercolour sketch, a Latin name, a handwritten note, and when and how you found it. Your progress is saved in the browser.

**Sound.** Most of the sound is synthesized live in WebAudio:

- **Creek:** thousands of modelled air bubbles (gurgling pockets, riffle chatter, a deep boil under the falls), layered over a recorded mountain creek.
- **Weather:** wind, rain and thunder.
- **Wildlife:** canyon wren, owl, coyotes, crickets, frogs.
- **Recorded effects:** stone knocks, plus the folio's leather and page turns.
- **Music:** a shuffled playlist of Native American flute pieces, with long quiet gaps between them.

## Under the hood

```
src/
  main.js       boot, frame loop, ambient effects
  core/         shared uniforms + GLSL, camera controls, picking & interactions, worker jobs
  gfx/          render pipeline (MSAA → fog composite → water → bloom/shafts → grade),
                procedural textures, foliage materials
  world/        shape (stream path, terrain, mountain, trail, campsites), terrain, the far land and woods,
                sky & lighting,
                water, waterfall, lake, rocks (generator, layout, carry/stack/flip physics),
                vegetation, camp, fossils
  critters/     fish, bugs, birds, ground critters, life under stones; how they all move (motion, pose)
  fx/           particles, leaves
  audio/        WebAudio engine (synthesis, samples, music playlist)
  ui/           overlay UI, the field-guide folio, its data and ink-and-wash sketches
public/audio/   sound-effect recordings and the music tracks
```

**Debug URL parameters:**

| Parameter | Effect |
|---|---|
| `?x=&z=&d=&yaw=&p=` | set the camera |
| `t=14.75` | set the hour |
| `pause` | stop time |
| `season=0\|1\|2` | summer, autumn or winter |
| `rain` | start rain |
| `q=0\|1\|2` | graphics quality |
| `play` | skip the intro |

For example: `http://localhost:5199/?play&t=21.5&season=2`.

## Credits

- Music: six tracks from *Spiritual Songs, Traditional Chants & Flute Music of the American Indian* (The Gold Collection). It is copyrighted by its rights holders and included here for personal use only. To use your own music, put files in `public/audio/music/` and edit the `tracks` list in `src/audio/audio.js`.
- Sound-effect recordings in `public/audio/sfx/` belong to their original authors.
- Everything else (code, shaders, procedural art and sketches) by Ben Heine.
