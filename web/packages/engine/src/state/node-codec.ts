// Node implementation of the serializer's GzipCodec (node:zlib). Kept out of
// the "./state" entry so that entry stays free of Node-only imports; browsers
// pass their own codec.
import { gunzipSync, gzipSync } from 'node:zlib';
import type { GzipCodec } from './serializer.ts';

/** gzip like Godot's PackedByteArray.compress(COMPRESSION_GZIP): zlib default level, gzip wrapper. */
export const nodeGzipCodec: GzipCodec = {
  gzip(data: Uint8Array): Uint8Array {
    return new Uint8Array(gzipSync(data));
  },
  gunzip(data: Uint8Array): Uint8Array {
    return new Uint8Array(gunzipSync(data));
  },
};
