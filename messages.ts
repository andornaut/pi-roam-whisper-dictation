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
    kindTitle: "Whisper dictation",
    settingsTitle: "Whisper dictation settings",
    settingsDescription: "Wyoming server",
    settingsHelp:
      "Applies when a new upload begins. Wyoming TCP is unencrypted; use loopback or a trusted private network.",
    serverUrl: "Server URL",
    model: "Model",
    modelHint: "Model name sent in the transcribe event",
    language: "Language",
    languageHint: "Empty uses the server's default",
    saveSettings: "Save settings",
    settingsSaved: "Settings saved",
  },
});
