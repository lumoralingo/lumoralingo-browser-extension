# Developer onboarding

## Setup

Follow [Get the source](extension-setup.md#get-the-source) for prerequisites and cloning. For development, run these commands from the repository root instead of building the production version:

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm build:extension
```

Load `apps/extension/dist` as an unpacked extension in a **separate browser profile**. Use synthetic vocabulary and test accounts. You don’t need a LumoraLingo server, credentials or provider keys for the automated suite.

## Build modes

| Command | Use it for |
| --- | --- |
| `pnpm build:extension` | The default `test` build includes fixture diagnostics and the test bridge for Playwright. |
| `pnpm build:extension -- --mode=dev` | Manual development with automatic localhost activation and no test bridge. |
| `pnpm build:extension -- --mode=prod` | Production behavior, with diagnostics, the test bridge and automatic localhost activation disabled. |

All modes replace the same `dist` folder. After rebuilding, click **Reload** on the extension card and refresh the test page. Rebuild in production mode before using that folder for everyday browsing.

Fresh test and dev installs leave all-sites and YouTube caption highlighting off. Use **Settings → Site access** to enable only the hosts and features you need. Existing profile settings can outlive a rebuild.

## Try a local page

Start the mock backend and bench site in separate terminals:

```sh
# Terminal 1
pnpm dev:mock-backend
```

```sh
# Terminal 2
pnpm dev:bench-site
```

With the **test** build loaded, add `127.0.0.1` to **Settings → Site access → Allowed hosts**. Open `http://127.0.0.1:4173/cases/basic-article.html` and check the highlights against the [expected matches](../../apps/bench-site/cases/basic-article.expected.json). The mock backend on port 5123 serves synthetic test data; it is not a LumoraLingo account server.

Stop both servers before running automation that starts its own fixtures.

## Find the code

- [Extension sources](../../apps/extension/src/): `entries/` starts the content script and service worker. `content/` handles page interactions, `background/` handles extension services, and `pages/` contains the guide, history and settings. Edit source files, not `dist`.
- [Caption runtime](../../apps/extension/runtime-src/): YouTube caption geometry, interaction, playback and study time.
- [Shared packages](../../packages/): vocabulary matching, configuration, provider and text-source contracts, the API client, test harness and benchmark schema.
- [Localization](../../apps/extension/src/i18n.js): interface languages and direction. [Browser messages](../../apps/extension/src/_locales/) supply the extension name and summary.
- [Bench pages](../../apps/bench-site/cases/) and [mock backend](../../apps/mock-backend/): deterministic examples for [end-to-end tests](../../tests/e2e/) and benchmarks. [Unit tests](../../tests/unit/) exercise individual modules and contracts.

## Translate the README

Each translation lives in `README.<locale>.md`. Use a [supported extension locale](../../apps/extension/src/i18n.js), for example `ja-JP`:

1. Run `pnpm readme:locale ja-JP`. For a new language this creates a Markdown draft from `README.md` with the packaged description and localized image paths. It never replaces existing prose.
2. Translate the draft and update links to translated headings. In `![description](path.svg)<br>Caption`, translate the description and caption. The caption appears below the demo and doubles as its accessible SVG title. Keep paths, commands and configuration examples intact.
3. Run `pnpm readme:locale ja-JP` again. Check the language links and four demos, then include the updated READMEs and `docs/examples/ja-JP/` in your change.

The English SVGs supply the animation and English practice material. The first render needs Playwright Chromium and a [production build](#build-modes) in `apps/extension/dist`. It captures the localized Quick guide in a temporary offline profile. Later text edits reuse those captures. To refresh the UI after an extension change, rebuild in production mode and run `pnpm readme:locale ja-JP --capture`. Don’t edit generated SVGs by hand.

Run `pnpm exec vitest run tests/unit/readme-locales.test.ts` to check all translations without a browser.

## Before opening a pull request

Use [Post-change verification](../playbook/post-change-verification.md) to choose tests and troubleshoot failures, then follow the [Contributing guide](../../CONTRIBUTING.md#open-a-pull-request).
