import assert from "node:assert/strict";
import { it } from "node:test";
import { endpointFromEnv, transcribePcm } from "../wyoming.ts";
import { startFakeWyoming } from "./fake-wyoming.ts";

it("uses the local endpoint by default and validates custom endpoint settings", () => {
	assert.deepEqual(endpointFromEnv({}), {
		host: "127.0.0.1",
		port: 10_300,
		model: "auto",
		language: "en",
	});
	assert.deepEqual(endpointFromEnv({ PI_ROAM_WHISPER_URI: "tcp://localhost:11000", PI_ROAM_WHISPER_LANGUAGE: "" }), {
		host: "localhost",
		port: 11_000,
		model: "auto",
		language: undefined,
	});
	assert.throws(() => endpointFromEnv({ PI_ROAM_WHISPER_URI: "http://127.0.0.1:10300" }), /tcp:/);
});

it("sends PCM in Wyoming frames and reads a fragmented final transcript", async () => {
	const server = await startFakeWyoming();
	try {
		const pcm = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0, 5, 0]);
		const result = await transcribePcm(
			pcm,
			{ rate: 16_000, width: 2, channels: 1 },
			endpointFromEnv({ PI_ROAM_WHISPER_URI: server.uri }),
		);
		assert.deepEqual(result, { text: "Never mind.", language: "en" });
		assert.deepEqual(
			server.events.map((event) => event.type),
			["transcribe", "audio-start", "audio-chunk", "audio-stop"],
		);
		assert.equal(server.events[0]?.data.name, "auto");
		assert.equal(server.events[0]?.data.language, "en");
		assert.deepEqual(server.events[1]?.data, { rate: 16_000, width: 2, channels: 1, timestamp: 0 });
		assert.deepEqual(server.pcm(), pcm);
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
			endpointFromEnv({ PI_ROAM_WHISPER_URI: server.uri }),
			controller.signal,
		);
		setTimeout(() => controller.abort(new Error("cancelled by test")), 20);
		await assert.rejects(pending, /cancelled by test/);
	} finally {
		await server.close();
	}
});
