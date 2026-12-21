# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
Primary: Juan, demoing the tool over a screen share to Sony Interactive Entertainment recruiters and hiring managers for a peripheral test-automation role. Secondary: a test engineer at a bench with a USB-connected DualSense.

## Product Purpose
A test bench for the PlayStation 5 DualSense controller. It decodes every USB input report (250 per second), runs pass/fail diagnostics (stick drift, stick range, trigger travel, guided buttons, report rate and drops, battery, motion), drives outputs (light bar, player LEDs, mic LED, rumble, adaptive triggers, speaker and microphone), records and replays sessions, and exports JSON and HTML reports. Success: someone watching a screen share immediately sees the real controller responding live and can trust the numbers.

## Positioning
One C++ core runs both as a native Windows CLI and as WebAssembly in the browser, and a parity check proves both agree with a TypeScript implementation on every push. Byte offsets are checked against the Linux kernel driver and confirmed on a real controller.

## Operating Context
Chrome or Edge with WebHID, controller on a USB cable, Windows PC. Shown over a video call screen share, so text must stay readable at reduced resolution. Replay of synthetic captures works without hardware.

## Constraints
- Do not use Sony artwork or press images. The controller is an openly licensed community 3D model (CC BY 4.0), with an openly licensed photo (CC BY-SA 4.0) as the loading and no-WebGL fallback; both are credited on the page and in `src/assets/CREDITS.md`. Live state is drawn on the controller itself.
- Unverified features (adaptive trigger bytes, audio routing on Windows) must be labeled as such.
- In-app button mapping only; no system-wide remapping.
- Stack: Solid 2, Effect 4, Vite, Bun; Oxlint with anti-slop and complexity max 10.

## Avoid
- Anything that reads as a marketing site: big slogans, landing-page hero sections.
- A controller that looks fake or toy-like: blobby shapes, wrong proportions, clip-art buttons.
