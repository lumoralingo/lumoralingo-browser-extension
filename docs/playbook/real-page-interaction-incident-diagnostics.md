# Real-Page Interaction Incident Diagnosis

Use this playbook when an interaction works in fixtures or automation but intermittently fails on a real site, especially when UI disappears, a gesture seems ignored, a request never becomes visible, or playback/focus changes at the same time.

The goal is not to infer a cause from the final UX. The goal is to identify the first lifecycle transition where a failed attempt diverges from a successful attempt, then change only that boundary.

## Core Principles

- The same visible outcome can come from input loss, operation cancellation, view teardown, transport failure, stale-response rejection, or playback handoff. Treat the outcome as a symptom, not a diagnosis.
- A passing fixture proves only the transitions modeled by that fixture. It does not prove that a real site's event ordering, focus behavior, DOM churn, or player lifecycle is covered.
- Prefer one real failed trace over many speculative patches. Add a deterministic regression only after the real trace identifies the branch to model.
- Keep user intent, request, view, visual selection, infrastructure, and playback ownership as separate lifecycles. A change in one lifecycle must not implicitly terminate the others.
- Never let untrusted page-dispatched DOM events terminate or commit a trusted extension operation.

## Real-Use Diagnose Capture

The unpacked dev/test extension has an opt-in Diagnose mode for reports that cannot be
reproduced in fixtures. It is off by default and unavailable in production builds.

1. Build and reload the extension, then refresh or reopen the page so its content script
   uses the new build id.
2. Open Settings → Diagnostics and enable **Diagnose recording**.
3. Reproduce the problem once. A collapsed **Diagnose** drawer remains on the right edge
   of each top-level page while recording is enabled.
4. Before retrying, open the drawer and choose **Mark issue now**. This adds a timestamped,
   redacted marker after the decisive event tail.
5. Choose **Open export page**, then **Export diagnostic bundle**. Attach the downloaded
   JSON to the report or place it at a path the Agent can read.
6. Validate and summarize an export with:

   ```sh
   pnpm diagnostics:inspect <path-to-lumoralingo-diagnostics.json>
   ```

The Agent cannot read an ordinary Chrome profile or `chrome.storage.local` directly; the
export is the explicit handoff boundary. Do not paste browser console history, storage,
or a full network archive as a substitute.

The journal is local and rotates oldest-first at whichever limit is reached first:
24 hours, 2,500 events, or approximately 1.5 MB. It also starts a fresh capture when a
new build id is loaded or Diagnose is newly enabled. Stopping Diagnose prevents new
records but keeps the bounded capture available for export until it expires, rotates,
is cleared, or a new build replaces it.

The export contains build/capture identity, structured lifecycle events, normalized
status/reason codes, aggregate counters, and explicitly allowlisted live snapshots. The
shared service-worker boundary covers configuration/site access, account session,
wordbook, lookup/provider, learning mutations, history, and YouTube activity messages;
content-side events add lookup intent/view/playback and YouTube runtime state transitions.
It must not contain page text, selected words, sentence context, URLs, titles, captions,
provider payloads, account/media identity, session versions, tokens, cookies, API keys,
or passwords.

## Minimum Correlation Model

Every lookup attempt should carry stable identifiers through the complete timeline:

- artifact/build id, extension version, and content-script instance id;
- attempt id and input modality;
- immutable selection/snapshot id;
- operation id;
- request id, assigned before transport starts;
- view id;
- hashed stable media key and infrastructure generations;
- playback intent id/state.

A raw input event, cancellation, popup transition, transport event, or playback transition without these identifiers is difficult to relate to the user's failed gesture.

Do not record caption text, sentence context, provider payloads, authorization headers, API keys, cookies, or raw route/media identifiers.

## Required Lifecycle Boundaries

Record transitions at the boundary where they actually become true:

| Lifecycle | Meaningful transitions |
|---|---|
| Input | window/document/target capture, trusted state, pointer id/type, blur, pointercancel, pointerup |
| Snapshot | created, unavailable, rejected as stale |
| Intent | arm attempted, armed, committed, cancelled, closed |
| Request | not started, port connected, message posted, progress, completed, cancelled, stale response dropped |
| View | absent, mounting, visible, detached, remounting, user closed |
| Visual | anchored, reanchored, detached, cleared |
| Infrastructure | caption revision, portal/source/player handoff, stable media key change, terminal context |
| Playback | pin acquired, passive/owned, handoff pending, rebound, released, user override |

Names such as `dispatch` are too ambiguous. `request-started` should mean that the transport message was actually posted, not merely that an async popup function was called.

## Cancellation Reason Taxonomy

A terminal reason must identify the caller and the policy decision. Do not emit a generic helper-level reason such as `pointer-interaction-cancelled` when the caller knows the real source.

Prefer reasons such as:

- `pointercancel`;
- `pointerup-outside-activation-rect`;
- `pointerup-touch-slop-exceeded`;
- `user-escape`;
- `window-blur-untrusted-ignored`;
- `window-blur-trusted-preserved`;
- `document-hidden`;
- `pointer-left-document`;
- `operation-replaced`;
- `stable-media-key-changed`;
- `feature-disabled`;
- `context-invalidated`;
- `user-popup-close`.

Record ignored and preserved events as well as terminal events. Otherwise a missing cancellation event cannot distinguish “event never occurred” from “event occurred and policy ignored it.”

## Trust And Focus Rules

Focus and blur events are weak lifecycle signals on complex sites. Page scripts can dispatch synthetic events, and a real browser can transiently move focus while a trusted pointer gesture is still completing.

Apply these rules:

- Record `isTrusted` for blur, focus, pointer, click, and keyboard events.
- Ignore untrusted events for authorization, commit, and cancellation decisions.
- Do not treat `window.blur` alone as a route, media, or terminal boundary.
- If a trusted pointer operation is already armed, preserve it across transient focus churn while still requiring the matching trusted pointerup, pointer id, frozen activation bounds, media identity, and bounded gesture lifetime.
- Use stronger signals such as `visibilitychange` to hidden, `pagehide`, explicit navigation, pointercancel, or stable media key change for terminal decisions.

The same rule applies outside focus handling: visual DOM removal and infrastructure replacement are not automatically evidence that user intent ended.

## Incident Reduction SOP

### 1. Capture immediately

After a failed attempt, do not retry before marking the incident and exporting diagnostics. A second attempt can overwrite the decisive tail or mix a successful operation into the same report.

Capture the exact precondition as state, not prose alone:

- media manually paused versus paused by the extension;
- input modality;
- fullscreen/PiP state;
- caption/source type when known;
- whether this was the first or a later attempt.

For YouTube study-time incidents, also capture the redacted
`youtubeCaptions.activity` diagnostics block. It separates route, account scope,
player/video binding, countability, dispatch attempts, successes, and normalized rejection
reasons without exposing a session version, account identity, media identity, URL, title,
or caption text.

### 2. Isolate one operation

Filter the ring buffer to the failed attempt/operation id. Include a small amount of context before arm and after the terminal event; do not inspect thousands of unrelated playback or geometry records first.

A compact incident report should contain:

```json
{
  "buildId": "<artifact hash>",
  "contentScriptInstanceId": "<instance>",
  "operationId": "<operation>",
  "outcome": "cancelled-before-pointerup",
  "terminalReason": "<caller-specific reason>",
  "requestStarted": false,
  "mediaChanged": false,
  "portalChanged": false,
  "decisiveEvents": []
}
```

### 3. Find the first divergence

Compare a failed operation with a successful operation from the same build and environment. Stop at the first meaningful difference.

| Last shared stage | Investigate next |
|---|---|
| No snapshot | selection capture and source readiness |
| Snapshot but no arm | capture listener, metadata registration, trust and media checks |
| Armed but no commit | blur, pointercancel, pointerleave, movement/bounds, or premature cancellation |
| Committed but no request start | popup visibility and synchronous transport startup |
| Request started but view disappeared | popup/portal detach, close reason, remount policy |
| Response arrived but was not rendered | operation/request/view freshness correlation |
| Intent remains but media plays | playback pin ownership, handoff, or user override |

Do not continue down later stages after the first divergence is identified.

### Mastery succeeds remotely but the page keeps highlighting

A successful mastery `PUT` or mastered history item does not prove the page received a
new highlight snapshot. Capture the click before refreshing. If `OWH_MARK_KNOWN` has a
`message-start` but no completion, inspect the learning-worker checkpoints:

- `mastery:session-read` / `mastery:session-ready`: account access resolved;
- `mastery:request-start` / `mastery:request-complete`: mastery API response parsed;
- `snapshot:wait-start` / `snapshot:wait-complete`: a prior refresh is still running;
- `snapshot:request-start` / `snapshot:request-complete`: highlight API response parsed;
- `snapshot:cache-commit-queued` / `snapshot:cache-commit-start`: serialized cache write;
- `snapshot:broadcast-dispatch` / `snapshot:broadcast-tab-complete` /
  `snapshot:broadcast-complete`: notification delivery (counts only, no tab identity);
- `snapshot:refresh-complete` / `mastery:mutation-complete`: response ready for the page.

Mastery and its forced snapshot request share an operation hash. Background cache/broadcast
checkpoints may not have that hash; compare their ordering and aggregate counts. These
checkpoints intentionally omit selected text, revisions, account identity and raw errors.
A missing checkpoint narrows the unresolved await; it is not by itself proof of a network,
backend, or suspended-tab cause. A local frozen-tab test is a negative control, not evidence
that an unresponsive notification caused a real incident.

### Stationary Word Wise hover flickers or stalls

A fast cached gloss response does not rule out rendering work after completion. Probe
trusted `pointerover`/`pointerout`, target rectangles, and DOM mutation counts while
leaving the pointer stationary. Use a single `mouse.move`, not a retrying locator hover.
Try the word beside punctuation and a superscript citation near a line-wrap boundary.

An atomic `inline-grid` introduces different line-break opportunities from inline text.
The word can jump to the previous line when the hint appears, emit `pointerout`, collapse
back under the pointer, and repeat without another input. Avoid delays or pointer-out
exemptions: hover hints must preserve inline text flow and hit geometry, with the meaning
positioned out of flow. Reserve the extra annotation row only in explicit page-wide mode.
Cover document and open-shadow styles, first response and cached re-entry, and verify the
same real-page position again. Keep DOM mutation counts separate from network timings;
this loop need not produce an individual long task or a diagnostics error.

### 4. Map the reason back to a unique caller

Search every producer of the terminal reason. If several unrelated callers emit the same reason, fix the diagnostics taxonomy before changing behavior. A reason that cannot identify its caller is not sufficient evidence for a patch.

Check negative evidence as well:

- no pointercancel event;
- no media-key change;
- no portal detach;
- no request start;
- matching pointerup arrived after cancellation.

The absence of these events can eliminate entire classes of hypotheses.

### 5. Change the policy boundary, not the symptom

Typical evidence-guided fixes include:

- decoupling hover cleanup from operation cancellation;
- preserving request/view state across infrastructure churn;
- ignoring untrusted synthetic events;
- retaining an immutable payload after visual detachment;
- remounting a view instead of ending the operation;
- keeping playback intent across same-media handoff.

Avoid adding arbitrary click delays, unlimited timeouts, coordinate-based word recovery, broad cancellation exemptions, or legacy-handle fallbacks.

### 6. Encode only the proven branch

Create one deterministic regression that reproduces the decisive transition, not merely the final visual symptom. For example, dispatch the same synthetic focus event between capture-phase pointerdown and pointerup if the real trace proved that boundary.

The regression prevents that branch from returning. Real-page acceptance remains the product correctness check.

## Incident Trigger Recommendations

Freeze a bounded `lastIncident` snapshot when any of these occur:

- an armed operation is cancelled before matching pointerup for a non-user reason;
- a committed operation never reaches a connected visible view;
- a request starts and its view disappears without an explicit user close;
- a response is dropped without a newer operation/request explaining staleness;
- playback resumes while a non-overridden lookup intent remains active;
- toolbar and selection disappear while the same operation is still expected to commit.

Do not classify expected outside-dismiss, Escape, explicit close, operation replacement, or confirmed navigation as incidents unless an invariant is also violated.

Keep the full ring buffer bounded, but preserve a compact pre/post window around the incident so later activity cannot erase it.

## Feedback Contract

A useful real-page report contains:

1. exact build/instance identity;
2. the minimal real reproduction and important preconditions;
3. one compact failed incident captured before retry;
4. one successful trace from the same build when possible;
5. the observed final UX.

Diagnostic tooling should make this available through a one-click redacted export. Requiring users or maintainers to paste a complete multi-thousand-line ring buffer makes the important transition harder to see and increases accidental data exposure.

## Anti-Patterns

- Treating a matching final symptom as proof of a hypothesized race.
- Treating a green E2E suite as proof of real-site behavior.
- Recording popup creation as request dispatch.
- Reusing one generic cancellation reason from many callers.
- Omitting `isTrusted` from focus/input diagnostics.
- Capturing diagnostics only after retrying successfully.
- Fixing playback because media state appears in the symptom even though the trace shows the pin remained valid.
- Running broad validation before determining which real transition failed.

## Completion Standard

A real-page incident is resolved when:

- a failed trace identifies a specific violated lifecycle invariant;
- the patch changes that exact policy boundary;
- a trace-derived regression covers the branch without being presented as proof of real correctness;
- the reporter confirms the original real-page reproduction no longer fails;
- broader regression checks, when appropriate, are used only to detect collateral breakage.
