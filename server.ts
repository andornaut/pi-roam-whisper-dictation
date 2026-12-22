// The seeded dictation service on the server. Uploads live only in this facet's memory: audio and transcripts are
// never written to Pi Roam's stores or logs. The endpoint is owner-controlled environment, not editable by page users.
// Wyoming connections use the configured endpoint, which is loopback by default.
import { randomUUID } from "node:crypto";
import { defineFacet, invalid } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { MAX_AUDIO_BYTES, MAX_CHUNK_BYTES, WhisperKind } from "./contract.ts";
import { endpointFromEnv, type PcmFormat, transcribePcm } from "./wyoming.ts";

type Upload = {
	readonly format: PcmFormat;
	readonly bytes: number;
	readonly chunks: Buffer[];
	received: number;
	readonly created: number;
	active: AbortController | undefined;
};

const UPLOAD_LIFETIME_MS = 10 * 60_000;
const MAX_UPLOADS = 4;

function decodeChunk(text: string): Buffer {
	if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) {
		throw invalid("args", "whisper-dictation: a chunk is not canonical base64");
	}
	const decoded = Buffer.from(text, "base64");
	if (decoded.length === 0 || decoded.length > MAX_CHUNK_BYTES || decoded.toString("base64") !== text) {
		throw invalid("args", "whisper-dictation: a chunk has invalid base64 or size");
	}
	return decoded;
}

export default defineFacet((host) => {
	const endpoint = endpointFromEnv(process.env);
	const uploads = new Map<string, Upload>();

	const prune = () => {
		const oldest = Date.now() - UPLOAD_LIFETIME_MS;
		for (const [id, upload] of uploads) {
			if (upload.active === undefined && upload.created < oldest) uploads.delete(id);
		}
	};
	const get = (id: string): Upload => {
		const upload = uploads.get(id);
		if (upload === undefined) throw invalid("args", "whisper-dictation: unknown or expired upload");
		return upload;
	};

	thingServer(host, WhisperKind, {
		implement: () => ({
			begin: async ({ rate, width, channels, bytes }) => {
				prune();
				if (rate !== 16_000 || width !== 2 || channels !== 1) {
					throw invalid("args", "whisper-dictation: audio must be 16 kHz, 16-bit, mono PCM");
				}
				if (bytes % (width * channels) !== 0) {
					throw invalid("args", "whisper-dictation: PCM byte length is not a whole number of frames");
				}
				if (uploads.size >= MAX_UPLOADS) {
					throw invalid("args", "whisper-dictation: too many uploads are active; cancel one and retry");
				}
				const id = randomUUID();
				uploads.set(id, {
					format: { rate, width, channels },
					bytes,
					chunks: [],
					received: 0,
					created: Date.now(),
					active: undefined,
				});
				return { upload: id };
			},
			append: async ({ upload: id, offset, audio }) => {
				const upload = get(id);
				if (upload.active !== undefined)
					throw invalid("args", "whisper-dictation: this upload is already transcribing");
				if (offset !== upload.received) throw invalid("args", "whisper-dictation: PCM chunks must arrive in order");
				const decoded = decodeChunk(audio);
				if (upload.received + decoded.length > upload.bytes || upload.received + decoded.length > MAX_AUDIO_BYTES) {
					throw invalid("args", "whisper-dictation: chunks exceed the declared recording length");
				}
				upload.chunks.push(decoded);
				upload.received += decoded.length;
				return null;
			},
			finish: async ({ upload: id }, ctx) => {
				const upload = get(id);
				if (upload.active !== undefined)
					throw invalid("args", "whisper-dictation: this upload is already transcribing");
				if (upload.received !== upload.bytes)
					throw invalid("args", "whisper-dictation: the recording is incomplete");
				const active = new AbortController();
				upload.active = active;
				const signals = [active.signal, ...(ctx.abortSignal === undefined ? [] : [ctx.abortSignal])];
				const signal = signals.length === 1 ? (signals[0] ?? active.signal) : AbortSignal.any(signals);
				try {
					return await transcribePcm(Buffer.concat(upload.chunks, upload.bytes), upload.format, endpoint, signal);
				} finally {
					if (uploads.get(id) === upload) uploads.delete(id);
				}
			},
			cancel: async ({ upload: id }) => {
				const upload = uploads.get(id);
				if (upload === undefined) return null;
				upload.active?.abort(new Error("Dictation was cancelled"));
				uploads.delete(id);
				return null;
			},
		}),
	});
});
