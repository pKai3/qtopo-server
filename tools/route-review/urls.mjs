// Resolve private assets and study APIs beside this page, whether mounted at
// /routing/ in QTopo or at / in the standalone development harness.
export function reviewPath(path, base = new URL('.', import.meta.url).pathname) {
  return base + path.replace(/^\//, '');
}
