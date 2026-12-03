// Web Crypto is unavailable on plain HTTP LAN addresses. Keep the same SHA-256
// validation there, yielding between chunks so large DEMs do not freeze the UI.
export async function sha256Hex(buffer, {
  signal, subtle = globalThis.crypto?.subtle,
  loadFallback = () => import('./vendor/hashes/sha2.js'),
  yieldTask = () => new Promise(resolve => setTimeout(resolve, 0)),
} = {}) {
  signal?.throwIfAborted();
  let digest;
  if (subtle) {
    digest = new Uint8Array(await subtle.digest('SHA-256', buffer));
  } else {
    const { sha256 } = await loadFallback();
    signal?.throwIfAborted();
    const hash = sha256.create(), bytes = new Uint8Array(buffer), chunkSize = 1024 ** 2;
    try {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        signal?.throwIfAborted();
        hash.update(bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
        if (offset + chunkSize < bytes.length) await yieldTask();
      }
      digest = hash.digest();
    } finally {
      hash.destroy();
    }
  }
  signal?.throwIfAborted();
  return [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
