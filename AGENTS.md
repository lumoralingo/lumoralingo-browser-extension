# Agent Workflow

This repository contains the LumoraLingo MV3 browser extension, deterministic mock backend, bench pages, diagnostics, Playwright E2E tests, and benchmark reports.

The current local suite also includes dynamic DOM, open shadow DOM, hostile CSS, infinite scroll, long-page scroll, same-origin iframe, mock YouTube captions, site activation/revocation, provider contracts, text-source adapter contracts, token refresh, security audit, and report redaction coverage.

Recommended local checks:

1. Run `pnpm install`.
2. Run `pnpm build:extension`.
3. Run `pnpm test:unit`.
4. Run `pnpm test:provider`.
5. Run `pnpm test:e2e`.
6. Run `pnpm bench`.
7. For benchmark regressions, compare reports with `pnpm bench:compare <baseline.json> <current.json>`.
8. Before release-oriented changes, run `pnpm verify`.
9. Before packaging/release handoff, run `pnpm release:check`.
10. To audit release requirements, run `pnpm completion:audit`; use `pnpm completion:audit:strict` before public release.

Run `pnpm test:e2e` and `pnpm bench` sequentially because both rebuild `apps/extension/dist`.

Language-core updates: follow [vendor/README.md](vendor/README.md). Run `pnpm language:sync-extension` in the main repository, then commit this repository's archive and both dependency files together **before** the main change.

Automation playbooks:

- `docs/playbook/mv3-playwright-automation-pitfalls.md`: MV3 extension and Playwright automation pitfalls observed in this repo, including startup storage races, service worker storage setup, `worker.evaluate` serialization issues, selection trigger flakiness, DeepLX error classification, and the boundary between the internal mock backend and user-facing providers.
- `docs/playbook/real-page-interaction-incident-diagnostics.md`: SOP for diagnosing intermittent real-page interaction and lifecycle failures with correlated redacted traces, caller-specific cancellation reasons, success/failure divergence analysis, and evidence-guided fixes when fixtures cannot prove product behavior.

Planned workspace layout:

- `apps/extension`: Chrome/Edge MV3 extension.
- `apps/bench-site`: deterministic local benchmark pages.
- `apps/mock-backend`: deterministic wordbook and lookup API.
- `packages/core-highlighter`: tokenizer, matching, and DOM operation planning.
- `packages/provider-sdk`: provider contracts and declarative HTTP provider helpers.
- `packages/text-source-adapters`: DOM/caption text source adapter contracts.
- `packages/test-harness`: Playwright fixtures, diagnostics readers, and benchmark helpers.
- `packages/benchmark-schema`: report schemas and compare tools.
- `tests/e2e`: browser extension and page-level E2E tests.
- `tests/unit`: unit tests for shared packages.

Do not update benchmark budgets unless explicitly requested.

When a benchmark fails, inspect `reports/<case>/diff.json`, `reports/<case>/stability.json`, and `reports/<case>/baselines.json` before changing implementation or budgets.

Benchmark request artifacts must keep authorization and API-key headers redacted.

Production package artifacts are generated under `artifacts/` and must pass `pnpm package:extension` validation before handoff.

Security-sensitive changes must pass `pnpm security:audit`; do not add eval/new Function, remote scripts, or required broad host permissions.

Completion audit reports are generated at `reports/completion-audit.json` and `reports/completion-audit.txt`. The `owner:license` check expects the root `LICENSE` file (`AGPL-3.0-only`).

CI runs `pnpm release:check` and uploads `reports/`, `test-results/`, and `artifacts/` as workflow artifacts.

## Agent Constraints

- Do not load an already loaded skill.
- Do not use SubAgent to implement features or change code unless the user explicitly asks for it.
- Do not use git worktrees unless the user explicitly asks. If needed, use Worktree tools instead of raw `git worktree` commands.
- Preserve user changes in a dirty worktree. Never revert unrelated edits without explicit instruction.
- Keep `AGENTS.md` concise. Prefer playbook updates for detailed procedures.
- Do not over-engineering or excessive review