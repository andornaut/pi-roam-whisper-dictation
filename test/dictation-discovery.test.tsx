// The registered Whisper Settings part, rendered by the public ThingPart at the seeded thing's home workspace.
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
  standIn,
  standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import { ThingPart, useMe } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";

import { WhisperKind } from "../contract.ts";
import { whisperDictationPlugin } from "../plugin.ts";
import { type SettingsValue, WhisperSettings } from "../settings.ts";
import dictationWeb from "../web.tsx";

const pi = ids.workspace("pi");
const anna = ids.person("anna");
const whisper = ids.thing("whisper", WhisperKind);
const initial: SettingsValue = {
  uri: "tcp://127.0.0.1:10300",
  model: "auto",
  language: "en",
};
const ownerNote = "Only the Pi owner can view or change these settings.";

let page: PageStandIns | undefined;

afterEach(async () => {
  const closing = page;
  page = undefined;
  await closing?.close(context);
});

type Options = {
  readonly owner: boolean;
  readonly readOnly?: boolean;
  readonly kept?: KeptFrom;
  readonly loading?: boolean;
};

async function open({
  kept,
  loading = false,
  owner,
  readOnly = false,
}: Options) {
  const value = standInValue<SettingsValue>(initial);
  const settings: StandIn = {
    serve: (host) => {
      host.serve(
        WhisperSettings,
        (_params, _principal, _admitted, self) => ({
          current: value.watch(self),
          configure: async (change) => {
            value.set({ ...value.value, ...change });
            return value.value;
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
  const on = await pageStandIns(
    {
      as: { person: anna, name: "Anna", owner },
      people: [person(owner)],
      builtIns: ["things", "transcript", "mentions", "preferences"],
      tree: {
        workspace: pi,
        kind: ids.kind("pi.things.pi"),
        name: "Root",
        things: [
          {
            thing: whisper,
            kind: WhisperKind.name,
            name: "Whisper dictation",
            ticks: ["use"],
            ...(kept === undefined ? {} : { kept }),
          },
        ],
      },
      kinds: [WhisperKind],
      facets: [{ name: whisperDictationPlugin.name, facet: dictationWeb }],
      serve: [
        settings,
        standIn(WhisperKind, ({ self }) => ({
          settings: () => value.watch(self),
          setSettings: async (change) => {
            value.set({ ...value.value, ...change });
            return value.value;
          },
          begin: async () => ({ upload: "upload" }),
          append: async () => null,
          finish: async () => ({ text: "" }),
          cancel: async () => null,
        })),
      ],
      address: `/w/${pi}`,
    },
    context,
  );
  page = on;
  if (loading) {
    on.frames.gate(Me.name);
  }
  on.render(
    <>
      <MeProbe />
      <ThingPart
        part="Settings"
        readOnly={readOnly}
        thing={whisper}
        workspace={pi}
      />
    </>,
  );
  return on;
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
    <output>{me?.kind === "person" ? `Anna:${me.owner}` : "loading"}</output>
  );
}

const form = () => document.querySelector("[data-whisper-settings-form]");
const row = () => document.querySelector("[data-whisper-settings-row]");

async function assertStatic(options: Omit<Options, "owner">) {
  const on = await open({ ...options, owner: true });
  await on.screen.findByText(initial.uri);
  assert.notEqual(row(), null);
  assert.equal(form(), null);
  assert.deepEqual(on.errors, []);
}

it("renders the owner's editor at the thing's home workspace", async () => {
  const on = await open({ owner: true });
  const uri = await on.screen.findByLabelText("Wyoming server URL");
  assert.equal((uri as HTMLInputElement).value, initial.uri);
  assert.notEqual(form(), null);
  assert.equal(row(), null);
  assert.deepEqual(on.errors, []);
});

it("shows a non-owner only the owner note until ownership is granted", async () => {
  const on = await open({ owner: false });
  await on.screen.findByText("Anna:false");
  // The part has mounted once the thing itself is held.
  await waitFor(() =>
    assert.equal(
      on.frames
        .holds()
        .some(({ contract }) => contract === WhisperKind.contract.name),
      true,
    ),
  );
  await on.screen.findByText(ownerNote);
  assert.equal(form(), null);
  assert.equal(row(), null);
  assert.equal(on.screen.queryByText(initial.uri), null);
  assert.equal(on.screen.queryByText(initial.model), null);
  assert.equal(on.screen.queryByText(initial.language), null);
  assert.equal(
    on.frames.holds().some(({ contract }) => contract === WhisperSettings.name),
    false,
  );

  on.behavior.setPiPeople([person(true)]);
  await on.screen.findByLabelText("Wyoming server URL");
  assert.equal(on.screen.queryByText(ownerNote), null);
  assert.deepEqual(on.errors, []);
});

it("shows no owner note while identity is loading", async () => {
  const on = await open({ owner: false, loading: true });
  await waitFor(() =>
    assert.equal(
      on.frames
        .held()
        .some((frame) => frame.kind === "hold" && frame.contract === Me.name),
      true,
    ),
  );
  assert.equal(on.screen.queryByText(ownerNote), null);

  on.frames.release();
  await on.screen.findByText(ownerNote);
  assert.deepEqual(on.errors, []);
});

it("passes a read-only host through to the static row", async () => {
  await assertStatic({ readOnly: true });
});

it("passes the thing's kept file through to the static row", async () => {
  await assertStatic({
    kept: {
      keeper: whisperDictationPlugin.name,
      layer: "pi",
      file: "pi.json",
    },
  });
});
