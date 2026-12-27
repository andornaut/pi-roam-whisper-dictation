// The dictation service's upload validation and end-to-end path through a fake Wyoming TCP server.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";

import { WhisperSettings } from "@andornaut/pi-roam-whisper-dictation/contract";
import {
  BACKGROUND_CONTEXT as context,
  type Ctx,
  type PiRoamPrincipal,
  type Reference,
} from "@earendil-works/pi-roam/v1";
import {
  type KindServer,
  kindServer,
} from "@earendil-works/pi-roam/v1/testing";

import { WhisperKind } from "../contract.ts";
import { whisperDictationPlugin } from "../plugin.ts";
import dictationServer from "../server.ts";
import { type FakeWyoming, startFakeWyoming } from "./fake-wyoming.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let k: KindServer<typeof WhisperKind>;
let fake: FakeWyoming;
let oldUri: string | undefined;
let oldModel: string | undefined;
let oldLanguage: string | undefined;

async function holdingSettings<T>(
  principal: PiRoamPrincipal,
  fn: (
    ref: Reference<typeof WhisperSettings>,
    ctx: Ctx<PiRoamPrincipal>,
  ) => Promise<T>,
): Promise<T> {
  return k.host.root(
    async (ctx) => {
      const ref = await ctx.get(WhisperSettings, {});
      const current = await ref.current.watch(ctx);
      current.start(async () => {});
      return fn(ref, ctx);
    },
    context,
    { principal },
  );
}

function restoreEnvironment(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

beforeEach(async () => {
  fake = await startFakeWyoming();
  oldUri = process.env.PI_ROAM_WHISPER_URI;
  oldModel = process.env.PI_ROAM_WHISPER_MODEL;
  oldLanguage = process.env.PI_ROAM_WHISPER_LANGUAGE;
  process.env.PI_ROAM_WHISPER_URI = fake.uri;
  process.env.PI_ROAM_WHISPER_MODEL = "auto";
  process.env.PI_ROAM_WHISPER_LANGUAGE = "en";
  k = await kindServer(
    { name: whisperDictationPlugin.name, root: ROOT, server: dictationServer },
    WhisperKind,
    context,
  );
});

afterEach(async () => {
  await k.close();
  await fake.close();
  restoreEnvironment("PI_ROAM_WHISPER_URI", oldUri);
  restoreEnvironment("PI_ROAM_WHISPER_MODEL", oldModel);
  restoreEnvironment("PI_ROAM_WHISPER_LANGUAGE", oldLanguage);
});

it("uploads ordered PCM chunks and returns the Wyoming transcript", async () => {
  const ann = await k.person("Ann");
  const service = await k.thingIn(k.pi);
  await k.role(k.pi, service, { kind: "person", person: ann.person }, "viewer");
  await k.holding(ann, k.pi, service, async (ref, ctx) => {
    const { upload } = await ref.begin!(
      { rate: 16_000, width: 2, channels: 1, bytes: 4 },
      ctx,
    );
    await ref.append!(
      { upload, offset: 0, audio: Buffer.from([1, 0]).toString("base64") },
      ctx,
    );
    await ref.append!(
      { upload, offset: 2, audio: Buffer.from([2, 0]).toString("base64") },
      ctx,
    );
    assert.deepEqual(await ref.finish!({ upload }, ctx), {
      text: "Never mind.",
      language: "en",
    });
  });
  assert.deepEqual(fake.pcm(), Buffer.from([1, 0, 2, 0]));
});

it("applies owner settings to new uploads without changing an existing upload's endpoint", async () => {
  const other = await startFakeWyoming({ transcript: "Other endpoint." });
  try {
    const ann = await k.person("Ann");
    await k.things.setOwner({ person: ann.person, owner: true }, context);
    const service = await k.thingIn(k.pi);
    await k.role(
      k.pi,
      service,
      { kind: "person", person: ann.person },
      "viewer",
    );
    let previous = "";
    await k.holding(ann, k.pi, service, async (ref, ctx) => {
      const begun = await ref.begin!(
        { rate: 16_000, width: 2, channels: 1, bytes: 2 },
        ctx,
      );
      previous = begun.upload;
      await ref.append!(
        {
          upload: previous,
          offset: 0,
          audio: Buffer.from([1, 0]).toString("base64"),
        },
        ctx,
      );
    });

    await holdingSettings(ann, async (ref, ctx) => {
      assert.deepEqual(
        await ref.configure(
          {
            uri: other.uri,
            model: "other-model",
            language: "",
          },
          ctx,
        ),
        { uri: other.uri, model: "other-model", language: "" },
      );
    });
    await k.holding(ann, k.pi, service, async (ref, ctx) => {
      assert.deepEqual(await ref.finish!({ upload: previous }, ctx), {
        text: "Never mind.",
        language: "en",
      });
      const begun = await ref.begin!(
        { rate: 16_000, width: 2, channels: 1, bytes: 2 },
        ctx,
      );
      await ref.append!(
        {
          upload: begun.upload,
          offset: 0,
          audio: Buffer.from([2, 0]).toString("base64"),
        },
        ctx,
      );
      assert.deepEqual(await ref.finish!({ upload: begun.upload }, ctx), {
        text: "Other endpoint.",
        language: "en",
      });
    });
    assert.deepEqual(fake.pcm(), Buffer.from([1, 0]));
    assert.deepEqual(other.pcm(), Buffer.from([2, 0]));
    const previousTranscription = fake.events.find(
      (event) => event.type === "transcribe",
    );
    assert.equal(previousTranscription?.data.name, "auto");
    assert.equal(previousTranscription?.data.language, "en");
    assert.equal(other.events[0]?.data.name, "other-model");
    assert.equal(other.events[0]?.data.language, undefined);
  } finally {
    await other.close();
  }
});

it("validates settings, denies non-owners, and persists them across reload", async () => {
  const other = await startFakeWyoming({ transcript: "Persisted endpoint." });
  try {
    const ann = await k.person("Ann");
    await k.things.setOwner({ person: ann.person, owner: true }, context);
    await holdingSettings(ann, async (ref, ctx) => {
      await ref.configure(
        {
          uri: other.uri,
          model: "persisted-model",
          language: "en",
        },
        ctx,
      );
    });
    await assert.rejects(
      holdingSettings(ann, async (ref, ctx) =>
        ref.configure({ uri: "https://example.com" }, ctx),
      ),
      (error: unknown) => {
        assert(error instanceof Error);
        assert.match(error.message, /Wyoming server URL must use tcp:/);
        assert.doesNotMatch(error.message, /PI_ROAM_WHISPER_URI/);
        return true;
      },
    );
    await holdingSettings(ann, async (ref, ctx) => {
      assert.equal(ref.current.value.uri, other.uri);
      assert.equal(ref.current.value.model, "persisted-model");
      assert.deepEqual(await ref.configure({ language: "" }, ctx), {
        uri: other.uri,
        model: "persisted-model",
        language: "",
      });
    });

    // Environment values seed a new document only. Even an invalid later value cannot block saved settings.
    process.env.PI_ROAM_WHISPER_URI = "not a URL";
    process.env.PI_ROAM_WHISPER_MODEL = "environment-model";
    process.env.PI_ROAM_WHISPER_LANGUAGE = "en";
    await k.reload();
    await holdingSettings(ann, async (ref) => {
      assert.equal(ref.current.value.uri, other.uri);
      assert.equal(ref.current.value.model, "persisted-model");
      assert.equal(ref.current.value.language, "");
    });
    const bob = await k.person("Bob");
    await assert.rejects(
      holdingSettings(bob, async () => {}),
      /owner/i,
    );
    await k.things.setOwner({ person: bob.person, owner: true }, context);
    await holdingSettings(bob, async (ref) => {
      assert.equal(ref.current.value.uri, other.uri);
    });
    await k.things.setOwner({ person: bob.person, owner: false }, context);
    await assert.rejects(
      holdingSettings(bob, async () => {}),
      /owner/i,
    );

    const service = await k.thingIn(k.pi);
    await k.role(
      k.pi,
      service,
      { kind: "person", person: ann.person },
      "viewer",
    );
    await k.holding(ann, k.pi, service, async (ref, ctx) => {
      const begun = await ref.begin!(
        { rate: 16_000, width: 2, channels: 1, bytes: 2 },
        ctx,
      );
      await ref.append!(
        {
          upload: begun.upload,
          offset: 0,
          audio: Buffer.from([3, 0]).toString("base64"),
        },
        ctx,
      );
      assert.deepEqual(await ref.finish!({ upload: begun.upload }, ctx), {
        text: "Persisted endpoint.",
        language: "en",
      });
    });
    // A non-owner viewer can still dictate through the server-side settings, without holding the settings object.
    await k.role(
      k.pi,
      service,
      { kind: "person", person: bob.person },
      "viewer",
    );
    await k.holding(bob, k.pi, service, async (ref, ctx) => {
      const begun = await ref.begin!(
        { rate: 16_000, width: 2, channels: 1, bytes: 2 },
        ctx,
      );
      await ref.append!(
        {
          upload: begun.upload,
          offset: 0,
          audio: Buffer.from([4, 0]).toString("base64"),
        },
        ctx,
      );
      assert.deepEqual(await ref.finish!({ upload: begun.upload }, ctx), {
        text: "Persisted endpoint.",
        language: "en",
      });
    });
    assert.deepEqual(other.pcm(), Buffer.from([3, 0, 4, 0]));
    const transcriptions = other.events.filter(
      (event) => event.type === "transcribe",
    );
    assert.equal(transcriptions.length, 2);
    for (const event of transcriptions) {
      assert.equal(event.data.name, "persisted-model");
      assert.equal(event.data.language, undefined);
    }
  } finally {
    await other.close();
  }
});

it("refuses out-of-order and incomplete uploads, and cancels cleanly", async () => {
  const ann = await k.person("Ann");
  const service = await k.thingIn(k.pi);
  await k.role(k.pi, service, { kind: "person", person: ann.person }, "viewer");
  await k.holding(ann, k.pi, service, async (ref, ctx) => {
    const { upload } = await ref.begin!(
      { rate: 16_000, width: 2, channels: 1, bytes: 4 },
      ctx,
    );
    await assert.rejects(
      ref.append!(
        { upload, offset: 1, audio: Buffer.from([1, 0]).toString("base64") },
        ctx,
      ),
      /order/,
    );
    await ref.append!(
      { upload, offset: 0, audio: Buffer.from([1, 0]).toString("base64") },
      ctx,
    );
    await assert.rejects(ref.finish!({ upload }, ctx), /incomplete/);
    await ref.cancel!({ upload }, ctx);
    await ref.cancel!({ upload }, ctx);
    await assert.rejects(ref.finish!({ upload }, ctx), /unknown or expired/);
  });
});
