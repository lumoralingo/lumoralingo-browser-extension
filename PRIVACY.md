# Privacy Notes

This project is built around local, deterministic validation first.

## Defaults

- Test builds enable diagnostics and localhost benchmark pages so automation can verify correctness.
- Production builds default diagnostics off and do not auto-enable localhost or arbitrary sites.
- Site activation can be disabled, explicitly allowlisted, or revoked; E2E covers all three states.
- Highlighting uses local word lists from `chrome.storage.local` or deterministic test fixtures. The extension does not upload full page text for highlighting.
- Imported word lists, the global unknown-word list, and lookup cache are stored in `chrome.storage.local`, not `chrome.storage.sync`.
- Free Dictionary API lookup sends only the canonical word in the request URL. Backend and custom HTTP provider lookup can send the canonical word and language; sending the surrounding sentence is controlled by the `sendContext` option.
- Access tokens, refresh tokens, and API keys are stored in extension storage and are not written into diagnostics or benchmark reports.
- Unknown-word TXT/JSON exports contain user word-list data and cached definitions. Users control when those files are created.

## Diagnostics

`#__owh_diagnostics__` is intended for Agent and Playwright validation. It contains revision, expected/actual highlight counts, diff data, timing, workload, and errors.

Diagnostics must not contain bearer tokens, API keys, full backend config secrets, or real user page dumps.

Runtime public config responses also omit access and refresh tokens.

## Providers

Custom provider support is declarative HTTP configuration. The extension and SDK do not execute remote JavaScript adapters.

Custom provider secrets must stay in extension storage and are omitted from public config responses. Production package validation fails if known test tokens are included in the built extension.

## Synthetic Benchmark Data

Benchmark pages under `apps/bench-site/cases` are synthetic and deterministic. Reports under `reports/` should not contain real user browsing content.

Benchmark request artifacts redact authorization headers and fields whose names include token, password, or secret.

Benchmark diagnostics and reports use synthetic bench pages and counts/diffs. They must not include real user word lists.
