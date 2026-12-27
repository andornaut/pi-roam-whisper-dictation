// The seeded dictation service and its Pi-wide settings. Environment values seed the settings document; the owner can
// change them for new uploads. Upload lifecycle and validation live in UploadStore.
import {
  type Ctx,
  defineFacet,
  type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";

import { WhisperKind } from "./contract.ts";
import { endpointFromSettings, WhisperSettingsStore } from "./settings.ts";
import { serveSettingsStore } from "./settings-store.ts";
import { UploadStore } from "./uploads.ts";

export default defineFacet((host) => {
  serveSettingsStore(host);
  const uploads = new UploadStore();
  thingServer(host, WhisperKind, {
    implement: ({ self }) => {
      const settings = self.get(WhisperSettingsStore, {});
      const endpoint = async (ctx: Ctx<PiRoamPrincipal>) => {
        // One watched object gives a consistent URI/model/language snapshot. The call context ends the watch.
        const current = await settings.current.watch(ctx);
        return endpointFromSettings(current.value);
      };
      return {
        settings: () => settings.current,
        begin: async (input, ctx) => uploads.begin(input, await endpoint(ctx)),
        append: async (input) => uploads.append(input),
        finish: async (input, ctx) => uploads.finish(input, ctx.abortSignal),
        cancel: async (input) => uploads.cancel(input),
        setSettings: (change, ctx) => settings.configure(change, ctx),
      };
    },
  });
});
