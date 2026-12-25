# Whisper dictation

[![Test](https://github.com/andornaut/pi-roam-whisper-dictation/actions/workflows/test.yml/badge.svg?branch=main&event=push)](https://github.com/andornaut/pi-roam-whisper-dictation/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/license/MIT)

Pi Roam plugin that adds dictation to the composer through a Wyoming Faster Whisper server. Recordings are converted to 16 kHz mono PCM and inserted into the composer as editable text.

[![Dictate button in the Pi Roam composer](./screenshots/composer.png)](./screenshots/composer.png)

## Features

- Start, stop and cancel controls with recording, upload and transcription status
- Browser-side conversion to signed 16-bit little-endian, mono PCM at 16 kHz
- Ordered, chunked uploads with a 10-minute recording limit
- A dependency-free Wyoming TCP client with timeouts and cancellation
- Pi-wide, owner-only endpoint, model and language settings
- Transcripts inserted at the caret for review, never sent automatically

## Requirements

- Pi Roam `^1.11.0`
- A [Wyoming Faster Whisper](https://github.com/rhasspy/wyoming-faster-whisper) server. The default endpoint is `tcp://127.0.0.1:10300`
- A browser with `navigator.mediaDevices.getUserMedia` and `MediaRecorder`
- `AudioContext` and `OfflineAudioContext`, including WebKit fallbacks
- Microphone permission in a secure browser context, normally HTTPS or localhost
- Node.js `26.15.1` or later for development

Recording and decoding support varies by browser and codec. The plugin reports an error if the recorded container cannot be decoded.

## Installation

With Pi Roam running, install the plugin. The command asks for confirmation; noninteractive use requires `--yes`:

```bash
pi-roam plugin install npm:@andornaut/pi-roam-whisper-dictation
```

Restart Pi Roam if the Plugins page requests it. A foreground server started with `pi-roam server` must be restarted by its operator.

This is a Pi Roam plugin. `pi install` does not load it into the `pi` CLI.

## Configuration

Pi owners manage one Pi-wide Wyoming endpoint, model and language in the central **Plugin Settings** app, in the Whisper dictation thing's **Settings**. This is administrative configuration, not a per-person preference, because it controls where microphone audio is sent. Viewers can keep dictating but cannot read or change these settings.

Saved changes apply when a new upload begins, without restarting Pi Roam. Each upload keeps the endpoint, model and language captured at its `begin`, so a settings change cannot redirect an upload already in progress.

The first settings document is seeded from these environment variables. Once settings exist, later environment changes do not override them. Use **Plugin Settings** for subsequent changes. The default loopback address refers to the Pi Roam server machine, not the browser machine.

| Variable                   | Initial value           | Purpose                                                                                                                                                                       |
| -------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PI_ROAM_WHISPER_URI`      | `tcp://127.0.0.1:10300` | Initial Wyoming endpoint in the form `tcp://host[:port][/]`. The port defaults to `10300`. One trailing `/` is accepted. Credentials, query strings and fragments are refused |
| `PI_ROAM_WHISPER_MODEL`    | `auto`                  | Initial model name sent in the `transcribe` event, from 1 to 200 characters                                                                                                   |
| `PI_ROAM_WHISPER_LANGUAGE` | `en`                    | Initial language sent in the `transcribe` event, at most 35 characters. Set it to an empty string to omit the field and use the server's default                              |

The same validation applies to environment defaults and settings-page input. The client sends Wyoming protocol version `1.12.0` and accepts final and streaming transcript events. Only the final transcript is inserted.

### Example configuration

This sanitized drop-in shows complete initial values. Live partial transcripts and automatic sending are not enabled.

```ini
# /path/to/pi/whisper-endpoint.conf
[Service]
Environment=PI_ROAM_WHISPER_URI=tcp://whisper.example.com:10300
Environment=PI_ROAM_WHISPER_MODEL=auto
Environment=PI_ROAM_WHISPER_LANGUAGE=en
```

These values seed the settings document only when no saved settings exist. After the first load, owners make changes in **Plugin Settings** instead of relying on the environment. The hostname and path are documentation placeholders. The Wyoming server remains responsible for model selection and transcription.

With this initial configuration:

- The browser records audio, converts it to 16 kHz signed 16-bit mono PCM and uploads ordered chunks to the Pi Roam server.
- The Pi Roam server captures the currently configured Wyoming endpoint, model and language when each upload begins, then connects to that endpoint and sends the PCM for transcription when the upload is finished.
- Owner changes affect new uploads without a restart. An upload already in progress keeps its original settings.
- The final transcript is inserted at the caret for review and editing. It is never sent automatically.
- Pi Roam `^1.11.0` and a secure browser context, normally HTTPS or localhost, are required. Wyoming TCP is not encrypted, so use loopback or a trusted private network.

## Usage

1. Start your Wyoming Faster Whisper server.
2. Open a Pi Roam composer and press **Dictate with Whisper**.
3. Speak, then press **Stop and transcribe**. Press **Cancel dictation** while dictation is active to discard the recording. After an error, press **Retry Whisper dictation** to try again.
4. Review and edit the inserted transcript, then send it yourself.

While microphone permission is pending, the button shows **Waiting for microphone permission**. If discovery fails, the plugin shows the loading error and recovers automatically when the service becomes ready. If transcription ends without a valid final transcript, the plugin inserts no text and shows an error; press **Retry Whisper dictation** to try again.

The plugin inserts only the final transcript. It does not show live partial text or synthesize spoken responses.

## Privacy and safety

Audio follows this path:

1. The browser records audio and converts it to PCM.
2. The browser uploads PCM chunks to the Pi Roam server.
3. The Pi Roam server sends the PCM to the configured Wyoming server.
4. The transcript returns to the browser and is inserted into the composer.

Wyoming TCP is not encrypted. Use a loopback address or a trusted private network.

The plugin does not intentionally write audio or transcripts to Pi Roam's stores or logs. The persisted settings document contains only the endpoint URI, model and language. Finished and cancelled uploads are deleted from memory. Pruning runs when a new upload begins: idle entries are creation-based and expire after ten minutes, while active transcriptions are not pruned. At most four upload sessions are retained at once.

The service's Use tick is granted at Viewer level. Anyone with that permission can submit PCM to the owner-configured endpoint through `begin`, `append`, `finish` and `cancel`. Only Pi owners can read or change the endpoint configuration.

The microphone is stopped on success, failure, cancellation and component unmount. Late transcript responses are not inserted after cancellation.

## Limitations

- Recordings are limited to **10 minutes** and each transcription has a **120-second** deadline.
- At most **four upload sessions** are retained, including idle sessions waiting for pruning.
- Browser codec support varies. A recording can be supported by `MediaRecorder` but still fail during decoding.
- This plugin provides dictation only. It does not provide spoken answers or text-to-speech.

## Developing

Requires Node.js `26.15.1` or later, GNU Make, Bash, Git, GNU coreutils/findutils, POSIX awk and Docker. CI uses Docker `29.10.2`. Container checks follow the [container check contract](./docs/container-checks.md).

```bash
make check  # Static checks, all tests, markdownlint, ShellCheck and package dry run
make lint   # Static checks, markdownlint and ShellCheck
make test   # Unit and browser tests
make build  # Package dry run
```

To install from a local checkout:

```bash
npm install --ignore-scripts
pi-roam plugin install .
```

## License

[MIT](./LICENSE)
