// Text shown by the dictation button and its service tick.
import { whisperDictationPlugin } from "./plugin.ts";

export const messages = whisperDictationPlugin.messages({
  en: {
    tickUse: "Record and transcribe with the local Whisper server",
    dictate: "Dictate with Whisper",
    stop: "Stop and transcribe",
    working: "Transcribing with Whisper",
    retry: "Retry Whisper dictation",
    cancel: "Cancel dictation",
    retryCleanup: "Retry upload cleanup",
    loadingDictation: "Loading Whisper dictation…",
    unavailableDictation: "Whisper dictation is unavailable in this space",
    recording: (seconds: number) => `Recording · ${seconds}s`,
    converting: "Processing audio…",
    uploading: (progress: number) => `Uploading · ${progress}%`,
    transcribing: "Transcribing…",
  },
});
