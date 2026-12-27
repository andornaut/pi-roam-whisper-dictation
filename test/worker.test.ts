import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  BACKGROUND_CONTEXT as context,
  type Context,
  type Host,
  type IdOf,
  type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import {
  ids,
  type KindServer,
  kindServer,
  runTool,
} from "@earendil-works/pi-roam/v1/testing";
import { withChordHost } from "@earendil-works/pi-roam/v1/worker";
import {
  type HarnessPart,
  KindTools,
  type KindToolsEntry,
  type SessionObjects,
} from "@earendil-works/pi-roam/v1/worker/harness";

import { type SettingsValue, WhisperKind, WhisperKindV1 } from "../contract.ts";
import { whisperDictationPlugin } from "../plugin.ts";
import dictationServer from "../server.ts";
import worker from "../worker.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const session = ids.session("whisper-settings-worker");
const principal: PiRoamPrincipal = { kind: "worker", session };
const initial: SettingsValue = {
  uri: "tcp://127.0.0.1:10300",
  model: "auto",
  language: "en",
};

let k: KindServer<typeof WhisperKind>;
let service: IdOf<typeof WhisperKind>;
let oldUri: string | undefined;
let oldModel: string | undefined;
let oldLanguage: string | undefined;

beforeEach(async () => {
  oldUri = process.env.PI_ROAM_WHISPER_URI;
  oldModel = process.env.PI_ROAM_WHISPER_MODEL;
  oldLanguage = process.env.PI_ROAM_WHISPER_LANGUAGE;
  process.env.PI_ROAM_WHISPER_URI = initial.uri;
  process.env.PI_ROAM_WHISPER_MODEL = initial.model;
  process.env.PI_ROAM_WHISPER_LANGUAGE = initial.language;
  k = await kindServer(
    { name: whisperDictationPlugin.name, root: ROOT, server: dictationServer },
    WhisperKind,
    context,
  );
  service = await k.thingIn(k.pi, "Whisper dictation");
});

afterEach(async () => {
  await k.close();
  restoreEnvironment("PI_ROAM_WHISPER_URI", oldUri);
  restoreEnvironment("PI_ROAM_WHISPER_MODEL", oldModel);
  restoreEnvironment("PI_ROAM_WHISPER_LANGUAGE", oldLanguage);
});

function restoreEnvironment(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

async function setAgentRole(role: "admin" | "viewer"): Promise<void> {
  await k.role(k.pi, service, { kind: "agent", session }, role);
}

it("keeps version 1 dictation and adds version 2 settings", () => {
  assert.equal(WhisperKindV1.contract.version, 1);
  assert.equal(WhisperKind.contract.version, 2);
  assert.equal(WhisperKind.name, WhisperKindV1.name);
});

function declaredTools(): KindToolsEntry {
  const contributions: [unknown, unknown][] = [];
  const self = {
    contribute: (registry: unknown, value: unknown) => {
      contributions.push([registry, value]);
    },
  } as unknown as Parameters<typeof worker.setup>[1];
  worker.setup({} as Parameters<typeof worker.setup>[0], self);
  const entries = contributions.find(
    ([registry]) => registry === KindTools,
  )?.[1] as readonly KindToolsEntry[] | undefined;
  const entry = entries?.find(({ kind }) => kind === WhisperKind.name);
  assert.ok(entry, "the worker facet declares the Whisper service tools");
  return entry;
}

function workerToolContext(): Context {
  const root: typeof k.host.root = (fn, rootContext, options) =>
    k.host.root(fn, rootContext, { ...options, principal });
  return withChordHost({ root } as unknown as Host<PiRoamPrincipal>, context);
}

async function callTool<T>(name: string, args: object): Promise<T> {
  const part: HarnessPart = {
    tools: declaredTools().tools({} as SessionObjects),
  };
  return JSON.parse(await runTool(part, name, args, workerToolContext())) as T;
}

it("declares public read and configure worker tools", () => {
  assert.deepEqual(
    declaredTools()
      .tools({} as SessionObjects)
      .map(({ name }) => name)
      .toSorted(),
    ["configure", "read"],
  );
});

it("reads and partially writes settings as an Admin worker", async () => {
  await setAgentRole("admin");
  const granted = await k.granted(principal, k.pi, service);
  assert.equal(granted.includes("configure"), true);
  assert.equal(granted.includes("settings"), true);

  assert.deepEqual(
    await callTool<SettingsValue>("read", { thing: service }),
    initial,
  );
  const next = { ...initial, model: "small", language: "" };
  assert.deepEqual(
    await callTool<SettingsValue>("configure", {
      thing: service,
      change: { model: "small", language: "" },
    }),
    next,
  );
  assert.deepEqual(
    await callTool<SettingsValue>("read", { thing: service }),
    next,
  );
});

it("does not expose settings to a Viewer worker", async () => {
  await setAgentRole("viewer");
  const granted = await k.granted(principal, k.pi, service);
  assert.equal(granted.includes("use"), true);
  assert.equal(granted.includes("configure"), false);
  assert.equal(granted.includes("settings"), false);
  await k.holding(principal, k.pi, service, async (ref) => {
    assert.equal(ref.settings, undefined);
    assert.equal(ref.setSettings, undefined);
  });
  await assert.rejects(
    callTool("read", { thing: service }),
    /configure|Admin|may not/,
  );
});
