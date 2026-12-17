# Vendored anti-slop Oxlint plugin

Source: Factory's `install-anti-slop` skill bundle at `C:\Users\jhonr\.factory\skills\install-anti-slop\assets\anti-slop`. The bundle did not expose a source Git commit or a standalone snapshot identifier at installation time, so the exact source revision is unknown. A pristine copy remains recoverable from that installed skill bundle while it is present.

Installed paths:

- `tools/oxlint/anti-slop/index.ts` and its `rules/`, `shared/`, and `vendor/` dependencies
- `tools/oxlint/anti-slop/effect/index.ts` and its Effect-specific rule files
- Generated local-only plugin bundles in `tools/oxlint/anti-slop/dist/`

The generic plugin and Effect plugin are built locally with Bun. They are excluded from application linting. The project adds Oxlint's `eslint/complexity` rule with a maximum cyclomatic complexity of 10. The current `anti-slop/no-runtime-typeof` rule is enabled without additional options. No vendored rule implementation was intentionally changed.
