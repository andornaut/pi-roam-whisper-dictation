// The Pi-wide settings row on page stand-ins: owner-only visibility, live revocation, validation
// and atomic blur writes.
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
import { fireEvent, waitFor } from "@testing-library/dom";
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
const scopeNote =
  "Pi-wide dictation settings. Changes apply to new uploads; active uploads keep their original settings.";

let page: PageStandIns | undefined;
let current: StandInValue<SettingsValue>;

afterEach(async () => {
  const closing = page;
  page = undefined;
  await closing?.close(context);
});

type ConfigureOverride = (change: SettingsValue) => Promise<SettingsValue>;

async function open(
  owner: boolean,
  row: ReactNode = <WhisperSettingsRow />,
  configureOverride?: ConfigureOverride,
) {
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
            const saved = configureOverride
              ? await configureOverride(next)
              : next;
            endpointFromSettings(saved);
            value.set(saved);
            return saved;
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

async function openEditor(configureOverride?: ConfigureOverride) {
  await open(true, <WhisperSettingsRow />, configureOverride);
  const uri = (await page!.screen.findByLabelText(
    "Wyoming server URL",
  )) as HTMLInputElement;
  const model = page!.screen.getByLabelText("Model") as HTMLInputElement;
  const language = page!.screen.getByLabelText("Language") as HTMLInputElement;
  return { language, model, uri };
}

function configureCalls() {
  return page!.log.calls.filter((call) => call.method === "configure");
}

async function assertSaved(expected: SettingsValue, count: number) {
  await waitFor(() => {
    assert.deepEqual(current.value, expected);
    assert.equal(configureCalls().length, count);
    assert.notEqual(page!.screen.queryByText("Settings saved"), null);
  });
  assert.notEqual(
    document.querySelector("[data-whisper-settings-saved]"),
    null,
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
  assert.equal(page!.screen.queryByLabelText("Wyoming server URL"), null);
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
  const uri = await page!.screen.findByLabelText("Wyoming server URL");
  assert.equal((uri as HTMLInputElement).value, initial.uri);
  page!.behavior.setPiPeople([person(false)]);
  await page!.screen.findByText("Anna:false");
  await page!.screen.findByText(ownerNote);
  await waitFor(() =>
    assert.equal(page!.screen.queryByLabelText("Wyoming server URL"), null),
  );

  page!.behavior.setPiPeople([person(true)]);
  await page!.screen.findByText("Anna:true");
  await page!.screen.findByLabelText("Wyoming server URL");
  assert.equal(page!.screen.queryByText(ownerNote), null);
  assert.deepEqual(page!.errors, []);
});

it("shows the Pi-wide scope note before the fields", async () => {
  const { language, model, uri } = await openEditor();
  const note = page!.screen.getByText(scopeNote);
  for (const input of [uri, model, language]) {
    assert.notEqual(
      note.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING,
      0,
    );
  }
  assert.deepEqual(page!.errors, []);
});

it("connects the field descriptions without a server heading or Save button", async () => {
  const { language, model, uri } = await openEditor();
  const form = document.querySelector("[data-whisper-settings-form]");
  assert.notEqual(form, null);
  assert.equal(form!.querySelector("fieldset"), null);
  assert.equal(page!.screen.queryByText("Wyoming server"), null);
  for (const input of [uri, model, language]) {
    assert.equal(form!.contains(input), true);
  }
  assertDescription(
    uri,
    "Wyoming TCP is unencrypted; use loopback or a trusted private network.",
  );
  assertDescription(model, "Model name sent in the transcribe event");
  assertDescription(language, "Empty uses the server's default");
  assert.equal(document.querySelector("[data-whisper-settings-uri]"), uri);
  assert.equal(document.querySelector("[data-whisper-settings-model]"), model);
  assert.equal(
    document.querySelector("[data-whisper-settings-language]"),
    language,
  );
  assert.equal(
    page!.screen.queryByRole("button", { name: "Save settings" }),
    null,
  );
  assert.equal(document.querySelector("[data-whisper-settings-save]"), null);
  assert.deepEqual(page!.errors, []);
});

function assertDescription(input: HTMLInputElement, text: string) {
  const description = page!.screen.getByText(text);
  const describedBy =
    input.getAttribute("aria-describedby")?.split(/\s+/) ?? [];
  assert.notEqual(description.id, "");
  assert.equal(describedBy.includes(description.id), true);
}

it("commits the complete trimmed triple on each blur", async () => {
  const { language, model, uri } = await openEditor();
  const first: SettingsValue = { ...initial, uri: "tcp://localhost:11000" };
  await page!.user.clear(uri);
  await page!.user.type(uri, ` ${first.uri} `);
  await page!.user.tab();
  await assertSaved(first, 1);
  assert.equal(uri.value, first.uri);

  const second: SettingsValue = { ...first, model: "small" };
  await page!.user.clear(model);
  await page!.user.type(model, " small ");
  await page!.user.tab();
  await assertSaved(second, 2);
  assert.equal(model.value, second.model);

  const next: SettingsValue = { ...second, language: "" };
  await page!.user.clear(language);
  await page!.user.tab();
  await assertSaved(next, 3);
  assert.deepEqual(
    configureCalls().map((call) => call.args),
    [first, second, next],
  );
  assert.equal(language.value, "");
  assert.deepEqual(page!.errors, []);
});

it("retains Enter without a second write on blur", async () => {
  const { model } = await openEditor();
  const next = { ...initial, model: "small" };
  await page!.user.clear(model);
  await page!.user.type(model, " small {Enter}");
  await assertSaved(next, 1);
  await page!.user.tab();
  assert.equal(configureCalls().length, 1);
  assert.deepEqual(configureCalls()[0]?.args, next);
  assert.deepEqual(page!.errors, []);
});

it("does not write a focus-only or unchanged trimmed blur", async () => {
  const { uri } = await openEditor();
  await page!.user.click(uri);
  await page!.user.tab();
  await page!.user.click(uri);
  await page!.user.type(uri, " ");
  await page!.user.tab();
  await waitFor(() => assert.equal(uri.value, initial.uri));
  assert.equal(configureCalls().length, 0);
  assert.deepEqual(current.value, initial);
  assert.equal(page!.screen.queryByText("Settings saved"), null);
  assert.deepEqual(page!.errors, []);
});

it("marks only Wyoming server URL invalid for an endpoint validation failure", async () => {
  const { language, model, uri } = await openEditor();
  await assertValidation(uri, [model, language], "https://example.com", {
    message: /^Wyoming server URL must use tcp:/,
  });
});

it("marks only Model invalid when it is empty", async () => {
  const { language, model, uri } = await openEditor();
  await assertValidation(model, [uri, language], "", {
    message: "Model must not be empty",
  });
});

it("marks only Language invalid when it is too long", async () => {
  const { language, model, uri } = await openEditor();
  await assertValidation(language, [uri, model], "x".repeat(36), {
    message: "Language must be at most 35 characters",
  });
});

async function assertValidation(
  input: HTMLInputElement,
  others: HTMLInputElement[],
  value: string,
  expected: { readonly message: string | RegExp },
) {
  await page!.user.clear(input);
  if (value !== "") {
    await page!.user.type(input, value);
  }
  await page!.user.tab();
  await page!.screen.findByText(expected.message);
  assert.equal(input.getAttribute("aria-invalid"), "true");
  for (const other of others) {
    assert.notEqual(other.getAttribute("aria-invalid"), "true");
  }
  assert.equal(page!.screen.queryByText(/PI_ROAM_WHISPER_/), null);
  assert.deepEqual(current.value, initial);
  assert.equal(configureCalls().length, 0);
  assert.deepEqual(page!.errors, []);
}

it("keeps every input read only and starts no second write while pending", async () => {
  const answer = Promise.withResolvers<SettingsValue>();
  const next = { ...initial, uri: "tcp://localhost:11000" };
  const { language, model, uri } = await openEditor(() => answer.promise);
  await page!.user.clear(uri);
  await page!.user.type(uri, next.uri);
  await page!.user.tab();
  await waitFor(() => {
    assert.equal(configureCalls().length, 1);
    assert.equal(uri.readOnly, true);
    assert.equal(model.readOnly, true);
    assert.equal(language.readOnly, true);
  });

  await page!.user.type(model, "late{Enter}");
  await page!.user.tab();
  assert.equal(model.value, initial.model);
  assert.equal(configureCalls().length, 1);
  answer.resolve(next);
  await assertSaved(next, 1);
  assert.equal(uri.readOnly, false);
  assert.equal(model.readOnly, false);
  assert.equal(language.readOnly, false);
  assert.deepEqual(page!.errors, []);
});

it("keeps a failed draft for retry", async () => {
  const attempts: SettingsValue[] = [];
  const next = { ...initial, model: "small" };
  const { model } = await openEditor(async (change) => {
    attempts.push(change);
    if (attempts.length === 1) {
      throw new Error("refused");
    }
    return change;
  });
  await page!.user.clear(model);
  await page!.user.type(model, "small{Enter}");
  await page!.screen.findByText(/refused/);
  await waitFor(() => assert.equal(model.readOnly, false));
  assert.equal(model.value, "small");
  assert.deepEqual(current.value, initial);
  assert.equal(page!.screen.queryByText("Settings saved"), null);

  await page!.user.type(model, "{Enter}");
  await assertSaved(next, 2);
  assert.deepEqual(attempts, [next, next]);
  assert.equal(model.value, "small");
  assert.deepEqual(page!.errors, []);
});

it("does not let a stale success overwrite a newer draft or show saved", async () => {
  const first = Promise.withResolvers<SettingsValue>();
  const attempts: SettingsValue[] = [];
  const { model } = await openEditor((change) => {
    attempts.push(change);
    return attempts.length === 1 ? first.promise : Promise.resolve(change);
  });
  const stale = { ...initial, model: "first" };
  await page!.user.clear(model);
  await page!.user.type(model, "first");
  await page!.user.tab();
  await waitFor(() => assert.equal(model.readOnly, true));

  // Represent an edit queued before the pending read-only state rendered.
  fireEvent.change(model, { target: { value: "newer" } });
  await waitFor(() => assert.equal(model.value, "newer"));
  first.resolve(stale);
  await waitFor(() => assert.equal(model.readOnly, false));
  assert.equal(model.value, "newer");
  assert.deepEqual(current.value, stale);
  assert.equal(page!.screen.queryByText("Settings saved"), null);

  const newer = { ...initial, model: "newer" };
  await page!.user.tab();
  await assertSaved(newer, 2);
  assert.deepEqual(attempts, [stale, newer]);
  assert.equal(model.value, "newer");
  assert.deepEqual(page!.errors, []);
});

it("shows the editor inline without an intermediate row or sheet", async () => {
  await open(true);
  await page!.screen.findByLabelText("Wyoming server URL");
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
  assert.equal(page!.screen.queryByLabelText("Wyoming server URL"), null);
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
