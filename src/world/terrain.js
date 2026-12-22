// Terrain meshes (near detailed + far mountains) with a procedural material.
import * as THREE from 'three';
import { WORLD, GRID_N, heightGrid, bioGrid, buildGrid, WF_Z, WF_LEN, TRAIL, UTAH_PATH, stepOffset } from './shape.js';
import { FAR, STRIP, farLand } from './farland.js';
import { smoothstep } from '../noise.js';
import { U, commonGLSL, contactGLSL, patchMaterial } from '../core/env.js';

const terrainVertexHead = /* glsl */`
attribute vec4 aBio;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec4 vBio;
`;

const terrainFragHead = /* glsl */`
${commonGLSL}
${contactGLSL}
uniform sampler2D uPebbles;
uniform sampler2D uStrata;
uniform sampler2D uTrail;
uniform sampler2D uStepOff;
// (the near and the far land are two programs: each leaves out what only the other can show)
const float uFar = float(FAR_LAND);
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec4 vBio;
float tBump;
vec3 tWall; // slope of the relief on the far walls
vec2 tGrad;
float tRough;
float tWet;
float tOcc;
float fallFace;
vec3 tAlbedo;

vec3 bumpNormal(vec3 surf_pos, vec3 surf_norm, float h, float scale){
  vec3 vSigmaX = dFdx(surf_pos), vSigmaY = dFdy(surf_pos);
  vec3 R1 = cross(vSigmaY, surf_norm), R2 = cross(surf_norm, vSigmaX);
  float fDet = dot(vSigmaX, R1);
  vec2 dHdxy = vec2(dFdx(h), dFdy(h)) * scale;
  vec3 vGrad = sign(fDet) * (dHdxy.x * R1 + dHdxy.y * R2);
  return normalize(abs(fDet) * surf_norm - vGrad);
}

// triplanar-ish sample of noise for cliffs
vec4 triNoise(vec3 p, vec3 n, float s){
  vec3 w = pow(abs(n), vec3(4.0)); w /= (w.x + w.y + w.z);
  return texture2D(uNoise, p.yz*s) * w.x + texture2D(uNoise, p.xz*s) * w.y + texture2D(uNoise, p.xy*s) * w.z;
}

#if FAR_LAND
// Relief of the great walls beyond the play area (m): buttresses, chimneys down the face, ledges across it. Sandstone
// weathers rounder: broad flutes and few ledges. cut = how deep in a chimney, how near a ledge's foot
float wallRelief(vec3 p, float ax, float granite, out vec2 cut){
  vec2 a = vec2(p.z, p.y), b = vec2(p.x + 37.0, p.y), s1 = vec2(0.021, mix(0.0022, 0.0048, granite)), s2 = vec2(0.0063, 0.0028);
  vec4 w1 = mix(texture2D(uNoise, b * s1), texture2D(uNoise, a * s1), ax);
  vec4 w2 = mix(texture2D(uNoise, b * s2), texture2D(uNoise, a * s2), ax);
  float bed = abs(fract(p.y * 0.052 + (w2.r - 0.5) * 1.7 + (w1.r - 0.5) * 0.45) - 0.5) * 2.0;
  cut = vec2(smoothstep(0.78, 0.99, 1.0 - abs(w1.g * 2.0 - 1.0)), smoothstep(0.72, 0.98, bed) * granite);
  return w2.b * mix(9.0, 7.0, granite) + w1.b * mix(2.4, 1.15, granite) - cut.x * mix(0.8, 1.6, granite) - cut.y * 0.9;
}

#endif
void terrainSurface(){
  vec3 p = vWorldPos;
  vec3 n = normalize(vWorldNormal);
  float slope = 1.0 - n.y;
  vec4 pa = profileA(p.z);
  float wl = pa.y;
  float lat = (p.x - pa.x) / sqrt(1.0 + profileB(p.z).x * profileB(p.z).x);
  float u = abs(lat) / max(pa.z, 0.1);
  float above = p.y - wl;

  vec4 n1 = texture2D(uNoise, p.xz * 0.013);
  vec4 n2 = texture2D(uNoise, p.xz * 0.11);
#if FAR_LAND
  // (a nine-metre tile seen from half a kilometre is a weave: out there broader noise, turned off the axes, takes over)
  float farD = smoothstep(170.0, 420.0, distance(p, cameraPosition));
  vec2 pr = mat2(0.82, 0.57, -0.57, 0.82) * p.xz;
  if (farD > 0.0) n2 = mix(n2, texture2D(uNoise, pr * 0.029 + 0.37), farD);
#else
  const float farD = 0.0;
#endif
  vec4 n3 = texture2D(uNoise, p.xz * 0.6);
  vec4 tn = triNoise(p, n, 0.09);
  vec4 tn2 = triNoise(p, n, 0.45);

  // ---- sandstone ----
  // the beds are horizontal, so they only read as bands on a wall; on gentle ground the same lookup by height
  // traces the contours into marbled swirls. Keep the warp small and blur the bands away on the flats.
  float bandF = smoothstep(0.2, 0.55, slope);
  float sy = p.y * 0.5 + ((n1.r - 0.5) * 4.0 + (tn.g - 0.5) * 0.8) * mix(0.3, 1.0, bandF);
  vec3 strata = texture2D(uStrata, vec2(sy / 64.0, 0.5)).rgb;
  vec3 strataFine = texture2D(uStrata, vec2((p.y * 2.3 + (tn.g - 0.5) * 1.5) / 64.0 + 0.37, 0.5)).rgb;
  strata = mix(strata, strataFine, 0.3 * bandF);
  vec3 strataSoft = (texture2D(uStrata, vec2((sy - 2.5) / 64.0, 0.5)).rgb + texture2D(uStrata, vec2((sy + 2.5) / 64.0, 0.5)).rgb
                   + texture2D(uStrata, vec2((sy - 6.0) / 64.0, 0.5)).rgb + texture2D(uStrata, vec2((sy + 6.0) / 64.0, 0.5)).rgb) * 0.25;
  strata = mix(strataSoft, strata, mix(0.25, 1.0, bandF));
  // the pale (Navajo-white) bands belong to the caprock up top; low on the walls they are salmon and buff
  float hiRock = smoothstep(26.0, 46.0, p.y - wl + (n1.r - 0.5) * 14.0);
  float paleB = smoothstep(0.42, 0.7, dot(strata, vec3(0.3, 0.5, 0.2)));
  strata = mix(strata, strata * vec3(0.9, 0.62, 0.46), paleB * (1.0 - hiRock) * 0.75);
  // cross-bedding: fine slanted laminae
  float hc = (abs(n.x) > abs(n.z) ? p.z : p.x);
  float xb = sin((p.y * 5.0 + hc * 1.4 * sign(sin(floor(p.y * 0.35) * 2.1)) + tn.r * 3.0) * 3.14159) * bandF;
  strata *= 1.0 - 0.07 * smoothstep(0.6, 1.0, xb);
  float streak = texture2D(uNoise, vec2(hc * 0.045 + p.y * 0.002, p.y * 0.0035)).b * 0.6 + texture2D(uNoise, vec2(hc * 0.13, p.y * 0.01)).g * 0.4;
  float steepF = smoothstep(0.35, 0.85, slope);
  float varnish = smoothstep(0.48, 0.72, streak) * steepF;
  vec3 rock = strata * (0.7 + 0.55 * tn2.b) * mix(1.0, 0.38, varnish);
  rock = mix(rock, rock * vec3(1.08, 0.98, 0.9) + 0.03, (1.0 - steepF) * 0.5 * hiRock); // sun-bleached caprock ledges
  rock *= 0.82 + 0.3 * tn.a;
  // granite-ish rock on forest side and along the creek
  // (kept fairly dark: bright grey outcrops on the hills read as patches of snow from a distance)
  vec3 granite = mix(vec3(0.24, 0.23, 0.21), vec3(0.4, 0.38, 0.34), tn2.b) * (0.8 + 0.3 * tn.r);
  granite = mix(granite, granite * vec3(0.9, 0.8, 0.68), smoothstep(0.55, 0.8, tn.b) * 0.6); // iron staining
  granite = mix(granite, vec3(0.2, 0.27, 0.1), smoothstep(0.62, 0.8, tn2.g) * (1.0 - steepF * 0.5) * 0.6);
  // the mountain's walls: split into big blocks by joints, streaked dark where water runs down them
  vec4 mj = triNoise(p * vec3(1.0, 0.7, 1.0), n, 0.05);
  float mJoint = smoothstep(0.94, 0.985, 1.0 - abs(mj.g * 2.0 - 1.0)) * steepF;
  float wStreak = smoothstep(0.55, 0.85, texture2D(uNoise, vec2((p.x + p.z) * 0.09, p.y * 0.006)).r) * steepF;
  granite *= (1.0 - mJoint * 0.22) * (1.0 - wStreak * 0.4 * smoothstep(40.0, 80.0, p.y));
  // steep faces up close: tri-planar grain and a net of metre-scale fractures, so the headwall holds crisp
  // detail at 10-20 m instead of smearing into soft grey blotches
  vec4 tn3 = triNoise(p, n, 1.7);
  vec4 fj = triNoise(p * vec3(1.0, 1.4, 1.0), n, 0.19);
  float gCrack = (smoothstep(0.955, 0.99, 1.0 - abs(fj.g * 2.0 - 1.0)) + smoothstep(0.97, 0.995, 1.0 - abs(fj.r * 2.0 - 1.0)) * 0.7) * steepF;
  float gDetail = (tn3.r - 0.5) * 0.5 + (tn3.a - 0.5) * 0.3;
  granite *= (1.0 + gDetail * 0.45 * steepF) * (1.0 - clamp(gCrack, 0.0, 1.0) * 0.4);
  // the great walls beyond the play area: chimneys and buttresses down the face, ledges across it, warm and cold stone,
  // dark tongues where the snowmelt runs, all metres across so they still read half a kilometre off
  float graniteW = clamp(vBio.y * (1.0 - vBio.x) + vBio.z * 0.85, 0.0, 1.0);
  tWall = vec3(0.0);
#if FAR_LAND
  if (steepF > 0.01) {
    // (the slope of the relief is measured over a metre or more: the derivative of an 8-bit noise from one pixel to the
    // next is mostly its rounding, and shows as a rash of little squares)
    vec3 up = normalize(cross(n, vec3(0.0, 1.0, 0.0)) + vec3(1e-4, 0.0, 0.0));
    vec3 vt = cross(up, n);
    float ax = smoothstep(0.3, 0.7, abs(n.x) / (abs(n.x) + abs(n.z) + 1e-4)), e = 1.1 + length(p - cameraPosition) * 0.004;
    vec2 cut, cu, cv;
    float h0 = wallRelief(p, ax, graniteW, cut), h1 = wallRelief(p + up * e, ax, graniteW, cu), h2 = wallRelief(p + vt * e, ax, graniteW, cv);
    tWall = (up * (h1 - h0) + vt * (h2 - h0)) / e * steepF;
    vec4 w2 = triNoise(p * vec3(1.0, 0.45, 1.0), n, 0.0063);
    granite *= mix(vec3(0.74, 0.77, 0.84), vec3(1.26, 1.12, 0.94), smoothstep(0.32, 0.68, w2.g));
    granite *= 1.0 - (cut.x * 0.42 + cut.y * 0.26) * steepF;
    granite *= 1.0 - 0.38 * steepF * smoothstep(0.54, 0.72, texture2D(uNoise, vec2((p.x - p.z) * 0.011, p.y * 0.0016)).b);
    rock *= 1.0 - cut.x * 0.22 * steepF;
  }
#endif
  rock = mix(rock, granite, graniteW);

  // ---- ground covers ----
  float season = uSeason;
  vec3 grassSummer = mix(vec3(0.16, 0.24, 0.07), vec3(0.26, 0.33, 0.11), n2.r);
  vec3 grassAutumn = mix(vec3(0.3, 0.22, 0.09), vec3(0.45, 0.34, 0.15), n2.r);
  vec3 grass = mix(grassSummer, grassAutumn, clamp(season, 0.0, 1.0));
  grass *= 0.8 + 0.35 * n3.g;
  vec3 soil = mix(vec3(0.33, 0.2, 0.13), vec3(0.5, 0.3, 0.18), n2.g) * (0.85 + 0.3 * n3.b);
  // red desert sand; only the high benches pale toward the cream of the caprock
  vec3 sand = mix(vec3(0.5, 0.21, 0.1), vec3(0.62, 0.3, 0.15), n2.b) * (0.9 + 0.2 * n3.r);
  sand = mix(sand, mix(vec3(0.66, 0.42, 0.27), vec3(0.76, 0.52, 0.34), n2.b), hiRock * 0.8);
  vec3 forestFloor = mix(vec3(0.17, 0.12, 0.08), vec3(0.28, 0.2, 0.11), n2.r);
  // leaf litter speckles (golden aspen leaves in autumn)
  vec4 nl = texture2D(uNoise, p.xz * 1.9 + n2.rg * 0.3);
  float litter = smoothstep(0.62, 0.8, nl.a + nl.b * 0.25 + n2.b * 0.2 - 0.1) * vBio.y * smoothstep(0.3, 0.7, n1.g + 0.2);
  forestFloor = mix(forestFloor, mix(vec3(0.3, 0.25, 0.1), vec3(0.7, 0.48, 0.1), clamp(season, 0.0, 1.0)), litter * 0.7);

  // gravel: pebbles at three sizes bedded in silt (no dark grout), bigger cobbles only in patches
  vec4 peb = texture2D(uPebbles, p.xz * 0.55);
  vec4 pebL = texture2D(uPebbles, p.xz * 0.21 + 0.37);
  vec4 pebS = texture2D(uPebbles, p.xz * 1.7 + 0.71);
  vec3 silt = mix(vec3(0.42, 0.37, 0.3), vec3(0.55, 0.48, 0.38), n3.r);
  vec3 g1 = mix(silt, peb.rgb, smoothstep(0.04, 0.3, peb.a));
  vec3 g2 = mix(silt, pebL.rgb, smoothstep(0.04, 0.3, pebL.a));
  vec3 g3 = mix(silt, pebS.rgb, smoothstep(0.04, 0.3, pebS.a));
  float bigMask = smoothstep(0.45, 0.72, n2.b);
  vec3 gravel = mix(mix(g1, g3, 0.35), g2, bigMask * 0.6) * vec3(0.66, 0.62, 0.58);

  // mix by biome
  vec3 ground = grass;
  ground = mix(ground, soil, smoothstep(0.45, 0.7, n1.g) * 0.5);
  ground = mix(ground, forestFloor, smoothstep(0.3, 0.8, vBio.y) * smoothstep(0.35, 0.65, n1.b + 0.15));
  ground = mix(ground, sand, vBio.x * smoothstep(0.35, 0.6, n1.r + 0.1));
  // desert floor: bare red sand between the shrubs, dark crusted soil (cryptobiotic crust), grit and slickrock
  float arid = vBio.w;
  vec3 desert = sand * mix(0.95, 1.08, n3.g);
  desert = mix(desert, vec3(0.2, 0.12, 0.08) * (0.8 + 0.4 * n3.b), smoothstep(0.55, 0.75, n2.a + (n3.r - 0.5) * 0.4) * 0.6);
  desert = mix(desert, desert * vec3(0.78, 0.74, 0.7), smoothstep(0.5, 0.8, texture2D(uPebbles, p.xz * 0.9).a) * 0.6);
  desert = mix(desert, mix(desert, vec3(0.42, 0.38, 0.2), 0.45), smoothstep(0.62, 0.82, n2.r) * (1.0 - vBio.x) * 0.5); // dry grass litter
  // smooth slickrock showing through the sand: a buff, wind-polished bedrock
  float slick = smoothstep(0.62, 0.74, n1.a + (n2.g - 0.5) * 0.25) * arid * smoothstep(1.6, 2.6, u);
  desert = mix(desert, mix(vec3(0.6, 0.36, 0.22), vec3(0.7, 0.46, 0.3), tn2.b) * (0.85 + 0.25 * tn.a), slick * 0.85);
  ground = mix(ground, desert, arid);
  // above the trees: short tawny alpine turf, cushion plants, lichen-crusted scree
  float alpH = p.y + (n1.g - 0.5) * 18.0 + (n2.r - 0.5) * 6.0;
  float alp = smoothstep(52.0, 80.0, alpH) * vBio.y * (1.0 - uFar * 0.5);
  vec3 turf = mix(vec3(0.13, 0.14, 0.065), vec3(0.25, 0.22, 0.12), n2.g) * (0.85 + 0.3 * n3.g);
  // scree: broad aprons of lichen-grey rubble rather than scattered chips. Real stones with dark gaps between
  // them and a ragged edge where the turf creeps in (a flat translucent grey reads as paint or old snow)
  vec4 sst = texture2D(uPebbles, p.xz * 0.3 + 0.53);
  float stone = smoothstep(0.05, 0.35, sst.a);
  float screeW = smoothstep(0.62, 0.68, n1.b * 0.6 + n2.b * 0.4 + (n3.a - 0.5) * 0.08 + (stone - 0.5) * 0.06);
  vec3 scree = mix(vec3(0.1, 0.095, 0.085), mix(vec3(0.24, 0.23, 0.21), vec3(0.34, 0.33, 0.3), sst.r) * (0.85 + 0.3 * n3.r), stone);
  scree = mix(scree, scree * vec3(0.9, 1.0, 0.82) + vec3(0.02, 0.025, 0.0), smoothstep(0.6, 0.8, n3.g) * stone * 0.6); // lichen
  turf = mix(turf, scree, screeW * mix(0.65, 1.0, stone));
  ground = mix(ground, turf, alp);
  screeW *= alp;
#if !FAR_LAND
  // the trail: a faint line of packed, pale soil, grit and a few roots, patchy where grass creeps back in
  vec2 tuv = (p.xz + ${WORLD.toFixed(1)}) / ${(WORLD * 2).toFixed(1)};
  float trail = texture2D(uTrail, tuv).r * (1.0 - uFar);
  trail *= smoothstep(0.25, 0.7, n3.g * 0.6 + n2.b * 0.5 + trail * 0.3);
  vec3 tread = mix(vec3(0.3, 0.24, 0.17), vec3(0.4, 0.33, 0.25), n3.r) * (0.88 + 0.24 * texture2D(uPebbles, p.xz * 1.3).a);
  tread = mix(tread, forestFloor * 1.15, vBio.y * smoothstep(0.4, 0.8, n2.g) * 0.5);
  ground = mix(ground, tread, trail * 0.45);
#endif
  // gravel bars / banks
  float gravelW = 1.0 - smoothstep(1.05, 1.45 + n2.r * 0.6, u);
  gravelW = max(gravelW, (1.0 - smoothstep(0.2, 0.9, above)) * 0.8 * (1.0 - smoothstep(1.2, 2.2, u)));
  ground = mix(ground, gravel, gravelW);

  // forested mountain flanks hold their soil far steeper than open ground; rock shows on the crags
  float rlo = mix(0.32, 0.5, vBio.y * (1.0 - vBio.x) * (1.0 - uFar) * (1.0 - alp * 0.55));
  float rockW = smoothstep(rlo, rlo + 0.23, slope + (tn.r - 0.5) * 0.25);
  rockW = max(rockW, vBio.x * smoothstep(0.18, 0.32, slope));
  // exposed bedrock on some stretches of bank, running down into the edge of the bed
  float bankRock = smoothstep(0.56, 0.7, n1.b + (n2.r - 0.5) * 0.3) * smoothstep(0.7, 0.95, u) * (1.0 - smoothstep(1.35, 1.9, u + n2.g * 0.3));
  rockW = max(rockW, bankRock * 0.9);
  vec3 col = mix(ground, rock, rockW);

#if !FAR_LAND
  // the granite step and the walls of the plunge pool: spray-darkened rock, slick with algae near the water,
  // thick bright moss on every ledge the spray keeps damp
  // the step's line in plan (it zig-zags along the joints out into the banks; see stepOffset)
  float stepOff = (texture2D(uStepOff, vec2(clamp((lat + 32.0) / 64.0, 0.0, 1.0), 0.5)).r - 0.5) * 6.0;
  float fz = p.z + stepOff - (${WF_Z.toFixed(2)} + ${(WF_LEN * 0.5).toFixed(2)});
  fallFace = (1.0 - smoothstep(0.6, 2.2, abs(fz) + (tn.r - 0.5) * 0.8)) * (1.0 - smoothstep(1.7, 3.0, u));
  // the falls' granite: the same pale, faintly warm stone as the blocks on the lip (not the dark hill rock)
  vec3 fallsG = mix(vec3(0.44, 0.42, 0.39), vec3(0.56, 0.53, 0.48), tn2.b) * (0.82 + 0.3 * tn.a);
  fallsG = mix(fallsG, fallsG * vec3(1.08, 0.97, 0.88), smoothstep(0.5, 0.8, tn.b) * 0.5);
  fallsG = mix(fallsG, vec3(0.62, 0.65, 0.55), smoothstep(0.66, 0.78, tn2.r) * 0.35); // crustose lichen
  // dry and pale up top, darkening to wet stone toward the water
  vec3 wetRock = mix(fallsG * vec3(0.62, 0.64, 0.63), fallsG, smoothstep(0.25, 1.6, above));
  // joints: an irregular net of dark cracks where the granite has split into blocks, and a sheeting joint
  // or two running across the face
  vec4 jn = triNoise(p * vec3(1.0, 1.6, 1.0), n, 0.33);
  float joint = smoothstep(0.95, 0.99, 1.0 - abs(jn.g * 2.0 - 1.0)) + smoothstep(0.965, 0.995, 1.0 - abs(jn.b * 2.0 - 1.0)) * 0.6;
  float sheet = 1.0 - smoothstep(0.02, 0.07, abs(fract(p.y * 1.25 + jn.r * 0.6) - 0.5) - 0.42);
  wetRock *= 1.0 - clamp(joint + sheet * 0.5 * steepF, 0.0, 1.0) * 0.38;
  // moss only in the damp joints and on a few spray-soaked ledges
  float mossF = smoothstep(0.62, 0.78, tn2.g + n.y * 0.2 + smoothstep(0.9, 1.4, u) * 0.08);
  vec3 mossCol = mix(vec3(0.07, 0.15, 0.03), vec3(0.17, 0.26, 0.05), n3.g);
  wetRock = mix(wetRock, mossCol, mossF * 0.45);
  wetRock = mix(wetRock, vec3(0.06, 0.08, 0.04), smoothstep(0.35, 0.0, p.y - wl) * 0.5); // slime at the waterline
  col = mix(col, wetRock, fallFace);
  rockW = max(rockW, fallFace);
  // ...and the same bedrock band running out across the floodplain into both banks: bare slabs where the
  // knobs break the turf, darker and wet only close to the water
  float bz = p.z + stepOff - (${WF_Z.toFixed(2)} - 0.6) + (texture2D(uNoise, vec2(p.x * 0.013, 0.37)).r - 0.5) * 1.0;
  float band = exp(-pow(abs(bz) / 1.8, 2.0)) * (1.0 - smoothstep(16.0, 26.0, abs(lat) + (n1.g - 0.5) * 10.0)) * smoothstep(1.15, 1.7, u) * (1.0 - uFar);
  float outc = band * smoothstep(0.28, 0.5, band * 0.55 + slope * 0.9 + (tn.r - 0.5) * 0.5 + (n2.b - 0.5) * 0.3);
  vec3 slabCol = mix(fallsG, fallsG * vec3(0.66, 0.68, 0.66), 1.0 - smoothstep(0.2, 1.2, above));
  col = mix(col, slabCol * (1.0 - joint * 0.5), outc * (1.0 - fallFace));
  rockW = max(rockW, outc);

  // the tarn's bed: clean granite gravel and silt, a band of wet stones at the shore
  float lakeD = uLake.z - p.y;
  float inLk = (1.0 - step(uLake.w + 2.5, length(p.xz - uLake.xy))) * (1.0 - uFar);
  float lakeBed = inLk * smoothstep(-0.02, 0.05, lakeD);
  // pale granite gravel in the shallows, going to dark olive silt strewn with stones in the deep
  vec3 lbed = mix(gravel * vec3(0.74, 0.72, 0.64), vec3(0.1, 0.11, 0.085) * (0.8 + 0.5 * n3.r), smoothstep(0.25, 1.6, lakeD) * 0.85);
  col = mix(col, lbed, lakeBed);
  col *= mix(1.0, 0.7, inLk * (1.0 - smoothstep(0.0, 0.35, -lakeD)) * (1.0 - lakeBed));
  rockW *= 1.0 - lakeBed * 0.5;

#else
  float outc = 0.0, lakeBed = 0.0;
  fallFace = 0.0;
#endif
  // underwater: pebbles + algae, darker
  float under = smoothstep(0.02, -0.08, above) * (1.0 - smoothstep(1.6, 2.4, u));
  vec3 bed = mix(gravel, gravel * vec3(0.55, 0.75, 0.45), smoothstep(0.4, 1.6, -above) * 0.6 * n2.g);
  col = mix(col, bed, under * (1.0 - rockW * 0.5));

  // wetness near the waterline & rain
  float wetLine = (1.0 - smoothstep(0.0, 0.35 + n2.r * 0.25, above)) * (1.0 - under) * (1.0 - smoothstep(1.5, 2.5, u));
  float wet = max(wetLine, uWet * 0.6);
  col *= mix(1.0, 0.62, wet);
  // moss on north-ish flats near the water on forest side
  col = mix(col, vec3(0.12, 0.2, 0.05), smoothstep(0.65, 0.85, n3.g) * vBio.z * 0.35 * (1.0 - under) * (1.0 - fallFace) * (1.0 - outc));

  // distant forest (beyond hand-placed trees): dark conifer & aspen clumps. Real trees are placed out to
  // |x|,|z| ~143 m, so the paint starts past them, and it only comes in well away from the eye: from close by
  // the clumps read as leopard spots, not trees
  float camDist = distance(p, cameraPosition);
  float farW = max(uFar, smoothstep(146.0, 158.0, max(abs(p.x), abs(p.z))));
  farW *= smoothstep(110.0, 240.0, camDist);
  float treeLine = 1.0 - smoothstep(380.0, 520.0, p.y + (n1.r - 0.5) * 60.0);
  float forestMask = farW * smoothstep(0.0, mix(1.0, 0.6, farD), vBio.y) * smoothstep(0.7, 0.35, slope) * treeLine;
  vec4 tc = texture2D(uNoise, p.xz * 0.085);
#if FAR_LAND
  // far out, whole woods with ragged edges and clearings between, running down the draws
  float wood = 0.0;
  if (farD > 0.0) {
    vec4 wa = texture2D(uNoise, pr * 0.0042 + 0.23), wb = texture2D(uNoise, pr * 0.017 + 0.61);
    wood = wa.r * 0.55 + wb.r * 0.33 + n2.r * 0.12;
    tc.g = mix(tc.g, wb.g * 0.7 + n2.g * 0.3, farD);
  }
#endif
  float clump = smoothstep(0.3, 0.62, tc.a + (n2.r - 0.5) * 0.4) * smoothstep(0.25, 0.55, n1.b + 0.2);
#if FAR_LAND
  clump = mix(clump, smoothstep(0.455, 0.525, wood) * (0.8 + 0.2 * n3.g), farD);
#endif
  vec3 treeCol = mix(vec3(0.03, 0.06, 0.035), mix(vec3(0.06, 0.1, 0.03), vec3(0.6, 0.38, 0.05), clamp(uSeason, 0.0, 1.0) * (1.0 - smoothstep(1.3, 1.8, uSeason))), smoothstep(0.55, 0.75, tc.g));
  col = mix(col, treeCol, clump * forestMask);
#if FAR_LAND
  // the desert side's own cover: pinyon and juniper, scattered thinly over the benches and in the draws
  float pj = farW * uFar * (1.0 - vBio.y) * smoothstep(0.75, 0.4, slope) * smoothstep(0.49, 0.55, wood) * smoothstep(0.35, 0.6, n2.g + 0.1);
  col = mix(col, vec3(0.10, 0.125, 0.06) * (0.8 + 0.5 * tc.g), pj * 0.72);
#endif
  // alpine: rock & snow on the high peaks
#if FAR_LAND
  // the high Rockies: dark blue-grey rock faces, above the tree line, and snow only in the summit couloirs
  vec3 farRock = mix(vec3(0.12, 0.12, 0.13), vec3(0.22, 0.21, 0.21), tn2.b) * (0.8 + 0.4 * tn.r);
  // (only well out: closer in, the far land's crags keep the same jointed granite as the near ones)
  col = mix(col, farRock, uFar * smoothstep(220.0, 520.0, camDist) * rockW * vBio.y * (1.0 - clump * forestMask));
  float alpine = uFar * smoothstep(620.0, 760.0, p.y + (n1.r - 0.5) * 90.0) * smoothstep(0.4, 0.8, vBio.y);
  col = mix(col, vec3(0.9, 0.92, 0.96), alpine * smoothstep(0.5, 0.75, n.y + (n2.r - 0.5) * 0.4));

#endif
  // snow
  // winter snow slides off anything steep; the old high snowfields cling to steeper ground, bare only on the crags
  float aSnow = alpineSnow(p) * smoothstep(0.3, 0.55, n.y + (n2.r - 0.5) * 0.3) * (1.0 - lakeBed);
  float snowW = max(snowCover(p) * smoothstep(0.55, 0.85, n.y + (n2.r - 0.5) * 0.4) * (1.0 - lakeBed), aSnow);
  // the old drifts: a dark, wet rim of melt where they give out rather than a translucent fade into the turf
  // (which reads as grey paint), and bright snow, faintly blue in its hollows and shade
  float melt = smoothstep(0.0, 0.3, aSnow) * (1.0 - smoothstep(0.45, 0.9, aSnow));
  col = mix(col, col * vec3(0.6, 0.58, 0.54), melt * 0.75 * (1.0 - uFar));
  vec3 snowCol = mix(vec3(0.84, 0.89, 0.97), vec3(0.97, 0.98, 1.0), smoothstep(0.35, 0.8, n3.r * 0.5 + n.y * 0.5));
  col = mix(col, snowCol, snowW);

  // the ground darkens and turns to damp soil right at the foot of a stone
#if FAR_LAND
  float occ = 0.0;
#else
  float occ = contactAO(p);
#endif
  col = mix(col, mix(col, vec3(0.16, 0.13, 0.09), 0.5 * (1.0 - snowW)) * 0.82, occ * 0.65);
  tOcc = occ;

  tAlbedo = col;
  // ground micro-relief: texture-space gradient (no screen-derivative blockiness)
#if !FAR_LAND
  float e = 0.04;
  float h0 = texture2D(uNoise, p.xz * 0.6).b * 0.25 + peb.a * 0.35 * gravelW;
  float hx = texture2D(uNoise, (p.xz + vec2(e, 0.0)) * 0.6).b * 0.25 + texture2D(uPebbles, (p.xz + vec2(e, 0.0)) * 0.55).a * 0.35 * gravelW;
  float hz = texture2D(uNoise, (p.xz + vec2(0.0, e)) * 0.6).b * 0.25 + texture2D(uPebbles, (p.xz + vec2(0.0, e)) * 0.55).a * 0.35 * gravelW;
  tGrad = vec2(hx - h0, hz - h0) / e * 0.06 * (1.0 - rockW) * (1.0 - snowW * 0.8) * (1.0 - uFar);
#else
  tGrad = vec2(0.0);
#endif
  tBump = (tn2.b * 1.2 + tn.a * 0.5 + xb * 0.08 + (tn3.r * 0.9 + tn3.a * 0.4 - gCrack * 0.8) * graniteW * steepF) * rockW
        + clump * forestMask * 2.0 + tn3.g * 0.35 * snowW * (1.0 - uFar) + stone * 1.4 * screeW * (1.0 - rockW) * (1.0 - snowW) * (1.0 - uFar);
  tWall *= rockW * (1.0 - snowW * 0.7);
  tRough = mix(mix(0.95, 0.85, rockW), 0.38, wet * (1.0 - snowW));
  tRough = mix(tRough, 0.7, snowW * (1.0 - uFar));
  tRough = mix(tRough, 0.5, fallFace); // any glossier and the derivative bump sparkles into speckle at night
  tWet = wet;
}
`;

// the trail as a soft mask over the near terrain (0.3 m texels)
let trailTex = null;
function trailTexture() {
  if (trailTex) return trailTex;
  const N = 1024, cell = (WORLD * 2) / N, D = new Uint8Array(N * N);
  // the main trail at full strength, then the Utah spur thinning and breaking up as it gives out
  const segs = [];
  for (let i = 0; i < TRAIL.length - 1; i++) segs.push([TRAIL[i], TRAIL[i + 1], 1, 1]);
  for (let i = 0; i < UTAH_PATH.length - 1; i++) segs.push([UTAH_PATH[i], UTAH_PATH[i + 1], UTAH_PATH[i].f, 0.75]);
  for (const [a, b, f, wk] of segs) {
    if (f <= 0.01) continue;
    const vx = b.x - a.x, vz = b.z - a.z, L2 = vx * vx + vz * vz || 1;
    const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - 1.2 + WORLD) / cell)), i1 = Math.min(N - 1, Math.ceil((Math.max(a.x, b.x) + 1.2 + WORLD) / cell));
    const j0 = Math.max(0, Math.floor((Math.min(a.z, b.z) - 1.2 + WORLD) / cell)), j1 = Math.min(N - 1, Math.ceil((Math.max(a.z, b.z) + 1.2 + WORLD) / cell));
    for (let j = j0; j <= j1; j++) for (let k = i0; k <= i1; k++) {
      const x = -WORLD + (k + 0.5) * cell, z = -WORLD + (j + 0.5) * cell;
      const t = Math.min(1, Math.max(0, ((x - a.x) * vx + (z - a.z) * vz) / L2));
      const d = Math.hypot(x - a.x - vx * t, z - a.z - vz * t);
      // the tread wanders a little in width
      const ss = a.s + t * Math.sqrt(L2);
      const w = (0.3 + 0.1 * Math.sin(ss * 0.37) + 0.06 * Math.sin(ss * 1.9)) * wk * (0.6 + 0.4 * f);
      const broken = f < 1 ? smoothstep(0.15, 0.55, f + 0.35 * Math.sin(ss * 1.3) * Math.sin(ss * 0.53)) : 1;
      const v = 255 * (1 - smoothstep(w * 0.6, w + 0.35, d)) * Math.min(1, f * 1.4) * broken;
      const q = j * N + k;
      if (v > D[q]) D[q] = v;
    }
  }
  trailTex = new THREE.DataTexture(D, N, N, THREE.RedFormat, THREE.UnsignedByteType);
  trailTex.magFilter = THREE.LinearFilter; trailTex.minFilter = THREE.LinearFilter;
  trailTex.needsUpdate = true;
  return trailTex;
}

// the falls' step offset by lateral distance (-32..32 m), for the shader to follow the same zig-zag line
let stepTex = null;
function stepTexture() {
  if (stepTex) return stepTex;
  const N = 256, D = new Uint8Array(N);
  for (let i = 0; i < N; i++) D[i] = Math.round(255 * Math.min(1, Math.max(0, stepOffset(-32 + (i + 0.5) / N * 64) / 6 + 0.5)));
  stepTex = new THREE.DataTexture(D, N, 1, THREE.RedFormat, THREE.UnsignedByteType);
  stepTex.magFilter = stepTex.minFilter = THREE.LinearFilter;
  stepTex.needsUpdate = true;
  return stepTex;
}

function makeTerrainMaterial(far = false) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 });
  patchMaterial(mat, {
    uniforms: { uTrail: { value: trailTexture() }, uStepOff: { value: stepTexture() } },
    vertexHead: terrainVertexHead,
    fragmentHead: `#define FAR_LAND ${far ? 1 : 0}\n${terrainFragHead}`,
    vertex: {
      project_vertex: `$
        vWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
        vBio = aBio;`,
    },
    fragment: {
      map_fragment: `terrainSurface(); diffuseColor.rgb = tAlbedo;`,
      roughnessmap_fragment: `float roughnessFactor = tRough;`,
      normal_fragment_maps: `
        vec3 nW = normalize(vWorldNormal - vec3(tGrad.x, 0.0, tGrad.y) - tWall);
        normal = normalize(mat3(viewMatrix) * nW);
        normal = bumpNormal(-vViewPosition, normal, ${far ? 'tBump * 0.03 * (1.0 - smoothstep(150.0, 400.0, length(vViewPosition)))' : 'tBump * 0.03'}, 1.0);`,
      // (the caustics scale the direct light after the sun's shadow has been taken: none shows in a shaded stretch)
      aomap_fragment: `reflectedLight.indirectDiffuse *= 1.0 - tOcc * 0.75; reflectedLight.directDiffuse *= (1.0 - tOcc * 0.3) * (1.0 + caustics(vWorldPos));`,
    },
  }, far ? 'terrain-far' : 'terrain-near');
  return mat;
}

export function buildTerrain(scene, far = farLand()) {
  const it = terrainSteps(scene, far);
  let s;
  while (!(s = it.next()).done) { /* all at once */ }
  return s.value;
}
// the same build with a pause (e.g. a frame) between its steps, so the boot never holds the main thread long (TR-090)
export async function buildTerrainAsync(scene, pause, far = farLand()) {
  const it = terrainSteps(scene, far);
  let s;
  while (!(s = it.next()).done) await pause();
  return s.value;
}

// The land's shader is by far the dearest in the scene, and trees, stones and grass cover much of it: it is drawn after
// them, so the depth test throws the hidden ground away before it is shaded (the sky goes last of all, sky.js).
export const LAND_ORDER = 10;
const NEAR_TILES = 5, FAR_SECTORS = 8;

// Split an indexed geometry into meshes sharing its vertex buffers, each triangle going to the tile its first vertex is
// in (tileOf(vertex)), with a bounding sphere of its own so the frustum can drop it. Tiles with no triangles are left out.
export function splitIndex(position, idx, tileOf, count) {
  const lists = Array.from({ length: count }, () => []);
  for (let t = 0; t < idx.length; t += 3) lists[tileOf(idx[t])].push(idx[t], idx[t + 1], idx[t + 2]);
  const out = [];
  for (const list of lists) {
    if (!list.length) continue;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (const k of list) {
      const x = position[k * 3], y = position[k * 3 + 1], z = position[k * 3 + 2];
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    out.push({ index: list, x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: (z0 + z1) / 2, r: Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2 + 0.01 });
  }
  return out;
}
function tiles(geo, idx, tileOf, count, mat, name) {
  const group = new THREE.Group();
  group.name = name;
  for (const t of splitIndex(geo.attributes.position.array, idx, tileOf, count)) {
    const g = new THREE.BufferGeometry();
    for (const k in geo.attributes) g.setAttribute(k, geo.attributes[k]);
    g.setIndex(t.index);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(t.x, t.y, t.z), t.r);
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true;
    m.renderOrder = LAND_ORDER;
    group.add(m);
  }
  return group;
}

// far = the numbers from farland.js
function* terrainSteps(scene, far) {
  buildGrid();
  const N = GRID_N + 1;
  const step = (WORLD * 2) / GRID_N;
  // near mesh with skirt
  const vCount = N * N + N * 4;
  const pos = new Float32Array(vCount * 3);
  const nor = new Float32Array(vCount * 3);
  const bio = new Float32Array(vCount * 4);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const k = j * N + i;
    pos[k * 3] = -WORLD + i * step; pos[k * 3 + 1] = heightGrid[k]; pos[k * 3 + 2] = -WORLD + j * step;
    const hl = heightGrid[j * N + Math.max(0, i - 1)], hr = heightGrid[j * N + Math.min(N - 1, i + 1)];
    const hd = heightGrid[Math.max(0, j - 1) * N + i], hu = heightGrid[Math.min(N - 1, j + 1) * N + i];
    const nx = hl - hr, ny = 2 * step, nz = hd - hu; const l = Math.hypot(nx, ny, nz);
    nor[k * 3] = nx / l; nor[k * 3 + 1] = ny / l; nor[k * 3 + 2] = nz / l;
    for (let c = 0; c < 4; c++) bio[k * 4 + c] = bioGrid[k * 4 + c];
  }
  const idx = [];
  for (let j = 0; j < GRID_N; j++) for (let i = 0; i < GRID_N; i++) {
    const a = j * N + i, b = a + 1, c = a + N, d = c + 1;
    idx.push(a, c, b, c, d, b);
  }
  // skirt
  const edges = [];
  for (let i = 0; i < N; i++) edges.push(i);                    // z = -W
  for (let i = 0; i < N; i++) edges.push((N - 1) * N + i);      // z = +W
  for (let j = 0; j < N; j++) edges.push(j * N);                // x = -W
  for (let j = 0; j < N; j++) edges.push(j * N + N - 1);        // x = +W
  let sk = N * N;
  for (let e = 0; e < 4; e++) {
    for (let i = 0; i < N; i++) {
      const src = edges[e * N + i]; const k = sk + e * N + i;
      pos[k * 3] = pos[src * 3]; pos[k * 3 + 1] = pos[src * 3 + 1] - 12; pos[k * 3 + 2] = pos[src * 3 + 2];
      nor[k * 3] = nor[src * 3]; nor[k * 3 + 1] = nor[src * 3 + 1]; nor[k * 3 + 2] = nor[src * 3 + 2];
      for (let c = 0; c < 4; c++) bio[k * 4 + c] = bio[src * 4 + c];
      if (i < N - 1) { const a = src, b = edges[e * N + i + 1], c = k, d = k + 1; idx.push(a, b, c, b, d, c, a, c, b, b, c, d); }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('aBio', new THREE.BufferAttribute(bio, 4));
  // one vertex buffer, drawn as square tiles so each camera (the eye, the sun, the mirror) only transforms the land in
  // front of it. The skirt's triangles go with the tile they hang from.
  const near = tiles(geo, idx, (a) => {
    const col = (k) => Math.min(NEAR_TILES - 1, Math.floor((pos[k * 3] + WORLD) / (WORLD * 2) * NEAR_TILES));
    const row = (k) => Math.min(NEAR_TILES - 1, Math.floor((pos[k * 3 + 2] + WORLD) / (WORLD * 2) * NEAR_TILES));
    return row(a) * NEAR_TILES + col(a);
  }, NEAR_TILES * NEAR_TILES, makeTerrainMaterial(false), 'terrain');
  for (const m of near.children) m.castShadow = true;
  scene.add(near);
  yield;

  // far mesh: polar grid, dense near the play area, sparse toward the horizon
  // (fine enough near the seam with the near mesh that canyon terraces don't step visibly)
  const RA = FAR.spokes, RR = FAR.rings;
  const fidx = [];
  for (let j = 0; j < RR; j++) for (let i = 0; i < RA; i++) {
    const a = j * (RA + 1) + i, b = a + 1, c = a + RA + 1, d = c + 1;
    fidx.push(a, b, c, b, d, c);
  }
  const fgeo = new THREE.BufferGeometry();
  fgeo.setAttribute('position', new THREE.BufferAttribute(far.pos, 3));
  fgeo.setAttribute('aBio', new THREE.BufferAttribute(far.bio, 4));
  fgeo.setIndex(fidx);
  fgeo.computeVertexNormals();
  const farMat = makeTerrainMaterial(true);
  // (in sectors round the compass: looking up the canyon, the mountains behind you cost nothing)
  const farMesh = tiles(fgeo, fidx, (a) => Math.floor((a % (RA + 1)) / RA * FAR_SECTORS) % FAR_SECTORS, FAR_SECTORS, farMat, 'farTerrain');
  scene.add(farMesh);
  yield;

  // Where the creek runs on past the near terrain and swings round out of sight, the far ring's rings are
  // metres apart and would saw its banks and the water's edge into teeth: carry a fine strip of the same
  // (far-shaded) land along the channel, rows square across z like the water ribbon, with a skirt all round.
  for (const [land, landBio] of [[far.up, far.upBio], [far.down, far.downBio]]) {
    const C = STRIP.cols, W = C + 1, R = land.length / 3 / W;
    const sp = new Float32Array((R * W + 2 * (R + W)) * 3), sbio = new Float32Array((R * W + 2 * (R + W)) * 4);
    sp.set(land); sbio.set(landBio);
    const sidx = [];
    for (let j = 0; j < R - 1; j++) for (let i = 0; i < C; i++) {
      const a = j * W + i, b = a + 1, c2 = a + W, d = c2 + 1;
      sidx.push(a, c2, b, c2, d, b);
    }
    // skirt: the outline, dropped a few metres, so no crack shows against the far ring or the near mesh
    const ring = [];
    for (let i = 0; i < W; i++) ring.push(i);
    for (let j = 1; j < R; j++) ring.push(j * W + C);
    for (let i = C - 1; i >= 0; i--) ring.push((R - 1) * W + i);
    for (let j = R - 2; j > 0; j--) ring.push(j * W);
    const s0 = R * W, nV = s0 + ring.length;
    ring.forEach((src, n) => {
      const q = s0 + n;
      sp[q * 3] = sp[src * 3]; sp[q * 3 + 1] = sp[src * 3 + 1] - 4; sp[q * 3 + 2] = sp[src * 3 + 2];
      for (let c = 0; c < 4; c++) sbio[q * 4 + c] = sbio[src * 4 + c];
    });
    // normals from the surface alone (the two-sided skirt would cancel them out), copied down the skirt
    const sgeo = new THREE.BufferGeometry();
    sgeo.setAttribute('position', new THREE.BufferAttribute(sp.subarray(0, nV * 3), 3));
    sgeo.setAttribute('aBio', new THREE.BufferAttribute(sbio.subarray(0, nV * 4), 4));
    sgeo.setIndex(sidx.slice());
    sgeo.computeVertexNormals();
    const sn = sgeo.getAttribute('normal').array;
    ring.forEach((src, n) => { const q = s0 + n; sn[q * 3] = sn[src * 3]; sn[q * 3 + 1] = sn[src * 3 + 1]; sn[q * 3 + 2] = sn[src * 3 + 2]; });
    for (let n = 0; n < ring.length; n++) {
      const a = ring[n], b = ring[(n + 1) % ring.length], c2 = s0 + n, d = s0 + (n + 1) % ring.length;
      sidx.push(a, b, c2, b, d, c2, a, c2, b, b, c2, d);
    }
    sgeo.setIndex(sidx);
    const strip = new THREE.Mesh(sgeo, farMat);
    strip.receiveShadow = true;
    strip.renderOrder = LAND_ORDER;
    strip.name = 'creekStrip';
    scene.add(strip);
    yield;
  }
  return { near, far: farMesh };
}
