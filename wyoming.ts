// Batch PCM transcription over Wyoming. Shared endpoint parsing lives in endpoint-uri.ts.
import { once } from "node:events";
import { createConnection } from "node:net";

import type { WyomingEndpoint } from "./endpoint-uri.ts";
import { encodeEvent, EventReader } from "./wyoming-protocol.ts";

export type PcmFormat = {
  readonly rate: number;
  readonly width: number;
  readonly channels: number;
};

export type Transcript = {
  readonly text: string;
  readonly language: string | undefined;
};

const TRANSCRIPTION_TIMEOUT_MS = 120_000;
const SAMPLES_PER_CHUNK = 4_096;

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
    if (endpoint.language !== undefined) {
      request.language = endpoint.language;
    }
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
      // eslint-disable-next-line no-await-in-loop -- PCM chunks and timestamps are written in order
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
    let final: Transcript | undefined;
    for (;;) {
      // eslint-disable-next-line no-await-in-loop -- events are handled in order until the final transcript
      const event = await client.read(signal);
      if (event.type === "error") {
        throw new Error(
          typeof event.data.text === "string" && event.data.text.trim() !== ""
            ? event.data.text
            : "Wyoming server returned an error",
        );
      }
      if (event.type === "transcript-start") {
        streaming = true;
        continue;
      }
      if (event.type === "transcript-chunk") {
        continue;
      }
      if (event.type === "transcript") {
        if (typeof event.data.text !== "string") {
          throw new Error(
            "Wyoming server returned a final transcript without text; retry dictation",
          );
        }
        final = {
          text: event.data.text,
          language:
            typeof event.data.language === "string"
              ? event.data.language
              : undefined,
        };
        if (!streaming) {
          return final;
        }
        continue;
      }
      if (event.type === "transcript-stop") {
        if (final === undefined) {
          throw new Error(
            "Wyoming server ended without a final transcript; retry dictation",
          );
        }
        return final;
      }
    }
  } finally {
    socket.destroy();
  }
}
