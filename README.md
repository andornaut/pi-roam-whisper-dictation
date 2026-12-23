# Whisper dictation

[![Test](https://github.com/andornaut/pi-roam-whisper-dictation/actions/workflows/test.yml/badge.svg?branch=main&event=push)](https://github.com/andornaut/pi-roam-whisper-dictation/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/license/MIT)

Start/stop dictation for Pi Roam using a [Wyoming Faster Whisper](https://github.com/rhasspy/wyoming-faster-whisper) server. Recordings are converted to 16 kHz mono PCM and inserted into the composer as editable text.

[![Dictate button in the Pi Roam composer](./screenshots/composer.png)](./screenshots/composer.png)

## Features

- Start, stop and cancel controls with recording, upload and transcription status
- Browser-side conversion to signed 16-bit little-endian, mono PCM at 16 kHz
- Ordered, chunked uploads with a 10-minute recording limit
- A dependency-free Wyoming TCP client with timeouts and cancellation
- Owner-controlled endpoint, model and language settings
- Transcripts inserted at the caret for review, never sent automatically

## Requirements

- Pi Roam `^1.11.0`
- A [Wyoming Faster Whisper](https://github.com/rhasspy/wyoming-faster-whisper) server. The default endpoint is `tcp://127.0.0.1:10300`
- A browser with `navigator.mediaDevices.getUserMedia` and `MediaRecorder`
- `AudioContext` and `OfflineAudioContext`, including WebKit fallbacks
- Microphone permission in a secure browser context, normally HTTPS or localhost

Recording and decoding support varies by browser and codec. The plugin reports an error if the recorded container cannot be decoded.

## Installation

With Pi Roam running, install the plugin from this repository. The command asks for confirmation; noninteractive use requires `--yes`:

```bash
pi-roam plugin install git:github.com/andornaut/pi-roam-whisper-dictation
```

Restart Pi Roam if the Plugins page requests it. A foreground server started with `pi-roam server` must be restarted by its operator.

For development, Node.js `26.15.1` or later is required.

## Usage

1. Start your Wyoming Faster Whisper server.
2. Open a Pi Roam composer and press **Dictate with Whisper**.
3. Speak, then press **Stop and transcribe**. Press **Cancel dictation** at any point to discard the recording.
4. Review and edit the inserted transcript, then send it yourself.

The plugin inserts only the final transcript. It does not show live partial text or synthesize spoken responses.

## Configuration

The Pi Roam server reads these environment variables when the plugin loads. Change them in the server's environment and restart Pi Roam. Page users cannot change the endpoint. The default loopback address refers to the Pi Roam server machine, not the browser machine.

| Variable                   | Default                 | Purpose                                                                                                                                                               |
| -------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PI_ROAM_WHISPER_URI`      | `tcp://127.0.0.1:10300` | Wyoming endpoint in the form `tcp://host[:port][/]`. The port defaults to `10300`. One trailing `/` is accepted. Credentials, query strings and fragments are refused |
| `PI_ROAM_WHISPER_MODEL`    | `auto`                  | Model name sent in the `transcribe` event, from 1 to 200 characters                                                                                                   |
| `PI_ROAM_WHISPER_LANGUAGE` | `en`                    | Language sent in the `transcribe` event, at most 35 characters. Set it to an empty string to omit the field and use the server's default                              |

The client sends Wyoming protocol version `1.12.0` and accepts final and streaming transcript events.

### Example: our current configuration

The effective settings are evaluated in endpoint, model, language order. Only the endpoint is explicitly overridden in the service drop-in. The model and language entries below show their defaults so the example is complete. Custom model and language overrides, live partial transcripts and automatic sending are not enabled.

```ini
# /path/to/pi/whisper-endpoint.conf
[Service]
Environment=PI_ROAM_WHISPER_URI=tcp://whisper.example.com:10300
Environment=PI_ROAM_WHISPER_MODEL=auto
Environment=PI_ROAM_WHISPER_LANGUAGE=en
```

The hostname alias keeps the endpoint stable when a container address changes. The Wyoming server chooses the model with `auto`, while `en` makes the transcription language explicit. The endpoint uses Wyoming's default TCP port and contains no credentials, query string or fragment. The hostname and path are documentation placeholders.

With this configuration:

- The browser records audio, converts it to 16 kHz signed 16-bit mono PCM and uploads ordered chunks to the Pi Roam server.
- The Pi Roam server connects to `whisper.example.com:10300` and requests the `auto` model with language `en`.
- The final transcript is inserted at the caret for review and editing. It is never sent automatically.
- Pi Roam `^1.11.0` and a secure browser context, normally HTTPS or localhost, are required. The endpoint refers to the Pi Roam server machine, not the browser machine. Wyoming TCP is not encrypted, so use loopback or a trusted private network.

## Privacy and safety

Audio follows this path:

1. The browser records audio and converts it to PCM.
2. The browser uploads PCM chunks to the Pi Roam server.
3. The Pi Roam server sends the PCM to the configured Wyoming server.
4. The transcript returns to the browser and is inserted into the composer.

Wyoming TCP is not encrypted. Use a loopback address or a trusted private network.

The plugin does not intentionally write audio or transcripts to Pi Roam's stores or logs. Finished and cancelled uploads are deleted from memory. Pruning runs when a new upload begins: idle entries are creation-based and expire after ten minutes, while active transcriptions are not pruned. At most four upload sessions are retained at once.

The service's Use tick is granted at Viewer level. Anyone with that permission can submit PCM to the owner-configured endpoint through `begin`, `append`, `finish` and `cancel`.

The microphone is stopped on success, failure, cancellation and component unmount. Late transcript responses are not inserted after cancellation.

## Limitations

- Recordings are limited to **10 minutes** and each transcription has a **120-second** deadline.
- At most **four upload sessions** are retained, including idle sessions waiting for pruning.
- Browser codec support varies. A recording can be supported by `MediaRecorder` but still fail during decoding.
- This plugin provides dictation only. It does not provide spoken answers or text-to-speech.

## Developing

Requires Node.js 26.15.1, Make, Bash, Git, GNU coreutils/findutils and Docker.

```bash
make check
make lint
make test
make build
```

For host-side checks:

```bash
npm install --ignore-scripts
npx husky
npm run format
npm run check
npm test
npm run test:page
```

## License

[MIT](./LICENSE)
