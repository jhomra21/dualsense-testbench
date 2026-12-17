# DualSense Test Bench

Browser diagnostics for a USB-connected DualSense or DualSense Edge. The project includes live input decoding, controller output commands, guided checks, an audio loopback sweep, capture/replay, a node-hid CLI, and JSON/HTML reports.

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
```

The browser app requires Chrome or Edge on localhost or HTTPS for WebHID. The optional CLI `--list` and `--device` modes use `node-hid`; `--replay` uses the same parser and diagnostics without hardware.

## Design

| Path | Responsibility |
| --- | --- |
| `src/protocol/` | Provisional input parser, output report encoder, firmware decoder, and fixture encoder |
| `src/diagnostics/` | Pure checks for sticks, triggers, button prompts, report rate and sequence gaps, battery, and output write acceptance |
| `src/audio/` | Goertzel analysis, 250 Hz to 4 kHz sweep, device selection, microphone capture, and `setSinkId` routing |
| `src/io/` | WebHID and replay transports, session capture, and JSON/HTML report generation |
| `src/runtime/services.ts` | Effect services and typed boundaries for transports, report streams, audio, test runs, and report exports |
| `src/app/` | Solid 2 UI |
| `tools/` | Fixture generator and node-hid CLI |
| `e2e/` | Playwright browser tests using a `navigator.hid` double |

DualSense (VID `0x054c`, PID `0x0ce6`) and DualSense Edge (PID `0x0df2`) are selectable. Bluetooth reports are detected and rejected with a USB-cable hint. Output commands include lightbar, player LEDs, rumble, adaptive triggers, and mic LED. "Command accepted" means only that the HID write promise resolved.

## Synthetic fixtures and hardware limits

Fixtures in `public/fixtures/` are generated from the same provisional byte layout as the parser. They verify software behavior, not a controller. Playwright replaces `navigator.hid` with a test double and uses generated audio samples or Chromium's fake microphone. None of those checks establish real-hardware behavior.

The byte offsets, button bits, battery encoding, sequence counter, output flags, adaptive-trigger bytes, and firmware report layout still need verification against real hardware. Bluetooth is detected, not decoded. Browser audio device names must be selected by the user, and the browser cannot prove that the selected audio endpoints belong to the HID controller. The report retains a provisional-protocol disclaimer.

Generated reports and E2E evidence are written under `test-results/`. `artifacts/ui.png` is a Playwright screenshot of the built app.
