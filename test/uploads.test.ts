import assert from "node:assert/strict";
import { it } from "node:test";

import { checkValue } from "@earendil-works/pi-roam/v1";

import { BeginUpload } from "../contract.ts";
import { endpointFromEnv, type WyomingEndpoint } from "../endpoint-uri.ts";
import { UploadStore } from "../uploads.ts";
import { startFakeWyoming } from "./fake-wyoming.ts";

const endpoint: WyomingEndpoint = {
  host: "127.0.0.1",
  port: 10_300,
  model: "auto",
  language: "en",
};
const input = { rate: 16_000, width: 2, channels: 1, bytes: 2 };

it("limits the public upload contract to 16 kHz, 16-bit mono PCM", () => {
  assert.equal(checkValue(BeginUpload, input), undefined);
  assert.notEqual(
    checkValue(BeginUpload, { ...input, rate: 8_000 }),
    undefined,
  );
  assert.notEqual(checkValue(BeginUpload, { ...input, width: 1 }), undefined);
  assert.notEqual(
    checkValue(BeginUpload, { ...input, channels: 2 }),
    undefined,
  );
});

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
      endpointFromEnv("environment", { PI_ROAM_WHISPER_URI: first.uri }),
    );
    const current = store.begin(
      input,
      endpointFromEnv("environment", { PI_ROAM_WHISPER_URI: second.uri }),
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

it("rejects append and finish while an upload is transcribing", async () => {
  const server = await startFakeWyoming({ transcript: false });
  const controller = new AbortController();
  try {
    const store = new UploadStore();
    const { upload } = store.begin(
      { ...input, bytes: 4 },
      endpointFromEnv("environment", { PI_ROAM_WHISPER_URI: server.uri }),
    );
    store.append({
      upload,
      offset: 0,
      audio: Buffer.from([1, 0, 2, 0]).toString("base64"),
    });
    const finishing = store.finish({ upload }, controller.signal);
    const finished = assert.rejects(
      finishing,
      /aborted|Dictation was cancelled/,
    );

    assert.throws(
      () =>
        store.append({
          upload,
          offset: 4,
          audio: Buffer.from([3, 0]).toString("base64"),
        }),
      /already transcribing/,
    );
    const concurrent = store.finish({ upload });
    const concurrentRejected = assert.rejects(
      concurrent,
      /already transcribing/,
    );
    store.cancel({ upload });
    controller.abort(new Error("Dictation was cancelled"));
    await concurrentRejected;
    await finished;
  } finally {
    controller.abort(new Error("Dictation was cancelled"));
    await server.close();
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
