// The Pi-wide settings row on page stand-ins: owner-only visibility, live revocation, validation and one atomic save.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";

import {
  allow,
  BACKGROUND_CONTEXT as context,
  deny,
  type KeptFrom,
  Me,
} from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
  type PageStandIns,
  pageStandIns,
  type StandIn,
  type StandInValue,
  standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import { PiSettings, useMe, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { ThingPages } from "@earendil-works/pi-roam/v1/web/kit";
import { waitFor } from "@testing-library/dom";
import type { ReactNode } from "react";

import { WhisperKind } from "../contract.ts";
import { WhisperSettingsRow } from "../dictation-settings.tsx";
import { whisperDictationPlugin } from "../plugin.ts";
import {
  endpointFromSettings,
  type SettingsValue,
  WhisperSettings,
} from "../settings.ts";
import dictationWeb from "../web.tsx";

const pi = ids.workspace("pi");
const anna = ids.person("anna");
const initial: SettingsValue = {
  uri: "tcp://127.0.0.1:10300",
  model: "auto",
  language: "en",
};
const ownerNote = "Only the Pi owner can view or change these settings.";

let page: PageStandIns | undefined;
let current: StandInValue<SettingsValue>;

afterEach(async () => {
  const closing = page;
  page = undefined;
  await closing?.close(context);
});

async function open(owner: boolean, row: ReactNode = <WhisperSettingsRow />) {
  current = standInValue<SettingsValue>(initial);
  const value = current;
  const settings: StandIn = {
    serve: (host, calls) => {
      host.serve(
        WhisperSettings,
        (_params, _principal, _admitted, self) => ({
          current: value.watch(self),
          configure: async (change) => {
            calls.record({
              contract: WhisperSettings.name,
              params: {},
              method: "configure",
              args: change,
            });
            const next = { ...value.value, ...change };
            endpointFromSettings(next);
            value.set(next);
            return next;
          },
        }),
        {
          admit: (_params, _principal, self) =>
            self.derive([self.get(Me, {}).me], ([me]) =>
              me.kind === "person" && me.owner ? allow({}) : deny("owner"),
            ),
        },
      );
    },
  };
  page = await pageStandIns(
    {
      as: { person: anna, name: "Anna", owner },
      people: [person(owner)],
      tree: {
        workspace: pi,
        kind: ids.kind("pi.things.pi"),
        name: "Root",
        things: [],
      },
      serve: [settings],
      builtIns: ["things", "transcript", "mentions", "preferences"],
      facets: [{ name: "andornaut.whisper-dictation", facet: dictationWeb }],
      address: `/w/${pi}`,
    },
    context,
  );
  page.render(
    <>
      <MeProbe />
      {row}
      <RegistryProbe />
    </>,
  );
}

function person(owner: boolean) {
  return {
    person: anna,
    name: "Anna",
    owner,
    machineOwner: false,
    firstRole: null,
    roleCount: 0,
  };
}

function MeProbe() {
  const me = useMe();
  return (
    <output data-me="">
      {me?.kind === "person" ? `${me.name}:${me.owner}` : "loading"}
    </output>
  );
}

function RegistryProbe() {
  const pages = useRegistry(ThingPages);
  const registered = pages?.get(WhisperKind.name)?.value.settings !== undefined;
  return (
    <output data-things-page="">{registered ? "registered" : "missing"}</output>
  );
}

it("registers Settings only through thingPage, not This Pi", () => {
  const contributions: [unknown, unknown][] = [];
  const self = {
    contribute: (registry: unknown, value: unknown) => {
      contributions.push([registry, value]);
    },
  } as unknown as Parameters<typeof dictationWeb.setup>[1];
  dictationWeb.setup({} as Parameters<typeof dictationWeb.setup>[0], self);
  assert.equal(
    contributions.some(([registry]) => registry === PiSettings),
    false,
  );
  assert.equal(
    contributions.some(([registry]) => registry === ThingPages),
    true,
  );
});

it("shows only the owner note to a non-owner", async () => {
  await open(false);
  await page!.screen.findByText("Anna:false");
  await page!.screen.findByText(ownerNote);
  assert.equal(page!.screen.queryByLabelText("Server URL"), null);
  assert.equal(page!.screen.queryByText(initial.uri), null);
  assert.equal(page!.screen.queryByText(initial.model), null);
  assert.equal(page!.screen.queryByText(initial.language), null);
  assert.equal(
    page!.frames
      .holds()
      .some(({ contract }) => contract === WhisperSettings.name),
    false,
  );
  assert.deepEqual(page!.errors, []);
});

it("removes the inline editor when ownership is revoked and restores it on a grant", async () => {
  await open(true);
  const uri = await page!.screen.findByLabelText("Server URL");
  assert.equal((uri as HTMLInputElement).value, initial.uri);
  page!.behavior.setPiPeople([person(false)]);
  await page!.screen.findByText("Anna:false");
  await page!.screen.findByText(ownerNote);
  await waitFor(() =>
    assert.equal(page!.screen.queryByLabelText("Server URL"), null),
  );

  page!.behavior.setPiPeople([person(true)]);
  await page!.screen.findByText("Anna:true");
  await page!.screen.findByLabelText("Server URL");
  assert.equal(page!.screen.queryByText(ownerNote), null);
  assert.deepEqual(page!.errors, []);
});

it("rejects an invalid endpoint and saves URI, model and language together inline", async () => {
  await open(true);
  const uri = await page!.screen.findByLabelText("Server URL");
  const model = page!.screen.getByLabelText(/^Model/);
  const language = page!.screen.getByLabelText(/^Language/);
  assert.equal((uri as HTMLInputElement).value, initial.uri);
  assert.equal((model as HTMLInputElement).value, initial.model);
  assert.equal((language as HTMLInputElement).value, initial.language);
  await page!.screen.findByText(/Wyoming TCP is unencrypted/);

  await page!.user.clear(uri);
  await page!.user.type(uri, "https://example.com");
  await page!.user.click(
    page!.screen.getByRole("button", { name: "Save settings" }),
  );
  await page!.screen.findByText(/must use tcp:/);
  assert.deepEqual(current.value, initial);
  assert.equal(
    page!.log.calls.filter((call) => call.method === "configure").length,
    0,
  );

  const next: SettingsValue = {
    uri: "tcp://localhost:11000",
    model: "small",
    language: "",
  };
  await page!.user.clear(uri);
  await page!.user.type(uri, next.uri);
  await page!.user.clear(model);
  await page!.user.type(model, next.model);
  await page!.user.clear(language);
  await page!.user.click(
    page!.screen.getByRole("button", { name: "Save settings" }),
  );
  await page!.screen.findByText("Settings saved");
  assert.deepEqual(current.value, next);
  assert.deepEqual(
    page!.log.calls
      .filter((call) => call.method === "configure")
      .map((call) => call.args),
    [next],
  );
  assert.equal((uri as HTMLInputElement).value, next.uri);
  assert.equal((model as HTMLInputElement).value, next.model);
  assert.equal((language as HTMLInputElement).value, next.language);
  assert.notEqual(page!.screen.queryByLabelText("Server URL"), null);
  assert.deepEqual(page!.errors, []);
});

it("names form fields instead of environment variables in validation errors", async () => {
  await open(true);
  const uri = await page!.screen.findByLabelText("Server URL");
  const model = page!.screen.getByLabelText(/^Model/);
  const language = page!.screen.getByLabelText(/^Language/);
  const save = () =>
    page!.user.click(
      page!.screen.getByRole("button", { name: "Save settings" }),
    );

  await page!.user.clear(uri);
  await page!.user.type(uri, "https://example.com");
  await save();
  await page!.screen.findByText(/Server URL must use tcp:/);
  assert.equal(page!.screen.queryByText(/PI_ROAM_WHISPER_/), null);

  await page!.user.clear(uri);
  await page!.user.type(uri, initial.uri);
  await page!.user.clear(model);
  await save();
  await page!.screen.findByText("Model must not be empty");
  assert.equal(page!.screen.queryByText(/PI_ROAM_WHISPER_/), null);

  await page!.user.type(model, initial.model);
  await page!.user.clear(language);
  await page!.user.type(language, "x".repeat(36));
  await save();
  await page!.screen.findByText("Language must be at most 35 characters");
  assert.equal(page!.screen.queryByText(/PI_ROAM_WHISPER_/), null);
  assert.deepEqual(current.value, initial);
  assert.equal(
    page!.log.calls.filter((call) => call.method === "configure").length,
    0,
  );
  assert.deepEqual(page!.errors, []);
});

it("shows the editor inline without an intermediate row or sheet", async () => {
  await open(true);
  await page!.screen.findByLabelText("Server URL");
  assert.equal(document.querySelector("[data-whisper-settings-row]"), null);
  assert.equal(document.querySelector("[data-whisper-settings-sheet]"), null);
  assert.notEqual(document.querySelector("[data-whisper-settings-form]"), null);
  assert.deepEqual(page!.errors, []);
});

it("registers the same editor as the kind's thingPage Settings part", async () => {
  await open(true);
  await page!.screen.findByText("registered");
  assert.deepEqual(page!.errors, []);
});

type RowProps = Parameters<typeof WhisperSettingsRow>[0];

async function assertReadOnly(props: RowProps) {
  await open(true, <WhisperSettingsRow {...props} />);
  await page!.screen.findByText(initial.uri);
  const row = page!.screen
    .getByText(initial.uri)
    .closest("[data-whisper-settings-row]");
  assert.notEqual(row, null);
  await page!.user.click(row!);
  assert.equal(page!.screen.queryByLabelText("Server URL"), null);
  assert.deepEqual(page!.errors, []);
}

it("does not open the editor when the host shows the part read only", async () => {
  await assertReadOnly({ readOnly: true });
});

it("does not open the editor for a kept file", async () => {
  const kept: KeptFrom = {
    keeper: whisperDictationPlugin.name,
    layer: "pi",
    file: "pi.json",
  };
  await assertReadOnly({ kept });
});
