// Pi-wide Whisper settings: schemas shared by the server and UI, plus the local store and owner-only remote object.
import {
  method,
  obj,
  opt,
  Server,
  type Static,
  str,
} from "@earendil-works/pi-roam/v1";

import { endpointFromEnv, type WyomingEndpoint } from "./endpoint-uri.ts";
import { whisperDictationPlugin } from "./plugin.ts";

export const SettingsUri = str({ min: 1 });
export const SettingsModel = str({ min: 1, max: 200 });
export const SettingsLanguage = str({ max: 35 });

/** Every setting stored together, so one upload gets one consistent endpoint snapshot. */
export const SettingsValue = obj({
  uri: SettingsUri,
  model: SettingsModel,
  language: SettingsLanguage,
});
export type SettingsValue = Static<typeof SettingsValue>;

/** A partial settings change; omitted fields keep their current values. */
export const SettingsChange = obj({
  uri: opt(SettingsUri),
  model: opt(SettingsModel),
  language: opt(SettingsLanguage),
});
export type SettingsChange = Static<typeof SettingsChange>;

/** The environment's initial values for a new settings document. */
export function settingsFromEnv(
  env: Record<string, string | undefined>,
): SettingsValue {
  const endpoint = endpointFromEnv("environment", env);
  return {
    uri: env.PI_ROAM_WHISPER_URI ?? "tcp://127.0.0.1:10300",
    model: endpoint.model,
    language: endpoint.language ?? "",
  };
}

/** Validates a complete settings value and converts it to the Wyoming client's endpoint. */
export function endpointFromSettings(settings: SettingsValue): WyomingEndpoint {
  return endpointFromEnv("settings", {
    PI_ROAM_WHISPER_URI: settings.uri,
    PI_ROAM_WHISPER_MODEL: settings.model,
    PI_ROAM_WHISPER_LANGUAGE: settings.language,
  });
}

/** Server-local settings shared with dictation. Web facets cannot hold this local contract. */
export const WhisperSettingsStore = whisperDictationPlugin.local(
  "settings-store",
  {
    version: 1,
    params: {},
    members: {
      current: SettingsValue,
      configure: method(SettingsChange, SettingsValue),
    },
  },
);

/** The Pi owner's live settings object. The server admits only the live owner. */
export const WhisperSettings = whisperDictationPlugin.remote("settings", {
  version: 1,
  params: {},
  hostAddress: () => Server(),
  admission: obj({}),
  state: {
    current: SettingsValue,
  },
  methods: {
    configure: method(SettingsChange, SettingsValue),
  },
});
