import assert from "node:assert/strict";
import { Socket } from "node:net";
import { it } from "node:test";

import { endpointFromEnv } from "../endpoint-uri.ts";
import { transcribePcm } from "../wyoming.ts";
import { encodeEvent, EventReader } from "../wyoming-protocol.ts";
import { type FakeWyomingOptions, startFakeWyoming } from "./fake-wyoming.ts";

async function assertTranscriptionRejects(
  options: FakeWyomingOptions,
  expected: RegExp,
): Promise<void> {
  const server = await startFakeWyoming(options);
  try {
    await assert.rejects(
      transcribePcm(
        Buffer.from([1, 0, 2, 0]),
        { rate: 16_000, width: 2, channels: 1 },
        endpointFromEnv("environment", { PI_ROAM_WHISPER_URI: server.uri }),
      ),
      expected,
    );
  } finally {
    await server.close();
  }
}

it("encodes exact Wyoming wire bytes", () => {
  const payload = Buffer.from([0, 255, 10]);
  assert.deepEqual(
    encodeEvent("audio-chunk", { x: 1 }, payload),
    Buffer.concat([
      Buffer.from(
        '{"type":"audio-chunk","version":"1.12.0","data_length":7,"payload_length":3}\n{"x":1}',
        "utf8",
      ),
      payload,
    ]),
  );
  assert.equal(
    encodeEvent("audio-stop").toString("utf8"),
    '{"type":"audio-stop","version":"1.12.0"}\n',
  );
});

it("parses fragmented Wyoming frames in order", async () => {
  const socket = new Socket();
  const reader = new EventReader(socket);
  const signal = AbortSignal.timeout(1_000);
  const bytes = Buffer.concat([
    encodeEvent("transcript-chunk", { text: "Never" }, Buffer.from([1, 2])),
    encodeEvent("transcript", { text: "Never mind.", language: "en" }),
  ]);
  try {
    socket.emit("data", bytes.subarray(0, 7));
    socket.emit("data", bytes.subarray(7));
    assert.deepEqual(await reader.read(signal), {
      type: "transcript-chunk",
      data: { text: "Never" },
      payload: Buffer.from([1, 2]),
    });
    assert.deepEqual(await reader.read(signal), {
      type: "transcript",
      data: { text: "Never mind.", language: "en" },
      payload: undefined,
    });
  } finally {
    socket.destroy();
  }
});

it("parses data and payload one byte at a time", async () => {
  const socket = new Socket();
  const reader = new EventReader(socket);
  const bytes = encodeEvent(
    "audio-chunk",
    { rate: 16_000, width: 2, channels: 1 },
    Buffer.from([1, 2, 3, 4]),
  );
  try {
    for (let index = 0; index < bytes.length; index += 1) {
      socket.emit("data", bytes.subarray(index, index + 1));
    }
    assert.deepEqual(await reader.read(AbortSignal.timeout(1_000)), {
      type: "audio-chunk",
      data: { rate: 16_000, width: 2, channels: 1 },
      payload: Buffer.from([1, 2, 3, 4]),
    });
  } finally {
    socket.destroy();
  }
});

it("rejects an unterminated header over 64 KiB", async () => {
  const socket = new Socket();
  const reader = new EventReader(socket);
  socket.emit("data", Buffer.alloc(64 * 1024 + 1, 120));
  await assert.rejects(
    reader.read(AbortSignal.timeout(1_000)),
    /header exceeds 64 KiB/,
  );
  assert.equal(socket.destroyed, true);
});

it("rejects a terminated header over 64 KiB", async () => {
  const socket = new Socket();
  const reader = new EventReader(socket);
  socket.emit(
    "data",
    Buffer.concat([Buffer.alloc(64 * 1024 + 1, 120), Buffer.from("\n")]),
  );
  await assert.rejects(
    reader.read(AbortSignal.timeout(1_000)),
    /header exceeds 64 KiB/,
  );
  assert.equal(socket.destroyed, true);
});

it("uses the local endpoint by default and validates custom endpoint settings", () => {
  assert.deepEqual(endpointFromEnv("environment", {}), {
    host: "127.0.0.1",
    port: 10_300,
    model: "auto",
    language: "en",
  });
  assert.deepEqual(
    endpointFromEnv("environment", {
      PI_ROAM_WHISPER_URI: "tcp://localhost:11000",
      PI_ROAM_WHISPER_LANGUAGE: "",
    }),
    {
      host: "localhost",
      port: 11_000,
      model: "auto",
      language: undefined,
    },
  );
  assert.throws(
    () =>
      endpointFromEnv("environment", {
        PI_ROAM_WHISPER_URI: "http://127.0.0.1:10300",
      }),
    /tcp:/,
  );
  assert.throws(
    () => endpointFromEnv("environment", { PI_ROAM_WHISPER_URI: "not a url" }),
    /PI_ROAM_WHISPER_URI/,
  );
  assert.throws(
    () => endpointFromEnv("environment", { PI_ROAM_WHISPER_MODEL: "" }),
    /PI_ROAM_WHISPER_MODEL must not be empty/,
  );
  assert.throws(
    () =>
      endpointFromEnv("environment", {
        PI_ROAM_WHISPER_MODEL: "x".repeat(201),
      }),
    /PI_ROAM_WHISPER_MODEL must be at most 200 characters/,
  );
  assert.throws(
    () =>
      endpointFromEnv("environment", {
        PI_ROAM_WHISPER_LANGUAGE: "x".repeat(36),
      }),
    /PI_ROAM_WHISPER_LANGUAGE must be at most 35 characters/,
  );
});

it("sends PCM in Wyoming frames and reads a fragmented final transcript", async () => {
  const server = await startFakeWyoming();
  try {
    const pcm = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0, 5, 0]);
    const result = await transcribePcm(
      pcm,
      { rate: 16_000, width: 2, channels: 1 },
      endpointFromEnv("environment", { PI_ROAM_WHISPER_URI: server.uri }),
    );
    assert.deepEqual(result, { text: "Never mind.", language: "en" });
    assert.deepEqual(
      server.events.map((event) => event.type),
      ["transcribe", "audio-start", "audio-chunk", "audio-stop"],
    );
    assert.equal(server.events[0]?.data.name, "auto");
    assert.equal(server.events[0]?.data.language, "en");
    assert.deepEqual(server.events[1]?.data, {
      rate: 16_000,
      width: 2,
      channels: 1,
      timestamp: 0,
    });
    assert.deepEqual(server.pcm(), pcm);
  } finally {
    await server.close();
  }
});

it("rejects partial streamed text when the final transcript is missing", async () => {
  const server = await startFakeWyoming({ missingFinal: true });
  try {
    await assert.rejects(
      transcribePcm(
        Buffer.from([1, 0, 2, 0]),
        { rate: 16_000, width: 2, channels: 1 },
        endpointFromEnv("environment", { PI_ROAM_WHISPER_URI: server.uri }),
      ),
      /Wyoming server ended without a final transcript; retry dictation/,
    );
  } finally {
    await server.close();
  }
});

it("rejects a final transcript event without text", async () => {
  await assertTranscriptionRejects(
    { finalData: { language: "en" } },
    /final transcript without text; retry dictation/,
  );
});

it("rejects a final transcript event with non-string text", async () => {
  await assertTranscriptionRejects(
    { finalData: { text: 42, language: "en" } },
    /final transcript without text; retry dictation/,
  );
});

it("rejects a blank Wyoming error with the fallback message", async () => {
  await assertTranscriptionRejects(
    { errorText: "" },
    /Wyoming server returned an error/,
  );
});

it("rejects a whitespace-only Wyoming error with the fallback message", async () => {
  await assertTranscriptionRejects(
    { errorText: " \n\t" },
    /Wyoming server returned an error/,
  );
});

it("normalizes IPv6 literals for parsing and connection", async (t) => {
  assert.equal(
    endpointFromEnv("environment", { PI_ROAM_WHISPER_URI: "tcp://[::1]:10300" })
      .host,
    "::1",
  );
  const server = await startFakeWyoming({ host: "::1" }).catch(
    (error: NodeJS.ErrnoException) => {
      if (
        ["EAFNOSUPPORT", "EADDRNOTAVAIL", "ENOTFOUND"].includes(
          error.code ?? "",
        )
      ) {
        return undefined;
      }
      throw error;
    },
  );
  if (server === undefined) {
    t.skip("IPv6 loopback is unavailable");
    return;
  }
  try {
    const result = await transcribePcm(
      Buffer.from([1, 0, 2, 0]),
      { rate: 16_000, width: 2, channels: 1 },
      endpointFromEnv("environment", { PI_ROAM_WHISPER_URI: server.uri }),
    );
    assert.equal(result.text, "Never mind.");
  } finally {
    await server.close();
  }
});

it("aborts a transcription when the caller cancels", async () => {
  const server = await startFakeWyoming({ transcript: false });
  try {
    const controller = new AbortController();
    const pending = transcribePcm(
      Buffer.from([1, 0, 2, 0]),
      { rate: 16_000, width: 2, channels: 1 },
      endpointFromEnv("environment", { PI_ROAM_WHISPER_URI: server.uri }),
      controller.signal,
    );
    setTimeout(() => controller.abort(new Error("cancelled by test")), 20);
    await assert.rejects(pending, /cancelled by test/);
  } finally {
    await server.close();
  }
});
