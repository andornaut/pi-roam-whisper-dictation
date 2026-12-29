// The dictation button on page stand-ins: microphone start/stop, PCM upload, transcript insertion, and cancellation.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";

import { Composer, type ComposerValue } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
  type PageStandIns,
  pageStandIns,
  standIn,
  standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { useMemo, useState } from "react";

import { WhisperKind } from "../contract.ts";
import type { SettingsValue } from "../settings.ts";
import dictationWeb, { Dictate } from "../web.tsx";

const pi = ids.workspace("pi");
const service = ids.thing("whisper", WhisperKind);
const serviceRow = {
  thing: service,
  kind: WhisperKind.name,
  name: "Whisper dictation",
  ticks: ["use"],
} as const;
const failedServiceRow = {
  ...serviceRow,
  thing: ids.thing("failed-whisper", WhisperKind),
} as const;
const sendLabel = "Stop, transcribe, and send";

type Call = { readonly method: string; readonly args: Record<string, unknown> };
const calls: Call[] = [];
let trackStops = 0;
let permissionCalls = 0;
let deferMicrophone = false;
let releaseMicrophone: (() => void) | undefined;
let decodedInputs: number[][] = [];
let uploadCounter = 0;
let deferBegin = false;
let releaseBegin: (() => void) | undefined;
let deferFinish = false;
let releaseFinishes: ((error?: Error) => void)[] = [];
let deferAppend = false;
let releaseAppends: (() => void)[] = [];
let deferCancel = false;
let releaseCancels: ((error?: Error) => void)[] = [];
let failCancel = false;
let finishError: Error | undefined;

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
  static readonly instances: FakeMediaRecorder[] = [];
  static deferStop = false;
  static readonly releaseStops: (() => void)[] = [];
  static isTypeSupported() {
    return true;
  }
  constructor() {
    FakeMediaRecorder.instances.push(this);
  }
  state: "inactive" | "recording" | "paused" = "inactive";
  readonly mimeType = "audio/webm;codecs=opus";
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  addEventListener(type: string, listener: (event: unknown) => void) {
    const listeners =
      this.listeners.get(type) ?? new Set<(event: unknown) => void>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    const emit = () => {
      this.emit("dataavailable", {
        data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: this.mimeType }),
      });
      this.emit("stop", {});
    };
    if (FakeMediaRecorder.deferStop) {
      FakeMediaRecorder.releaseStops.push(emit);
    } else {
      emit();
    }
  }
  emit(type: string, event: unknown) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

class FakeAudioContext {
  async decodeAudioData(buffer: ArrayBuffer): Promise<AudioBuffer> {
    decodedInputs.push(Array.from(new Uint8Array(buffer)));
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
    return {
      length: 2,
      getChannelData: () => new Float32Array([0, 1]),
    } as unknown as AudioBuffer;
  }
}

const oldRecorder = window.MediaRecorder;
const oldAudioContext = window.AudioContext;
const oldOfflineContext = window.OfflineAudioContext;
const oldMediaDevices = Object.getOwnPropertyDescriptor(
  navigator,
  "mediaDevices",
);
const oldSecureContext = Object.getOwnPropertyDescriptor(
  window,
  "isSecureContext",
);

let page: PageStandIns;
let inserted: string[];
let focused: number;
let submitted: string[];

function composerText(value: ComposerValue): string {
  return value
    .map((segment) => (typeof segment === "string" ? segment : segment.label))
    .join("");
}

function DictateHarness() {
  const actions = Composer.useActions();
  const where = useMemo(() => ({ workspace: pi }), []);
  return (
    <Dictate
      where={where}
      insert={(value) => {
        const text = value as string;
        inserted.push(text);
        actions.insert(text, { space: true });
      }}
      focus={() => {
        focused += 1;
      }}
    />
  );
}

function ComposerHarness({ initialDraft }: { readonly initialDraft: string }) {
  const [value, setValue] = useState<ComposerValue>(
    initialDraft === "" ? [] : [initialDraft],
  );
  return (
    <Composer.Root
      value={value}
      onValueChange={(next) => setValue(next)}
      toText={composerText}
      onSubmit={(next) => {
        submitted.push(composerText(next));
        setValue([]);
      }}
    >
      <DictateHarness />
    </Composer.Root>
  );
}

function renderDictate(initialDraft = "") {
  page.render(
    <ComposerHarness key={initialDraft} initialDraft={initialDraft} />,
  );
}

async function openPage(): Promise<PageStandIns> {
  const settings = standInValue<SettingsValue>({
    uri: "tcp://127.0.0.1:10300",
    model: "auto",
    language: "en",
  });
  return pageStandIns(
    {
      tree: {
        workspace: pi,
        kind: ids.kind("pi.things.pi"),
        name: "Root",
        things: [serviceRow],
      },
      serve: [
        standIn(WhisperKind, ({ self }) => ({
          settings: () => settings.watch(self),
          setSettings: async (change) => {
            settings.set({ ...settings.value, ...change });
            return settings.value;
          },
          begin: async (args: Record<string, unknown>) => {
            calls.push({ method: "begin", args });
            const upload = `upload-${++uploadCounter}`;
            if (deferBegin) {
              return new Promise<{ upload: string }>((resolve) => {
                releaseBegin = () => resolve({ upload });
              });
            }
            return { upload };
          },
          append: async (args: Record<string, unknown>) => {
            calls.push({ method: "append", args });
            if (deferAppend) {
              return new Promise<null>((resolve) => {
                releaseAppends.push(() => resolve(null));
              });
            }
            return null;
          },
          finish: async (args: Record<string, unknown>) => {
            calls.push({ method: "finish", args });
            if (finishError !== undefined) {
              throw finishError;
            }
            const result = { text: "Never mind.", language: "en" };
            if (deferFinish) {
              return new Promise<typeof result>((resolve, reject) => {
                releaseFinishes.push((error?: Error) => {
                  if (error === undefined) {
                    resolve(result);
                  } else {
                    reject(error);
                  }
                });
              });
            }
            return result;
          },
          cancel: async (args: Record<string, unknown>) => {
            calls.push({ method: "cancel", args });
            if (deferCancel) {
              return new Promise<null>((resolve, reject) => {
                releaseCancels.push((error?: Error) => {
                  if (error === undefined) {
                    resolve(null);
                  } else {
                    reject(error);
                  }
                });
              });
            }
            if (failCancel) {
              throw new Error("cancel failed");
            }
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
}

beforeEach(async () => {
  calls.length = 0;
  trackStops = 0;
  permissionCalls = 0;
  deferMicrophone = false;
  releaseMicrophone = undefined;
  FakeMediaRecorder.instances.length = 0;
  FakeMediaRecorder.deferStop = false;
  FakeMediaRecorder.releaseStops.length = 0;
  decodedInputs = [];
  uploadCounter = 0;
  deferBegin = false;
  releaseBegin = undefined;
  deferFinish = false;
  releaseFinishes = [];
  deferAppend = false;
  releaseAppends = [];
  deferCancel = false;
  releaseCancels = [];
  failCancel = false;
  finishError = undefined;
  inserted = [];
  focused = 0;
  submitted = [];
  page = await openPage();
  Object.defineProperty(window, "isSecureContext", {
    configurable: true,
    value: true,
  });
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
        if (!deferMicrophone) {
          return Promise.resolve(microphoneStream());
        }
        return new Promise<MediaStream>((resolve) => {
          releaseMicrophone = () => resolve(microphoneStream());
        });
      },
    },
  });
  renderDictate();
});

afterEach(() => {
  page.close(context);
  Object.assign(globalThis, { MediaRecorder: oldRecorder });
  Object.assign(window, {
    MediaRecorder: oldRecorder,
    AudioContext: oldAudioContext,
    OfflineAudioContext: oldOfflineContext,
  });
  if (oldMediaDevices) {
    Object.defineProperty(navigator, "mediaDevices", oldMediaDevices);
  } else {
    delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
  }
  if (oldSecureContext) {
    Object.defineProperty(window, "isSecureContext", oldSecureContext);
  } else {
    delete (window as unknown as { isSecureContext?: boolean }).isSecureContext;
  }
});

async function startDictation() {
  const start = await page.screen.findByRole("button", {
    name: "Dictate with Whisper",
  });
  await waitFor(() =>
    assert.equal((start as HTMLButtonElement).disabled, false),
  );
  await page.user.click(start);
}

function dictateButton() {
  return page.screen.getByRole("button", {
    name: "Dictate with Whisper",
  }) as HTMLButtonElement;
}

it("records, uploads PCM, and inserts the transcript", async () => {
  deferFinish = true;
  assert.equal(page.screen.queryByRole("button", { name: sendLabel }), null);
  await startDictation();
  const stop = await page.screen.findByRole("button", {
    name: "Stop and transcribe",
  });
  await page.user.click(stop);
  await page.user.click(stop);
  await waitFor(() =>
    assert.equal(calls.filter((call) => call.method === "finish").length, 1),
  );
  releaseFinishes.shift()!();
  await waitFor(() => assert.deepEqual(inserted, ["Never mind. "]));
  assert.deepEqual(
    calls.map((call) => call.method),
    ["begin", "append", "finish"],
  );
  assert.deepEqual(calls[0]?.args, {
    rate: 16_000,
    width: 2,
    channels: 1,
    bytes: 4,
  });
  const appended = calls[1]?.args.audio as string;
  assert.deepEqual(
    Buffer.from(appended, "base64"),
    Buffer.from([0, 0, 255, 127]),
  );
  assert.equal(trackStops, 1);
  assert.equal(focused, 1);
  assert.equal(page.screen.queryByRole("button", { name: sendLabel }), null);
  assert.deepEqual(submitted, []);
  assert.deepEqual(page.errors, []);
});

it("places status text before the dictation buttons", async () => {
  deferMicrophone = true;
  await startDictation();
  const waiting = await page.screen.findByText(
    "Waiting for microphone permission",
  );
  const cancel = page.screen.getByRole("button", { name: "Cancel dictation" });
  assert.equal(
    page.screen.queryByRole("button", {
      name: "Processing Whisper dictation",
    }),
    null,
  );
  assert.notEqual(
    waiting.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING,
    0,
  );

  releaseMicrophone?.();
  const recording = await page.screen.findByText(/Recording · \d+s/);
  for (const name of ["Stop and transcribe", sendLabel, "Cancel dictation"]) {
    const button = page.screen.getByRole("button", { name });
    assert.notEqual(
      recording.compareDocumentPosition(button) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      0,
    );
  }
  await page.user.click(
    page.screen.getByRole("button", { name: "Cancel dictation" }),
  );
});

it("places the busy waveform in the status area before the buttons", async () => {
  deferMicrophone = true;
  await startDictation();
  const waiting = await page.screen.findByText(
    "Waiting for microphone permission",
  );
  const output = waiting.closest("output");
  assert.ok(output instanceof HTMLElement);
  const waveform = output.querySelector("svg");
  assert.ok(waveform instanceof SVGElement);
  assert.equal(waveform.getAttribute("aria-hidden"), "true");
  const cancel = page.screen.getByRole("button", { name: "Cancel dictation" });
  assert.equal(
    page.screen.queryByRole("button", {
      name: "Processing Whisper dictation",
    }),
    null,
  );
  assert.notEqual(
    waveform.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING,
    0,
  );

  releaseMicrophone?.();
  const recording = await page.screen.findByText(/Recording · \d+s/);
  assert.equal(recording.closest("output")?.querySelector("svg"), null);
  assert.equal(
    page.screen.getByRole("button", { name: "Cancel dictation" }),
    cancel,
  );
  await page.user.click(cancel);
});

it("shows the divider and hides the microphone while waiting for permission", async () => {
  deferMicrophone = true;
  await startDictation();
  const waiting = await page.screen.findByText(
    "Waiting for microphone permission",
  );
  const output = waiting.closest("output");
  assert.ok(output instanceof HTMLElement);
  const cancel = page.screen.getByRole("button", { name: "Cancel dictation" });
  const divider = cancel.previousElementSibling;
  assert.ok(divider instanceof HTMLSpanElement);
  assert.equal(divider.previousElementSibling, output);
  assert.equal(divider.nextElementSibling, cancel);
  assert.equal(
    page.screen.queryByRole("button", {
      name: "Processing Whisper dictation",
    }),
    null,
  );
  assert.equal(
    page.screen.queryByRole("button", { name: "Dictate with Whisper" }),
    null,
  );
  assert.equal(divider.getAttribute("aria-hidden"), "true");
  assert.equal(divider.style.pointerEvents, "none");

  await page.user.click(cancel);
  releaseMicrophone?.();
  await page.screen.findByRole("button", { name: "Dictate with Whisper" });
  assert.equal(divider.isConnected, false);
  assert.deepEqual(page.errors, []);
});

it("shows the divider and hides the microphone while transcribing", async () => {
  deferFinish = true;
  const start = await page.screen.findByRole("button", {
    name: "Dictate with Whisper",
  });
  await waitFor(() =>
    assert.equal((start as HTMLButtonElement).disabled, false),
  );
  assert.notEqual(start.querySelector("svg"), null);
  await page.user.click(start);
  await page.user.click(
    await page.screen.findByRole("button", { name: "Stop and transcribe" }),
  );
  await waitFor(() =>
    assert.equal(calls.filter((call) => call.method === "finish").length, 1),
  );
  const transcribing = await page.screen.findByText("Transcribing…");
  const output = transcribing.closest("output");
  assert.ok(output instanceof HTMLElement);
  const cancel = page.screen.getByRole("button", { name: "Cancel dictation" });
  const divider = cancel.previousElementSibling;
  assert.ok(divider instanceof HTMLSpanElement);
  assert.equal(divider.previousElementSibling, output);
  assert.equal(divider.nextElementSibling, cancel);
  assert.equal(
    page.screen.queryByRole("button", {
      name: "Processing Whisper dictation",
    }),
    null,
  );
  assert.equal(divider.getAttribute("aria-hidden"), "true");
  assert.equal(divider.style.pointerEvents, "none");

  releaseFinishes.shift()!();
  const idle = await page.screen.findByRole("button", {
    name: "Dictate with Whisper",
  });
  await waitFor(() =>
    assert.equal((idle as HTMLButtonElement).disabled, false),
  );
  assert.notEqual(idle.querySelector("svg"), null);
  assert.equal(divider.isConnected, false);
  assert.deepEqual(page.errors, []);
});

it("separates send and cancel with a non-interactive vertical divider", async () => {
  await startDictation();
  const send = await page.screen.findByRole("button", { name: sendLabel });
  const cancel = page.screen.getByRole("button", { name: "Cancel dictation" });
  const divider = send.nextElementSibling;
  assert.ok(divider instanceof HTMLSpanElement);
  assert.equal(divider.nextElementSibling, cancel);
  assert.equal(divider.getAttribute("aria-hidden"), "true");
  assert.equal(divider.textContent, "");
  assert.equal(divider.style.borderLeftWidth, "1px");
  assert.equal(divider.style.borderLeftStyle, "solid");
  assert.equal(divider.style.pointerEvents, "none");

  await page.user.click(cancel);
  await page.screen.findByRole("button", { name: "Dictate with Whisper" });
  assert.equal(divider.isConnected, false);
  assert.deepEqual(page.errors, []);
});

it("stops, transcribes, inserts, and sends the current draft", async () => {
  renderDictate("Existing draft");
  assert.equal(page.screen.queryByRole("button", { name: sendLabel }), null);
  await startDictation();
  const send = await page.screen.findByRole("button", { name: sendLabel });
  await page.user.click(send);
  await waitFor(() =>
    assert.deepEqual(submitted, ["Existing draft Never mind. "]),
  );
  assert.deepEqual(inserted, ["Never mind. "]);
  assert.equal(submitted.length, 1);
  assert.equal(page.screen.queryByRole("button", { name: sendLabel }), null);
  assert.deepEqual(page.errors, []);
});

it("does not send when a deferred finish fails", async () => {
  deferFinish = true;
  await startDictation();
  await page.user.click(
    await page.screen.findByRole("button", { name: sendLabel }),
  );
  await waitFor(() =>
    assert.equal(calls.filter((call) => call.method === "finish").length, 1),
  );
  releaseFinishes.shift()!(new Error("transcription failed"));
  await page.screen.findByText("transcription failed");
  assert.deepEqual(inserted, []);
  assert.deepEqual(submitted, []);
});

it("does not send when a deferred finish is cancelled", async () => {
  deferFinish = true;
  await startDictation();
  await page.user.click(
    await page.screen.findByRole("button", { name: sendLabel }),
  );
  await waitFor(() =>
    assert.equal(calls.filter((call) => call.method === "finish").length, 1),
  );
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  await page.screen.findByRole("button", { name: "Dictate with Whisper" });
  releaseFinishes.shift()!();
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  assert.deepEqual(inserted, []);
  assert.deepEqual(submitted, []);
});

it("does not send when unmounted during transcription", async () => {
  deferFinish = true;
  await startDictation();
  await page.user.click(
    await page.screen.findByRole("button", { name: sendLabel }),
  );
  await waitFor(() =>
    assert.equal(calls.filter((call) => call.method === "finish").length, 1),
  );
  page.render(null);
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  releaseFinishes.shift()!();
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  assert.deepEqual(inserted, []);
  assert.deepEqual(submitted, []);
  assert.equal(trackStops, 1);
  assert.deepEqual(page.errors, []);
});

it("does not send a stale deferred finish", async () => {
  deferFinish = true;
  await startDictation();
  await page.user.click(
    await page.screen.findByRole("button", { name: sendLabel }),
  );
  await waitFor(() =>
    assert.equal(calls.filter((call) => call.method === "finish").length, 1),
  );
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  await startDictation();
  releaseFinishes.shift()!();
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  assert.deepEqual(inserted, []);
  assert.deepEqual(submitted, []);
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
});

it("does not submit twice for duplicate send clicks", async () => {
  deferFinish = true;
  await startDictation();
  const send = await page.screen.findByRole("button", { name: sendLabel });
  await page.user.click(send);
  await page.user.click(send);
  await waitFor(() =>
    assert.equal(calls.filter((call) => call.method === "finish").length, 1),
  );
  releaseFinishes.shift()!();
  await waitFor(() => assert.equal(submitted.length, 1));
  assert.deepEqual(submitted, ["Never mind. "]);
  assert.equal(calls.filter((call) => call.method === "finish").length, 1);
});

it("cancels recording without transcribing", async () => {
  await startDictation();
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  await page.screen.findByRole("button", { name: "Dictate with Whisper" });
  assert.equal(
    calls.some((call) => call.method === "finish"),
    false,
  );
  assert.equal(trackStops, 1);
  assert.deepEqual(inserted, []);
});

it("does not offer a duplicate start while microphone permission is pending", async () => {
  deferMicrophone = true;
  const start = await page.screen.findByRole("button", {
    name: "Dictate with Whisper",
  });
  await waitFor(() =>
    assert.equal((start as HTMLButtonElement).disabled, false),
  );
  await page.user.click(start);
  await page.screen.findByText("Waiting for microphone permission");
  assert.equal(
    page.screen.queryByRole("button", { name: "Dictate with Whisper" }),
    null,
  );
  assert.equal(
    page.screen.queryByRole("button", {
      name: "Processing Whisper dictation",
    }),
    null,
  );
  assert.equal(permissionCalls, 1);
  releaseMicrophone?.();
  await page.screen.findByRole("button", { name: "Stop and transcribe" });
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
});

it("cancels a pending microphone permission request", async () => {
  deferMicrophone = true;
  await startDictation();
  await page.screen.findByText("Waiting for microphone permission");
  assert.equal(permissionCalls, 1);
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  await page.screen.findByRole("button", { name: "Dictate with Whisper" });
  releaseMicrophone?.();
  await waitFor(() => assert.equal(trackStops, 1));
  assert.equal(FakeMediaRecorder.instances.length, 0);
  assert.deepEqual(inserted, []);
});

it("ignores late audio from a previous recorder", async () => {
  await startDictation();
  const previous = FakeMediaRecorder.instances[0]!;
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  await startDictation();
  const current = FakeMediaRecorder.instances[1]!;
  previous.emit("dataavailable", {
    data: new Blob([new Uint8Array([9, 9, 9])], { type: previous.mimeType }),
  });
  await page.user.click(
    await page.screen.findByRole("button", { name: "Stop and transcribe" }),
  );
  await waitFor(() => assert.deepEqual(inserted, ["Never mind. "]));
  assert.equal(current.state, "inactive");
  assert.deepEqual(decodedInputs.at(-1), [1, 2, 3, 4]);
});

it("does not let a stale stop continuation stop the next recording", async () => {
  await startDictation();
  const previous = FakeMediaRecorder.instances[0]!;
  FakeMediaRecorder.deferStop = true;
  await page.user.click(
    await page.screen.findByRole("button", { name: "Stop and transcribe" }),
  );
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  await startDictation();
  const current = FakeMediaRecorder.instances[1]!;
  FakeMediaRecorder.releaseStops.shift()!();
  assert.equal(previous.state, "inactive");
  assert.equal(current.state, "recording");
  assert.equal(trackStops, 1);
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
});

it("cancels a stale begin without clearing the current upload", async () => {
  deferBegin = true;
  await startDictation();
  await page.user.click(
    await page.screen.findByRole("button", { name: "Stop and transcribe" }),
  );
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  deferBegin = false;
  deferFinish = true;
  await startDictation();
  await page.user.click(
    await page.screen.findByRole("button", { name: "Stop and transcribe" }),
  );
  releaseBegin?.();
  await waitFor(() =>
    assert.equal(calls.filter((call) => call.method === "cancel").length, 1),
  );
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  const cancellations = calls.filter((call) => call.method === "cancel");
  assert.deepEqual(
    cancellations.map((call) => call.args.upload),
    ["upload-1", "upload-2"],
  );
  releaseFinishes.shift()!();
  assert.deepEqual(inserted, []);
});

it("does not let a stale finish clear the current upload", async () => {
  deferFinish = true;
  await startDictation();
  await page.user.click(
    await page.screen.findByRole("button", { name: "Stop and transcribe" }),
  );
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  await startDictation();
  await page.user.click(
    await page.screen.findByRole("button", { name: "Stop and transcribe" }),
  );
  releaseFinishes.shift()!();
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  const cancellations = calls.filter((call) => call.method === "cancel");
  assert.equal(cancellations.at(-1)?.args.upload, "upload-2");
  releaseFinishes.shift()!();
  assert.deepEqual(inserted, []);
});

it("surfaces and retries a failed upload cancellation", async () => {
  deferFinish = true;
  await startDictation();
  await page.user.click(
    await page.screen.findByRole("button", { name: "Stop and transcribe" }),
  );
  failCancel = true;
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  await page.screen.findByText(/Could not cancel upload upload-1/);
  const retry = await page.screen.findByRole("button", {
    name: "Retry upload cleanup",
  });
  failCancel = false;
  await page.user.click(retry);
  await waitFor(() =>
    assert.equal(page.screen.queryByText(/Could not cancel upload/), null),
  );
  assert.equal(calls.filter((call) => call.method === "cancel").length, 2);
  releaseFinishes.shift()!();
  assert.deepEqual(inserted, []);
});

it("ignores a late cancellation failure after cleanup succeeded", async () => {
  deferAppend = true;
  deferCancel = true;
  await startDictation();
  await page.user.click(
    await page.screen.findByRole("button", { name: "Stop and transcribe" }),
  );
  await waitFor(() =>
    assert.equal(calls.filter((call) => call.method === "append").length, 1),
  );
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  releaseAppends.shift()!();
  await waitFor(() =>
    assert.equal(calls.filter((call) => call.method === "cancel").length, 2),
  );
  releaseCancels[1]!();
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  releaseCancels[0]!(new Error("late cancel failed"));
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  assert.equal(page.screen.queryByText(/Could not cancel upload/), null);
  assert.equal(
    page.screen.queryByRole("button", { name: "Retry upload cleanup" }),
    null,
  );
  await startDictation();
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  assert.deepEqual(inserted, []);
});

it("retries queued cleanup failures without losing earlier uploads", async () => {
  deferBegin = true;
  await startDictation();
  await page.user.click(
    await page.screen.findByRole("button", { name: "Stop and transcribe" }),
  );
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  deferBegin = false;
  deferFinish = true;
  await startDictation();
  await page.user.click(
    await page.screen.findByRole("button", { name: "Stop and transcribe" }),
  );
  failCancel = true;
  releaseBegin?.();
  await page.screen.findByText(/Could not cancel upload upload-1/);
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  const cancellations = calls.filter((call) => call.method === "cancel");
  assert.equal(cancellations.at(-1)?.args.upload, "upload-2");
  failCancel = false;
  await page.user.click(
    await page.screen.findByRole("button", { name: "Retry upload cleanup" }),
  );
  await page.screen.findByText(/Could not cancel upload upload-2/);
  await page.user.click(
    await page.screen.findByRole("button", { name: "Retry upload cleanup" }),
  );
  await waitFor(() =>
    assert.equal(page.screen.queryByText(/Could not cancel upload/), null),
  );
  assert.deepEqual(
    calls
      .filter((call) => call.method === "cancel")
      .map((call) => call.args.upload),
    ["upload-1", "upload-2", "upload-1", "upload-2"],
  );
  releaseFinishes.shift()!();
  assert.deepEqual(inserted, []);
});

it("keeps stop available while an older cleanup needs retry", async () => {
  deferBegin = true;
  await startDictation();
  await page.user.click(
    await page.screen.findByRole("button", { name: "Stop and transcribe" }),
  );
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  deferBegin = false;
  await startDictation();
  failCancel = true;
  releaseBegin?.();
  await page.screen.findByText(/Could not cancel upload upload-1/);
  await page.screen.findByText(/Recording · \d+s/);
  const stop = await page.screen.findByRole("button", {
    name: "Stop and transcribe",
  });
  assert.equal((stop as HTMLButtonElement).disabled, false);
  assert.notEqual(
    page.screen.queryByRole("button", { name: "Retry upload cleanup" }),
    null,
  );
  await page.user.click(stop);
  await waitFor(() => assert.deepEqual(inserted, ["Never mind. "]));
  failCancel = false;
  await page.user.click(
    await page.screen.findByRole("button", { name: "Retry upload cleanup" }),
  );
  await waitFor(() =>
    assert.equal(page.screen.queryByText(/Could not cancel upload/), null),
  );
});

it("shows an unavailable service instead of a silent disabled button", async () => {
  page.behavior.setThings(pi, []);
  await page.screen.findByText(
    "Whisper dictation is unavailable in this space",
  );
  const button = await page.screen.findByRole("button", {
    name: "Dictate with Whisper",
  });
  assert.equal((button as HTMLButtonElement).disabled, true);
});

it("shows a failed discovery hold and recovers when it becomes ready", async () => {
  const unavailable = "Whisper dictation is unavailable in this space";
  const failure = "Whisper dictation could not be loaded: discovery failed";
  await page.screen.findByRole("button", { name: "Dictate with Whisper" });
  await waitFor(() => assert.equal(dictateButton().disabled, false));

  page.behavior.failHolds(WhisperKind.contract, "discovery failed");
  page.behavior.setThings(pi, [failedServiceRow]);

  await page.screen.findByText(failure);
  assert.equal(page.screen.queryByText(unavailable), null);
  assert.equal(dictateButton().disabled, true);
  assert.equal(
    page.screen.getByText(failure).closest("output")?.getAttribute("role"),
    "alert",
  );

  page.behavior.failHolds(WhisperKind.contract, null);
  page.behavior.setThings(pi, []);
  await page.screen.findByText(unavailable);
  page.behavior.setThings(pi, [failedServiceRow]);

  await waitFor(() => assert.equal(dictateButton().disabled, false));
  assert.equal(page.screen.queryByText(failure), null);
  assert.equal(page.screen.queryByText(unavailable), null);
  assert.deepEqual(page.errors, []);
});

it("keeps a denied service unavailable", async () => {
  await page.screen.findByRole("button", { name: "Dictate with Whisper" });
  await waitFor(() => assert.equal(dictateButton().disabled, false));
  page.behavior.setTicks(service, []);
  await page.screen.findByText(
    "Whisper dictation is unavailable in this space",
  );
  assert.equal(dictateButton().disabled, true);
  assert.deepEqual(page.errors, []);
});

it("explains secure-context errors and recovers with Retry", async () => {
  Object.defineProperty(window, "isSecureContext", {
    configurable: true,
    value: false,
  });
  await startDictation();
  await page.screen.findByText(
    "Microphone recording requires HTTPS or localhost",
  );
  assert.equal(permissionCalls, 0);
  assert.equal(
    page.screen.queryByRole("button", { name: "Cancel dictation" }),
    null,
  );
  const retry = page.screen.getByRole("button", {
    name: "Retry Whisper dictation",
  });
  assert.equal((retry as HTMLButtonElement).disabled, false);
  Object.defineProperty(window, "isSecureContext", {
    configurable: true,
    value: true,
  });
  await page.user.click(retry);
  await page.screen.findByRole("button", { name: "Stop and transcribe" });
  assert.equal(permissionCalls, 1);
  assert.equal(
    page.screen.queryByText("Microphone recording requires HTTPS or localhost"),
    null,
  );
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
});

it("explains unsupported browser capabilities and recovers with Retry", async () => {
  const mediaDevices = navigator.mediaDevices;
  const recorder = window.MediaRecorder;
  const message = "This browser does not support microphone recording";
  const findMessage = () =>
    waitFor(() => assert.notEqual(page.screen.queryByText(message), null), {
      timeout: 1_000,
    });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: undefined,
  });

  await startDictation();
  await findMessage();
  assert.equal(permissionCalls, 0);
  assert.equal(
    page.screen.queryByRole("button", { name: "Cancel dictation" }),
    null,
  );

  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: mediaDevices,
  });
  Object.assign(globalThis, { MediaRecorder: undefined });
  Object.assign(window, { MediaRecorder: undefined });
  await page.user.click(
    page.screen.getByRole("button", { name: "Retry Whisper dictation" }),
  );
  await findMessage();
  assert.equal(permissionCalls, 0);
  assert.equal(
    page.screen.queryByRole("button", { name: "Cancel dictation" }),
    null,
  );

  Object.assign(globalThis, { MediaRecorder: recorder });
  Object.assign(window, { MediaRecorder: recorder });
  await page.user.click(
    page.screen.getByRole("button", { name: "Retry Whisper dictation" }),
  );
  await page.screen.findByRole("button", { name: "Stop and transcribe" });
  assert.equal(permissionCalls, 1);
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  assert.deepEqual(inserted, []);
  assert.deepEqual(page.errors, []);
});

it("surfaces a missing-final error without inserting text", async () => {
  finishError = new Error(
    "Wyoming server ended without a final transcript; retry dictation",
  );
  await startDictation();
  await page.user.click(
    await page.screen.findByRole("button", { name: "Stop and transcribe" }),
  );
  await page.screen.findByText(
    "Wyoming server ended without a final transcript; retry dictation",
  );
  assert.equal(
    page.screen.queryByRole("button", { name: "Cancel dictation" }),
    null,
  );
  assert.deepEqual(inserted, []);
  assert.deepEqual(page.errors, []);
});

it("ignores a stale append completion", async () => {
  deferAppend = true;
  await startDictation();
  await page.user.click(
    await page.screen.findByRole("button", { name: "Stop and transcribe" }),
  );
  await waitFor(() =>
    assert.equal(calls.filter((call) => call.method === "append").length, 1),
  );
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  await startDictation();
  await page.user.click(
    await page.screen.findByRole("button", { name: "Stop and transcribe" }),
  );
  await page.screen.findByText("Uploading · 0%");
  releaseAppends.shift()!();
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  assert.equal(page.screen.queryByText("Uploading · 100%"), null);
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  releaseAppends.shift()!();
  assert.deepEqual(inserted, []);
});

it("stops capture only once when stop and cleanup overlap", async () => {
  FakeMediaRecorder.deferStop = true;
  deferBegin = true;
  await startDictation();
  await page.user.click(
    await page.screen.findByRole("button", { name: "Stop and transcribe" }),
  );
  FakeMediaRecorder.releaseStops.shift()!();
  await waitFor(() =>
    assert.equal(calls.filter((call) => call.method === "begin").length, 1),
  );
  await page.user.click(
    await page.screen.findByRole("button", { name: "Cancel dictation" }),
  );
  assert.equal(trackStops, 1);
  releaseBegin?.();
  assert.deepEqual(inserted, []);
});
