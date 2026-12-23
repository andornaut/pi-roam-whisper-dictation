// The Pi owner's Whisper settings row and editor. Non-owners never hold the settings object.
import { MicIcon } from "@earendil-works/elanor-icons-react/mic";
import { Button, Stack } from "@earendil-works/elanor-react";
import type { KeptFrom } from "@earendil-works/pi-roam/v1";
import {
  ErrorLine,
  type Held,
  InputRow,
  RowList,
  RowNote,
  RowSheet,
  useAction,
  useHeld,
  useMe,
  useMessages,
  ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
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

/** The owner's Whisper row, read only when its host or kept file requires that. */
export function WhisperSettingsRow({
  readOnly = false,
  kept = null,
}: WhisperSettingsRowProps) {
  const { t } = useMessages(messages);
  const me = useMe();
  const owner = me?.kind === "person" && me.owner;
  const hold = useHeld(WhisperSettings, owner ? {} : undefined, SETTINGS_READ);
  const [opening, setOpening] = useState(false);
  const editable = !readOnly && kept === null;
  useEffect(() => {
    if (!editable) setOpening(false);
  }, [editable]);
  if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
  if (hold.kind !== "ready") return null;
  return (
    <>
      <ValueRow
        data={{ "data-whisper-settings-row": "" }}
        Icon={MicIcon}
        label={t("settingsTitle")}
        description={t("settingsDescription")}
        value={hold.held.data.current.uri}
        onChoose={editable ? () => setOpening(true) : undefined}
      />
      {opening && editable ? (
        <SettingsSheet held={hold.held} onClose={() => setOpening(false)} />
      ) : null}
    </>
  );
}

/** One draft saved together, so the server never applies a partial endpoint by accident. */
function SettingsSheet({
  held,
  onClose,
}: {
  readonly held: SettingsHeld;
  readonly onClose: () => void;
}) {
  const { t } = useMessages(messages);
  const action = useAction(held);
  const [uri, setUri] = useState(held.data.current.uri);
  const [model, setModel] = useState(held.data.current.model);
  const [language, setLanguage] = useState(held.data.current.language);
  const [problem, setProblem] = useState<string>();

  const save = async (close: () => void) => {
    if (action.pending) return;
    const next: SettingsValue = {
      uri: uri.trim(),
      model: model.trim(),
      language: language.trim(),
    };
    try {
      endpointFromSettings(next);
    } catch (cause) {
      setProblem(errorText(cause));
      return;
    }
    setProblem(undefined);
    const result = await action.run((ctx) => held.plain.configure(next, ctx));
    if (result.kind === "done") close();
  };

  return (
    <RowSheet
      data={{ "data-whisper-settings-sheet": "" }}
      Icon={MicIcon}
      line={held.data.current.uri}
      onClose={onClose}
      title={t("settingsTitle")}
    >
      {({ close }) => {
        const submit = () => void save(close);
        return (
          <Stack align="stretch" gap="medium">
            <RowNote>{t("settingsHelp")}</RowNote>
            <RowList>
              <InputRow
                autoFocus
                data={{ "data-whisper-settings-uri": "" }}
                label={t("serverUrl")}
                onChange={(value) => {
                  setUri(value);
                  setProblem(undefined);
                }}
                onSubmit={submit}
                placeholder="tcp://127.0.0.1:10300"
                value={uri}
              />
              <InputRow
                data={{ "data-whisper-settings-model": "" }}
                description={t("modelHint")}
                label={t("model")}
                onChange={(value) => {
                  setModel(value);
                  setProblem(undefined);
                }}
                onSubmit={submit}
                placeholder="auto"
                value={model}
              />
              <InputRow
                data={{ "data-whisper-settings-language": "" }}
                description={t("languageHint")}
                label={t("language")}
                onChange={(value) => {
                  setLanguage(value);
                  setProblem(undefined);
                }}
                onSubmit={submit}
                placeholder="en"
                value={language}
              />
            </RowList>
            <ErrorLine text={problem ?? action.error} />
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
      }}
    </RowSheet>
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
