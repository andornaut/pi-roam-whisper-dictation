// The dictation button on page stand-ins: microphone start/stop, PCM upload, transcript insertion, and cancellation.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { WhisperKind } from "../contract.ts";
import dictationWeb, { Dictate } from "../web.tsx";

const pi = ids.workspace("pi");
const service = ids.thing("whisper", WhisperKind);

type Call = { readonly method: string; readonly args: Record<string, unknown> };
const calls: Call[] = [];
let trackStops = 0;
let permissionCalls = 0;
let deferMicrophone = false;
let releaseMicrophone: (() => void) | undefined;

function microphoneStream(): MediaStream {
	return {
		getTracks: () => [
			{
				stop: () => {
					trackStops += 1;
				},
			},
		],
	} as unknown as MediaStream;
}

class FakeMediaRecorder {
	static isTypeSupported() {
		return true;
	}
	state: "inactive" | "recording" | "paused" = "inactive";
	readonly mimeType = "audio/webm;codecs=opus";
	private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

	addEventListener(type: string, listener: (event: unknown) => void) {
		const listeners = this.listeners.get(type) ?? new Set<(event: unknown) => void>();
		listeners.add(listener);
		this.listeners.set(type, listeners);
	}
	start() {
		this.state = "recording";
	}
	stop() {
		this.state = "inactive";
		this.emit("dataavailable", { data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: this.mimeType }) });
		this.emit("stop", {});
	}
	private emit(type: string, event: unknown) {
		for (const listener of this.listeners.get(type) ?? []) listener(event);
	}
}

class FakeAudioContext {
	async decodeAudioData(): Promise<AudioBuffer> {
		return { duration: 0.000125, length: 2 } as AudioBuffer;
	}
	async close() {}
}

class FakeOfflineAudioContext {
	readonly destination = {};
	createBufferSource() {
		return { buffer: null, connect() {}, start() {} };
	}
	async startRendering(): Promise<AudioBuffer> {
		return { length: 2, getChannelData: () => new Float32Array([0, 1]) } as unknown as AudioBuffer;
	}
}

const oldRecorder = window.MediaRecorder;
const oldAudioContext = window.AudioContext;
const oldOfflineContext = window.OfflineAudioContext;
const oldMediaDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");

let page: PageStandIns;
let inserted: string[];
let focused: number;

beforeEach(async () => {
	calls.length = 0;
	trackStops = 0;
	permissionCalls = 0;
	deferMicrophone = false;
	releaseMicrophone = undefined;
	inserted = [];
	focused = 0;
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: service, kind: WhisperKind.name, name: "Whisper dictation", ticks: ["use"] }],
			},
			serve: [
				standIn(WhisperKind, () => ({
					begin: async (args: Record<string, unknown>) => {
						calls.push({ method: "begin", args });
						return { upload: "upload-1" };
					},
					append: async (args: Record<string, unknown>) => {
						calls.push({ method: "append", args });
						return null;
					},
					finish: async (args: Record<string, unknown>) => {
						calls.push({ method: "finish", args });
						return { text: "Never mind.", language: "en" };
					},
					cancel: async (args: Record<string, unknown>) => {
						calls.push({ method: "cancel", args });
						return null;
					},
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "andornaut.whisper-dictation", facet: dictationWeb }],
			address: `/w/${pi}`,
		},
		context,
	);
	Object.assign(globalThis, { MediaRecorder: FakeMediaRecorder });
	Object.assign(window, {
		MediaRecorder: FakeMediaRecorder,
		AudioContext: FakeAudioContext,
		OfflineAudioContext: FakeOfflineAudioContext,
	});
	Object.defineProperty(navigator, "mediaDevices", {
		configurable: true,
		value: {
			getUserMedia: () => {
				permissionCalls += 1;
				if (!deferMicrophone) return Promise.resolve(microphoneStream());
				return new Promise<MediaStream>((resolve) => {
					releaseMicrophone = () => resolve(microphoneStream());
				});
			},
		},
	});
	page.render(
		<Dictate
			where={{ workspace: pi }}
			insert={(value) => inserted.push(value as string)}
			focus={() => {
				focused += 1;
			}}
		/>,
	);
});

afterEach(() => {
	page.close(context);
	Object.assign(globalThis, { MediaRecorder: oldRecorder });
	Object.assign(window, {
		MediaRecorder: oldRecorder,
		AudioContext: oldAudioContext,
		OfflineAudioContext: oldOfflineContext,
	});
	if (oldMediaDevices) Object.defineProperty(navigator, "mediaDevices", oldMediaDevices);
	else delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
});

async function startDictation() {
	const start = await page.screen.findByRole("button", { name: "Dictate with Whisper" });
	await waitFor(() => assert.equal((start as HTMLButtonElement).disabled, false));
	await page.user.click(start);
}

it("records, uploads PCM, and inserts the transcript without sending it", async () => {
	await startDictation();
	const stop = await page.screen.findByRole("button", { name: "Stop and transcribe" });
	await page.user.click(stop);
	await page.user.click(stop);
	await waitFor(() => assert.deepEqual(inserted, ["Never mind. "]));
	assert.deepEqual(
		calls.map((call) => call.method),
		["begin", "append", "finish"],
	);
	assert.deepEqual(calls[0]?.args, { rate: 16_000, width: 2, channels: 1, bytes: 4 });
	const appended = calls[1]?.args.audio as string;
	assert.deepEqual(Buffer.from(appended, "base64"), Buffer.from([0, 0, 255, 127]));
	assert.equal(trackStops, 1);
	assert.equal(focused, 1);
	assert.deepEqual(page.errors, []);
});

it("cancels recording without transcribing", async () => {
	await startDictation();
	await page.user.click(await page.screen.findByRole("button", { name: "Cancel dictation" }));
	await page.screen.findByRole("button", { name: "Dictate with Whisper" });
	assert.equal(
		calls.some((call) => call.method === "finish"),
		false,
	);
	assert.equal(trackStops, 1);
	assert.deepEqual(inserted, []);
});

it("ignores a duplicate start while microphone permission is pending", async () => {
	deferMicrophone = true;
	const start = await page.screen.findByRole("button", { name: "Dictate with Whisper" });
	await waitFor(() => assert.equal((start as HTMLButtonElement).disabled, false));
	await page.user.click(start);
	await page.user.click(start);
	assert.equal(permissionCalls, 1);
	releaseMicrophone?.();
	await page.screen.findByRole("button", { name: "Stop and transcribe" });
	await page.user.click(await page.screen.findByRole("button", { name: "Cancel dictation" }));
});
