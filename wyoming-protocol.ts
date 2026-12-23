// A small Wyoming TCP client for batch PCM transcription. Wyoming frames are newline-delimited JSON headers,
// optional JSON data of `data_length` bytes, and an optional binary payload of `payload_length` bytes.
import type { Socket } from "node:net";

export type WyomingEvent = {
  readonly type: string;
  readonly data: Record<string, unknown>;
  readonly payload: Buffer | undefined;
};

const PROTOCOL_VERSION = "1.12.0";
const MAX_HEADER_BYTES = 64 * 1024;
const MAX_DATA_BYTES = 1_048_576;
const MAX_PAYLOAD_BYTES = 33_554_432;

/** Encodes one Wyoming event, including its data and binary payload in the same write. */
export function encodeEvent(
  type: string,
  data: Record<string, unknown> = {},
  payload?: Buffer,
): Buffer {
  const dataBytes =
    Object.keys(data).length === 0
      ? undefined
      : Buffer.from(JSON.stringify(data), "utf8");
  const header: Record<string, unknown> = { type, version: PROTOCOL_VERSION };
  if (dataBytes !== undefined) {
    header.data_length = dataBytes.length;
  }
  if (payload !== undefined && payload.length > 0) {
    header.payload_length = payload.length;
  }
  return Buffer.concat([
    Buffer.from(`${JSON.stringify(header)}\n`, "utf8"),
    ...(dataBytes === undefined ? [] : [dataBytes]),
    ...(payload === undefined ? [] : [payload]),
  ]);
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("Whisper transcription was cancelled");
}

/** A socket's parsed events. One reader is supported, which is all batch transcription needs. */
export class EventReader {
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
    this.buffer =
      this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    try {
      while (this.parseOne()) {
        this.notify();
      }
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
      this.socket.destroy();
    }
  }

  /** Parses one complete frame, returning false when more bytes are needed. */
  private parseOne(): boolean {
    const newline = this.buffer.indexOf(0x0a);
    if (newline < 0) {
      if (this.buffer.length > MAX_HEADER_BYTES) {
        throw new Error("Wyoming header exceeds 64 KiB");
      }
      return false;
    }
    if (newline > MAX_HEADER_BYTES) {
      throw new Error("Wyoming header exceeds 64 KiB");
    }
    const header = JSON.parse(
      this.buffer.subarray(0, newline).toString("utf8"),
    ) as Record<string, unknown>;
    if (typeof header.type !== "string") {
      throw new Error("Wyoming event has no type");
    }
    const dataLength = lengthOf(
      header.data_length,
      MAX_DATA_BYTES,
      "data_length",
    );
    const payloadLength = lengthOf(
      header.payload_length,
      MAX_PAYLOAD_BYTES,
      "payload_length",
    );
    const frameBytes = newline + 1 + dataLength + payloadLength;
    if (this.buffer.length < frameBytes) {
      return false;
    }

    let data = (header.data ?? {}) as Record<string, unknown>;
    if (dataLength > 0) {
      const start = newline + 1;
      const extra = JSON.parse(
        this.buffer.subarray(start, start + dataLength).toString("utf8"),
      ) as Record<string, unknown>;
      data = { ...data, ...extra };
    }
    const payloadStart = newline + 1 + dataLength;
    const payload =
      payloadLength === 0
        ? undefined
        : Buffer.from(
            this.buffer.subarray(payloadStart, payloadStart + payloadLength),
          );
    this.events.push({ type: header.type, data, payload });
    this.buffer = this.buffer.subarray(frameBytes);
    return true;
  }

  async read(signal: AbortSignal): Promise<WyomingEvent> {
    for (;;) {
      if (signal.aborted) {
        throw abortReason(signal);
      }
      const event = this.events.shift();
      if (event !== undefined) {
        return event;
      }
      if (this.failure !== undefined) {
        throw this.failure;
      }
      if (this.closed) {
        throw new Error(
          "Wyoming server disconnected before returning a transcript",
        );
      }
      // eslint-disable-next-line no-await-in-loop -- waits for the next frame or abort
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
        if (signal.aborted) {
          abort();
          return;
        }
        signal.addEventListener("abort", abort, { once: true });
      });
    }
  }

  async write(bytes: Buffer, signal: AbortSignal): Promise<void> {
    if (this.socket.destroyed) {
      throw new Error("Wyoming socket is closed");
    }
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        reject(abortReason(signal));
      };
      if (signal.aborted) {
        abort();
        return;
      }
      signal.addEventListener("abort", abort, { once: true });
      this.socket.write(bytes, (error) => {
        signal.removeEventListener("abort", abort);
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
  }
}

function lengthOf(value: unknown, maximum: number, field: string): number {
  if (value === undefined) {
    return 0;
  }
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > maximum
  ) {
    throw new Error(`Wyoming event has invalid ${field}`);
  }
  return value;
}
