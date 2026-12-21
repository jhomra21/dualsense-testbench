# DualSense Test Bench

Browser diagnostics for a USB-connected DualSense or DualSense Edge. The project includes live input decoding, controller output commands, guided checks, an audio loopback sweep, capture/replay, a node-hid CLI, a shared C++ core (standalone wasm and a Windows `dualsense-cli`), and JSON/HTML reports.

**Hardware support is provisional.** The protocol layout and output commands have not been checked against a physical controller. Treat the tool as an engineering test harness, not a Sony-approved test suite.

## Stack

- Solid 2 (`solid-js` 2.0.0-rc.23) with the Solid 2 Vite plugin (`@solidjs/vite-plugin` 3.0.1)
- Effect 4.2.1 for typed transport, audio, test-run, report-export boundaries, and report streams
- Bun, Vite 8, TypeScript, Oxlint, and Playwright

## Run

```sh
bun install
bun run dev
bun run lint
bunx tsc --noEmit
bun run build
bunx playwright install chromium
bun run test:e2e
bun run cli -- --replay public/fixtures/synthetic-healthy.json
bun run cli -- --list
bun run cli -- --device --seconds 20 --send-test
bun run wasm:build
bun run native:build
bun run parity
```

Chromium browsers (Chrome, Edge, Helium) talk to the controller directly through WebHID on localhost or HTTPS. Firefox and Firefox-based browsers such as Zen have no WebHID, so on Windows run the local helper first (`bun run native:build`, then `build\ninja\dualsense-cli.exe bridge`) and click **Connect controller**: the page connects to it on `ws://127.0.0.1:8765`. Add `?bridge` to the URL to use the helper from a Chromium browser too. The optional CLI `--list` and `--device` modes use `node-hid`; `--replay` uses the same parser and diagnostics without hardware.

## Design

| Path | Responsibility |
| --- | --- |
| `src/protocol/` | Provisional input parser, output report encoder, firmware decoder, and fixture encoder |
| `src/diagnostics/` | Pure checks for sticks, triggers, button prompts, report rate and sequence gaps, battery, and output write acceptance |
| `src/audio/` | Goertzel analysis, 250 Hz to 4 kHz sweep, device selection, microphone capture, and `setSinkId` routing |
| `src/io/` | WebHID and replay transports, session capture, and JSON/HTML report generation |
| `src/runtime/services.ts` | Effect services and typed boundaries for transports, report streams, audio, test runs, and report exports |
| `core/` | Shared freestanding C++20 core: parser, output builder, diagnostics, audio analysis; native library and standalone wasm API |
| `src/app/` | Solid 2 UI |
| `tools/` | Fixture generator, node-hid CLI, `dualsense-cli` (C++/Win32 HID), wasm/native build scripts, and the TS/wasm/native parity runner |
| `e2e/` | Playwright browser tests using a `navigator.hid` double |

DualSense (VID `0x054c`, PID `0x0ce6`) and DualSense Edge (PID `0x0df2`) are selectable. Bluetooth reports are detected and rejected with a USB-cable hint. Output commands include lightbar, player LEDs, rumble, adaptive triggers, and mic LED. "Command accepted" means only that the HID write promise resolved.

## Image and model credits

The 3D controller is based on ["Playstation 5 Dualsense"](https://sketchfab.com/3d-models/playstation-5-dualsense-878c1f882808477ab81c2fe86d5a3936) by [AHarmlessPotato](https://sketchfab.com/AHarmlessPotato), licensed [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/), split into moving parts by `tools/split-model.py`.

The controller photo is adapted from "Playstation 5 DualSense controller in Midnight Black, 2026-02-07 (front)" by Chris Woodrich ([Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Playstation_5_DualSense_controller_in_Midnight_Black,_2026-02-07_(front).jpg)), licensed [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The background was removed and the image resized; the adapted image is under the same license. Details are in `src/assets/CREDITS.md`. This project is not affiliated with Sony Interactive Entertainment.

## Synthetic fixtures and hardware limits

Fixtures in `public/fixtures/` are generated from the same provisional byte layout as the parser. They verify software behavior, not a controller. Playwright replaces `navigator.hid` with a test double and uses generated audio samples or Chromium's fake microphone. None of those checks establish real-hardware behavior.

The byte offsets, button bits, battery encoding, sequence counter, output flags, adaptive-trigger bytes, and firmware report layout still need verification against real hardware. Bluetooth is detected, not decoded. Browser audio device names must be selected by the user, and the browser cannot prove that the selected audio endpoints belong to the HID controller. The report retains a provisional-protocol disclaimer.

Generated reports and E2E evidence are written under `test-results/`. `artifacts/ui.png` is a Playwright screenshot of the built app.

## Shared C++ core

One C++20 core in `core/` implements the parser, the 48-byte output-report builder, all nine diagnostics checks and the audio analysis (Goertzel level, residual noise, SNR, verdicts). It is freestanding: no libc, no exceptions, no RTTI, fixed static buffers, no heap allocation. It has its own math (`ds_math.cpp`, ports of the fdlibm routines V8 uses) and number formatting (`ds_text.cpp`, ECMAScript shortest round-trip) so results match the TypeScript reference digit for digit.

Three builds share those sources:

| Build | Command | Output |
| --- | --- | --- |
| Standalone wasm | `bun run wasm:build` | `public/core/dualsense-core.wasm` and `public/core/dualsense-core.manifest.json` (version, ABI, size, SHA-256, compiler, flags, exports; no imports) |
| Windows CLI | `bun run native:build` | `build/ninja/dualsense-cli.exe` (CMake + Ninja + MSVC) |
| Parity | `bun run parity` | `artifacts/parity.json`; exits non-zero on any mismatch |

The wasm build calls LLVM directly (`clang++ --target=wasm32 -O2 -nostdlib -fno-exceptions -fno-rtti`, linked with `wasm-ld`). Emscripten is not used. Set `CLANG_CXX` to use a different clang++. Installed here: clang 23.1.7, CMake 4.4.4, Ninja, MSVC 19.52 (found through `vswhere`). The wasm and manifest are build outputs (git-ignored); run `bun run wasm:build` before `bun run build` and `bun run test:e2e`.

### Browser behavior

The app fetches the manifest and the wasm, checks size and SHA-256 with SubtleCrypto, and only then instantiates it. If the files are missing, do not match, or SubtleCrypto is unavailable (plain HTTP off localhost), it falls back to the TypeScript implementation. The page header shows `C++ WASM CORE <sha8>` or `TYPESCRIPT FALLBACK` (hover for the reason), and JSON reports carry `core: { engine, version, sha256, bytes, fallbackReason }`. Playwright covers the wasm path, a blocked wasm, and a tampered wasm.

### dualsense-cli (Windows, SetupAPI + HID)

```
dualsense-cli list
dualsense-cli stream [--seconds N] [--every N] [--json] [--path P]
dualsense-cli check [--seconds N] [--json] [--send-test] [--path P]   exit 0 pass, 1 warn, 2 fail, 3 device error
dualsense-cli replay <capture.json> [--json]                          same exit codes, no hardware
dualsense-cli lightbar <r> <g> <b> [--path P]
dualsense-cli rumble <left> <right> [--ms N] [--path P]
dualsense-cli bridge [--port N] [--path P] [--allow-origin ORIGIN]...   WebSocket on 127.0.0.1 (default 8765)
dualsense-cli version
```

`bridge` lets a browser without WebHID (Firefox) reach the controller through this helper. It binds `127.0.0.1` only and serves one client at a time (a second connection gets `409`). A browser `Origin` must be `http://127.0.0.1[:<any port>]`, `http://localhost[:<any port>]` or one of the `--allow-origin` values, otherwise `403`; a missing `Origin` (a local non-browser process) is allowed. The handshake path is `/`. After the upgrade the helper opens the device and, when the client disconnects, writes a rumble-off report and waits for the next client. Client frames must be masked; a text message (which may be fragmented) is at most 4096 bytes of valid UTF-8 JSON, and binary messages are refused (close 1003). Message `id` must be an integer from 0 to 9007199254740991. Only a client that finished the handshake holds the single slot (handshakes get 2 s). Once a frame starts, the rest must arrive within 5 s; the bridge pings every 10 s and drops a client that is silent for 30 s, which writes the rumble-off report. Closing the console window also writes it. `bun tools/bridge-check.ts [--port N] [--seconds N]` connects, reports the input rate and sequence gaps, and reads firmware feature 0x20 without sending any output.

| Direction | Frame | Content |
| --- | --- | --- |
| server to client | text | `{"type":"hello","version":"<core>","device":{"vendorId":1356,"productId":3302,"product":"..."}}`, first message |
| server to client | binary | every input report as read, report ID in byte 0 (64 bytes over USB) |
| client to server | text | `{"type":"output","id":N,"hex":"02..."}`: exactly 48 bytes, byte 0 = 0x02; reply `{"type":"ack","id":N,"ok":true}` or `ok:false` with `"error"` |
| client to server | text | `{"type":"feature","id":N,"reportId":32}`: only 0x20; reply `{"type":"feature","id":N,"ok":true,"hex":"..."}` (payload without the report ID) or `ok:false` with `"error"` |
| server to client | text | `{"type":"error","message":"..."}` for unknown messages (connection stays open), a missing device, or a device read failure (then the socket closes) |

`replay` works without a controller. `list`, `stream`, `check`, `lightbar`, `rumble` and `bridge` use Win32 HID. `list`, `lightbar`, `rumble` and `bridge` have been run against a USB DualSense (see `docs/hardware-verification.md`). Reading the firmware feature report is synchronous and cannot be cancelled if the HID driver stalls.

### Parity

`bun run parity` compares three implementations on identical inputs: the TypeScript reference, the wasm core (loaded in Bun) and `dualsense-cli parity` (native). It covers every report in the four fixtures, 31 synthetic behaviors plus random bytes (parse results and full diagnostics JSON, with and without output attempts, rejected frames and truncated sessions), 400 output-builder option sets (clamping, NaN/Infinity, trigger modes, player LEDs, mic LED), 17 audio recordings (generated variants at four sample rates, truncated, silent, noisy), and 100k+ math and number-format probes against V8 (`node`, so the browser's engine, not Bun's JavaScriptCore). Pass `--skip-native` where MSVC is unavailable (the Ubuntu CI job). Agreement proves the implementations match each other, not that the offsets match a controller.

### Hardware caveat

Every byte offset, button bit, battery encoding, sequence counter, output flag and trigger byte comes from community documentation and the Linux driver. The canonical table is `src/protocol/constants.ts`. None of it has been checked on a real DualSense, and no command in this repository has been run against one.
