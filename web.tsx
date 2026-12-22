// The composer's start/stop dictation button. Recording and PCM conversion happen in the browser; the seeded server method
// forwards the chunks to Wyoming. A successful transcript is inserted at the caret and never sent automatically.

import { GraphicEqIcon } from "@earendil-works/elanor-icons-react/graphic-eq";
import { MicIcon } from "@earendil-works/elanor-icons-react/mic";
import { StopIcon } from "@earendil-works/elanor-icons-react/stop";
import { IconButton } from "@earendil-works/elanor-react";
import { type Context, defineFacet, idOf, Translations } from "@earendil-works/pi-roam/v1";
import { CloseIcon, useAction, useMessages, useThing, useThings } from "@earendil-works/pi-roam/v1/web";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useRef, useState } from "react";
import { MAX_SECONDS, PCM_CHUNK_BYTES, recordingMimeType, recordingToPcm, SAMPLE_RATE, toBase64 } from "./audio.ts";
import { WhisperKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { whisperDictationPlugin } from "./plugin.ts";

const NO_READ = [] as const;
type Phase = "idle" | "recording" | "converting" | "uploading" | "transcribing" | "error";

function stopRecorder(recorder: MediaRecorder): Promise<void> {
	if (recorder.state === "inactive") return Promise.resolve();
	return new Promise((resolve) => {
		recorder.addEventListener("stop", () => resolve(), { once: true });
		recorder.stop();
	});
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export default defineFacet((_host, self) => {
	composerPart(self, { slot: "controls", part: whisperDictationPlugin.id("dictate"), component: Dictate });
	self.contribute(Translations, messages.translations);
});

export function Dictate({ insert, focus, where }: ComposerButtonProps) {
	const { t } = useMessages(messages);
	const listed = useThings(where.workspace, { kind: WhisperKind });
	const row =
		listed.kind === "ready" ? listed.rows.findLast((candidate) => candidate.letIn && !candidate.hidden) : undefined;
	const hold = useThing(WhisperKind, where.workspace, row && idOf(WhisperKind, row), NO_READ);
	const service = hold.kind === "ready" ? hold.held.can.use : undefined;
	const action = useAction(service);
	const [phase, setPhase] = useState<Phase>("idle");
	const [seconds, setSeconds] = useState(0);
	const [progress, setProgress] = useState(0);
	const [error, setError] = useState<string>();
	const phaseRef = useRef<Phase>("idle");
	const operationRef = useRef(0);
	const recorderRef = useRef<MediaRecorder | undefined>(undefined);
	const streamRef = useRef<MediaStream | undefined>(undefined);
	const chunksRef = useRef<Blob[]>([]);
	const timerRef = useRef<number | undefined>(undefined);
	const uploadRef = useRef<string | undefined>(undefined);
	const serviceRef = useRef(service);
	const actionRef = useRef(action);

	useEffect(() => {
		serviceRef.current = service;
		actionRef.current = action;
	}, [service, action]);

	useEffect(
		() => () => {
			operationRef.current += 1;
			if (timerRef.current !== undefined) window.clearInterval(timerRef.current);
			if (recorderRef.current?.state === "recording") recorderRef.current.stop();
			streamRef.current?.getTracks().forEach((track) => {
				track.stop();
			});
			const upload = uploadRef.current;
			const currentService = serviceRef.current;
			if (upload !== undefined && currentService !== undefined) {
				void actionRef.current.overlap((ctx) => currentService.cancel({ upload }, ctx));
			}
		},
		[],
	);

	const updatePhase = (next: Phase) => {
		phaseRef.current = next;
		setPhase(next);
	};
	const stopCapture = () => {
		if (timerRef.current !== undefined) {
			window.clearInterval(timerRef.current);
			timerRef.current = undefined;
		}
		streamRef.current?.getTracks().forEach((track) => {
			track.stop();
		});
		streamRef.current = undefined;
	};
	const cancelUpload = () => {
		const upload = uploadRef.current;
		uploadRef.current = undefined;
		if (upload !== undefined && service !== undefined) {
			void action.overlap((ctx) => service.cancel({ upload }, ctx));
		}
	};
	const fail = (operation: number, cause: unknown) => {
		if (operation !== operationRef.current) return;
		operationRef.current += 1;
		if (recorderRef.current?.state === "recording") recorderRef.current.stop();
		recorderRef.current = undefined;
		stopCapture();
		cancelUpload();
		updatePhase("error");
		setError(errorText(cause));
		focus();
	};
	const call = async <T,>(run: (ctx: Context) => T | Promise<T>): Promise<T> => {
		const result = await action.overlap(run);
		if (result.kind === "failed") throw new Error(result.error);
		return result.value;
	};

	const stopAndTranscribe = async () => {
		if (phaseRef.current !== "recording") return;
		const operation = operationRef.current;
		const recorder = recorderRef.current;
		const currentService = service;
		if (recorder === undefined || currentService === undefined) return;
		updatePhase("converting");
		try {
			await stopRecorder(recorder);
			stopCapture();
			if (operation !== operationRef.current) return;
			const blob = new Blob(chunksRef.current, { type: recorder.mimeType });
			const pcm = await recordingToPcm(blob);
			if (operation !== operationRef.current) return;

			const begun = await call((ctx) =>
				currentService.begin({ rate: SAMPLE_RATE, width: 2, channels: 1, bytes: pcm.byteLength }, ctx),
			);
			uploadRef.current = begun.upload;
			if (operation !== operationRef.current) {
				cancelUpload();
				return;
			}
			updatePhase("uploading");
			for (let offset = 0; offset < pcm.byteLength; offset += PCM_CHUNK_BYTES) {
				if (operation !== operationRef.current) return;
				const chunk = pcm.subarray(offset, Math.min(offset + PCM_CHUNK_BYTES, pcm.byteLength));
				await call((ctx) => currentService.append({ upload: begun.upload, offset, audio: toBase64(chunk) }, ctx));
				setProgress(Math.round((Math.min(offset + PCM_CHUNK_BYTES, pcm.byteLength) * 100) / pcm.byteLength));
			}
			if (operation !== operationRef.current) return;
			updatePhase("transcribing");
			const transcript = await call((ctx) => currentService.finish({ upload: begun.upload }, ctx));
			uploadRef.current = undefined;
			if (operation !== operationRef.current) return;
			const text = transcript.text.trim();
			if (text === "") throw new Error("Whisper returned an empty transcript");
			insert(`${text} `);
			updatePhase("idle");
			setError(undefined);
			focus();
		} catch (cause) {
			fail(operation, cause);
		}
	};

	const startRecording = async () => {
		if (phaseRef.current !== "idle" && phaseRef.current !== "error") return;
		if (service === undefined) {
			setError("Whisper dictation is unavailable in this space");
			updatePhase("error");
			return;
		}
		if (navigator.mediaDevices?.getUserMedia === undefined || typeof MediaRecorder === "undefined") {
			setError("This browser does not support microphone recording");
			updatePhase("error");
			return;
		}
		const operation = ++operationRef.current;
		updatePhase("converting");
		setError(undefined);
		setSeconds(0);
		setProgress(0);
		try {
			const stream = await navigator.mediaDevices.getUserMedia({
				audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
			});
			if (operation !== operationRef.current) {
				stream.getTracks().forEach((track) => {
					track.stop();
				});
				return;
			}
			streamRef.current = stream;
			chunksRef.current = [];
			const mimeType = recordingMimeType();
			const recorder = new MediaRecorder(stream, mimeType === undefined ? undefined : { mimeType });
			recorderRef.current = recorder;
			recorder.addEventListener("dataavailable", (event) => {
				if (event.data.size > 0) chunksRef.current.push(event.data);
			});
			recorder.addEventListener("error", () => fail(operation, new Error("The browser's recorder failed")));
			recorder.start(250);
			updatePhase("recording");
			const started = Date.now();
			timerRef.current = window.setInterval(() => {
				const elapsed = (Date.now() - started) / 1000;
				setSeconds(Math.floor(elapsed));
				if (elapsed >= MAX_SECONDS) void stopAndTranscribe();
			}, 250);
		} catch (cause) {
			fail(operation, cause);
		}
	};

	const cancel = () => {
		operationRef.current += 1;
		if (recorderRef.current?.state === "recording") recorderRef.current.stop();
		stopCapture();
		cancelUpload();
		recorderRef.current = undefined;
		updatePhase("idle");
		setError(undefined);
		focus();
	};

	const busy = phase === "converting" || phase === "uploading" || phase === "transcribing";
	const label =
		phase === "recording" ? t("stop") : busy ? t("working") : phase === "error" ? t("retry") : t("dictate");
	const status =
		phase === "recording"
			? t("recording", seconds)
			: phase === "converting"
				? t("converting")
				: phase === "uploading"
					? t("uploading", progress)
					: phase === "transcribing"
						? t("transcribing")
						: error;

	return (
		<>
			<IconButton
				aria-label={label}
				title={label}
				disabled={service === undefined || busy}
				hierarchy="tertiary"
				onClick={() => {
					if (phaseRef.current === "recording") void stopAndTranscribe();
					else if (!busy) void startRecording();
				}}
			>
				{phase === "recording" ? <StopIcon /> : busy ? <GraphicEqIcon /> : <MicIcon />}
			</IconButton>
			{phase !== "idle" && (
				<IconButton aria-label={t("cancel")} title={t("cancel")} hierarchy="tertiary" onClick={cancel}>
					<CloseIcon />
				</IconButton>
			)}
			{status !== undefined && status !== "" && (
				<span
					role={phase === "error" ? "alert" : "status"}
					aria-live="polite"
					style={{ fontSize: "0.75rem", opacity: 0.8 }}
				>
					{status}
				</span>
			)}
		</>
	);
}
