// Text shown by the dictation button and its service tick.
import { whisperDictationPlugin } from "./plugin.ts";

export const messages = whisperDictationPlugin.messages({
  en: {
    tickUse: "Record and transcribe with the configured Whisper server",
    tickConfigure: "Read or change the Pi-wide Whisper dictation settings",
    dictate: "Dictate with Whisper",
    stop: "Stop and transcribe",
    stopTranscribeAndSend: "Stop, transcribe, and send",
    working: "Processing Whisper dictation",
    retry: "Retry Whisper dictation",
    cancel: "Cancel dictation",
    retryCleanup: "Retry upload cleanup",
    loadingDictation: "Loading Whisper dictation…",
    unavailableDictation: "Whisper dictation is unavailable in this space",
    failedDictation: (error: string) =>
      `Whisper dictation could not be loaded: ${error}`,
    recording: (seconds: number) => `Recording · ${seconds}s`,
    permission: "Waiting for microphone permission",
    converting: "Processing audio…",
    uploading: (progress: number) => `Uploading · ${progress}%`,
    transcribing: "Transcribing…",
    kindTitle: "Whisper dictation",
    settingsTitle: "Whisper dictation settings",
    settingsDescription: "Wyoming server",
    settingsScope:
      "Pi-wide dictation settings. Changes apply to new uploads; active uploads keep their original settings.",
    settingsHelp:
      "Wyoming TCP is unencrypted; use loopback or a trusted private network.",
    settingsOwnerOnly: "Only the Pi owner can view or change these settings.",
    serverUrl: "Wyoming server URL",
    model: "Model",
    modelHint: "Model name sent in the transcribe event",
    language: "Language",
    languageHint: "Empty uses the server's default",
    settingsSaved: "Settings saved",
  },
});
