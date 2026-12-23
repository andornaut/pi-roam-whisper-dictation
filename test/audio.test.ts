import assert from "node:assert/strict";
import { it } from "node:test";

import { floatToPcm16LE, toBase64 } from "../audio.ts";

it("converts float samples to signed 16-bit little-endian PCM with clipping", () => {
  const pcm = floatToPcm16LE(new Float32Array([0, 1, -1, 0.5, -0.5, 2, -2]));
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  assert.deepEqual(
    Array.from({ length: 7 }, (_, index) => view.getInt16(index * 2, true)),
    [0, 32_767, -32_768, 16_384, -16_384, 32_767, -32_768],
  );
});

it("base64-encodes bytes without changing them", () => {
  const bytes = new Uint8Array([0, 1, 2, 253, 254, 255]);
  assert.equal(toBase64(bytes), "AAEC/f7/");
  assert.deepEqual(Buffer.from(toBase64(bytes), "base64"), Buffer.from(bytes));
});

it("base64-preserves input across multiple chunks", () => {
  const bytes = new Uint8Array(8_193);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = index % 251;
  }
  const encoded = toBase64(bytes);
  assert.equal(encoded.length, Math.ceil(bytes.length / 3) * 4);
  assert.deepEqual(Buffer.from(encoded, "base64"), Buffer.from(bytes));
});
