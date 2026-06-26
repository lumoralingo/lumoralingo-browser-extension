# Privacy Notes

This project is built around local, deterministic validation first.

## Defaults

- Test builds enable diagnostics and localhost benchmark pages so automation can verify correctness.
- Production builds default diagnostics off and do not auto-enable localhost or arbitrary sites.
- Site activation can be disabled, explicitly allowlisted, revoked, or blocklisted from the context menu. Site preferences are stored in `chrome.storage.local`.
- Highlighting uses local word lists from `chrome.storage.local` or deterministic test fixtures. The extension does not upload full page text for highlighting.
- Imported word lists, the global unknown-word list, and lookup cache are stored in `chrome.storage.local`, not `chrome.storage.sync`.
- Free Dictionary API and Datamuse lookup send only the canonical word in the request URL.
- Translation providers send the canonical word, source language, and target language to the selected service. MyMemory can include the configured email. Google Cloud Translation, Microsoft Translator, DeepL, and DeepLX use user-supplied credentials when enabled.
- Backend, custom HTTP provider, DeepL, and enabled LLM context lookup can send the surrounding sentence when `sendContext` is enabled. LLM context lookup asks for staged English, simplified English, and Chinese explanations. Free Dictionary API, Datamuse, MyMemory, Google Cloud Translation, Microsoft Translator, and DeepLX do not receive the sentence context from the built-in adapters.
- Access tokens, refresh tokens, and API keys are stored in extension storage and are not written into diagnostics or benchmark reports.
- Unknown-word TXT/JSON exports contain user word-list data and cached definitions. Users control when those files are created.

## Diagnostics

`#__owh_diagnostics__` is intended for Agent and Playwright validation. It contains revision, expected/actual highlight counts, diff data, timing, workload, and errors.

Diagnostics must not contain bearer tokens, API keys, full backend config secrets, or real user page dumps.

Runtime public config responses also omit access tokens, refresh tokens, API keys, and custom provider JSON.

## Providers

Built-in dictionary providers include Free Dictionary API and Datamuse. Built-in translation providers include MyMemory, Google Cloud Translation, Microsoft Translator, DeepL, and DeepLX. Built-in LLM context adapters support OpenAI-compatible chat completions, Anthropic Messages, and Gemini generateContent request shapes, and normalize staged context explanations before rendering.

Custom provider support is declarative HTTP configuration. The extension and SDK do not execute remote JavaScript adapters.

Custom provider secrets must stay in extension storage and are omitted from public config responses. Production package validation fails if known test tokens are included in the built extension.

## Synthetic Benchmark Data

Benchmark pages under `apps/bench-site/cases` are synthetic and deterministic. Reports under `reports/` should not contain real user browsing content.

Benchmark request artifacts redact authorization headers and fields whose names include token, password, or secret.

Benchmark diagnostics and reports use synthetic bench pages and counts/diffs. They must not include real user word lists.
