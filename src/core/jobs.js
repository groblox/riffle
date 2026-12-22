// Heavy sums that need neither the page nor the GPU, done on a worker so they neither hold up the boot nor drop a frame:
// the noise textures and the far land while the main thread carves the near land, and the creek's bubble loops later on.
// Each is a plain function of its arguments. Where a worker can't be had (an old browser, no memory to spare, a page
// opened from a file) the same function simply runs here.
export function job(name, here, args) {
  return new Promise((resolve, reject) => {
    let w = null;
    const fallBack = () => { w?.terminate(); w = null; try { resolve(here(args)); } catch (e) { reject(e); } };
    if (typeof Worker === 'undefined') { fallBack(); return; }
    try {
      w = new Worker(new URL('./jobs.worker.js', import.meta.url), { type: 'module' });
      w.onmessage = ({ data }) => { w.terminate(); resolve(data); };
      w.onerror = (e) => { e.preventDefault?.(); if (w) fallBack(); };
      w.onmessageerror = () => { if (w) fallBack(); };
      w.postMessage({ name, args });
    } catch { fallBack(); }
  });
}
