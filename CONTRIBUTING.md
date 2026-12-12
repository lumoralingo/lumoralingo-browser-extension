# Contributing to the LumoraLingo browser extension

We welcome bug reports, feature proposals, code fixes, documentation improvements and translations.

## Report a bug or propose a change

Search [open and closed issues](https://github.com/lumoralingo/lumoralingo-browser-extension/issues?q=is%3Aissue) first. If you find a match, add your example there. Otherwise, [choose an issue form](https://github.com/lumoralingo/lumoralingo-browser-extension/issues/new/choose):

- **Bug report:** Tell us what you expected, what happened and how to reproduce it. Include browser and extension versions if known. For a translation or documentation error, identify the screen or page and the language.
- **Feature request:** Describe what you’re trying to do, what gets in the way and what you’d like to be able to do.
- Use a blank issue only if neither form fits.

Use a public page or a short, invented example. Remove private URLs, account details, learning history, tokens and API keys from screenshots, recordings and logs. Contact a maintainer privately about suspected security vulnerabilities instead of opening a public issue.

For larger features or architectural changes, discuss the approach in an issue before starting work.

## Open a pull request

1. Follow [Developer onboarding](docs/guides/developer-onboarding.md) to set up the parts of the extension you need.
2. Check for related pull requests, keep yours focused on one change and link the relevant issue, if any.
3. Follow [Post-change verification](docs/playbook/post-change-verification.md) to choose the checks for your change. For browser behavior, include a regression test and have a person verify the result in the affected browser.
4. Target `main` and complete the [pull request template](.github/PULL_REQUEST_TEMPLATE.md). Report what you tested, what you couldn’t verify and why. Include a redacted screenshot or short recording when it helps explain a UI change.
