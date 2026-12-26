import assert from "node:assert/strict";
import { it } from "node:test";

import { endpointFromEnv } from "../endpoint-uri.ts";
import {
  endpointFromSettings,
  settingsFromEnv,
  type SettingsValue,
} from "../settings.ts";

it("uses environment values as the initial Pi-wide settings", () => {
  assert.deepEqual(settingsFromEnv({}), {
    uri: "tcp://127.0.0.1:10300",
    model: "auto",
    language: "en",
  });
  assert.deepEqual(
    settingsFromEnv({
      PI_ROAM_WHISPER_URI: "tcp://localhost:11000",
      PI_ROAM_WHISPER_MODEL: "small",
      PI_ROAM_WHISPER_LANGUAGE: "",
    }),
    { uri: "tcp://localhost:11000", model: "small", language: "" },
  );
});

it("validates settings with the same parser as the Wyoming client", () => {
  const settings: SettingsValue = {
    uri: "tcp://[::1]:11000",
    model: "small",
    language: "",
  };
  assert.deepEqual(
    endpointFromSettings(settings),
    endpointFromEnv("environment", {
      PI_ROAM_WHISPER_URI: settings.uri,
      PI_ROAM_WHISPER_MODEL: settings.model,
      PI_ROAM_WHISPER_LANGUAGE: settings.language,
    }),
  );
  assert.equal(endpointFromSettings(settings).language, undefined);

  const invalid: Partial<SettingsValue>[] = [
    { uri: "https://example.com" },
    { uri: "tcp://user:secret@example.com:10300" },
    { uri: "tcp://example.com:10300/?x=1" },
    { uri: "tcp://example.com:10300/#fragment" },
    { uri: "tcp://example.com:0" },
    { model: "" },
    { model: "x".repeat(201) },
    { language: "x".repeat(36) },
  ];
  for (const change of invalid) {
    assert.throws(() => endpointFromSettings({ ...settings, ...change }));
  }
});

it("names validation fields for environment and settings contexts", () => {
  const settings: SettingsValue = {
    uri: "tcp://127.0.0.1:10300",
    model: "auto",
    language: "en",
  };
  const environmentCases: [Record<string, string | undefined>, string][] = [
    [{ PI_ROAM_WHISPER_URI: "not a url" }, "PI_ROAM_WHISPER_URI"],
    [{ PI_ROAM_WHISPER_MODEL: "" }, "PI_ROAM_WHISPER_MODEL"],
    [{ PI_ROAM_WHISPER_LANGUAGE: "x".repeat(36) }, "PI_ROAM_WHISPER_LANGUAGE"],
  ];
  for (const [env, field] of environmentCases) {
    const error = errorFrom(() => settingsFromEnv(env));
    assert.match(error.message, new RegExp(`^${field} `));
  }

  const settingsCases: [Partial<SettingsValue>, string][] = [
    [{ uri: "https://example.com" }, "Wyoming server URL"],
    [{ model: "" }, "Model"],
    [{ language: "x".repeat(36) }, "Language"],
  ];
  for (const [change, field] of settingsCases) {
    const error = errorFrom(() =>
      endpointFromSettings({ ...settings, ...change }),
    );
    assert.match(error.message, new RegExp(`^${field} `));
    assert.doesNotMatch(error.message, /PI_ROAM_WHISPER_/);
  }
});

function errorFrom(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    assert(error instanceof Error);
    return error;
  }
  throw new Error("Expected validation to fail");
}
