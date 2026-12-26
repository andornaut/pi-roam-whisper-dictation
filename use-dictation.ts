// Recording state and effects for composer dictation. Each operation owns its recorder, stream, chunks, timer and
// upload cancellation. Callbacks may touch shared UI only while their operation is current, and cleanup is idempotent.
import { type Context, idOf } from "@earendil-works/pi-roam/v1";
import { useAction, useThing, useThings } from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import {
  MAX_SECONDS,
  PCM_CHUNK_BYTES,
  recordingMimeType,
  recordingToPcm,
  SAMPLE_RATE,
  toBase64,
} from "./audio.ts";
import { WhisperKind } from "./contract.ts";

const NO_READ = [] as const;
type Phase =
  | "idle"
  | "permission"
  | "recording"
  | "converting"
  | "uploading"
  | "transcribing"
  | "error";
type Availability =
  | { readonly kind: "loading" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "failed"; readonly error: string }
  | { readonly kind: "ready" };
type DictationOptions = Pick<
  ComposerButtonProps,
  "insert" | "focus" | "where"
> & {
  readonly send: () => void;
};

type CancelResult =
  | { readonly kind: "done"; readonly value: unknown }
  | { readonly kind: "failed"; readonly error: string };

type OwnedUpload = {
  readonly id: string;
  readonly cancel: () => Promise<CancelResult>;
};

type Operation = {
  phase: Phase;
  recorder: MediaRecorder | undefined;
  stream: MediaStream | undefined;
  chunks: Blob[];
  timer: number | undefined;
  upload: OwnedUpload | undefined;
  captureStopped: boolean;
  cleaned: boolean;
};

type CleanupError = {
  readonly operation: Operation;
  readonly message: string;
};

function stopRecorder(recorder: MediaRecorder): Promise<void> {
  if (recorder.state === "inactive") {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    recorder.addEventListener("stop", () => resolve(), { once: true });
    recorder.stop();
  });
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function deriveAvailability(
  listed: Availability,
  row: unknown,
  hold: Availability,
  service: unknown,
): Availability {
  if (listed.kind === "loading") {
    return { kind: "loading" };
  }
  if (listed.kind === "failed") {
    return { kind: "failed", error: listed.error };
  }
  if (listed.kind !== "ready" || row === undefined) {
    return { kind: "unavailable" };
  }
  if (hold.kind === "loading") {
    return { kind: "loading" };
  }
  if (hold.kind === "failed") {
    return { kind: "failed", error: hold.error };
  }
  if (service === undefined) {
    return { kind: "unavailable" };
  }
  return { kind: "ready" };
}

export function useDictation({ focus, insert, send, where }: DictationOptions) {
  const listed = useThings(where.workspace, { kind: WhisperKind });
  const row =
    listed.kind === "ready"
      ? listed.rows.findLast(
          (candidate) => candidate.letIn && !candidate.hidden,
        )
      : undefined;
  const hold = useThing(
    WhisperKind,
    where.workspace,
    row && idOf(WhisperKind, row),
    NO_READ,
  );
  const service = hold.kind === "ready" ? hold.held.can.use : undefined;
  const availability = deriveAvailability(listed, row, hold, service);
  const action = useAction(service);
  const [phase, setPhase] = useState<Phase>("idle");
  const [seconds, setSeconds] = useState(0);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string>();
  const [cleanupErrors, setCleanupErrors] = useState<CleanupError[]>([]);
  const cleanupError = cleanupErrors[0];
  const phaseRef = useRef<Phase>("idle");
  const operationRef = useRef<Operation | undefined>(undefined);

  const isCurrent = (operation: Operation) =>
    operationRef.current === operation && !operation.cleaned;
  const setOperationPhase = (operation: Operation, next: Phase) => {
    if (!isCurrent(operation)) {
      return;
    }
    operation.phase = next;
    phaseRef.current = next;
    setPhase(next);
  };
  const stopCapture = (operation: Operation) => {
    if (operation.captureStopped) {
      return;
    }
    operation.captureStopped = true;
    if (operation.timer !== undefined) {
      window.clearInterval(operation.timer);
      operation.timer = undefined;
    }
    if (operation.recorder?.state === "recording") {
      operation.recorder.stop();
    }
    operation.stream?.getTracks().forEach((track) => {
      track.stop();
    });
    operation.stream = undefined;
  };
  const cleanupOperation = (operation: Operation) => {
    if (operation.cleaned) {
      return;
    }
    operation.cleaned = true;
    stopCapture(operation);
    if (operationRef.current === operation) {
      operationRef.current = undefined;
    }
  };
  const clearCleanupError = (operation: Operation) => {
    setCleanupErrors((current) => {
      const next = current.filter((entry) => entry.operation !== operation);
      return next.length === current.length ? current : next;
    });
  };
  const reportCleanupError = (operation: Operation, message: string) => {
    setCleanupErrors((current) => {
      const existing = current.some((entry) => entry.operation === operation);
      if (existing) {
        return current.map((entry) =>
          entry.operation === operation ? { operation, message } : entry,
        );
      }
      return [...current, { operation, message }];
    });
  };
  const cancelUpload = async (operation: Operation) => {
    const owned = operation.upload;
    if (owned === undefined) {
      clearCleanupError(operation);
      return;
    }
    let result: CancelResult;
    try {
      result = await owned.cancel();
    } catch (cause) {
      result = { kind: "failed", error: errorText(cause) };
    }
    // A finish or another cancellation may already have settled this upload.
    // Its late result must not recreate error state.
    if (operation.upload !== owned) {
      clearCleanupError(operation);
      return;
    }
    if (
      result.kind === "failed" &&
      !result.error.includes("unknown or expired upload")
    ) {
      reportCleanupError(
        operation,
        `Could not cancel upload ${owned.id}: ${result.error}`,
      );
      return;
    }
    operation.upload = undefined;
    clearCleanupError(operation);
  };
  const completeOperation = (
    operation: Operation,
    next: Phase,
    message?: string,
  ) => {
    const current = operationRef.current === operation;
    cleanupOperation(operation);
    if (current) {
      phaseRef.current = next;
      setPhase(next);
      setError(message);
    }
    void cancelUpload(operation);
  };
  const fail = (operation: Operation, cause: unknown) => {
    if (!isCurrent(operation)) {
      cleanupOperation(operation);
      void cancelUpload(operation);
      return;
    }
    completeOperation(operation, "error", errorText(cause));
    focus();
  };
  const failStart = (message: string) => {
    setError(message);
    phaseRef.current = "error";
    setPhase("error");
  };
  const call = async <T>(run: (ctx: Context) => T | Promise<T>): Promise<T> => {
    const result = await action.overlap(run);
    if (result.kind === "failed") {
      throw new Error(result.error);
    }
    return result.value;
  };

  const stopAndTranscribe = async (
    operation: Operation,
    sendAfterSuccess = false,
  ) => {
    if (!isCurrent(operation) || operation.phase !== "recording") {
      return;
    }
    const recorder = operation.recorder;
    const currentService = service;
    if (recorder === undefined || currentService === undefined) {
      return;
    }
    setOperationPhase(operation, "converting");
    try {
      await stopRecorder(recorder);
      if (!isCurrent(operation)) {
        return;
      }
      stopCapture(operation);
      const blob = new Blob(operation.chunks, { type: recorder.mimeType });
      const pcm = await recordingToPcm(blob);
      if (!isCurrent(operation)) {
        return;
      }

      const begun = await call((ctx) =>
        currentService.begin(
          { rate: SAMPLE_RATE, width: 2, channels: 1, bytes: pcm.byteLength },
          ctx,
        ),
      );
      const owned: OwnedUpload = {
        id: begun.upload,
        cancel: () =>
          action.overlap((ctx) =>
            currentService.cancel({ upload: begun.upload }, ctx),
          ),
      };
      // eslint-disable-next-line require-atomic-updates -- operation owns this upload; isCurrent is checked next
      operation.upload = owned;
      if (!isCurrent(operation)) {
        void cancelUpload(operation);
        return;
      }
      setOperationPhase(operation, "uploading");
      const uploadCurrent = () =>
        isCurrent(operation) && operation.upload === owned;
      for (let offset = 0; offset < pcm.byteLength; offset += PCM_CHUNK_BYTES) {
        if (!uploadCurrent()) {
          void cancelUpload(operation);
          return;
        }
        const chunk = pcm.subarray(
          offset,
          Math.min(offset + PCM_CHUNK_BYTES, pcm.byteLength),
        );
        // eslint-disable-next-line no-await-in-loop -- chunks are appended in order with backpressure
        await call((ctx) =>
          currentService.append(
            { upload: begun.upload, offset, audio: toBase64(chunk) },
            ctx,
          ),
        );
        if (!uploadCurrent()) {
          void cancelUpload(operation);
          return;
        }
        setProgress(
          Math.round(
            (Math.min(offset + PCM_CHUNK_BYTES, pcm.byteLength) * 100) /
              pcm.byteLength,
          ),
        );
      }
      if (!uploadCurrent()) {
        void cancelUpload(operation);
        return;
      }
      setOperationPhase(operation, "transcribing");
      const transcript = await call((ctx) =>
        currentService.finish({ upload: begun.upload }, ctx),
      );
      const current = uploadCurrent();
      if (operation.upload === owned) {
        operation.upload = undefined;
      }
      clearCleanupError(operation);
      if (!current) {
        return;
      }
      const text = transcript.text.trim();
      if (text === "") {
        throw new Error("Whisper returned an empty transcript");
      }
      insert(`${text} `);
      if (!isCurrent(operation)) {
        return;
      }
      completeOperation(operation, "idle");
      if (sendAfterSuccess) {
        send();
      } else {
        focus();
      }
    } catch (cause) {
      fail(operation, cause);
    }
  };

  const startRecording = async () => {
    if (cleanupError !== undefined) {
      return;
    }
    if (phaseRef.current !== "idle" && phaseRef.current !== "error") {
      return;
    }
    if (service === undefined) {
      failStart("Whisper dictation is unavailable in this space");
      return;
    }
    if (!window.isSecureContext) {
      failStart("Microphone recording requires HTTPS or localhost");
      return;
    }
    if (
      navigator.mediaDevices?.getUserMedia === undefined ||
      typeof MediaRecorder === "undefined"
    ) {
      failStart("This browser does not support microphone recording");
      return;
    }
    const operation: Operation = {
      phase: "permission",
      recorder: undefined,
      stream: undefined,
      chunks: [],
      timer: undefined,
      upload: undefined,
      captureStopped: false,
      cleaned: false,
    };
    operationRef.current = operation;
    phaseRef.current = "permission";
    setPhase("permission");
    setError(undefined);
    setSeconds(0);
    setProgress(0);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (!isCurrent(operation)) {
        stream.getTracks().forEach((track) => {
          track.stop();
        });
        return;
      }
      operation.stream = stream;
      operation.chunks = [];
      const mimeType = recordingMimeType();
      const recorder = new MediaRecorder(
        stream,
        mimeType === undefined ? undefined : { mimeType },
      );
      operation.recorder = recorder;
      recorder.addEventListener("dataavailable", (event) => {
        if (!isCurrent(operation) || operation.recorder !== recorder) {
          return;
        }
        if (event.data.size > 0) {
          operation.chunks.push(event.data);
        }
      });
      recorder.addEventListener("error", () =>
        fail(operation, new Error("The browser's recorder failed")),
      );
      recorder.start(250);
      setOperationPhase(operation, "recording");
      const started = Date.now();
      operation.timer = window.setInterval(() => {
        if (!isCurrent(operation)) {
          return;
        }
        const elapsed = (Date.now() - started) / 1000;
        setSeconds(Math.floor(elapsed));
        if (elapsed >= MAX_SECONDS) {
          void stopAndTranscribe(operation);
        }
      }, 250);
    } catch (cause) {
      fail(operation, cause);
    }
  };

  const cancelCurrent = () => {
    const operation = operationRef.current;
    if (operation === undefined) {
      phaseRef.current = "idle";
      setPhase("idle");
      setError(undefined);
    } else {
      completeOperation(operation, "idle");
    }
    focus();
  };
  const activate = () => {
    const operation = operationRef.current;
    if (operation?.phase === "recording") {
      void stopAndTranscribe(operation);
    } else if (
      phase !== "permission" &&
      phase !== "converting" &&
      phase !== "uploading" &&
      phase !== "transcribing"
    ) {
      void startRecording();
    }
  };
  const activateAndSend = () => {
    const operation = operationRef.current;
    if (operation?.phase === "recording") {
      void stopAndTranscribe(operation, true);
    }
  };
  const retryCleanup = () => {
    if (cleanupError !== undefined) {
      void cancelUpload(cleanupError.operation);
    }
  };

  const cleanup = useEffectEvent(() => {
    const operation = operationRef.current;
    if (operation !== undefined) {
      cleanupOperation(operation);
      void cancelUpload(operation);
    }
  });
  useEffect(() => cleanup, []);

  const busy =
    phase === "permission" ||
    phase === "converting" ||
    phase === "uploading" ||
    phase === "transcribing";
  return {
    service,
    availability,
    phase,
    seconds,
    progress,
    error,
    busy,
    cleanupError,
    retryCleanup,
    cancel: cancelCurrent,
    activate,
    activateAndSend,
  };
}
