// HARNESS-ONLY stand-in for node:zlib (only the engine's data build scripts use it; never called here).
export function gunzipSync(): never {
  throw new Error('zlib is not available in the browser');
}
export const gzipSync = gunzipSync;
export default { gunzipSync, gzipSync };
