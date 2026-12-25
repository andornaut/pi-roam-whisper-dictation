// A small independent Wyoming server for protocol and upload tests.
import { createServer, type Server, type Socket } from "node:net";

export type RecordedEvent = {
  readonly type: string;
  readonly data: Record<string, unknown>;
  readonly payload: Buffer | undefined;
};

export type FakeWyoming = {
  readonly uri: string;
  readonly port: number;
  readonly events: RecordedEvent[];
  readonly pcm: () => Buffer;
  readonly close: () => Promise<void>;
};

function frame(
  type: string,
  data: Record<string, unknown> = {},
  payload?: Buffer,
): Buffer {
  const dataBytes =
    Object.keys(data).length === 0
      ? undefined
      : Buffer.from(JSON.stringify(data));
  const header: Record<string, unknown> = { type, version: "1.12.0" };
  if (dataBytes) {
    header.data_length = dataBytes.length;
  }
  if (payload?.length) {
    header.payload_length = payload.length;
  }
  return Buffer.concat([
    Buffer.from(`${JSON.stringify(header)}\n`),
    ...(dataBytes ? [dataBytes] : []),
    ...(payload ? [payload] : []),
  ]);
}

function length(header: Record<string, unknown>, key: string): number {
  const value = header[key];
  return value === undefined ? 0 : (value as number);
}

export type FakeWyomingOptions = {
  readonly transcript?: string | false;
  readonly host?: string;
  readonly missingFinal?: boolean;
  readonly finalData?: Record<string, unknown>;
  readonly errorText?: string;
};

function writeResponse(socket: Socket, options: FakeWyomingOptions): void {
  if (options.missingFinal === true) {
    socket.write(
      Buffer.concat([
        frame("transcript-start"),
        frame("transcript-chunk", { text: "Partial transcript" }),
        frame("transcript-stop"),
      ]),
    );
    return;
  }
  if (options.errorText !== undefined) {
    socket.write(frame("error", { text: options.errorText }));
    return;
  }
  if (options.finalData !== undefined) {
    socket.write(frame("transcript", options.finalData));
    return;
  }
  if (options.transcript === false) {
    return;
  }
  const response = frame("transcript", {
    text: options.transcript ?? "Never mind.",
    language: "en",
  });
  // Deliberately fragment the response to exercise incremental framing.
  socket.write(response.subarray(0, 7));
  setTimeout(() => socket.write(response.subarray(7)), 5);
}

export async function startFakeWyoming(
  options: FakeWyomingOptions = {},
): Promise<FakeWyoming> {
  const events: RecordedEvent[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const newline = buffer.indexOf(0x0a);
        if (newline < 0) {
          return;
        }
        const header = JSON.parse(
          buffer.subarray(0, newline).toString("utf8"),
        ) as Record<string, unknown>;
        const dataLength = length(header, "data_length");
        const payloadLength = length(header, "payload_length");
        const size = newline + 1 + dataLength + payloadLength;
        if (buffer.length < size) {
          return;
        }
        let data = (header.data ?? {}) as Record<string, unknown>;
        if (dataLength > 0) {
          data = {
            ...data,
            ...JSON.parse(
              buffer
                .subarray(newline + 1, newline + 1 + dataLength)
                .toString("utf8"),
            ),
          };
        }
        const start = newline + 1 + dataLength;
        const payload =
          payloadLength === 0
            ? undefined
            : Buffer.from(buffer.subarray(start, start + payloadLength));
        const event = { type: header.type as string, data, payload };
        events.push(event);
        buffer = buffer.subarray(size);
        if (event.type === "audio-stop") {
          writeResponse(socket, options);
        }
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, options.host ?? "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("fake Wyoming has no TCP address");
  }
  const host = address.address.includes(":")
    ? `[${address.address}]`
    : address.address;
  return {
    uri: `tcp://${host}:${address.port}`,
    port: address.port,
    events,
    pcm: () =>
      Buffer.concat(
        events
          .filter((event) => event.type === "audio-chunk")
          .map((event) => event.payload ?? Buffer.alloc(0)),
      ),
    close: async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
