// Endpoint parsing and batch PCM transcription over Wyoming.
import { once } from "node:events";
import { createConnection } from "node:net";
import { EventReader, encodeEvent } from "./wyoming-protocol.ts";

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

const TRANSCRIPTION_TIMEOUT_MS = 120_000;
const SAMPLES_PER_CHUNK = 4_096;

/** The owner-controlled endpoint. The default matches the local Wyoming Faster Whisper server. */
export function endpointFromEnv(
  env: Record<string, string | undefined>,
): WyomingEndpoint {
  let uri: URL;
  try {
    uri = new URL(env.PI_ROAM_WHISPER_URI ?? "tcp://127.0.0.1:10300");
  } catch (cause) {
    throw new Error("PI_ROAM_WHISPER_URI is not a valid URL", { cause });
  }
  if (
    uri.protocol !== "tcp:" ||
    uri.username !== "" ||
    uri.password !== "" ||
    !["", "/"].includes(uri.pathname) ||
    uri.search !== "" ||
    uri.hash !== ""
  ) {
    throw new Error(
      "PI_ROAM_WHISPER_URI must use tcp://host[:port][/] without credentials, query or fragment",
    );
  }
  const port = uri.port === "" ? 10_300 : Number(uri.port);
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535 ||
    uri.hostname === ""
  ) {
    throw new Error(
      "PI_ROAM_WHISPER_URI must name a host and a valid TCP port",
    );
  }
  const model = env.PI_ROAM_WHISPER_MODEL ?? "auto";
  const language = env.PI_ROAM_WHISPER_LANGUAGE ?? "en";
  if (model.length === 0)
    throw new Error("PI_ROAM_WHISPER_MODEL must not be empty");
  if (model.length > 200)
    throw new Error("PI_ROAM_WHISPER_MODEL must be at most 200 characters");
  if (language.length > 35)
    throw new Error("PI_ROAM_WHISPER_LANGUAGE must be at most 35 characters");
  const hostname = uri.hostname;
  const host =
    hostname.startsWith("[") && hostname.endsWith("]")
      ? hostname.slice(1, -1)
      : hostname;
  if (host === "")
    throw new Error(
      "PI_ROAM_WHISPER_URI must name a host and a valid TCP port",
    );
  return {
    host,
    port,
    model,
    language: language === "" ? undefined : language,
  };
}

/** Transcribes raw PCM and returns the final transcript. The socket is always closed. */
export async function transcribePcm(
  pcm: Buffer,
  format: PcmFormat,
  endpoint: WyomingEndpoint,
  external?: AbortSignal,
): Promise<Transcript> {
  const timeout = AbortSignal.timeout(TRANSCRIPTION_TIMEOUT_MS);
  const signal =
    external === undefined ? timeout : AbortSignal.any([external, timeout]);
  const socket = createConnection({ host: endpoint.host, port: endpoint.port });
  try {
    await once(socket, "connect", { signal });
    const client = new EventReader(socket);
    const request: Record<string, unknown> = { name: endpoint.model };
    if (endpoint.language !== undefined) request.language = endpoint.language;
    await client.write(encodeEvent("transcribe", request), signal);
    await client.write(
      encodeEvent("audio-start", { ...format, timestamp: 0 }),
      signal,
    );

    const frameBytes = format.width * format.channels;
    const chunkBytes = SAMPLES_PER_CHUNK * frameBytes;
    let samples = 0;
    for (let offset = 0; offset < pcm.length; offset += chunkBytes) {
      const payload = pcm.subarray(
        offset,
        Math.min(offset + chunkBytes, pcm.length),
      );
      const timestamp = Math.floor((samples * 1_000) / format.rate);
      await client.write(
        encodeEvent("audio-chunk", { ...format, timestamp }, payload),
        signal,
      );
      samples += payload.length / frameBytes;
    }
    await client.write(
      encodeEvent("audio-stop", {
        timestamp: Math.floor((samples * 1_000) / format.rate),
      }),
      signal,
    );

    let streaming = false;
    let streamedText = "";
    let final: Transcript | undefined;
    for (;;) {
      const event = await client.read(signal);
      if (event.type === "error") {
        throw new Error(
          typeof event.data.text === "string"
            ? event.data.text
            : "Wyoming server returned an error",
        );
      }
      if (event.type === "transcript-start") {
        streaming = true;
        continue;
      }
      if (event.type === "transcript-chunk") {
        streamedText =
          typeof event.data.text === "string" ? event.data.text : "";
        continue;
      }
      if (event.type === "transcript") {
        final = {
          text: typeof event.data.text === "string" ? event.data.text : "",
          language:
            typeof event.data.language === "string"
              ? event.data.language
              : undefined,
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
