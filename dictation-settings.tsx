// The Pi owner's Whisper settings part. Non-owners never hold the settings object.
import { MicIcon } from "@earendil-works/elanor-icons-react/mic";
import { Button, Stack } from "@earendil-works/elanor-react";
import type { KeptFrom } from "@earendil-works/pi-roam/v1";
import {
  ErrorLine,
  type Held,
  InputRow,
  RowList,
  RowNote,
  useAction,
  useHeld,
  useMe,
  useMessages,
  ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";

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

/** One draft saved together, so the server never applies a partial endpoint by accident. */
function SettingsForm({ held }: { readonly held: SettingsHeld }) {
  const { t } = useMessages(messages);
  const action = useAction(held);
  const [uri, setUri] = useState(held.data.current.uri);
  const [model, setModel] = useState(held.data.current.model);
  const [language, setLanguage] = useState(held.data.current.language);
  const [problem, setProblem] = useState<string>();
  const [saved, setSaved] = useState(false);

  const save = async () => {
    if (action.pending) {
      return;
    }
    const next: SettingsValue = {
      uri: uri.trim(),
      model: model.trim(),
      language: language.trim(),
    };
    try {
      endpointFromSettings(next);
    } catch (cause) {
      setSaved(false);
      setProblem(errorText(cause));
      return;
    }
    setProblem(undefined);
    setSaved(false);
    const result = await action.run((ctx) => held.plain.configure(next, ctx));
    if (result.kind === "done") {
      setUri(next.uri);
      setModel(next.model);
      setLanguage(next.language);
      setSaved(true);
    }
  };

  const submit = () => void save();
  const edit = (set: (value: string) => void) => (value: string) => {
    set(value);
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
      <RowNote>{t("settingsHelp")}</RowNote>
      <RowList>
        <InputRow
          data={{ "data-whisper-settings-uri": "" }}
          label={t("serverUrl")}
          onChange={edit(setUri)}
          onSubmit={submit}
          placeholder="tcp://127.0.0.1:10300"
          value={uri}
        />
        <InputRow
          data={{ "data-whisper-settings-model": "" }}
          description={t("modelHint")}
          label={t("model")}
          onChange={edit(setModel)}
          onSubmit={submit}
          placeholder="auto"
          value={model}
        />
        <InputRow
          data={{ "data-whisper-settings-language": "" }}
          description={t("languageHint")}
          label={t("language")}
          onChange={edit(setLanguage)}
          onSubmit={submit}
          placeholder="en"
          value={language}
        />
      </RowList>
      <ErrorLine text={problem ?? action.error} />
      {saved ? (
        <output data-whisper-settings-saved="">{t("settingsSaved")}</output>
      ) : null}
      <Stack align="end">
        <Button
          data-whisper-settings-save=""
          pending={action.pending}
          onClick={submit}
        >
          {t("saveSettings")}
        </Button>
      </Stack>
    </Stack>
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
