// Composer registration and presentational controls for Whisper dictation.

import { GraphicEqIcon } from "@earendil-works/elanor-icons-react/graphic-eq";
import { MicIcon } from "@earendil-works/elanor-icons-react/mic";
import { SendIcon } from "@earendil-works/elanor-icons-react/send";
import { StopIcon } from "@earendil-works/elanor-icons-react/stop";
import { Composer, IconButton } from "@earendil-works/elanor-react";
import {
  defineFacet,
  type MessagesOf,
  Translations,
  type Translator,
} from "@earendil-works/pi-roam/v1";
import {
  CloseIcon,
  thingPage,
  useMessages,
} from "@earendil-works/pi-roam/v1/web";
import {
  type ComposerButtonProps,
  composerPart,
} from "@earendil-works/pi-roam/v1/web/transcript";

import { WhisperKind } from "./contract.ts";
import { WhisperSettingsRow } from "./dictation-settings.tsx";
import { messages } from "./messages.ts";
import { whisperDictationPlugin } from "./plugin.ts";
import { useDictation } from "./use-dictation.ts";

type Dictation = ReturnType<typeof useDictation>;
type DictationTranslator = Translator<
  (typeof messages)["namespace"],
  MessagesOf<typeof messages>
>;

function dictateLabel(
  t: DictationTranslator,
  state: Pick<Dictation, "busy" | "phase">,
): string {
  const { busy, phase } = state;
  if (phase === "recording") {
    return t("stop");
  }
  if (busy) {
    return t("working");
  }
  if (phase === "error") {
    return t("retry");
  }
  return t("dictate");
}

function dictateStatus(
  t: DictationTranslator,
  state: Pick<
    Dictation,
    "availability" | "error" | "phase" | "progress" | "seconds" | "service"
  >,
): string | undefined {
  const { availability, error, phase, progress, seconds, service } = state;
  if (service === undefined && phase === "idle") {
    if (availability.kind === "loading") {
      return t("loadingDictation");
    }
    if (availability.kind === "failed") {
      return t("failedDictation", availability.error);
    }
    return t("unavailableDictation");
  }
  switch (phase) {
    case "permission":
      return t("permission");
    case "recording":
      return t("recording", seconds);
    case "converting":
      return t("converting");
    case "uploading":
      return t("uploading", progress);
    case "transcribing":
      return t("transcribing");
    default:
      return error;
  }
}

export default defineFacet((_host, self) => {
  composerPart(self, {
    slot: "controls",
    part: whisperDictationPlugin.id("dictate"),
    component: Dictate,
  });
  thingPage(self, WhisperKind, {
    title: messages.message("kindTitle"),
    icon: MicIcon,
    views: [],
    configuration: true,
    settings: { component: WhisperSettingsRow },
  });
  self.contribute(Translations, messages.translations);
});

export function Dictate({ focus, insert, where }: ComposerButtonProps) {
  const { t } = useMessages(messages);
  const actions = Composer.useActions();
  const dictation = useDictation({
    insert,
    focus,
    send: () => actions.submit(),
    where,
  });
  const {
    activate,
    activateAndSend,
    availability,
    busy,
    cancel,
    cleanupError,
    phase,
    retryCleanup,
    service,
  } = dictation;
  const label = dictateLabel(t, dictation);
  const status = dictateStatus(t, dictation);
  const active = phase !== "idle" && phase !== "error";
  const recording = phase === "recording";

  return (
    <>
      {/* Text stays before the buttons so the host's right-aligned flex row keeps the buttons anchored. */}
      {status !== undefined && status !== "" && (
        <output
          role={
            phase === "error" ||
            (phase === "idle" && availability.kind === "failed")
              ? "alert"
              : undefined
          }
          aria-live="polite"
          style={{ fontSize: "0.75rem", opacity: 0.8 }}
        >
          {status}
        </output>
      )}
      {cleanupError !== undefined && (
        <span
          role="alert"
          aria-live="polite"
          style={{ fontSize: "0.75rem", opacity: 0.8 }}
        >
          {cleanupError.message}
        </span>
      )}
      {active && (
        <IconButton
          aria-label={t("cancel")}
          title={t("cancel")}
          hierarchy="tertiary"
          onClick={cancel}
        >
          <CloseIcon />
        </IconButton>
      )}
      {active && (
        <span
          aria-hidden="true"
          style={{
            alignSelf: "center",
            borderLeft: "1px solid currentColor",
            flex: "0 0 auto",
            height: "1em",
            marginInline: "0.35rem",
            opacity: 0.55,
            pointerEvents: "none",
          }}
        />
      )}
      <IconButton
        aria-label={label}
        title={label}
        disabled={
          service === undefined ||
          busy ||
          (cleanupError !== undefined && phase !== "recording")
        }
        hierarchy="tertiary"
        onClick={activate}
      >
        {phase === "recording" ? (
          <StopIcon />
        ) : busy ? (
          <GraphicEqIcon />
        ) : (
          <MicIcon />
        )}
      </IconButton>
      {active && (
        <IconButton
          aria-label={t("stopTranscribeAndSend")}
          title={t("stopTranscribeAndSend")}
          disabled={service === undefined || !recording}
          hierarchy="tertiary"
          onClick={activateAndSend}
          aria-hidden={recording ? undefined : true}
          tabIndex={recording ? undefined : -1}
          style={{ visibility: recording ? "visible" : "hidden" }}
        >
          <SendIcon />
        </IconButton>
      )}
      {cleanupError !== undefined && (
        <IconButton
          aria-label={t("retryCleanup")}
          title={t("retryCleanup")}
          hierarchy="tertiary"
          onClick={retryCleanup}
          disabled={service === undefined}
        >
          <GraphicEqIcon />
        </IconButton>
      )}
    </>
  );
}
