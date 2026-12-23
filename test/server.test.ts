// The dictation service's upload validation and end-to-end path through a fake Wyoming TCP server.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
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
  if (oldUri === undefined) delete process.env.PI_ROAM_WHISPER_URI;
  else process.env.PI_ROAM_WHISPER_URI = oldUri;
  if (oldModel === undefined) delete process.env.PI_ROAM_WHISPER_MODEL;
  else process.env.PI_ROAM_WHISPER_MODEL = oldModel;
  if (oldLanguage === undefined) delete process.env.PI_ROAM_WHISPER_LANGUAGE;
  else process.env.PI_ROAM_WHISPER_LANGUAGE = oldLanguage;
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
