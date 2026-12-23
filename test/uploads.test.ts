import assert from "node:assert/strict";
import { it } from "node:test";
import { UploadStore } from "../uploads.ts";
import type { WyomingEndpoint } from "../wyoming.ts";

const endpoint: WyomingEndpoint = {
  host: "127.0.0.1",
  port: 10_300,
  model: "auto",
  language: "en",
};
const input = { rate: 16_000, width: 2, channels: 1, bytes: 2 };

it("validates PCM format and canonical base64 at the upload boundary", () => {
  const store = new UploadStore(endpoint);
  assert.throws(() => store.begin({ ...input, rate: 8_000 }), /16 kHz/);
  assert.throws(
    () => store.begin({ ...input, bytes: 1 }),
    /whole number of frames/,
  );
  const { upload } = store.begin(input);
  assert.throws(
    () => store.append({ upload, offset: 0, audio: "%%%" }),
    /canonical base64/,
  );
});

it("caps retained sessions and prunes expired idle sessions only when a new one begins", () => {
  let now = 0;
  let next = 0;
  const store = new UploadStore(endpoint, {
    now: () => now,
    makeId: () => `id-${++next}`,
  });
  for (let index = 0; index < 4; index += 1) store.begin(input);
  assert.throws(() => store.begin(input), /too many uploads/);
  now = 10 * 60_000 + 1;
  assert.deepEqual(store.begin(input), { upload: "id-5" });
});
