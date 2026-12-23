// The Pi-wide settings document and its server-local and owner-only objects.
import type { FacetHost, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { admitOwner } from "@earendil-works/pi-roam/v1/server";

import { whisperDictationPlugin } from "./plugin.ts";
import {
  endpointFromSettings,
  settingsFromEnv,
  SettingsValue,
  WhisperSettings,
  WhisperSettingsStore,
} from "./settings.ts";

const StoredSettings = whisperDictationPlugin.document("settings", {
  schema: SettingsValue,
  version: 1,
  persist: true,
  checkpointWhen: () => true,
  initial: () => settingsFromEnv(process.env),
});

/** Serves the settings store and its owner-only remote object. */
export function serveSettingsStore(host: FacetHost<PiRoamPrincipal>): void {
  host.serve(WhisperSettingsStore, (_params, self) => {
    const stored = self.document(StoredSettings);
    return {
      current: self.derive([stored], ([current]) => current),
      configure: async (change, ctx) => {
        let saved: SettingsValue | undefined;
        await stored.change((draft) => {
          saved = {
            uri: change.uri ?? draft.uri,
            model: change.model ?? draft.model,
            language: change.language ?? draft.language,
          };
          // Validate inside the transaction so a refused endpoint leaves the old value untouched.
          endpointFromSettings(saved);
          draft.uri = saved.uri;
          draft.model = saved.model;
          draft.language = saved.language;
        }, ctx);
        if (saved === undefined) {
          throw new Error("Whisper settings were not saved");
        }
        return saved;
      },
    };
  });

  host.serve(
    WhisperSettings,
    (_params, _principal, _admitted, self) => {
      const store = self.get(WhisperSettingsStore, {});
      return {
        current: store.current,
        configure: store.configure,
      };
    },
    { admit: admitOwner },
  );
}
