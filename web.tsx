// Composer registration and presentational controls for Whisper dictation.

import { GraphicEqIcon } from "@earendil-works/elanor-icons-react/graphic-eq";
import { MicIcon } from "@earendil-works/elanor-icons-react/mic";
import { StopIcon } from "@earendil-works/elanor-icons-react/stop";
import { IconButton } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
  CloseIcon,
  PiSettings,
  thingPage,
  useMessages,
} from "@earendil-works/pi-roam/v1/web";
import {
  type ComposerButtonProps,
  composerPart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { WhisperKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { whisperDictationPlugin } from "./plugin.ts";
import { WhisperSettingsRow } from "./settings-view.tsx";
import { useDictation } from "./use-dictation.ts";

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
  self.contribute(PiSettings, [
    {
      slot: "this-pi",
      part: whisperDictationPlugin.id("settings"),
      order: 20,
      component: WhisperSettingsRow,
    },
  ]);
  self.contribute(Translations, messages.translations);
});

export function Dictate({ insert, focus, where }: ComposerButtonProps) {
  const { t } = useMessages(messages);
  const {
    service,
    availability,
    phase,
    seconds,
    progress,
    error,
    busy,
    cleanupError,
    retryCleanup,
    cancel,
    activate,
  } = useDictation({
    insert,
    focus,
    where,
  });
  const label =
    phase === "recording"
      ? t("stop")
      : busy
        ? t("working")
        : phase === "error"
          ? t("retry")
          : t("dictate");
  const availabilityStatus =
    service === undefined && phase === "idle"
      ? availability === "loading"
        ? t("loadingDictation")
        : t("unavailableDictation")
      : undefined;
  const status =
    availabilityStatus ??
    (phase === "recording"
      ? t("recording", seconds)
      : phase === "converting"
        ? t("converting")
        : phase === "uploading"
          ? t("uploading", progress)
          : phase === "transcribing"
            ? t("transcribing")
            : error);

  return (
    <>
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
      {phase !== "idle" && (
        <IconButton
          aria-label={t("cancel")}
          title={t("cancel")}
          hierarchy="tertiary"
          onClick={cancel}
        >
          <CloseIcon />
        </IconButton>
      )}
      {status !== undefined && status !== "" && (
        <span
          role={phase === "error" ? "alert" : "status"}
          aria-live="polite"
          style={{ fontSize: "0.75rem", opacity: 0.8 }}
        >
          {status}
        </span>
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
    </>
  );
}
