# LumoraLingo Browser Word Highlighter

V0.1 verified MVP loop for the browser word highlighter automation and benchmark system.

The implementation plan is tracked in `browser_word_highlighter_agent_validation_plan_v0_1_updated.md`.

## Current Scope

- MV3 Chrome/Edge extension skeleton with content script, service worker, options page, span highlighting, hover popup, and diagnostics.
- Deterministic mock backend with `/v1/wordbook`, `/v1/lookup`, auth handling, request logs, timeout behavior, and cache-friendly responses.
- Deterministic bench site cases for basic article, punctuation boundaries, skip zones, large static content, and timeout lookup.
- Core highlighter unit tests for English token boundaries, case-insensitive matching, backend variants, and disabled words.
- Playwright E2E loading the real unpacked MV3 extension in bundled Chromium.
- Benchmark command writing JSON and text reports under `reports/`.

## Tooling

- Node.js
- pnpm
- TypeScript
- Vitest
- Playwright bundled Chromium for extension tests

## Commands

```sh
pnpm install
pnpm build:extension
pnpm run typecheck
pnpm test:unit
pnpm test:e2e
pnpm bench
pnpm env:check
```
