// The Pi owner's Whisper settings part. Non-owners never hold the settings object.
import { MicIcon } from "@earendil-works/elanor-icons-react/mic";
import { Field, Fieldset, Input, Stack } from "@earendil-works/elanor-react";
import type { KeptFrom } from "@earendil-works/pi-roam/v1";
import {
  ErrorLine,
  type Held,
  RowNote,
  useAction,
  useHeld,
  useMe,
  useMessages,
  ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { type KeyboardEvent, useRef, useState } from "react";

import { messages } from "./messages.ts";
import {
  endpointFromSettings,
  type SettingsValue,
  WhisperSettings,
} from "./settings.ts";

const SETTINGS_READ = ["current"] as const;
type SettingsHeld = Held<typeof WhisperSettings, typeof SETTINGS_READ>;

type WhisperSettingsRowProps = {
  readonly readOnly?: boolean;
  readonly kept?: KeptFrom | null;
};

/** The owner's inline editor, or a static value row when its host or kept file is read only. */
export function WhisperSettingsRow({
  kept = null,
  readOnly = false,
}: WhisperSettingsRowProps) {
  const { t } = useMessages(messages);
  const me = useMe();
  const owner = me?.kind === "person" && me.owner;
  const hold = useHeld(WhisperSettings, owner ? {} : undefined, SETTINGS_READ);
  const editable = !readOnly && kept === null;
  if (me === undefined) {
    return null;
  }
  if (me.kind === "person" && !me.owner) {
    return <RowNote>{t("settingsOwnerOnly")}</RowNote>;
  }
  if (hold.kind === "failed") {
    return <ErrorLine text={hold.error} />;
  }
  if (hold.kind !== "ready") {
    return null;
  }
  if (editable) {
    return <SettingsForm held={hold.held} />;
  }
  return (
    <ValueRow
      data={{ "data-whisper-settings-row": "" }}
      Icon={MicIcon}
      label={t("settingsTitle")}
      description={t("settingsDescription")}
      value={hold.held.data.current.uri}
    />
  );
}

/** One draft written whole on Enter or blur, so the server never applies a partial endpoint. */
function SettingsForm({ held }: { readonly held: SettingsHeld }) {
  const { t } = useMessages(messages);
  const action = useAction(held);
  const [draft, setDraft] = useState<SettingsValue>();
  const [problem, setProblem] = useState<string>();
  const [saved, setSaved] = useState(false);
  const editVersion = useRef(0);
  const shown = draft ?? held.data.current;
  const invalidField = fieldOfProblem(problem);

  const save = async () => {
    if (draft === undefined || action.pending) {
      return;
    }
    const next: SettingsValue = {
      uri: draft.uri.trim(),
      model: draft.model.trim(),
      language: draft.language.trim(),
    };
    try {
      endpointFromSettings(next);
    } catch (cause) {
      setSaved(false);
      setProblem(errorText(cause));
      return;
    }
    if (sameSettings(next, held.data.current)) {
      setDraft(undefined);
      return;
    }
    const version = editVersion.current;
    setProblem(undefined);
    setSaved(false);
    const result = await action.run((ctx) => held.plain.configure(next, ctx));
    if (result.kind === "done" && editVersion.current === version) {
      setDraft(undefined);
      setSaved(true);
    }
  };

  const submit = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      void save();
    }
  };
  const edit = (field: keyof SettingsValue) => (value: string) => {
    editVersion.current += 1;
    setDraft((current) => ({
      ...(current ?? held.data.current),
      [field]: value,
    }));
    setProblem(undefined);
    setSaved(false);
  };

  return (
    <Stack
      align="stretch"
      aria-label={t("settingsTitle")}
      data-whisper-settings-form=""
      gap="medium"
    >
      <Fieldset.Root>
        <Fieldset.Legend>{t("settingsDescription")}</Fieldset.Legend>
        <Stack align="stretch" gap="medium">
          <Field.Root invalid={invalidField === "uri"}>
            <Field.Label>{t("serverUrl")}</Field.Label>
            <Input
              autoComplete="off"
              data-whisper-settings-uri=""
              onBlur={() => void save()}
              onKeyDown={submit}
              onValueChange={edit("uri")}
              placeholder="tcp://127.0.0.1:10300"
              readOnly={action.pending}
              value={shown.uri}
            />
            <Field.Description>{t("settingsHelp")}</Field.Description>
          </Field.Root>
          <Field.Root invalid={invalidField === "model"}>
            <Field.Label>{t("model")}</Field.Label>
            <Input
              autoComplete="off"
              data-whisper-settings-model=""
              onBlur={() => void save()}
              onKeyDown={submit}
              onValueChange={edit("model")}
              placeholder="auto"
              readOnly={action.pending}
              value={shown.model}
            />
            <Field.Description>{t("modelHint")}</Field.Description>
          </Field.Root>
          <Field.Root invalid={invalidField === "language"}>
            <Field.Label>{t("language")}</Field.Label>
            <Input
              autoComplete="off"
              data-whisper-settings-language=""
              onBlur={() => void save()}
              onKeyDown={submit}
              onValueChange={edit("language")}
              placeholder="en"
              readOnly={action.pending}
              value={shown.language}
            />
            <Field.Description>{t("languageHint")}</Field.Description>
          </Field.Root>
        </Stack>
      </Fieldset.Root>
      <ErrorLine text={problem ?? action.error} />
      {saved ? (
        <output data-whisper-settings-saved="">{t("settingsSaved")}</output>
      ) : null}
    </Stack>
  );
}

function sameSettings(left: SettingsValue, right: SettingsValue): boolean {
  return (
    left.uri === right.uri &&
    left.model === right.model &&
    left.language === right.language
  );
}

function fieldOfProblem(
  problem: string | undefined,
): keyof SettingsValue | undefined {
  if (problem?.startsWith("Server URL")) {
    return "uri";
  }
  if (problem?.startsWith("Model")) {
    return "model";
  }
  if (problem?.startsWith("Language")) {
    return "language";
  }
  return undefined;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
