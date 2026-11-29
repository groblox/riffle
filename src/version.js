// Build stamp shown faintly in the corner; click it to read the notes. Bump VERSION and add a line to the
// top of NOTES with every change (format: MM.DD.YY.HHMM, e.g. 10.04.26.1823; see handoff.md).
export const VERSION = '11.07.26.1858';

export const NOTES = [
  [VERSION, 'Bird calls halved (canyon wren, chickadee, woodpecker, owl, raven, hawk, kingfisher). The glacial erratic twice as big, moved a little north-west so it clears Boulder Meadow camp and the trail, bedded into the slope so it no longer overhangs a dark hollow, with one slab at its foot instead of seven. Big rocks no longer cast a dark halo metres out on the ground: their contact shade follows where the stone really meets the turf. No trees growing out of big boulders.'],
  ['11.07.26.1844', 'Animals remodelled as smooth, painted bodies instead of stacked blobs: chipmunk, ground squirrel and cottontail (stripes, mantle, long ears, haunches), lizards and whiptails (splayed legs, blotches and stripes, blue belly patches), chorus frog and toad (folded legs, bronze eyes, warts, parotoid glands), garter snake (three stripes and checks), mule deer (deep chest, jointed legs with knees and hocks, big ears, white rump and black-tipped tail, grazing reaches the ground), raven and red-tailed hawk (heavy bill, wedge or rusty fan tail, feathered wings with separated primaries), dipper, kingfisher (crest, collar, breast band) and heron (plumes, chestnut thighs, jointed legs, black eye stripe). Trout reshaped with proper fins (forked tail, adipose, paired fins), eyes and gill covers; brook trout fins orange with white edges. Waterfall: fine ropes of white water instead of soft blur, each breaking white at its own point below a dipping brink, rounded shoulders and wavering edges, boulders lodged on the dry lip, less glowing haze at the foot.'],
  ['10.22.26.2006', 'Fishing: the camera comes down to the bank when you pick up the rod; a landed fish is held up before it goes back; fewer takes and longer fights; fixed the cast readout being hidden while a fly was out. Deer 4 to 2. Bird calls 40% fewer. A faint path on the Utah side of the stepping stones that peters out. Phone on its side: the tools are a captioned row along the bottom.'],
  ['10.22.26.1941', 'Fly fishing, deeper: hold to load the rod and aim, let go to cast (too much power slaps the water and spooks fish); a visible rod; trout follow the fly and take it or turn away; a dragging fly is refused (click to mend); dry fly or nymph (K) by kind and hour; runs to steer against, leaps to give line to, and a net at the end; your best of each kind in the field guide. Phone: swipe discovery cards away; a tap or swipe in the field guide turns a leaf; a bigger book on its side.'],
  ['10.22.26.1718', 'Fly fishing (L, or the rod button). 13 new species: brook trout, mountain whitefish, red-tailed hawk, belted kingfisher, golden-mantled ground squirrel, desert cottontail, mule deer, elk (heard), western whiptail, garter snake, Woodhouse toad, Gambel oak, prickly pear. More aspens. Walking and zooming 40% slower. Sliders start at 70 (your preferred mix). Fewer, more varied stars. Ravens call 30% less. Recorded coyote, great horned owl, raven and hawk. Camping no longer refused on dry low ground away from the creek. Phone: labelled, foldable tool buttons; the field guide is the desktop book.'],
  ['10.22.26.1323', 'New recorded sounds: thuds, stoke (a real wood fire), raven, frog, whistle, wren, chickadee, woodpecker, owl, coyote. Big stones are pitched down. Separate Effects and River volume sliders. Music: Humming Bird Song out; Crow Traditional Song, I Need Thee Every Hour and Taos Moonlight Song in.'],
  ['10.04.26.1823', 'Added this version stamp and these notes.'],
];

export function mountVersion() {
  const el = document.createElement('div');
  el.className = 'ver';
  el.innerHTML = `<div class="ver-notes" hidden>${NOTES.map(([v, t]) => `<p><b>${v}</b> ${t}</p>`).join('')}</div><button class="ver-tag" type="button" aria-label="Version ${VERSION}">v${VERSION}</button>`;
  const notes = el.querySelector('.ver-notes');
  el.querySelector('.ver-tag').addEventListener('click', () => { notes.hidden = !notes.hidden; });
  document.body.appendChild(el);
}
