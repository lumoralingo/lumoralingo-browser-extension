# Agent Workflow

This repository is being prepared for the browser word highlighter validation system described in `browser_word_highlighter_agent_validation_plan_v0_1_updated.md`.

Current scope: V0.1 verified MVP loop: deterministic mock backend, bench pages, MV3 extension, diagnostics, Playwright E2E, and benchmark reports.

Recommended local checks:

1. Run `pnpm install`.
2. Run `pnpm build:extension`.
3. Run `pnpm test:unit`.
4. Run `pnpm test:e2e`.
5. Run `pnpm bench`.

Planned workspace layout:

- `apps/extension`: Chrome/Edge MV3 extension.
- `apps/bench-site`: deterministic local benchmark pages.
- `apps/mock-backend`: deterministic wordbook and lookup API.
- `packages/core-highlighter`: tokenizer, matching, and DOM operation planning.
- `packages/test-harness`: Playwright fixtures, diagnostics readers, and benchmark helpers.
- `packages/benchmark-schema`: report schemas and compare tools.
- `tests/e2e`: browser extension and page-level E2E tests.
- `tests/unit`: unit tests for shared packages.

Do not update benchmark budgets unless explicitly requested.
