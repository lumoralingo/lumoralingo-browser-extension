# Privacy Notes

This project is built around local, deterministic validation first.

## Defaults

- Test builds enable diagnostics and localhost benchmark pages so automation can verify correctness.
- Production builds default diagnostics off and do not auto-enable localhost or arbitrary sites.
- Site activation can be disabled, explicitly allowlisted, revoked, or blocklisted from the context menu. Site preferences are stored in `chrome.storage.local`.
- Highlighting uses local word lists from `chrome.storage.local` or deterministic test fixtures. The extension does not upload full page text for highlighting.
- Imported word lists, the global unknown-word list, and lookup cache are stored in `chrome.storage.local`, not `chrome.storage.sync`. Lookup cache entries expire after 24 hours, are capped at 500 entries, and are invalidated automatically when lookup-affecting provider configuration changes; imported and unknown word lists are not removed by that cache maintenance.
- Free Dictionary API lookup sends only the canonical word in the request URL. Datamuse lookup also sends only the canonical word plus non-sensitive result-shaping parameters.
- Translation providers send the canonical word, source language, and target language to the selected service. MyMemory can include the configured email. Google Cloud Translation, Microsoft Translator, DeepL, and DeepLX use user-supplied credentials when enabled.
- Backend, custom HTTP provider, DeepL, and enabled LLM context lookup can send the surrounding sentence when `sendContext` is enabled. LLM context lookup asks for staged English, simplified English, and Chinese explanations. Free Dictionary API, Datamuse, MyMemory, Google Cloud Translation, Microsoft Translator, and DeepLX do not receive the sentence context from the built-in adapters.
- When connected to a LumoraLingo account, Add to Learning sends the selected word, full page URL, page title, and surrounding sentence to that backend. Account highlight-state and Shared Wordbook data are cached in extension-local storage and scoped by backend origin and account ID.
- LumoraLingo access tokens use `chrome.storage.session` when available; refresh tokens, other backend tokens, LLM provider profiles, and API keys use `chrome.storage.local`. These secrets are not written into diagnostics or benchmark reports. Extension storage is browser-local storage, not an encrypted password vault.
- Unknown-word TXT/JSON exports contain user word-list data and cached definitions. Users control when those files are created.

## Diagnostics

`#__owh_diagnostics__` is intended for Agent and Playwright validation. It contains revision, expected/actual highlight counts, diff data, timing, workload, and errors.

Diagnostics must not contain bearer tokens, API keys, full backend config secrets, or real user page dumps.

Runtime public config responses also omit access tokens, refresh tokens, API keys, full LLM profile objects, and custom provider JSON. They expose only the active LLM profile's non-secret identity, protocol, endpoint, and model fields needed for runtime diagnostics.

## Providers

Built-in dictionary providers include Free Dictionary API and Datamuse. Built-in translation providers include MyMemory, Google Cloud Translation, Microsoft Translator, DeepL, and DeepLX. Built-in LLM context adapters support OpenAI-compatible chat completions, Anthropic Messages, and Gemini generateContent request shapes, and normalize staged context explanations before rendering. Options can retain multiple independent LLM profiles, but only the active, enabled, locally valid profile is used for a lookup.

The manifest includes narrow required host access for built-in services and optional HTTP/HTTPS host permissions for user-configured providers. A configured third-party origin is requested through Chrome's permission prompt before the extension intentionally tests or enables that profile.

Custom provider support is declarative HTTP configuration. The extension and SDK do not execute remote JavaScript adapters.

Custom provider secrets must stay in extension storage and are omitted from public config responses. Production package validation fails if known test tokens are included in the built extension.

## Synthetic Benchmark Data

Benchmark pages under `apps/bench-site/cases` are synthetic and deterministic. Reports under `reports/` should not contain real user browsing content.

Benchmark request artifacts redact authorization headers and fields whose names include token, password, or secret.

Benchmark diagnostics and reports use synthetic bench pages and counts/diffs. They must not include real user word lists.
