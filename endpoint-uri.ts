// Wyoming endpoint parsing shared by the server and the settings UI. No Node APIs: the page validates the same input.

export type WyomingEndpoint = {
  readonly host: string;
  readonly port: number;
  readonly model: string;
  readonly language: string | undefined;
};

/** The owner-controlled endpoint. The default matches the local Wyoming Faster Whisper server. */
export function endpointFromEnv(
  env: Record<string, string | undefined>,
): WyomingEndpoint {
  let uri: URL;
  try {
    uri = new URL(env.PI_ROAM_WHISPER_URI ?? "tcp://127.0.0.1:10300");
  } catch (cause) {
    throw new Error("PI_ROAM_WHISPER_URI is not a valid URL", { cause });
  }
  if (
    uri.protocol !== "tcp:" ||
    uri.username !== "" ||
    uri.password !== "" ||
    !["", "/"].includes(uri.pathname) ||
    uri.search !== "" ||
    uri.hash !== ""
  ) {
    throw new Error(
      "PI_ROAM_WHISPER_URI must use tcp://host[:port][/] without credentials, query or fragment",
    );
  }
  const port = uri.port === "" ? 10_300 : Number(uri.port);
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535 ||
    uri.hostname === ""
  ) {
    throw new Error(
      "PI_ROAM_WHISPER_URI must name a host and a valid TCP port",
    );
  }
  const model = env.PI_ROAM_WHISPER_MODEL ?? "auto";
  const language = env.PI_ROAM_WHISPER_LANGUAGE ?? "en";
  if (model.length === 0) {
    throw new Error("PI_ROAM_WHISPER_MODEL must not be empty");
  }
  if (model.length > 200) {
    throw new Error("PI_ROAM_WHISPER_MODEL must be at most 200 characters");
  }
  if (language.length > 35) {
    throw new Error("PI_ROAM_WHISPER_LANGUAGE must be at most 35 characters");
  }
  const hostname = uri.hostname;
  const host =
    hostname.startsWith("[") && hostname.endsWith("]")
      ? hostname.slice(1, -1)
      : hostname;
  if (host === "") {
    throw new Error(
      "PI_ROAM_WHISPER_URI must name a host and a valid TCP port",
    );
  }
  return {
    host,
    port,
    model,
    language: language === "" ? undefined : language,
  };
}
