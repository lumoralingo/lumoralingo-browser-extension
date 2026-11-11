# MV3 Playwright Automation Pitfalls

This playbook records automation issues seen while validating the MV3 extension with Playwright, benchmark runs, and provider configuration changes.

Use it when E2E, benchmark, or manual extension automation behaves differently from normal product usage.

## Shared Extension Build Output

The full unit suite also rebuilds `apps/extension/dist`: `build-extension.test.ts`
validates both test and production builds and leaves production output behind.
Do not run it concurrently with E2E, benchmarks, or browser probes that load the
extension. The security audit also generates production output.

After either command, run `pnpm build:extension` before invoking Playwright or a
browser probe directly. `pnpm test:e2e` and `pnpm bench` already do this. A missing
service worker or test bridge during concurrent runs can be a dist race, not a
runtime regression; do not mask it by increasing timeouts.

## Extension Startup And Storage

MV3 startup can race with test setup. The extension `onInstalled` handler writes default `chrome.storage.local` values asynchronously. If a test writes storage immediately after launch, `onInstalled` may overwrite those values afterward.

Symptoms:

- The first few highlighter cases show no highlights.
- Diagnostics report a local/default provider instead of the intended internal backend provider.
- Behavior changes depending on test ordering or machine speed.

Mitigation:

- Wait until extension defaults exist before writing test storage.
- Prefer the shared test harness helper for storage setup.
- Keep test-only provider ids explicit, for example `backend`, instead of relying on defaults.

## Avoid Opening Options For Every Test Setup

Repeatedly opening `chrome-extension://<id>/options.html` only to set storage can become flaky in long E2E runs.

Symptoms:

- `browserContext.newPage: Protocol error (Target.createTarget): Failed to open a new tab`
- Failures happen during cleanup rather than at the real assertion.

Mitigation:

- Write `chrome.storage.local` through the extension service worker for test setup.
- Use the Options page only when the test is explicitly validating Options UI behavior.

## Extension Page Hashes And Sender Gates

Opening an extension page at `options.html#section-diagnostics` makes both
`MessageSender.url` and `sender.tab.url` include the fragment. A sender gate that compares
either value directly with `chrome.runtime.getURL("options.html")` rejects the real options
page and leaves initialization waiting on a failed configuration message.

For an extension-owned page that intentionally supports anchors, parse both the actual and
expected URLs, clear only the actual fragment, and compare the complete remaining `href`.
Do not compare only origin/path: unexpected query parameters must still be rejected. Keep
content-script diagnostic commands on their separate HTTP(S) sender gate.

## Options Profile Switching And Blur Redraws

Provider editors that auto-save on `change` can receive a blur event immediately before a click on a profile switcher. If the blur handler rebuilds the switcher DOM, the pointer can press one button and release after that button has been detached, so no click is delivered.

Symptoms:

- A provider card is visibly clickable but the active profile does not change after editing the last field.
- The failure is most common when clicking a profile immediately after typing in an input.
- Playwright reports no click error, but `aria-pressed` remains on the previous card.

Mitigation:

- Persist editor values on blur without rebuilding the profile list.
- Update cards during input, or patch the existing card in place, so a blur cannot detach the pending click target.
- Assert both `aria-pressed` and restored field values in the Options E2E profile-switch test.

## Service Worker Evaluate And tsx

When test code is executed through `tsx`/esbuild, callback functions passed to `worker.evaluate` may be transformed with helper references such as `__name(...)`. Those helpers do not exist inside the extension service worker execution context.

Symptoms:

- Benchmark fails with `worker.evaluate: ReferenceError: __name is not defined`.
- The same helper may work in Playwright tests but fail in a `tsx` benchmark script.

Mitigation:

- Keep service worker evaluate snippets free of transformed local callback code.
- For test harness setup code, use a string expression when necessary so the snippet runs as-is in the service worker context.

## Hidden Diagnostics Text Can Break Selection Helpers

The diagnostics node contains JSON with benchmark words. A broad `TreeWalker` over all text nodes can find words inside hidden diagnostics data instead of visible page text.

Symptoms:

- A helper tries to double-click `resilient`, but the generated trigger says `Look up A` or another unrelated visible token.
- Coordinates resolve near a hidden script/diagnostics node rather than the expected paragraph.

Mitigation:

- Skip `script`, `style`, `noscript`, form controls, `code` elements, and `#__owh_diagnostics__`; bare `pre` can contain normal mailing-list prose.
- Require the selected range to have a visible client rect before dispatching mouse events.

## Selection Trigger Stability

Selection and double-click lookup triggers can be affected by `selectionchange` debounce. If the same target is repeatedly rediscovered, destroying and recreating the trigger can detach the element while Playwright is trying to click it.

Symptoms:

- Playwright reports the trigger element was detached from the DOM.
- A visible lookup trigger cannot be clicked reliably after selection or double click.

Mitigation:

- Reuse the active trigger for the same lookup target and only reposition it.
- Close and recreate the trigger only when the lookup target changes.

## DeepLX Error Classification

DeepLX failures should be classified carefully because network failures and service responses require different debugging paths.

Symptoms and meaning:

- `Failed to fetch`: the request failed before the provider responded. Check host permissions, URL shape, CORS behavior, or local network reachability.
- `DeepLX returned a service notice instead of translated text`: the request reached DeepLX, but the endpoint/key returned a service notice rather than a translation payload.

Mitigation:

- Do not treat service notices as extension network failures.
- Verify the endpoint and key separately before debugging extension fetch behavior.

## Account Session Refresh Persistence

The Lumora access token is intentionally kept in `chrome.storage.session`, which is in-memory and is not persisted to disk. A browser or extension restart therefore requires the persisted refresh token to restore account access.

Guidance:

- New sign-ins use `chrome.identity.launchWebAuthFlow`, S256 PKCE, and the website at
  `/auth/extension/authorize`. Use the website origin (local Vite: `http://localhost:5173`),
  and register the exact `chrome.identity.getRedirectURL("oauth/callback")` with the backend.
  Chrome 116+ keeps this interactive API alive beyond the usual worker time limit.
- Sessions marked `authProtocol: "extension"` use `/api/auth/extension/token` and
  `/api/auth/extension/revoke`. Refresh tokens rotate once: serialize refresh requests,
  persist `refreshPending` before sending, and clear that marker only with the new pair.
  An uncertain response, storage failure, or a marker surviving a worker interruption
  requires fresh website authorization. Never retry the same refresh token: replay revokes
  the server session. A stale in-memory caller must reuse the newer stored token pair.
- Existing unmarked sessions keep their legacy refresh behavior: preserve the refresh
  token on network/5xx failures, clear only on explicit credential rejection (401/403).
- Record only redacted `session.refresh-*` diagnostics: category, HTTP status and duration.
  Never log the callback URL, state, code, verifier or tokens.
- Regression coverage removes `lumoraAccessToken` from session storage, checks one request
  for concurrent refresh callers, then checks that uncertainty or a persisted pending marker
  cannot replay a token. Local pending learning mutations must survive reauthorization.
- The mock website redirects through the real Chrome identity callback and verifies PKCE;
  it approves a synthetic account. This does not establish the real website/account flow.
  `extension-pages.spec.ts` covers the browser callback; the main application owns website
  login, registration, account confirmation and authorization policy.

## Mock Backend Boundary

The deterministic mock backend is required by E2E, benchmark, provider, token refresh, and report-redaction coverage. It should remain an internal validation fixture, not a user-facing provider option.

Guidance:

- Keep `apps/mock-backend` available for automated validation.
- Do not expose `mock` in the extension Options UI or default user configuration.
- Use explicit internal ids such as `backend` in tests and benchmarks when routing to the fixture backend.

## MessageSender URL During SPA Navigation

Chrome keeps `MessageSender.url` pinned to the document's initial URL across same-document
History API navigation, while `sender.tab.url` reflects the current tab route. A content
script loaded on the YouTube home page can therefore send from `sender.url === "/"` after
the tab has moved to `/watch`.

For route-scoped messages, validate the sender document's trusted origin and top-frame
identity first, then validate the current SPA route with `sender.tab.url`. Preserve the
direct-entry route check for messages that are flushed during navigation away. Regression
coverage should start at the entry route, call `history.pushState`, and exercise the real
service-worker sender gate rather than only a pure route classifier.

## Caption Lookup During a Revision Change

A real YouTube report showed the first caption lookup losing both its selection and
query icon, while a second or third attempt succeeded. Do not assume a specific YouTube
mutation reason without a real event trace. The deterministic failure established the
more general race:

```text
lookup button pointerdown
-> caption revision changes
-> selection/toolbar visual is removed
-> pointerup lands on the rebuilt caption
-> the removed button receives no click
-> no lookup request is dispatched
```

The former mitigation attempted to defer lookup from the button's `click` handler and
recover a word from the old screen coordinate. That path was unreachable when teardown
happened before `click`, and coordinate recovery could select the wrong later word.

Guidance:

- Capture a mandatory immutable `LookupIntentSnapshot` when the caption selection is
  created. A caption lookup must not fall back to an old handle, live DOM text, current
  coordinates, or a later same-canonical word when this snapshot is unavailable.
- Register each visible action button in a `WeakMap`. Arm from trusted primary
  `pointerdown` in **window capture**, before host/document capture listeners can remove
  the button. The target listener is observability only, not the correctness boundary.
- Give every attempt and operation its own id. Freeze the button/anchor rectangles,
  pointer id/type, stable media key, and payload. Request freshness uses an
  operation-native token; no synthetic caption handle or target-registry entry exists.
- Commit from the matching capture-phase `pointerup`. Mouse release uses frozen bounds;
  touch/pen additionally use a wider tap slop. Pointer cancellation, Escape, a rejected
  release, or a real stable-media-key change have explicit reason codes. Suppress the
  browser's retargeted post-pointer `click` after a successful commit so it cannot toggle
  the rebuilt caption selection.
- Keep trusted `click` only as an idempotent keyboard/accessibility fallback. One
  operation owns at most one transport request id.
- Separate lifecycle state: intent, request, view, visual selection, and playback pin.
  Closing or rebuilding a visual handle is not request cancellation. Toolbar removal is
  allowed only after the popup is connected and visible; a synchronous transport start
  failure remains a visible error view.
- Treat caption revisions and portal/source/player replacement as infrastructure churn.
  A detached popup moves through `DETACHED -> REMOUNTING -> VISIBLE`, reusing the same DOM
  state, request id, and playback pin; use the document root as a temporary mount when the
  caption portal is unavailable. Only explicit close, operation replacement, feature or
  content disable, true navigation/media-key change, or terminal context invalidation
  cancels the operation.
- Keep the lookup pause as page/media intent, independent of a visual interaction owner.
  Video/source handoff rebinds the intent without calling `play()`. Resume only after the
  final close when the extension originally paused that media and the user has not played,
  sought, or otherwise overridden it.
- Record one bounded (256-event), redacted timeline spanning raw input, snapshot/arm,
  invalidation classification, portal/view, transport, and playback. Include artifact
  hash, extension version, content-script instance id, hashed media identities, operation
  id, and request id. Freeze `lastLookupIncident` only at an explicit invariant failure,
  such as an active operation whose popup cannot be remounted; do not infer an incident
  from a delayed UI/video snapshot or an expected user close. Never record caption/context
  text, authorization, API keys, cookies, or provider payloads.

Regression coverage must split `mouse.down()` and `mouse.up()`, mutate the caption while
pressed, and assert exactly one request for the immutable payload. Also cover arm-before-
host-capture teardown, mandatory snapshot failure, retargeted click suppression, mouse and
touch/pen movement rules, portal ancestor/popup removal before and after request start,
synchronous transport failure, pending video loss and source restart without `play()`,
stable-media-key cancellation, stale response rejection, explicit close, and untrusted
programmatic clicks. A settled `locator.click()` after the surface stabilizes does not
exercise the original race.
