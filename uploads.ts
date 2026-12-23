// In-memory upload lifecycle and validation, independent of Pi Roam's facet wiring. Audio and transcripts are never
// written to stores or logs. The endpoint and transcription effect stay at this ownership boundary.
import { randomUUID } from "node:crypto";

import { invalid, type Static } from "@earendil-works/pi-roam/v1";

import {
  type AppendChunk,
  type BeginUpload,
  MAX_AUDIO_BYTES,
  MAX_CHUNK_BYTES,
  type UploadId,
} from "./contract.ts";
import {
  type PcmFormat,
  transcribePcm,
  type Transcript,
  type WyomingEndpoint,
} from "./wyoming.ts";

type Upload = {
  readonly format: PcmFormat;
  readonly endpoint: WyomingEndpoint;
  readonly bytes: number;
  readonly chunks: Buffer[];
  received: number;
  readonly created: number;
  active: AbortController | undefined;
};

export type UploadStoreOptions = {
  readonly now?: () => number;
  readonly makeId?: () => string;
};

const UPLOAD_LIFETIME_MS = 10 * 60_000;
const MAX_UPLOADS = 4;

function decodeChunk(text: string): Buffer {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) {
    throw invalid("args", "whisper-dictation: a chunk is not canonical base64");
  }
  const decoded = Buffer.from(text, "base64");
  if (
    decoded.length === 0 ||
    decoded.length > MAX_CHUNK_BYTES ||
    decoded.toString("base64") !== text
  ) {
    throw invalid(
      "args",
      "whisper-dictation: a chunk has invalid base64 or size",
    );
  }
  return decoded;
}

/** Owns the bounded upload sessions and their validation, expiry and cancellation. */
export class UploadStore {
  private readonly uploads = new Map<string, Upload>();
  private readonly now: () => number;
  private readonly makeId: () => string;

  constructor(options: UploadStoreOptions = {}) {
    this.now = options.now ?? Date.now;
    this.makeId = options.makeId ?? randomUUID;
  }

  private prune(): void {
    const oldest = this.now() - UPLOAD_LIFETIME_MS;
    for (const [id, upload] of this.uploads) {
      if (upload.active === undefined && upload.created < oldest) {
        this.uploads.delete(id);
      }
    }
  }

  private get(id: string): Upload {
    const upload = this.uploads.get(id);
    if (upload === undefined) {
      throw invalid("args", "whisper-dictation: unknown or expired upload");
    }
    return upload;
  }

  begin(
    { bytes, channels, rate, width }: Static<typeof BeginUpload>,
    endpoint: WyomingEndpoint,
  ): {
    upload: string;
  } {
    this.prune();
    if (rate !== 16_000 || width !== 2 || channels !== 1) {
      throw invalid(
        "args",
        "whisper-dictation: audio must be 16 kHz, 16-bit, mono PCM",
      );
    }
    if (bytes % (width * channels) !== 0) {
      throw invalid(
        "args",
        "whisper-dictation: PCM byte length is not a whole number of frames",
      );
    }
    if (this.uploads.size >= MAX_UPLOADS) {
      throw invalid(
        "args",
        "whisper-dictation: too many uploads are active; cancel one and retry",
      );
    }
    const id = this.makeId();
    this.uploads.set(id, {
      format: { rate, width, channels },
      endpoint,
      bytes,
      chunks: [],
      received: 0,
      created: this.now(),
      active: undefined,
    });
    return { upload: id };
  }

  append({ audio, offset, upload: id }: Static<typeof AppendChunk>): null {
    const upload = this.get(id);
    if (upload.active !== undefined) {
      throw invalid(
        "args",
        "whisper-dictation: this upload is already transcribing",
      );
    }
    if (offset !== upload.received) {
      throw invalid(
        "args",
        "whisper-dictation: PCM chunks must arrive in order",
      );
    }
    const decoded = decodeChunk(audio);
    if (
      upload.received + decoded.length > upload.bytes ||
      upload.received + decoded.length > MAX_AUDIO_BYTES
    ) {
      throw invalid(
        "args",
        "whisper-dictation: chunks exceed the declared recording length",
      );
    }
    upload.chunks.push(decoded);
    upload.received += decoded.length;
    return null;
  }

  async finish(
    { upload: id }: Static<typeof UploadId>,
    external?: AbortSignal,
  ): Promise<Transcript> {
    const upload = this.get(id);
    if (upload.active !== undefined) {
      throw invalid(
        "args",
        "whisper-dictation: this upload is already transcribing",
      );
    }
    if (upload.received !== upload.bytes) {
      throw invalid("args", "whisper-dictation: the recording is incomplete");
    }
    const active = new AbortController();
    upload.active = active;
    const signals = [
      active.signal,
      ...(external === undefined ? [] : [external]),
    ];
    const signal =
      signals.length === 1
        ? (signals[0] ?? active.signal)
        : AbortSignal.any(signals);
    try {
      return await transcribePcm(
        Buffer.concat(upload.chunks, upload.bytes),
        upload.format,
        upload.endpoint,
        signal,
      );
    } finally {
      if (this.uploads.get(id) === upload) {
        this.uploads.delete(id);
      }
    }
  }

  cancel({ upload: id }: Static<typeof UploadId>): null {
    const upload = this.uploads.get(id);
    if (upload === undefined) {
      return null;
    }
    upload.active?.abort(new Error("Dictation was cancelled"));
    this.uploads.delete(id);
    return null;
  }
}
