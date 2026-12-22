// A small Wyoming TCP client for batch PCM transcription. Wyoming frames are newline-delimited JSON headers,
// optional JSON data of `data_length` bytes, and an optional binary payload of `payload_length` bytes.
import { once } from "node:events";
import { createConnection, type Socket } from "node:net";

export type PcmFormat = {
	readonly rate: number;
	readonly width: number;
	readonly channels: number;
};

export type WyomingEndpoint = {
	readonly host: string;
	readonly port: number;
	readonly model: string;
	readonly language: string | undefined;
};

export type Transcript = {
	readonly text: string;
	readonly language: string | undefined;
};

type WyomingEvent = {
	readonly type: string;
	readonly data: Record<string, unknown>;
	readonly payload: Buffer | undefined;
};

const PROTOCOL_VERSION = "1.12.0";
const MAX_DATA_BYTES = 1_048_576;
const MAX_PAYLOAD_BYTES = 33_554_432;
const TRANSCRIPTION_TIMEOUT_MS = 120_000;
const SAMPLES_PER_CHUNK = 4_096;

/** The owner-controlled endpoint. The default matches the local Wyoming Faster Whisper server. */
export function endpointFromEnv(env: Record<string, string | undefined>): WyomingEndpoint {
	const uri = new URL(env.PI_ROAM_WHISPER_URI ?? "tcp://127.0.0.1:10300");
	if (
		uri.protocol !== "tcp:" ||
		uri.username !== "" ||
		uri.password !== "" ||
		!["", "/"].includes(uri.pathname) ||
		uri.search !== "" ||
		uri.hash !== ""
	) {
		throw new Error("PI_ROAM_WHISPER_URI must be a tcp://host:port URI without credentials, path, query or fragment");
	}
	const port = uri.port === "" ? 10_300 : Number(uri.port);
	if (!Number.isInteger(port) || port < 1 || port > 65_535 || uri.hostname === "") {
		throw new Error("PI_ROAM_WHISPER_URI must name a host and a valid TCP port");
	}
	const model = env.PI_ROAM_WHISPER_MODEL ?? "auto";
	const language = env.PI_ROAM_WHISPER_LANGUAGE ?? "en";
	if (model.length === 0 || model.length > 200 || language.length > 35) {
		throw new Error("PI_ROAM_WHISPER_MODEL or PI_ROAM_WHISPER_LANGUAGE is invalid");
	}
	return { host: uri.hostname, port, model, language: language === "" ? undefined : language };
}

/** Encodes one Wyoming event, including its data and binary payload in the same write. */
function encodeEvent(type: string, data: Record<string, unknown> = {}, payload?: Buffer): Buffer {
	const dataBytes = Object.keys(data).length === 0 ? undefined : Buffer.from(JSON.stringify(data), "utf8");
	const header: Record<string, unknown> = { type, version: PROTOCOL_VERSION };
	if (dataBytes !== undefined) header.data_length = dataBytes.length;
	if (payload !== undefined && payload.length > 0) header.payload_length = payload.length;
	return Buffer.concat([
		Buffer.from(`${JSON.stringify(header)}\n`, "utf8"),
		...(dataBytes === undefined ? [] : [dataBytes]),
		...(payload === undefined ? [] : [payload]),
	]);
}

function abortReason(signal: AbortSignal): Error {
	return signal.reason instanceof Error ? signal.reason : new Error("Whisper transcription was cancelled");
}

/** A socket's parsed events. One reader is supported, which is all batch transcription needs. */
class EventReader {
	private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
	private readonly events: WyomingEvent[] = [];
	private wake: (() => void) | undefined;
	private failure: Error | undefined;
	private closed = false;
	private readonly socket: Socket;

	constructor(socket: Socket) {
		this.socket = socket;
		socket.on("data", (chunk: Buffer) => this.onData(chunk));
		socket.on("error", (error) => this.fail(error));
		socket.on("close", () => {
			this.closed = true;
			this.notify();
		});
	}

	private notify(): void {
		const wake = this.wake;
		this.wake = undefined;
		wake?.();
	}

	private fail(error: Error): void {
		this.failure = error;
		this.notify();
	}

	private onData(chunk: Buffer): void {
		this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
		try {
			while (this.parseOne()) this.notify();
		} catch (error) {
			this.fail(error instanceof Error ? error : new Error(String(error)));
			this.socket.destroy();
		}
	}

	/** Parses one complete frame, returning false when more bytes are needed. */
	private parseOne(): boolean {
		const newline = this.buffer.indexOf(0x0a);
		if (newline < 0) return false;
		const header = JSON.parse(this.buffer.subarray(0, newline).toString("utf8")) as Record<string, unknown>;
		if (typeof header.type !== "string") throw new Error("Wyoming event has no type");
		const dataLength = lengthOf(header.data_length, MAX_DATA_BYTES, "data_length");
		const payloadLength = lengthOf(header.payload_length, MAX_PAYLOAD_BYTES, "payload_length");
		const frameBytes = newline + 1 + dataLength + payloadLength;
		if (this.buffer.length < frameBytes) return false;

		let data = (header.data ?? {}) as Record<string, unknown>;
		if (dataLength > 0) {
			const start = newline + 1;
			const extra = JSON.parse(this.buffer.subarray(start, start + dataLength).toString("utf8")) as Record<
				string,
				unknown
			>;
			data = { ...data, ...extra };
		}
		const payloadStart = newline + 1 + dataLength;
		const payload =
			payloadLength === 0
				? undefined
				: Buffer.from(this.buffer.subarray(payloadStart, payloadStart + payloadLength));
		this.events.push({ type: header.type, data, payload });
		this.buffer = this.buffer.subarray(frameBytes);
		return true;
	}

	async read(signal: AbortSignal): Promise<WyomingEvent> {
		for (;;) {
			if (signal.aborted) throw abortReason(signal);
			const event = this.events.shift();
			if (event !== undefined) return event;
			if (this.failure !== undefined) throw this.failure;
			if (this.closed) throw new Error("Wyoming server disconnected before returning a transcript");
			await new Promise<void>((resolve, reject) => {
				const abort = () => {
					this.wake = undefined;
					reject(abortReason(signal));
				};
				this.wake = () => {
					this.wake = undefined;
					signal.removeEventListener("abort", abort);
					resolve();
				};
				if (signal.aborted) return abort();
				signal.addEventListener("abort", abort, { once: true });
			});
		}
	}

	async write(bytes: Buffer, signal: AbortSignal): Promise<void> {
		if (this.socket.destroyed) throw new Error("Wyoming socket is closed");
		await new Promise<void>((resolve, reject) => {
			const abort = () => reject(abortReason(signal));
			if (signal.aborted) return abort();
			signal.addEventListener("abort", abort, { once: true });
			this.socket.write(bytes, (error) => {
				signal.removeEventListener("abort", abort);
				if (error) reject(error);
				else resolve();
			});
		});
	}
}

function lengthOf(value: unknown, maximum: number, field: string): number {
	if (value === undefined) return 0;
	if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > maximum) {
		throw new Error(`Wyoming event has invalid ${field}`);
	}
	return value;
}

/** Transcribes raw PCM and returns the final transcript. The socket is always closed. */
export async function transcribePcm(
	pcm: Buffer,
	format: PcmFormat,
	endpoint: WyomingEndpoint,
	external?: AbortSignal,
): Promise<Transcript> {
	const timeout = AbortSignal.timeout(TRANSCRIPTION_TIMEOUT_MS);
	const signal = external === undefined ? timeout : AbortSignal.any([external, timeout]);
	const socket = createConnection({ host: endpoint.host, port: endpoint.port });
	try {
		await once(socket, "connect", { signal });
		const client = new EventReader(socket);
		const request: Record<string, unknown> = { name: endpoint.model };
		if (endpoint.language !== undefined) request.language = endpoint.language;
		await client.write(encodeEvent("transcribe", request), signal);
		await client.write(encodeEvent("audio-start", { ...format, timestamp: 0 }), signal);

		const frameBytes = format.width * format.channels;
		const chunkBytes = SAMPLES_PER_CHUNK * frameBytes;
		let samples = 0;
		for (let offset = 0; offset < pcm.length; offset += chunkBytes) {
			const payload = pcm.subarray(offset, Math.min(offset + chunkBytes, pcm.length));
			const timestamp = Math.floor((samples * 1_000) / format.rate);
			await client.write(encodeEvent("audio-chunk", { ...format, timestamp }, payload), signal);
			samples += payload.length / frameBytes;
		}
		await client.write(encodeEvent("audio-stop", { timestamp: Math.floor((samples * 1_000) / format.rate) }), signal);

		let streaming = false;
		let streamedText = "";
		let final: Transcript | undefined;
		for (;;) {
			const event = await client.read(signal);
			if (event.type === "error") {
				throw new Error(typeof event.data.text === "string" ? event.data.text : "Wyoming server returned an error");
			}
			if (event.type === "transcript-start") {
				streaming = true;
				continue;
			}
			if (event.type === "transcript-chunk") {
				streamedText = typeof event.data.text === "string" ? event.data.text : "";
				continue;
			}
			if (event.type === "transcript") {
				final = {
					text: typeof event.data.text === "string" ? event.data.text : "",
					language: typeof event.data.language === "string" ? event.data.language : undefined,
				};
				if (!streaming) return final;
				continue;
			}
			if (event.type === "transcript-stop") {
				return final ?? { text: streamedText, language: undefined };
			}
		}
	} finally {
		socket.destroy();
	}
}
