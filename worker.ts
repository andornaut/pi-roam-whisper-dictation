// Public worker tools for the Pi-wide Whisper settings. Every call opens the service as the session's agents and
// requires Configure (Admin), so the existing Viewer dictation grant cannot read or change the microphone endpoint.
import {
  agentTool,
  defineFacet,
  obj,
  Workspace,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
  answered,
  defineTool,
  getThingWith,
  thingTools,
} from "@earendil-works/pi-roam/v1/worker/harness";

import {
  SettingsChange,
  SettingsValue,
  WhisperId,
  WhisperKind,
} from "./contract.ts";

const WHISPER_FROM = `\`thing\` from ${agentTool(Workspace.name, "things")}`;

export default defineFacet((_host, self) => {
  thingTools(self, WhisperKind, {
    description:
      "Whisper dictation: its Pi-wide Wyoming endpoint, model and language (Configure: Admin).",
    tools: () => [readSettings(), configureSettings()],
  });
});

/** Read the complete settings triple through the public Configure grant. */
function readSettings() {
  return defineTool({
    name: "read",
    description:
      `Reads the Whisper dictation settings (${WHISPER_FROM}); needs Configure (Admin). ` +
      "Answers `{ uri, model, language }`.",
    parameters: obj({ thing: WhisperId }),
    structuredOutputSchema: SettingsValue,
    replay: "safe",
    execute: async ({ thing }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const ref = await getThingWith(WhisperKind, thing, "configure", ctx);
          return ref.settings.value;
        }, context),
      ),
  });
}

/** Apply a partial settings change through the same store and validation as the owner UI. */
function configureSettings() {
  return defineTool({
    name: "configure",
    description:
      `Changes the given Whisper dictation settings (${WHISPER_FROM}); omitted fields keep their values. ` +
      "Needs Configure (Admin). Answers the complete `{ uri, model, language }` now stored.",
    parameters: obj({ thing: WhisperId, change: SettingsChange }),
    structuredOutputSchema: SettingsValue,
    execute: async ({ change, thing }, _api, context) =>
      answered(
        await chord(
          async (ctx) =>
            (
              await getThingWith(WhisperKind, thing, "configure", ctx)
            ).setSettings(change, ctx),
          context,
        ),
      ),
  });
}
