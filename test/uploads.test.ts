import assert from "node:assert/strict";
import { it } from "node:test";

import { UploadStore } from "../uploads.ts";
import { endpointFromEnv, type WyomingEndpoint } from "../wyoming.ts";
import { startFakeWyoming } from "./fake-wyoming.ts";

const endpoint: WyomingEndpoint = {
  host: "127.0.0.1",
  port: 10_300,
  model: "auto",
  language: "en",
};
const input = { rate: 16_000, width: 2, channels: 1, bytes: 2 };

it("validates PCM format and canonical base64 at the upload boundary", () => {
  const store = new UploadStore();
  assert.throws(
    () => store.begin({ ...input, rate: 8_000 }, endpoint),
    /16 kHz/,
  );
  assert.throws(
    () => store.begin({ ...input, bytes: 1 }, endpoint),
    /whole number of frames/,
  );
  const { upload } = store.begin(input, endpoint);
  assert.throws(
    () => store.append({ upload, offset: 0, audio: "%%%" }),
    /canonical base64/,
  );
});

it("keeps each upload's endpoint when the Pi-wide settings change", async () => {
  const first = await startFakeWyoming({ transcript: "First endpoint." });
  const second = await startFakeWyoming({ transcript: "Second endpoint." });
  try {
    const store = new UploadStore();
    const previous = store.begin(
      input,
      endpointFromEnv({ PI_ROAM_WHISPER_URI: first.uri }),
    );
    const current = store.begin(
      input,
      endpointFromEnv({ PI_ROAM_WHISPER_URI: second.uri }),
    );
    store.append({
      upload: previous.upload,
      offset: 0,
      audio: Buffer.from([1, 0]).toString("base64"),
    });
    store.append({
      upload: current.upload,
      offset: 0,
      audio: Buffer.from([2, 0]).toString("base64"),
    });
    assert.deepEqual(await store.finish({ upload: previous.upload }), {
      text: "First endpoint.",
      language: "en",
    });
    assert.deepEqual(await store.finish({ upload: current.upload }), {
      text: "Second endpoint.",
      language: "en",
    });
    assert.deepEqual(first.pcm(), Buffer.from([1, 0]));
    assert.deepEqual(second.pcm(), Buffer.from([2, 0]));
  } finally {
    await first.close();
    await second.close();
  }
});

it("caps retained sessions and prunes expired idle sessions only when a new one begins", () => {
  let now = 0;
  let next = 0;
  const store = new UploadStore({
    now: () => now,
    makeId: () => `id-${++next}`,
  });
  for (let index = 0; index < 4; index += 1) {
    store.begin(input, endpoint);
  }
  assert.throws(() => store.begin(input, endpoint), /too many uploads/);
  now = 10 * 60_000 + 1;
  assert.deepEqual(store.begin(input, endpoint), { upload: "id-5" });
});
