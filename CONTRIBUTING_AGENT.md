# Agent Workflow

Use `browser_word_highlighter_agent_validation_plan_v0_1_updated.md` as the source plan.

## Standard Checks

```sh
pnpm install
pnpm build:extension
pnpm run typecheck
pnpm test:unit
pnpm test:provider
pnpm test:e2e
pnpm bench
pnpm bench:history reports/benchmark-current.json
pnpm security:audit
pnpm package:extension
pnpm completion:audit
pnpm completion:audit:strict
pnpm verify
pnpm release:check
```

Run `pnpm test:e2e` and `pnpm bench` sequentially because both rebuild `apps/extension/dist`.

`pnpm verify` already runs the release-oriented sequence in order.

`pnpm release:check` runs verify, saves benchmark history, validates the production extension package, and writes the completion audit.

`pnpm completion:audit` maps the plan requirements to scripts, files, benchmark artifacts, package validation, and owner decisions. Use `pnpm completion:audit:strict` before public release.

CI runs `pnpm release:check` and uploads `reports/`, `test-results/`, and `artifacts/` as workflow artifacts.

## Failure Triage

- Correctness failure: open `reports/<case>/diff.json` first.
- Runtime failure: open `reports/<case>/stability.json`.
- Performance failure: compare `reports/<case>/baselines.json` and `reports/<case>/diagnostics.json`.
- Visual artifact: inspect `reports/<case>/screenshot.png`.
- Browser trace: inspect `reports/<case>/trace.zip`.
- Plan coverage: inspect `reports/completion-audit.json`.
- Regression check: run `pnpm bench:compare <baseline.json> <current.json>`.
- Large page regression: start with `pnpm bench -- --case=large-static-100k`.

Do not update benchmark budgets unless the benchmark owner explicitly asks.

Every highlighter bug fix should add or update a deterministic bench-site case.

Benchmark artifacts must redact authorization and API-key headers.

Mock YouTube/caption behavior must be tested through local deterministic pages, not live YouTube.

Production packages must keep diagnostics, localhost auto-enable defaults, and default access tokens off.

Site activation changes must cover disabled, allowlisted, and revoked states in E2E.
