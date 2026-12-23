// Browser-side recording conversion. MediaRecorder's compressed container is decoded and resampled locally to the
// exact format Wyoming expects: 16 kHz, signed 16-bit little-endian, mono PCM. No audio leaves the browser here.

export const SAMPLE_RATE = 16_000;
export const MAX_SECONDS = 600;
export const PCM_CHUNK_BYTES = 65_536;

/** Chooses a compressed recording container. Decoding support is checked when conversion starts. */
export function recordingMimeType(): string | undefined {
  for (const candidate of [
    "audio/webm;codecs=opus",
    "audio/ogg;codecs=opus",
    "audio/mp4",
  ]) {
    if (MediaRecorder.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/** Converts float samples in [-1, 1] to signed 16-bit little-endian PCM. */
export function floatToPcm16LE(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, samples[index]));
    view.setInt16(
      index * 2,
      Math.round(sample < 0 ? sample * 0x8000 : sample * 0x7fff),
      true,
    );
  }
  return bytes;
}

/** Base64 without spreading a large byte array onto the call stack. */
export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8_192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8_192));
  }
  return btoa(binary);
}

/** Decodes and resamples one recording, returning raw PCM bytes. */
export async function recordingToPcm(blob: Blob): Promise<Uint8Array> {
  const AudioContextClass =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  const OfflineContextClass =
    window.OfflineAudioContext ??
    (
      window as unknown as {
        webkitOfflineAudioContext?: typeof OfflineAudioContext;
      }
    ).webkitOfflineAudioContext;
  if (AudioContextClass === undefined || OfflineContextClass === undefined) {
    throw new Error("This browser cannot decode and resample recordings");
  }

  const context = new AudioContextClass();
  let decoded: AudioBuffer;
  try {
    decoded = await context.decodeAudioData(
      (await blob.arrayBuffer()).slice(0),
    );
  } finally {
    await context.close();
  }
  if (decoded.length === 0) {
    throw new Error("No audio was recorded");
  }
  if (decoded.duration > MAX_SECONDS) {
    throw new Error("Recordings are limited to 10 minutes");
  }

  const offline = new OfflineContextClass(
    1,
    Math.max(1, Math.ceil(decoded.duration * SAMPLE_RATE)),
    SAMPLE_RATE,
  );
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start(0);
  const rendered = await offline.startRendering();
  if (rendered.length === 0) {
    throw new Error("No audio was recorded");
  }
  return floatToPcm16LE(rendered.getChannelData(0));
}
