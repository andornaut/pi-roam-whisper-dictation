// The seeded dictation service on the server. The endpoint is owner-controlled environment, not editable by page users.
// Upload lifecycle and validation live in UploadStore; this facet only admits callers and supplies the request signal.
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { WhisperKind } from "./contract.ts";
import { UploadStore } from "./uploads.ts";
import { endpointFromEnv } from "./wyoming.ts";

export default defineFacet((host) => {
  const uploads = new UploadStore(endpointFromEnv(process.env));
  thingServer(host, WhisperKind, {
    implement: () => ({
      begin: async (input) => uploads.begin(input),
      append: async (input) => uploads.append(input),
      finish: async (input, ctx) => uploads.finish(input, ctx.abortSignal),
      cancel: async (input) => uploads.cancel(input),
    }),
  });
});
