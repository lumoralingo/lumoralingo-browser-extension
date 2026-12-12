# LumoraLingo – Learn Languages in Context

This browser companion to the LumoraLingo language learning app lets you look up words and phrases in context on webpages and in YouTube captions. When you’re signed in, what you save syncs to your learning history in the app, where you can revisit it and keep learning.

The implementation plan is tracked in `browser_word_highlighter_agent_validation_plan_v0_1_updated.md`.

## Current Scope

- MV3 Chrome/Edge extension skeleton with content script, service worker, options page, span highlighting, hover popup, and diagnostics.
- Complete English (`en-US`) and Simplified Chinese (`zh-CN`) localization for browser metadata, extension pages, context menus, lookup controls, caption history, and diagnostics. Interface and detailed-explanation locales are stored independently after a one-time browser-locale default; translation-provider target language remains a separate setting.
- One Wordbooks section in Options for local TXT/CSV imports and account Shared Wordbooks. An import saved while signed out highlights locally and syncs to the first connected account. Collected words have their own account-scoped retry queue and TXT/JSON export. The lookup cache expires after 24 hours, holds up to 500 entries, and clears when lookup settings change.
- Double-click lookup flow in content pages: token extraction, floating lookup trigger, lookup popup, add-to-unknown action, immediate current-page re-highlight, and cached hover definitions. Holding Ctrl (Command on macOS) while double-clicking adds a page or YouTube-caption word directly without opening lookup.
- On-demand Word Wise mode: hovering a highlighted word or phrase generates and shows only its concise, natural contextual English meaning through your LumoraLingo account or active custom AI profile; moving away hides it and later hovers reuse the result. Pressing Ctrl twice (Command twice on macOS) toggles all visible meanings for the current page, including while scrolling and after switching tabs or applications. Hidden pages pause new meaning requests and restore cached meanings on return; a second double-press, Esc, navigation, or disabling the setting returns to hover mode. Ctrl/Command shortcuts and Ctrl/Command-double-click Add to Learning do not toggle the mode. It favors familiar synonyms without imposing an artificial word count, deduplicates and caches viewport work, caps per-page requests, uses line-aware annotations that reserve vertical reading space without widening the highlighted term or changing page text, and supports normal DOM, dynamic content, open shadow roots, same-origin frames, and caption-range portals.
- Built-in provider normalizers for connected LumoraLingo structured dictionary sources, Free Dictionary API, Datamuse, MyMemory, Google Cloud Translation, Microsoft Translator, DeepL, DeepLX, and LLM context explanations through Vercel AI SDK providers for OpenAI, Anthropic Claude, DeepSeek, Google Gemini, and OpenAI-compatible services. LumoraLingo word and highlighted-phrase lookups follow the connected account's enabled dictionary sources and send them to the backend aggregate endpoint for concurrent lookup alongside the existing provider aggregation. The popup keeps those source-grouped entries intact and presents pronunciations with user-activated UK/US audio, forms, senses, examples, labels, phrases, idioms, collocations, and extended dictionary sections instead of reducing the response to one definition. Options lists registered account dictionaries as read-only checked or unchecked items and marks unavailable sources in text. LLM options support independent provider profiles, one-click switching, connection testing, advanced authentication/endpoint/header controls, portable reasoning control that defaults off, and presets for official APIs, compatible clouds, and local runtimes. Provider tests use fake fetch instead of real public APIs.
- Deterministic mock backend with `/v1/wordbook`, `/v1/lookup`, LumoraLingo structured dictionary lookup, auth handling, request logs, timeout behavior, and cache-friendly responses.
- Deterministic bench site cases for basic article, punctuation boundaries, skip zones, large static content, generated large-static-100k content, dynamic SPA, open shadow DOM, hostile CSS, infinite scroll, long page scroll, same-origin iframe, mock YouTube captions, and timeout lookup.
- Offline benchmark scenarios for imported local wordbooks, double-click lookup/add, and unknown-word export.
- Dynamic DOM coverage through MutationObserver, including appended nodes, edited text, and scroll-triggered feed items.
- Core highlighter unit tests for English token boundaries, case-insensitive matching, backend variants, and disabled words.
- Provider SDK contract tests for declarative HTTP providers without remote JavaScript execution.
- In extension Settings, **Lookup explanation source** lets you choose **LumoraLingo account** (default), **Active custom provider**, or **Off**. Account explanations require sign-in and **Explain a phrase** in LumoraLingo → **Settings → AI permissions**, but no API key. Turn off **Send sentence context** to explain just the selected text with your account. **Hover for short meanings** is separate and defaults to on with **LumoraLingo account** as the **Word Wise source**. Account hints require sign-in, **Explain a phrase** permission, and **Send sentence context**. You can turn Word Wise off or choose **Active custom provider** in extension Settings. Upgrades keep existing choices, and an unavailable source never falls back to another.
- MV3 service worker support for multi-provider lookup aggregation, declarative custom HTTP provider lookup, and optional translation providers. Both account and custom AI requests are covered by mock-backed E2E tests.
- Text source adapter contract tests for mock YouTube captions.
- YouTube caption support reads the currently rendered English captions, keeps native caption nodes unchanged, highlights wordbook matches, gives every English caption token a Range-based hover/lookup hitbox, and coordinates hover intent with safe pause/resume ownership. Live support is limited to the top frame of `https://www.youtube.com/watch`; deterministic local fake-live artifacts remain the release gate.
- Independent YouTube study-time tracking that defaults on for new installs, preserves existing stored choices, and submits only for signed-in LumoraLingo accounts. It counts conservative active wall-clock playback on the top-frame `/watch` route, excludes ads/pause/buffering/seeking/hidden non-PiP playback, and sends only fixed YouTube identity, local date, and bounded aggregate seconds—never video identity, URL, title, channel, or captions.
- Access token refresh flow covered by mock backend and E2E.
- Site behavior coverage for disabled, allowlisted, deactivated, and blocklisted states. The context menu can block highlighting on the current site while leaving double-click lookup available; these states do not represent browser permission revocation.
- Security audit for remote-code-equivalent APIs, remote scripts, production/runtime test tokens, report redaction, broad static content-script access, narrow required provider hosts, and packaged test-bridge exclusion.
- Playwright E2E loading the real unpacked MV3 extension in bundled Chromium.
- Benchmark command writing JSON, text, screenshot, per-case diff, stability, backend request, CDP performance, and baseline artifacts under `reports/`.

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

`pnpm security:audit` builds a production extension, scans `apps/extension/runtime-src` TypeScript and every JavaScript file in production `apps/extension/dist`, and writes `reports/security-audit.json`. It fails on remote-code-equivalent APIs, remote scripts, known production test tokens, unredacted request artifacts, any retained `trace.zip`, broad required provider hosts, missing access disclosure, or packaged test activation code. Dedicated bridge globals, fixture markers, and synthetic activation markers are detected even when adjacent string literals are split. Its report lists static content-script matches separately from required provider host permissions.

`pnpm completion:audit` writes `reports/completion-audit.json` and `reports/completion-audit.txt`, mapping the V0.3.0 requirements to repository files and the latest benchmark, package, and security evidence. It does not run or claim a fresh unit/E2E result. The YouTube caption check passes only when all required evidence and benchmark gates pass. Missing or outdated benchmark evidence leaves the feature marked `deferred` and fails the check. Benchmark case `extensionVersion` values must match the workspace, manifest, and runtime versions for the current release. Use `pnpm completion:audit:strict` before public release; it independently fails when owner decisions such as license selection are still pending.

CI runs `pnpm release:check` and uploads `reports/`, `test-results/`, and `artifacts/` as workflow artifacts for failure triage and package inspection. Playwright tracing is disabled, so those uploads must not contain trace archives or captured authorization headers.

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

A fresh install opens the six-step Quick guide: Welcome, Lookup, Wordbook, Word Wise, YouTube captions, and Sign in. The sample articles and silent caption animation use LumoraLingo’s actual highlights, lookup popup, learning actions, and Ctrl/Command shortcuts. Context includes a **Quick explanation** with the original sentence or caption, a **Simple explanation** in easier English, and a **Deep explanation** in your chosen explanation language (or the guide’s language if none is set). In Word Wise practice, hover over any highlighted example for its short English meaning. Click inside the sample and tap Ctrl twice quickly (Command on Mac) to toggle all meanings together. Practice runs offline and never changes your settings or wordbook or records study time. The final step links to **Settings → Account**; sign-in is optional. Skip or finish to open Learning history; reopen via **Quick guide** in Learning history or Settings. Extension updates do not reopen the guide.

In Options → Wordbooks, import a TXT or CSV file. While signed out, the browser saves one imported wordbook and uses it to highlight words and phrases on enabled sites. The first sign-in syncs that import to the account. An upload failure keeps local highlighting available and offers a retry for that account. While signed in, new imports go directly to Shared Wordbooks and can be enabled, disabled, or deleted there. Add to Learning saves collected words locally when account services are unavailable and syncs them when access resumes. The mock backend serves automated tests and provider compatibility checks.

For LLM profile setup, supported presets, custom gateway fields, host permissions, privacy notes, and legacy-setting migration, see [`docs/llm-provider-profiles.md`](docs/llm-provider-profiles.md).

## Page Access Model

The MV3 manifest uses static `content_scripts.matches` entries for `http://*/*` and `https://*/*`, with `all_frames: true`. The content script therefore has broad access to every HTTP(S) page and frame when the extension is installed. This is distinct from `host_permissions`, which contains narrow required origins used by built-in providers and deterministic local services, and `optional_host_permissions`, which supports user-configured provider origins.

Site allowlist/blocklist controls, `enableAllSites`, `youtubeCaptionsEnabled`, and `youtubePlaybackTrackingEnabled` are behavior switches after static injection. Turning them off stops or disposes the associated behavior, but these switches do not revoke or remove the manifest's page access. A future truly optional-injection model would require a separate migration to optional origins plus `chrome.scripting`. The YouTube switches do not grant or revoke browser permissions.

New production installs enable all-sites highlighting and YouTube caption highlighting by default. These defaults do not override saved settings or blocked hosts on upgrade. YouTube Live starts only when the current site and caption feature are enabled on a top-frame HTTPS `www.youtube.com/watch` route. Study-time tracking is independent: it still defaults to on for new installs, can be disabled at any time, and submits only while a LumoraLingo account is connected on the same supported route. Caption Live reads visible caption DOM only; playback tracking submits aggregate active seconds and local date only. Neither feature calls YouTube timed-text endpoints or private player APIs.

## Build Modes

```sh
pnpm build:extension
pnpm build:extension -- --mode=prod
```

The default `test` build enables diagnostics for explicitly configured fixtures. Both `test` and `dev` builds keep all-sites and YouTube caption highlighting off by default. The `prod` build keeps diagnostics and the separate localhost auto-enable setting off.

Extension source is organized by runtime and feature under `apps/extension/src`: manifest bootstraps live in `entries/`, content modules in `content/`, service-worker modules in `background/`, and extension UI in `pages/`. The build keeps the manifest-facing files at their established `dist` paths.

`apps/extension/src/entries/content-script.js` is not copied verbatim into `dist`. Every mode compiles it with esbuild as a classic IIFE, while `entries/service-worker.js` is bundled as an ES module. The compile-time `__OWH_TEST_BUILD__` value retains the test-bridge read in test mode and dead-code eliminates it in dev/prod mode; the manifest load order remains build config, core highlighter, text-source runtime, optional test bridge, then content script.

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

Before each case, benchmark removes that case's old report directory. It also removes historical `trace.zip` files under `reports/`. Benchmark and E2E Playwright tracing are disabled because a browser trace can retain request authorization headers that cannot be reliably redacted.

`pnpm completion:audit` writes:

- `reports/completion-audit.json`
- `reports/completion-audit.txt`

`pnpm security:audit` writes:

- `reports/security-audit.json`

Backend request JSON artifacts redact authorization and API-key headers. Completion and security audits reject any retained `reports/**/trace.zip` instead of attempting to decode it as text.

Offline word lists and unknown-word exports are user data. TXT export contains one canonical word per line. JSON export includes canonical words, cached definitions, sources, added timestamps, and the wordbook revision.

## Extension Package

`pnpm package:extension` builds the production MV3 package at `artifacts/lumoralingo-learn-languages-in-context-<version>.zip` and writes `artifacts/extension-package-manifest.json`.

Before packaging, the command removes previous extension ZIPs, including legacy `lumoralingo-word-highlighter-*.zip` files, and the previous package manifest so CI cannot hand off a stale build.

The package check asserts:

- prod build mode is used
- diagnostics default off
- localhost auto-enable default off
- all-sites and YouTube caption highlighting default on for new installs
- YouTube playback tracking default on for new installs
- no default access token is packaged
- `text-source-runtime.js` exists, publishes `globalThis.__OWH_TEXT_SOURCE_RUNTIME__`, and appears in the exact production manifest order
- workspace, manifest, text-source runtime, and benchmark case versions all match the current extension version; stale benchmark evidence blocks packaging
- broad static HTTP(S) content-script access is recorded as present and disclosed
- broad required provider host permissions are absent
- every production JavaScript file is scanned and no test bridge file, manifest entry, fixture source, fixture marker, bridge global, or executable synthetic activation branch is packaged
- generated reports, test outputs, and dependencies are not included

## YouTube Study Time Manual Checklist

Study-time automation uses only the deterministic synthetic fixture. Before release, verify current Chrome and Edge manually on a real top-frame `https://www.youtube.com/watch` page:

- Confirm the independent option defaults on for a new install, explains the aggregate seconds/local-date payload, can be disabled at any time, and remains independent from site highlighting and Caption Live.
- Sign in to the intended LumoraLingo backend and verify visible active content playback increments the YouTube series in Stats without an extra opt-in step.
- Verify pause, buffering, seek, ended/error, and `.ad-showing` intervals do not increment time; after each interruption, counting resumes only once playback is actually active again.
- Hide the tab and confirm ordinary hidden playback is excluded. Enter browser Picture-in-Picture with the same video and confirm it counts; YouTube's in-page mini-player must not be treated as browser PiP.
- Exercise SPA video navigation and player/video replacement. Confirm time is not duplicated and no gap above 90 seconds is inferred after sleep or renderer suspension.
- Disable tracking, sign out, and switch accounts while more than one second is pending. Confirm no final request attributes that pending time to either the old or new session.
- Inspect the backend request and confirm it contains only fixed `youtube` identity, local date, bounded active seconds, and normal authorization—no video ID, URL, title, channel, captions, playback position/rate, or session version.

## YouTube Captions Manual Checklist

CI does not test live YouTube pages. Before release, run this checklist in current versions of Chrome and Edge:

- In a fresh browser profile, load the production build and confirm both highlighting switches are on. Confirm captions activate only on a top-frame `https://www.youtube.com/watch` page where site and caption highlighting are both enabled.
- Confirm unsupported hosts, paths, HTTP pages, and frames do not start a caption source, while the primary player remains protected from legacy wrapping.
- Exercise normal, theater, and fullscreen modes with manual English captions and stable visible frames from automatic English captions.
- Toggle captions off/on, switch videos through SPA navigation, seek, cross ad boundaries, and allow autoplay/continuation to replace the media session.
- Change caption font size/position, browser zoom, viewport size, and page scroll; overlay hitboxes must remain aligned or safely disappear.
- Verify highlighted and unhighlighted English caption words both show the lookup trigger and pause after stable hover intent; quick pointer passes do not pause, an originally paused video never auto-plays, and user play/seek overrides are respected.
- Verify Space, K, J, L, F, M, and arrow keys around caption targets do not create stuck holds or unexpected re-pauses.
- Enter and leave Picture-in-Picture; caption interaction must suspend without controlling hidden or replacement media.
- Confirm native caption Text/Element identity and child structure remain unchanged and no `.owh-highlight` span is inserted into the player.
- Confirm hover alone sends no lookup request, context-enabled lookup is limited to the current visible caption frame, and caption Add to Learning sends the YouTube page URL, title, and current-frame context only when `sendContext` is enabled.

## Privacy And License

Privacy behavior is documented in `PRIVACY.md`.

Unless otherwise noted, the original source code of the LumoraLingo browser extension is licensed under the GNU Affero General Public License v3.0 only (`AGPL-3.0-only`). See [`LICENSE`](LICENSE).

Third-party dependencies and bundled resources remain subject to their own licenses.
