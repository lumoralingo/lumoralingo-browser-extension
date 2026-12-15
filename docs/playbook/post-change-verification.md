# Post-change verification

Run commands from the repository root after [developer setup](../guides/developer-onboarding.md). Choose checks that exercise the behavior you changed. In the pull request, list the commands, results, manual checks and anything you could not verify.

## Choose the checks

| Change | What to verify |
| --- | --- |
| Documentation only | Run `git diff --check`. Check links, commands, images and instructions against the current product. |
| TypeScript or shared logic | Run `pnpm run typecheck` and the relevant Vitest files, for example `pnpm exec vitest run tests/unit/core-highlighter.test.ts`. `pnpm test:unit` runs the full unit suite. |
| Providers or text sources | Run `pnpm test:provider` for provider and adapter contracts. Use synthetic responses, not real credentials. |
| Browser behavior or UI | Add a regression test, run the relevant [Playwright scenarios](../../tests/e2e/) and verify the change in the affected browser. Use `pnpm test:e2e` for the full extension suite. |
| Highlighting, page access or performance | Add or update a deterministic [bench case](../../apps/bench-site/cases/) and run `pnpm bench`. For site controls, cover disabled, allowed and revoked access in E2E. |
| Credentials, permissions, remote requests or production code loading | Run `pnpm security:audit` and check the [privacy disclosures](../../PRIVACY.md) against actual behavior. |
| Release candidate | Follow [Release checks](#release-checks) and both live YouTube checklists below. |

**Run E2E and benchmarks sequentially.** Both rebuild `apps/extension/dist`. `pnpm verify` runs type checking, unit tests, provider and text-source contracts, E2E and benchmarks in order.

For a focused browser test, build the test extension first. For example:

```sh
pnpm build:extension
pnpm exec playwright test tests/e2e/onboarding.spec.ts
```

A passing fixture does not establish that a live website works. For a behavior change, have a person repeat the affected interaction in Chrome or Edge. Record the browser and OS versions, build, steps and observed result. For a fix, compare before and after. Never report a manual check as passed based only on automation.

## Diagnose a failure

- **Browser tests:** Start with the [MV3 automation guide](mv3-playwright-automation-pitfalls.md). If the failure occurs only on a real site, follow [real-page interaction diagnostics](real-page-interaction-incident-diagnostics.md).
- **Benchmarks:** Before changing code or thresholds, inspect `diff.json` for correctness, `stability.json` for runtime failures and `baselines.json` for performance in `reports/<case>/`. Use `diagnostics.json` and `screenshot.png` for context. Do not change budgets without explicit approval.
- **Regressions:** Save `reports/benchmark-current.json` before the next run, then use `pnpm bench:compare <baseline.json> <current.json>`. Each run replaces the affected case directories. For large pages, start with `pnpm run bench -- --case=large-static-100k`; `large-static-1m` is an optional stress case.

Keep authorization and API-key headers redacted in request artifacts. Playwright tracing stays off because traces can retain credentials. Do not upload `trace.zip`, private page content or real word lists.

## Release checks

For a version bump, align `package.json`, `apps/extension/src/manifest.json`,
`TEXT_SOURCE_RUNTIME_VERSION` in `apps/extension/runtime-src/index.ts` and
`EXTENSION_VERSION` in `tools/package-extension.ts`. Update the runtime and
caption version assertions, then regenerate benchmark evidence. The vendored
language-core version is independent; see [vendor/README.md](../../vendor/README.md).
Use a clean release directory if `artifacts/` or `reports/` also holds store
artwork ZIPs: the completion audit requires every ZIP to match the package manifest.

[CI](../../.github/workflows/ci.yml) runs `pnpm release:check`. It runs `pnpm verify`, saves benchmark history, audits the production build, validates the package and writes the completion audit. **Packaging replaces previous extension ZIPs and the package manifest in `artifacts/`.** Preserve any release you need before running it.

```sh
pnpm release:check
pnpm completion:audit:strict
```

- `pnpm security:audit` checks for remote code, test-only code, secrets, unsafe report artifacts and permission disclosures. See `reports/security-audit.json`.
- `pnpm package:extension` checks production defaults, script order, access, test-bridge exclusion and matching version evidence. Verify the ZIP against `artifacts/extension-package-manifest.json`.
- `pnpm completion:audit` reads existing evidence; it does not run tests. Review `reports/completion-audit.json` and `reports/completion-audit.txt`. The strict variant also fails on unresolved owner decisions.

CI uploads `reports/`, `test-results/` and `artifacts/` for inspection. Complete both checklists below before public release.

## YouTube Study Time Manual Checklist

Use a fresh production install in current Chrome and Edge on a top-level `https://www.youtube.com/watch` page. Automated tests use synthetic fixtures.

- [ ] Confirm tracking defaults on, explains the data sent, can be disabled and works independently of site and caption highlighting.
- [ ] Sign in and verify visible, active playback increments the YouTube series in Stats without another opt-in.
- [ ] Check that pauses, buffering, seeking, ended or errored videos and ads do not count. Resume counting only when content plays again.
- [ ] Hide the tab. Only the tracked video in browser Picture-in-Picture should count, not YouTube’s in-page mini-player.
- [ ] Navigate between videos and replace the player. Check for double counting and confirm gaps over 90 seconds after sleep or suspension are discarded.
- [ ] Disable tracking, sign out or switch accounts with time pending. Confirm unsent time is discarded.
- [ ] Inspect the request for the fixed YouTube source, local date, bounded active seconds and normal authorization only. Exclude video metadata, captions, playback position, rate and session version.

## YouTube Captions Manual Checklist

Test live YouTube in current Chrome and Edge. CI uses local fixtures only.

- [ ] Confirm both highlighting settings default on in a fresh production install. Activation requires an enabled site, enabled captions and a top-level `https://www.youtube.com/watch` page.
- [ ] Check unsupported hosts, paths, HTTP pages and frames. Native player text must remain untouched.
- [ ] Try manual and automatic English captions in normal, theater and fullscreen modes. Toggle captions, switch videos without reloading, seek, cross ad breaks and let autoplay advance.
- [ ] Change caption size and position, zoom, viewport size and scroll position. Hitboxes must align or disappear safely.
- [ ] Check highlighted and unhighlighted words. A deliberate hover should pause playback and show lookup controls. A quick pass should not pause. Respect user play, pause and seek actions; never start a previously paused video.
- [ ] Test Space, K, J, L, F, M and arrow keys around caption targets. Check for stuck pauses. Enter and exit Picture-in-Picture; caption interaction should suspend without controlling hidden or replacement media.
- [ ] Confirm native caption nodes keep their identity and structure, with no `.owh-highlight` spans inserted into the player.
- [ ] Confirm hovering alone does not trigger a full lookup. Check Word Wise hints separately. With context sharing on, lookup and save context must come only from the visible caption. Saving may include the page URL and title; with context sharing off, omit the caption text around the term.
