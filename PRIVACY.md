# Privacy Notes

This project is built around local, deterministic validation first.

## Defaults

- Test builds enable diagnostics; automation explicitly enables deterministic localhost fixture sites and the YouTube fixture feature when a scenario needs them.
- Production builds keep diagnostics and the separate localhost auto-enable setting off.
- The manifest statically injects a content script into every HTTP(S) page and frame: `content_scripts.matches` contains `http://*/*` and `https://*/*`, with `all_frames: true`. This is broad page access and is separate from provider `host_permissions`.
- Site activation can be disabled, explicitly allowlisted, or blocklisted from the context menu. Site preferences are stored in `chrome.storage.local`. These behavior switches, `enableAllSites`, the YouTube caption switch, and the YouTube playback-tracking switch do not revoke or remove static manifest access; disabling them stops the feature but does not unload the content script or withdraw browser permission.
- New production installs default `enableAllSites` and `youtubeCaptionsEnabled` on. These defaults do not override saved settings or blocked hosts on upgrade. Visible-highlight short meanings (`inlineGlossEnabled`) remain off. `youtubePlaybackTrackingEnabled` defaults on for new installs, preserves an existing stored choice, and can be disabled at any time. YouTube caption highlighting and playback tracking are independent product behavior choices, not new permission grants; disabling either one is not a permission revocation.
- Highlighting uses local word lists from `chrome.storage.local` or deterministic test fixtures. The extension does not upload full page text for highlighting. The separate short-meaning switch only authorizes the feature: when it is enabled together with `sendContext`, a trusted pointer hover requests only that highlighted term and its bounded sentence context. Pressing Ctrl twice (Command twice on macOS) toggles a current-page show-all mode that lazily requests visible highlights as they enter the viewport. Switching tabs or applications preserves that choice for the same page; hidden pages pause new requests and reuse cached meanings on return. A second double-press, Esc, navigation, or disabling the setting returns to hover-only behavior.
- Imported word lists, the global unknown-word list, pending Add to Learning operations, lookup cache, and short-meaning cache are stored in `chrome.storage.local`, not `chrome.storage.sync`. A pending operation can include the selected word or phrase, full page URL, page title, bounded sentence context, account ownership, retry state, and timestamps. Lookup and short-meaning cache entries expire after 24 hours and are each capped at 500 entries. Short-meaning cache keys hash the term, bounded context, and non-secret active-provider configuration instead of retaining sentence text. Provider-affecting configuration changes invalidate both caches; imported and unknown word lists and pending operations are not removed by that cache maintenance.
- Free Dictionary API lookup sends only the canonical word in the request URL. Datamuse lookup also sends only the canonical word plus non-sensitive result-shaping parameters.
- Translation providers send the canonical word, source language, and target language to the selected service. MyMemory can include the configured email. Google Cloud Translation, Microsoft Translator, DeepL, and DeepLX use user-supplied credentials when enabled.
- Backend, custom HTTP provider, DeepL, enabled LLM context lookup, and user-invoked visible-highlight short meanings can send up to 280 characters of nearby text when `sendContext` is enabled. Short meanings are requested on the first trusted hover for that highlight, or lazily for current-viewport highlights after a trusted Ctrl/Command double-press enables show-all mode. Requests contain at most eight items and are constrained to brief English output. Merely enabling the setting, moving through a page without hovering highlights, a single modifier tap, ordinary Ctrl/Command shortcuts, and canceled double-press gestures send no short-meaning request. Hiding meanings does not erase already cached provider results. For a multiword page selection, LLM context lookup receives the selected text separately plus a bounded window of nearby text, and asks for staged English, simplified English, and localized explanations of the complete selection. Free Dictionary API, Datamuse, MyMemory, Google Cloud Translation, Microsoft Translator, and DeepLX do not receive this nearby context from the built-in adapters.
- Wordbook retrieval sends only the current page origin (scheme, host, and port) to the configured wordbook backend. It does not send the page path, query, fragment, title, or full URL for that request.
- When connected to a LumoraLingo account, the extension reads that account's enabled dictionary source IDs and available dictionary-source metadata. An activated word or highlighted-phrase lookup sends the canonical term and those source IDs to the connected backend's structured aggregate dictionary endpoint, which queries the selected sources concurrently. That dictionary request does not include page URL, title, or sentence context. When the result includes pronunciation audio, the extension requests the returned audio resource only after the user clicks its speaker button; that resource request does not add page URL, title, selected text, or sentence context. Add to Learning commits locally before making a remote request. While signed out, offline, unable to refresh a session, or when the vocabulary or highlight-state service is unavailable, the operation remains in local extension storage. A signed-out operation is assigned to the next successfully signed-in account; an operation created for a known account is synchronized only for that backend-origin/account identity. The extension retries after sign-in, worker or browser startup, wordbook reads, scheduled backoff alarms, and explicit Sync now actions. Uploaded operations remain queued until a remote highlight snapshot confirms the term, then synchronization-only local copies are removed. Clearing collected words also clears pending operations. For YouTube captions, context is limited to the current visible CaptionFrame and is included only when `sendContext` is enabled. Account highlight-state, dictionary selection, Shared Wordbook data, pending operation ownership, and lookup cache entries are scoped by backend origin and account ID; dictionary selection is retained only in service-worker memory.
- LumoraLingo access tokens use `chrome.storage.session` when available; refresh tokens, other backend tokens, LLM provider profiles, and API keys use `chrome.storage.local`. These secrets are not written into diagnostics or benchmark reports. Extension storage is browser-local storage, not an encrypted password vault.
- Playwright trace archives are not retained for benchmarks or E2E. Traces can capture request metadata and authorization headers that cannot be reliably redacted, so benchmark generation and Playwright configuration keep tracing off and audits reject historical `trace.zip` files.
- Unknown-word TXT/JSON exports contain user word-list data and cached definitions. Users control when those files are created.

## Diagnostics

`#__owh_diagnostics__` is intended for Agent and Playwright validation. It contains revision, expected/actual highlight counts, diff data, timing, workload, and errors. Test builds enable this page publication by default; dev builds keep it opt-in; production configuration forces it off.

The separate real-use **Diagnose** recorder is off by default and is unavailable in production builds. When a user explicitly enables it in an unpacked dev/test build, the extension stores a redacted structured journal in `chrome.storage.local` and shows an isolated control drawer on the right edge of top-level pages. The drawer can add a user incident marker, open the export UI, or stop recording. It does not grant the page access to extension storage or the closed shadow-root controls.

The Diagnose journal is local-only and rotates oldest-first when it reaches any of these limits: 24 hours, 2,500 events, or approximately 1.5 MB. A changed extension build id or a newly started Diagnose capture separates the new run from prior data. Stopping recording retains the bounded journal for explicit export; clearing it removes the retained journal. The extension does not upload Diagnose data or send it to the configured LumoraLingo backend.

A user-initiated JSON export contains build/capture identity, normalized lifecycle event names and reason/status codes, hashed operation correlation, aggregate counters, and explicitly allowlisted live state. It must not contain page or selection text, words, sentence context, full URLs, titles, caption text/history, provider request/response payloads, account identity, media identity, session versions, bearer tokens, cookies, API keys, passwords, or full backend/provider configuration. The export UI and `pnpm diagnostics:inspect` both support checking this handoff before analysis.

Runtime public config responses also omit access tokens, refresh tokens, API keys, full LLM profile objects, and custom provider JSON. They expose only the active LLM profile's non-secret identity, protocol, endpoint, and model fields needed for runtime behavior, plus the non-secret Diagnose on/off flag. The YouTube playback tracker receives only the browser-local tracking setting, signed-in state, and an opaque session version used to reject stale account-scoped messages; it does not receive account ID, email, or tokens, and the session version is not sent to the backend.

## Providers

Built-in dictionary providers include Free Dictionary API and Datamuse. A connected LumoraLingo account also adds the account-enabled, currently available structured dictionary sources automatically for word and highlighted-phrase lookups. Built-in translation providers include MyMemory, Google Cloud Translation, Microsoft Translator, DeepL, and DeepLX. LLM context and short-meaning requests use bundled Vercel AI SDK providers for OpenAI, Anthropic Claude, DeepSeek, Google Gemini, and OpenAI-compatible chat-completion services, then validate and normalize model output before rendering. Requests go directly to the configured provider rather than through Vercel AI Gateway, and AI SDK telemetry is disabled. Reasoning defaults off and is mapped locally to each supported provider's request format. Options can retain multiple independent LLM profiles, but only the active, enabled, locally valid profile is used for a lookup.

The manifest includes narrow required host access for built-in services and optional HTTP/HTTPS host permissions for user-configured providers. A configured third-party origin is requested through Chrome's permission prompt before the extension intentionally tests or enables that profile.

Custom provider support is declarative HTTP configuration. The extension and SDK do not execute remote JavaScript adapters.

Custom provider secrets must stay in extension storage and are omitted from public config responses. Production package validation fails if known test tokens are included in the built extension.

## YouTube Study Time

YouTube study-time tracking is an independent setting that defaults to on for new installs and can be disabled at any time. Existing stored tracking choices remain unchanged during migration. Tracking works only while signed in to a connected LumoraLingo backend and is limited to the top frame of `https://www.youtube.com/watch`. Caption highlighting and site highlighting do not need to be enabled for playback tracking.

Counted time is conservative active wall-clock time: the bound video must be actually playing, not paused, buffering, seeking, ended, errored, or in YouTube's `.ad-showing` phase. The page must be visible according to the Page Visibility API, unless that exact bound video is the browser Picture-in-Picture element. A 60-second heartbeat submits bounded integer deltas; an unobservable gap above 90 seconds is discarded rather than inferred. Disabling tracking, signing out, or changing account session discards time that has not already been dispatched.

The connected backend receives only:

- fixed `source_type`, `source_id`, and `mode` values of `youtube`;
- the browser-local calendar date;
- an active-second delta from 1 through 300;
- the normal authenticated request context.

Playback tracking does **not** send or retain the video ID, URL, query string, title, channel, captions, lookup context, playback position, duration, rate, or the extension's opaque session version. The additive endpoint has no idempotency key, so ambiguous failed requests are not retried; this may undercount but avoids duplicate increments.

## YouTube Caption Beta

Live caption support is limited to the top frame of an HTTPS `www.youtube.com/watch` route. It reads only the currently rendered English caption DOM and does not call YouTube timed-text endpoints or private player APIs. Native caption Text and Element nodes are not rewritten; highlights are separate overlay hitboxes.

Hovering a highlighted or unhighlighted English caption word does not send a network request. A user-activated lookup sends the selected word to the configured providers and, when signed in, to the connected LumoraLingo dictionary endpoint. If `sendContext` is enabled, caption context is derived only from the current visible CaptionFrame, excludes controls, title, URL, channel, and caption history, and is capped at 280 Unicode code points. The LumoraLingo dictionary endpoint does not receive that context. If `sendContext` is disabled, the service worker clears context before provider requests.

Caption-origin Add to Learning is available for looked-up words, Ctrl/Command-double-clicked caption words, and multi-word phrases. It sends the trusted YouTube tab URL and title through the same existing fields used for ordinary pages. When `sendContext` is enabled, it also sends context from the current visible CaptionFrame, capped at 280 Unicode code points; when disabled, context is omitted. It does not add controls, channel metadata, caption history, or timed-text data.

Live diagnostics may contain opaque source/session IDs, revision and epoch numbers, text length, match counts, state, timing, and resource counters. They do not contain full caption text, caption context, video URL, title, channel, or caption history. Only deterministic local fixtures may serialize matched synthetic text into test diagnostics and screenshots; trace capture remains disabled.

## Synthetic Benchmark Data

Benchmark pages under `apps/bench-site/cases` are synthetic and deterministic. Reports under `reports/` should not contain real user browsing content.

Benchmark request artifacts redact authorization headers and fields whose names include token, password, or secret.

Benchmark diagnostics and reports use synthetic bench pages and counts/diffs. They must not include real user word lists.
