// The worker's end of core/jobs.js: run the job asked for and hand its buffers back without copying them.
import { sharedTexels } from '../gfx/texgen.js';
import { gridPart } from '../world/shape.js';
import { farLand } from '../world/farland.js';
import { farTrees } from '../world/fartrees.js';
import { bubbleLoop } from '../audio/bubbles.js';

const JOBS = { textures: sharedTexels, gridPart, farLand, farTrees, bubbles: bubbleLoop };
self.onmessage = ({ data: { name, args } }) => {
  const out = JOBS[name](args);
  self.postMessage(out, Object.values(out).map((a) => a.buffer));
};
