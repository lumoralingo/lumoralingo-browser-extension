# LumoraLingo Browser Word Highlighter

V0.1 verified MVP loop for the browser word highlighter automation and benchmark system.

The implementation plan is tracked in `browser_word_highlighter_agent_validation_plan_v0_1_updated.md`.

## Current Scope

- MV3 Chrome/Edge extension skeleton with content script, service worker, options page, span highlighting, hover popup, and diagnostics.
- Local offline wordbook storage in `chrome.storage.local`, with one imported TXT/CSV word list, one global unknown-word list, a versioned lookup cache that expires after 24 hours and retains at most 500 entries, TXT/JSON unknown-word export, and local wordbook priority over backend wordbooks. Lookup-affecting provider configuration changes invalidate the cache automatically.
- Double-click lookup flow in content pages: token extraction, floating lookup trigger, lookup popup, add-to-unknown action, immediate current-page re-highlight, and cached hover definitions.
- Built-in provider normalizers for Free Dictionary API, Datamuse, MyMemory, Google Cloud Translation, Microsoft Translator, DeepL, DeepLX, and LLM context explanations via OpenAI-compatible chat completions, Anthropic Messages, and Gemini generateContent request shapes. LLM options support independent provider profiles, one-click switching, connection testing, advanced authentication/endpoint/header controls, and presets for official APIs, compatible clouds, and local runtimes. Provider tests use fake fetch instead of real public APIs.
- Deterministic mock backend with `/v1/wordbook`, `/v1/lookup`, auth handling, request logs, timeout behavior, and cache-friendly responses.
- Deterministic bench site cases for basic article, punctuation boundaries, skip zones, large static content, generated large-static-100k content, dynamic SPA, open shadow DOM, hostile CSS, infinite scroll, long page scroll, same-origin iframe, mock YouTube captions, and timeout lookup.
- Offline benchmark scenarios for imported local wordbooks, double-click lookup/add, and unknown-word export.
- Dynamic DOM coverage through MutationObserver, including appended nodes, edited text, and scroll-triggered feed items.
- Core highlighter unit tests for English token boundaries, case-insensitive matching, backend variants, and disabled words.
- Provider SDK contract tests for declarative HTTP providers without remote JavaScript execution.
- MV3 service worker support for multi-provider lookup aggregation, declarative custom HTTP provider lookup, optional translation providers, and optional staged LLM context explanations shown before dictionary results in the popup. Custom provider requests are covered by E2E with mock provider requests.
- Text source adapter contract tests for mock YouTube captions.
- Access token refresh flow covered by mock backend and E2E.
- Site activation coverage for disabled, allowlisted, revoked, and blocklisted states. The context menu can block highlighting on the current site while leaving double-click lookup available.
- Security audit for remote-code-equivalent APIs, remote scripts, broad required host permissions, and packaged test secrets.
- Playwright E2E loading the real unpacked MV3 extension in bundled Chromium.
- Benchmark command writing JSON, text, screenshot, Playwright trace, per-case diff, stability, backend request, CDP performance, and baseline artifacts under `reports/`.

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
pnpm test:provider
pnpm test:e2e
pnpm dev:mock-backend
pnpm dev:bench-site
pnpm bench
pnpm bench:compare reports/benchmark-current.json reports/benchmark-current.json
pnpm bench:history reports/benchmark-current.json
pnpm security:audit
pnpm package:extension
pnpm completion:audit
pnpm completion:audit:strict
pnpm verify
pnpm release:check
pnpm env:check
```

Run `pnpm test:e2e` and `pnpm bench` sequentially. Both rebuild `apps/extension/dist`.

`pnpm verify` is the release-oriented local gate: typecheck, unit tests, provider/text-source contracts, E2E, then benchmark.

`pnpm release:check` runs `verify`, saves benchmark history, builds and audits the production extension package, then writes the completion audit.

`large-static-1m` is an explicit stress benchmark, not part of the default release gate. Run it when you want to characterize 1MB-scale pages and thousands of highlight spans:

```sh
pnpm run bench -- "--case=large-static-1m"
```

`pnpm security:audit` builds a production extension and fails on remote-code-equivalent APIs, remote scripts, broad required host permissions, or packaged test secrets.

`pnpm completion:audit` writes `reports/completion-audit.json` and `reports/completion-audit.txt`, mapping the V0.1 plan requirements to current scripts, files, benchmark artifacts, package validation, and remaining owner decisions. Use `pnpm completion:audit:strict` before public release; it fails when owner decisions such as license selection are still pending.

CI runs `pnpm release:check` and uploads `reports/`, `test-results/`, and `artifacts/` as workflow artifacts for failure triage and package inspection.

## Manual Testing

Build the unpacked extension:

```sh
pnpm run build:extension
```

Start the deterministic backend in one terminal:

```sh
pnpm run dev:mock-backend
```

Start the deterministic bench site in another terminal:

```sh
pnpm run dev:bench-site
```

Then load `apps/extension/dist` from `chrome://extensions` and open `http://127.0.0.1:4173/cases/basic-article.html`.

The normal product path does not require the mock backend. Open the extension options page, import a `.txt` or `.csv` file with one word per line, and enabled sites will highlight from the local imported word list plus the global unknown-word list. The mock backend remains the deterministic fixture for automated tests and provider compatibility checks.

For LLM profile setup, supported presets, custom gateway fields, host permissions, privacy notes, and legacy-setting migration, see [`docs/llm-provider-profiles.md`](docs/llm-provider-profiles.md).

## Build Modes

```sh
pnpm build:extension
pnpm build:extension -- --mode=prod
```

The default `test` build enables diagnostics and localhost benchmark pages. The `prod` build defaults diagnostics off and does not auto-enable sites.

## Reports

`pnpm bench` writes:

- `reports/benchmark-current.json`
- `reports/benchmark-current.txt`
- `reports/<case>/diagnostics.json`
- `reports/<case>/diff.json`
- `reports/<case>/stability.json`
- `reports/<case>/baselines.json`
- `reports/<case>/backend-requests.json`
- `reports/<case>/screenshot.png`
- `reports/<case>/trace.zip`

`pnpm completion:audit` writes:

- `reports/completion-audit.json`
- `reports/completion-audit.txt`

Backend request artifacts redact authorization and API-key headers.

Offline word lists and unknown-word exports are user data. TXT export contains one canonical word per line. JSON export includes canonical words, cached definitions, sources, added timestamps, and the wordbook revision.

## Extension Package

`pnpm package:extension` builds a production MV3 package under `artifacts/` and writes `artifacts/extension-package-manifest.json`.

The package check asserts:

- prod build mode is used
- diagnostics default off
- localhost auto-enable default off
- no default access token is packaged
- broad host permissions remain optional
- generated reports, test outputs, and dependencies are not included

## Privacy And License

Privacy behavior is documented in `PRIVACY.md`.

No open-source license has been selected yet. The owner still needs to choose one before public release.
