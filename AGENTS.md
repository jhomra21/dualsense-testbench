# DualSense Test Bench: agent rules

## Verify every claim against current sources

- Never assume. Every claim you rely on, in your reasoning or in a reply, must be checked against current, real-world evidence before you act on it or state it: the live system, the installed tool, the registry, the official docs, or the primary source.
- Versions and releases: check the registry or official release page at the time you need them (for example `npm view <pkg> dist-tags`), and use the `latest` stable release unless told otherwise. Never pick a `next`, `beta`, or `rc` tag because it looks newer, and never trust remembered version numbers.
- Tools and environment: check what is actually installed before saying something is missing (search the standard install locations and the tool's own locator, such as `vswhere` for MSVC, not just `PATH`).
- Workers: verify every version, dependency, and factual claim in a worker's output the same way before accepting it.
- If you cannot verify a claim, say plainly that it is unverified. Do not present it as fact.

## Project rules

- Use Bun. Use the stable `latest` releases of Solid 2 (`solid-js`, `@solidjs/web`) and Effect, checked with `npm view <pkg> dist-tags` at the time of the change.
- Lint is never optional: `bun run lint` (Oxlint with anti-slop, anti-slop-effect and `eslint/complexity` max 10) must report 0 warnings and 0 errors. Never disable or weaken a rule.
- No unit tests. Playwright E2E and the parity check are the evidence.
- Controller byte offsets come from community documentation until checked on real hardware. Say so wherever they are used.
