// The Whisper dictation kind: chunked PCM uploads and transcription through the server's configured Wyoming client.
// Data only: every facet imports it. Audio never appears in the kind's stored state.
import { int, method, obj, opt, str, viewer } from "@earendil-works/pi-roam/v1";

import { messages } from "./messages.ts";
import { whisperDictationPlugin } from "./plugin.ts";

/** Largest recording accepted: ten minutes of 16 kHz, 16-bit, mono PCM. */
export const MAX_AUDIO_BYTES = 19_200_000;
/** Largest raw PCM chunk accepted in one call (64 KiB). */
export const MAX_CHUNK_BYTES = 65_536;
/** Base64 text of one largest chunk, including padding. */
export const MAX_CHUNK_TEXT = 87_384;

const Upload = str({ min: 1, max: 64 });
const Offset = int({ min: 0, max: MAX_AUDIO_BYTES });

/** A new recording's PCM format and exact byte length. */
export const BeginUpload = obj({
  rate: int({ min: 16_000, max: 16_000 }),
  width: int({ min: 2, max: 2 }),
  channels: int({ min: 1, max: 1 }),
  bytes: int({ min: 1, max: MAX_AUDIO_BYTES }),
});

/** One ordered base64 PCM chunk. */
export const AppendChunk = obj({
  upload: Upload,
  offset: Offset,
  audio: str({ min: 4, max: MAX_CHUNK_TEXT }),
});

/** A completed upload to transcribe, or one to abandon. */
export const UploadId = obj({ upload: Upload });

/** The final transcript. */
export const Transcript = obj({ text: str(), language: opt(str()) });

/**
 * The seeded local dictation service. `begin` starts an upload, `append` adds ordered chunks, and `finish`
 * transcribes them. `cancel` abandons an upload, including one whose transcription is running.
 */
export const WhisperKind = whisperDictationPlugin.thing("service", {
  version: 1,
  methods: {
    begin: method(BeginUpload, obj({ upload: Upload })),
    append: method(AppendChunk),
    finish: method(UploadId, Transcript),
    cancel: method(UploadId),
  },
  ticks: {
    use: {
      label: messages.message("tickUse"),
      gives: ["begin", "append", "finish", "cancel"],
      atLeast: viewer,
    },
  },
  input: obj({}),
  seed: { name: "Whisper dictation", input: {} },
});
