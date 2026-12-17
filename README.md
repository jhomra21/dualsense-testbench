# DualSense Test Bench

A local-first Vite + React + strict TypeScript diagnostic bench for DualSense USB HID input. It supports synthetic fixtures without a controller, displays stick axes and trigger values, checks seven diagnostic categories, runs a generated audio-frequency sweep through Goertzel analysis, records/replays input buffers, and exports JSON or self-contained HTML reports.

## Run locally

Requires Bun and a Chromium-based browser. From this directory:

```sh
bun install
bun run dev
```

Open the printed localhost URL. WebHID requires Chrome or Edge on HTTPS or localhost and user permission. Choose **Connect controller** and connect by USB cable. Bluetooth reports use a different format and are rejected with a cable hint. Synthetic fixtures are available without hardware.

## Protocol caveat

**The report layout and output report builder are experimental hypotheses, not hardware-verified support.** `src/core/protocol.ts` centralizes every current offset in `REPORT`: input report ID `0x01`, length 64; axes 1–4, trigger values 5–6, button byte 9, and battery nibble 54. The output builder emits a 48-byte report with ID `0x02` and provisional trigger locations. These values must be checked against captured reports from the USB controller revision and firmware under test before treating any hardware test as authoritative. Battery percentage/charging semantics are intentionally not inferred. No controller or captured USB trace was available for this implementation.

The generated healthy/drift/dropped/dead-button data is synthetic. The Goertzel sweep uses generated samples, not captured controller audio or a microphone. The “output” check confirms only that the report builder is available; it does not write output to a device. Do not use these diagnostics as certification or warranty evidence.

## Checks and artifacts

```sh
bun run lint
bunx tsc --noEmit
bun run build
bun run test:e2e
```

Playwright E2E exercises healthy and failing fixtures, generated audio, and report downloads. It saves a healthy bench screenshot at `artifacts/bench-healthy.png`; Playwright traces/screenshots on failure are under `artifacts/playwright/`. The E2E route never needs physical hardware.

## CLI fallback

For headless/scripted USB capture, install the optional native dependency when your environment supports it, then run:

```sh
bun add node-hid
node tools/node-hid-dump.cjs
```

The helper prints raw reports for independent protocol investigation; it does not interpret the bytes. This browser project intentionally does not require a native addon because a Windows compiler and controller are not assumed. Native `node-hid` install/build compatibility depends on the local toolchain. It is not included in the default dependency set.
