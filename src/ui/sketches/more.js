// Field-guide sketches for the later additions (viewBox 0 0 240 160). Close cousins of existing species are the
// same drawing in other washes with a few strokes added; the rest are drawn here, the plants partly generated.
import fauna from './fauna.js';

const recolor = (s, map) => s.replace(/fill="(#[0-9a-f]{6})"/g, (m, c) => `fill="${map[c] || c}"`);
const f1 = (v) => v.toFixed(1);
// a thick, coloured brush stroke (inline style beats the .ink defaults)
const stroke = (d, color, w) => `<path class="ink" style="stroke:${color};stroke-width:${w}" d="${d}"/>`;

// ---- fish ----
const brookSpots = [[70, 88], [86, 84], [102, 90], [118, 85], [134, 89], [150, 84], [94, 78], [126, 78], [160, 88]]
  .map(([x, y]) => `<circle class="spot" fill="#8fb4d8" cx="${x}" cy="${y}" r="3.4"/><circle class="spot" fill="#c2392b" cx="${x}" cy="${y}" r="1.9"/>`).join('');
const brook = recolor(fauna.rainbow, { '#7a8455': '#4d5a33', '#d98a8f': '#c8783a', '#ece0c4': '#e8a25a', '#8f9461': '#5a6640', '#a8a070': '#c25a30' })
  .replace('<path class="spot" d="M65.6', '<path class="spot" fill="#ddd39a" d="M65.6') + brookSpots
  + '<path class="ink thin" style="stroke:#f4efe0;stroke-width:1.6" d="M53,97 C58,103 64,108 72,111 M100,109 L109,121 M141,103 L149,117"/>';

const scales = [];
for (let y = 72; y <= 98; y += 7) for (let x = 58 + (y % 2) * 5; x < 172; x += 10) scales.push(`M${x},${y} q5,-4 10,0`);
const whitefish = recolor(fauna.rainbow, { '#7a8455': '#8a8a78', '#d98a8f': '#c9c9bd', '#ece0c4': '#eeeee6', '#8f9461': '#9a9a88', '#a8a070': '#b0aa90' })
  .replace(/<path class="spot" d="M65\.6[^"]*"\/>/, '') + `<path class="ink thin" d="${scales.join(' ')}"/>`;

// ---- birds ----
const kingfisher = recolor(fauna.dipper, { '#6c7880': '#5c7fa0', '#7d7268': '#4f7394', '#565f66': '#3e5c7c' }) + `
    <path class="wash" fill="#5c7fa0" d="M138,24 L136,9 L144,15 L147,5 L153,14 L160,7 L162,20 Z"/>
    <path class="wash" fill="#f3f0e7" d="M127,40 C135,46 150,50 166,47 L165,55 C150,58 134,54 125,48 Z M76,70 C90,88 115,93 140,87 C130,80 100,78 76,70 Z"/>
    <path class="wash" fill="#2b2b30" d="M168.9,29 L191,33.6 L168.9,38.7 Z"/>
    <path class="ink" d="M140.6,23 L136,9 L144,15 L147,5 L153,14 L160,7 L162,20"/>
    <path class="ink" d="M168.9,29 L191,33.6 L168.9,38.7"/>
    <path class="ink thin" d="M127,41 C135,47 150,50 166,48 M126,48 C134,54 150,57 165,55"/>`;

const hawkBeak = `<path class="ink" d="M73.9,34.9 C64.1,34.9 54.3,38.8 44.5,46.7 L46.5,48.6 C54.3,47.6 64.1,48.6 73.9,50.6"/>`;
const hawk = recolor(fauna.raven, { '#3f454d': '#7a5536', '#5e6772': '#6a4a30' })
  .replace(hawkBeak, '').replace(/<path class="ink thin" d="M48\.4,46\.7[^"]*"\/>/, '') + `
    <path class="wash" fill="#eadcc0" d="M74,52 C80,70 90,82 104,92 C97,76 91,62 86,50 Z"/>
    <path class="wash" fill="#b5562a" d="M181.8,103.5 L207.3,125.1 L209.2,131 L201.4,136.9 L191.6,136.9 L168,121.2 Z"/>
    <path class="wash" fill="#e4c35a" d="M73.9,36 C70,36 67,38 66,41 L73.9,43 Z"/>
    <path class="ink" d="M73.9,35.5 C67,35.5 62,39 60.5,45 C61.5,48 64,47.5 64.5,45 C66,47.5 70,49.5 73.9,50.6"/>
    <path class="hatch" d="M80,62 l4,-2 M84,68 l4,-2 M88,74 l4,-2 M92,80 l4,-2 M96,86 l4,-2 M82,66 l3,1 M90,78 l3,1"/>`;

// ---- mammals ----
const groundsquirrel = recolor(fauna.chipmunk, { '#8e6a44': '#7d6a50', '#b47c47': '#9a8a70', '#c8ad6e': '#c7964f' })
  .replace(/M51\.2,44\.5C[^"]*Z"/, '"') + `
    <path class="wash" fill="#c77f3a" d="M46.9,49.9 C49.1,39.2 64.1,28.4 81.3,26.3 C94.2,26.3 102.8,32.7 107.1,41.3 C100,52 92,62 80,66 C66,64 54,58 46.9,49.9 Z"/>
    <path class="wash" fill="#f1ead8" d="M60,70 C64,66 70,66 72,72 C68,76 62,76 60,70 Z"/>`;

const cottontail = `<path class="wash" fill="#b5aa8e" d="M19,138 C70,130 170,131 221,137 C190,146 60,147 19,142 Z"/>
    <path class="wash" fill="#9d8f78" d="M70,128 C60,110 66,82 92,72 C118,62 156,70 170,92 C182,112 176,130 160,134 Z"/>
    <path class="wash" fill="#a39480" d="M58,82 C52,66 62,52 80,50 C96,49 104,60 102,74 C100,86 88,92 74,92 C66,92 60,88 58,82 Z"/>
    <path class="wash" fill="#a89a84" d="M78,52 C72,36 72,18 80,10 C88,16 90,34 86,52 Z M88,52 C88,34 94,18 104,14 C108,24 102,40 94,54 Z"/>
    <path class="wash" fill="#c9a59a" d="M80,46 C77,34 78,22 81,16 C85,24 86,36 84,46 Z"/>
    <path class="wash" fill="#ddd3c0" d="M62,90 C64,104 72,118 84,128 C80,112 76,98 70,88 Z"/>
    <path class="wash" fill="#f6f2ea" d="M163,112 a10,10 0 1,0 20,0 a10,10 0 1,0 -20,0 Z"/>
    <path class="ink" d="M58,82 C52,66 62,52 80,50 M86,51 C96,50 104,60 102,74 C100,86 88,92 74,92 C66,92 60,88 58,82"/>
    <path class="ink" d="M78,52 C72,36 72,18 80,10 C88,16 90,34 86,52 M88,52 C88,34 94,18 104,14 C108,24 102,40 94,54"/>
    <path class="ink" d="M100,66 C120,64 150,70 166,88 C178,102 178,122 164,132 C150,138 110,136 90,134"/>
    <path class="ink" d="M70,92 C66,104 70,120 78,132 L94,134 M80,110 C82,120 86,128 92,134"/>
    <path class="ink thin" d="M130,104 C140,112 146,122 144,132 M172,104 C176,100 182,104 182,110"/>
    <circle class="spot" cx="72" cy="66" r="3.2"/><path class="spot" d="M58,78 q2,-3 4,0 q-2,3 -4,0 Z"/>
    <path class="ink thin" d="M60,80 L44,76 M60,81 L45,84 M61,79 L47,70"/>
    <path class="hatch" d="M120,120 l4,-6 M126,122 l4,-6 M132,124 l4,-6 M138,126 l4,-6 M144,126 l4,-6 M150,126 l4,-6 M156,124 l4,-6"/>
    <path class="ink thin" d="M19,138 C70,132 170,133 221,137"/>`;

const deer = `<path class="wash" fill="#a8a080" d="M19,145 C80,139 160,140 221,144 L221,150 C160,148 80,147 19,152 Z"/>
    <path class="wash" fill="#8f7a62" d="M78,70 C100,62 150,62 172,70 C184,76 186,92 178,102 C160,108 110,108 88,102 C76,96 72,80 78,70 Z M78,74 C70,62 62,48 58,38 L74,32 C80,44 88,58 96,66 Z"/>
    <path class="wash" fill="#8a7560" d="M58,38 C50,36 40,40 34,46 C32,50 36,54 42,54 C50,54 58,52 66,46 C72,42 72,34 66,30 Z"/>
    <path class="wash" fill="#9a8570" d="M62,32 C66,20 76,12 88,10 C84,22 76,30 66,36 Z M60,30 C56,18 58,8 64,4 C68,12 68,22 64,32 Z"/>
    <path class="wash" fill="#efeadc" d="M168,70 C178,72 184,82 182,94 C176,88 172,80 168,70 Z M36,50 C40,54 46,55 52,53 C46,50 40,49 36,50 Z M100,100 C120,104 150,104 170,100 C150,96 120,96 100,100 Z"/>
    <path class="wash" fill="#7a6652" d="M90,102 L88,140 L95,140 L98,104 Z M104,104 L104,140 L110,140 L112,104 Z M158,102 L162,140 L168,140 L168,102 Z M170,100 L178,138 L184,138 L178,98 Z"/>
    <path class="ink" d="M78,70 C100,62 150,62 172,70 C184,76 186,92 178,102 M88,102 C110,108 150,108 166,104"/>
    <path class="ink" d="M78,74 C70,62 62,48 58,38 M74,32 C80,44 88,58 96,66"/>
    <path class="ink" d="M58,38 C50,36 40,40 34,46 C32,50 36,54 42,54 C50,54 58,52 66,46"/>
    <path class="ink" d="M62,32 C66,20 76,12 88,10 C84,22 76,30 66,36 M60,30 C56,18 58,8 64,4 C68,12 68,22 64,32"/>
    <path class="ink" d="M90,102 L88,140 L95,140 L98,104 M104,104 L104,140 L110,140 L112,104 M158,102 L162,140 L168,140 L168,102 M174,100 L178,138 L184,138 L180,98"/>
    <path class="ink" d="M180,74 C186,76 188,82 186,88"/><path class="spot" d="M184,86 q3,2 2,6 q-3,-1 -2,-6 Z"/>
    <circle class="spot" cx="50" cy="41" r="2.4"/><circle class="spot" cx="35" cy="48" r="2"/>
    <path class="hatch" d="M110,98 l3,-6 M118,99 l3,-6 M126,100 l3,-6 M134,100 l3,-6 M142,100 l3,-6 M150,99 l3,-6 M158,98 l3,-6"/>
    <path class="ink thin" d="M19,145 C80,140 160,141 221,144 M86,141 L98,141 M101,141 L113,141 M159,141 L171,141 M175,139 L187,139"/>`;

const elk = `<path class="wash" fill="#6a4a32" d="M120,150 C112,120 110,96 118,74 C128,60 146,58 156,70 C164,92 168,124 170,150 Z"/>
    <path class="wash" fill="#8a6a4a" d="M118,74 C108,62 96,48 90,36 C88,30 92,26 98,28 C108,34 124,48 138,60 Z"/>
    <path class="wash" fill="#c9b08a" d="M150,96 C156,112 160,130 162,150 L170,150 C168,124 164,104 156,90 Z"/>
    <path class="wash" fill="#ece8e0" d="M58,22 C64,12 78,12 82,20 C78,26 66,28 58,22 Z M66,34 C70,28 78,30 78,36 C74,39 68,39 66,34 Z"/>
    <path class="ink" d="M120,150 C112,120 110,96 118,74 M156,70 C164,92 168,124 170,150"/>
    <path class="ink" d="M118,74 C108,62 96,48 90,36 C88,30 92,26 98,28 C108,34 124,48 138,60 C146,62 152,64 156,70"/>
    <path class="ink" d="M90,36 L84,40 C86,44 90,46 94,44"/>
    <path class="ink" d="M114,42 C122,28 132,14 150,4 M120,32 L108,24 M128,21 L120,8 M138,12 L138,2"/>
    <path class="ink" d="M120,47 C134,36 150,26 174,18 M132,38 L124,26 M144,30 L140,14 M156,24 L158,10 M166,20 L178,12"/>
    <circle class="spot" cx="108" cy="44" r="2.4"/>
    <path class="ink thin" d="M76,44 q-6,-4 -4,-12 M70,50 q-10,-6 -7,-18 M64,56 q-14,-8 -10,-24"/>
    <path class="hatch" d="M122,84 l-4,6 M126,92 l-4,6 M128,100 l-4,6 M130,108 l-4,6 M132,116 l-4,6 M134,124 l-4,6 M136,132 l-4,6 M138,140 l-4,6"/>`;

// ---- herps ----
const whiptail = recolor(fauna.lizard, { '#a08d64': '#8f8a72', '#6c5a3a': '#2e2a20', '#5878a8': '#d8d2bc' });

const warts = [[72, 56], [84, 50], [96, 54], [108, 48], [120, 54], [132, 50], [144, 56], [90, 64], [114, 62], [138, 64], [78, 66], [126, 70]]
  .map(([x, y]) => `<circle class="spot" fill="#4e3d27" cx="${x}" cy="${y}" r="2.2"/>`).join('');
const toad = recolor(fauna.frog, { '#8e8a5e': '#8a7452', '#4a4634': '#5a472e', '#7f7a52': '#6e5a3e', '#ece0a8': '#e0cc98' }) + warts
  + stroke('M66,47 C92,40 124,40 152,50', '#e9dcb0', 2.6);

const snakeBody = 'M40,70 C60,50 90,52 100,72 C110,92 140,96 160,80';
const gartersnake = `<path class="wash" fill="#b5ab8c" d="M19,120 C80,112 160,114 221,118 C190,128 60,130 19,126 Z"/>
    ${stroke(snakeBody, '#20231a', 13)}${stroke('M160,80 C176,68 190,72 200,88', '#20231a', 8)}${stroke('M200,88 C204,95 207,100 213,104', '#20231a', 4)}
    ${stroke(snakeBody, '#4a5536', 10.5)}${stroke('M160,80 C176,68 190,72 200,88', '#4a5536', 6)}${stroke('M200,88 C204,95 207,100 213,104', '#4a5536', 2.4)}
    ${stroke(snakeBody, '#ddc86a', 2.4)}${stroke('M160,80 C176,68 190,72 200,88', '#ddc86a', 1.4)}
    <path class="wash" fill="#4a5536" d="M24,76 C26,68 34,64 42,66 C46,70 44,78 38,81 C32,83 26,81 24,76 Z"/>
    <path class="ink" d="M24,76 C26,68 34,64 42,66 M38,81 C32,83 26,81 24,76"/>
    <circle class="spot" cx="31" cy="72" r="1.8"/>
    ${stroke('M25,78 L16,82 M16,82 L12,79 M16,82 L13,86', '#b03020', 1.2)}
    <path class="hatch" d="M60,60 l2,4 M70,57 l2,4 M80,58 l2,4 M108,84 l2,4 M118,88 l2,4 M128,89 l2,4 M138,88 l2,4 M174,72 l1,3 M184,73 l1,3"/>
    <path class="ink thin" d="M19,120 C80,114 160,116 221,118"/>`;

// ---- plants ----
// a lobed oak leaf along a midrib from (x, y), `len` long, pointing at angle a
function oakLeaf(x, y, len, a, col) {
  const pts = [], n = 28, c = Math.cos(a), s = Math.sin(a);
  for (let side of [1, -1]) {
    for (let i = 0; i <= n; i++) {
      const t = side > 0 ? i / n : 1 - i / n;
      const w = len * 0.32 * Math.sin(Math.PI * Math.min(1, t * 1.05)) ** 0.8 * (0.62 + 0.38 * Math.abs(Math.sin(t * Math.PI * 4.5)));
      const u = t * len, v = side * w;
      pts.push([x + u * c - v * s, y + u * s + v * c]);
    }
  }
  const d = `M${pts.map(([px, py]) => `${f1(px)},${f1(py)}`).join(' L')} Z`;
  const vein = `M${f1(x)},${f1(y)} L${f1(x + len * c)},${f1(y + len * s)}`;
  return `<path class="wash" fill="${col}" d="${d}"/><path class="ink thin" d="${d}"/><path class="ink thin" d="${vein}"/>`;
}
const acorn = (x, y) => `<path class="wash" fill="#a8803e" d="M${x - 6},${y} C${x - 7},${y + 10} ${x - 2},${y + 15} ${x},${y + 16} C${x + 2},${y + 15} ${x + 7},${y + 10} ${x + 6},${y} Z"/>
    <path class="wash" fill="#6e5230" d="M${x - 8},${y + 1} C${x - 8},${y - 6} ${x + 8},${y - 6} ${x + 8},${y + 1} Z"/>
    <path class="ink" d="M${x - 6},${y} C${x - 7},${y + 10} ${x - 2},${y + 15} ${x},${y + 16} C${x + 2},${y + 15} ${x + 7},${y + 10} ${x + 6},${y} M${x - 8},${y + 1} C${x - 8},${y - 6} ${x + 8},${y - 6} ${x + 8},${y + 1} Z"/>
    <path class="hatch" d="M${x - 5},${y - 2} l2,2 M${x - 1},${y - 3} l2,2 M${x + 3},${y - 2} l2,2"/>`;
const oak = `${stroke('M30,146 C70,120 110,98 214,36', '#4a3a2a', 2.4)}
    ${oakLeaf(70, 122, 62, -1.9, '#b5652c')}${oakLeaf(96, 106, 70, -0.55, '#8a7a3a')}${oakLeaf(130, 86, 64, -2.2, '#c47a32')}
    ${oakLeaf(150, 74, 60, 0.15, '#9c4a26')}${oakLeaf(186, 52, 50, -1.2, '#7a7a3a')}
    ${acorn(112, 112)}${acorn(124, 118)}`;

function pad(cx, cy, rx, ry, rot, col) {
  const spines = [];
  for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) {
    const u = i / 2.6, v = j / 2.6;
    if (u * u + v * v > 0.85) continue;
    const r = rot * Math.PI / 180, px = cx + (u * rx) * Math.cos(r) - (v * ry) * Math.sin(r), py = cy + (u * rx) * Math.sin(r) + (v * ry) * Math.cos(r);
    spines.push(`M${f1(px)},${f1(py)} l-3,-4 M${f1(px)},${f1(py)} l3,-4 M${f1(px)},${f1(py)} l0,-5`);
  }
  return `<ellipse class="wash" fill="${col}" cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" transform="rotate(${rot} ${cx} ${cy})"/>
    <ellipse class="ink" cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" transform="rotate(${rot} ${cx} ${cy})"/>
    <path class="hatch" d="${spines.join(' ')}"/>`;
}
const pricklypear = `<path class="wash" fill="#c9a77c" d="M19,146 C80,138 160,139 221,145 C190,153 60,154 19,150 Z"/>
    ${pad(118, 112, 30, 36, -8, '#7f9a55')}${pad(80, 92, 22, 28, -38, '#8aa45e')}${pad(150, 70, 22, 28, 22, '#7a9450')}${pad(104, 58, 17, 22, -12, '#93ab64')}
    <path class="wash" fill="#f0cf4c" d="M104,36 C96,26 98,16 104,20 C106,12 112,12 112,20 C118,14 124,20 116,28 C122,30 120,38 112,36 C110,40 104,40 104,36 Z"/>
    <path class="ink thin" d="M104,36 C96,26 98,16 104,20 C106,12 112,12 112,20 C118,14 124,20 116,28 C122,30 120,38 112,36 C110,40 104,40 104,36 Z"/>
    <circle class="spot" fill="#c9a030" cx="109" cy="27" r="3"/>
    <path class="wash" fill="#b3393a" d="M164,40 C160,40 158,46 160,52 C162,56 168,56 170,52 C172,46 170,40 164,40 Z"/>
    <path class="ink thin" d="M164,40 C160,40 158,46 160,52 C162,56 168,56 170,52 C172,46 170,40 164,40 Z M160,40 L168,40"/>
    <path class="ink thin" d="M19,146 C80,140 160,141 221,145"/>`;

export default { brook, whitefish, kingfisher, hawk, groundsquirrel, cottontail, deer, elk, whiptail, gartersnake, toad, oak, pricklypear };
