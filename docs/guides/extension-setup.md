# Install and set up LumoraLingo

Build the extension from source for desktop Chrome or Edge. You don’t need a LumoraLingo account, an API key or a local server for basic word lookups, saving or highlighting.

**Before you install:** LumoraLingo requests access to all sites to find your vocabulary locally. Highlighting is on by default. Review [page access and what leaves your browser](../../README.md#privacy-and-page-access).

## Get the source

Install [Git](https://git-scm.com/install/) and choose **24.x** on the [Node.js download page](https://nodejs.org/en/download). You’ll also need pnpm 11. If you don’t have pnpm, run `npm install --global pnpm@11` after installing Node.js.

Open a terminal in the folder where you want to keep the extension, then run:

```sh
git clone https://github.com/lumoralingo/lumoralingo-browser-extension.git
cd lumoralingo-browser-extension
```

## Build and install

In the same terminal, run:

```sh
pnpm install --frozen-lockfile
pnpm build:extension -- --mode=prod
```

1. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge.
2. Turn on **Developer mode** and choose **Load unpacked**.
3. Select the **`apps/extension/dist`** folder inside `lumoralingo-browser-extension`. Keep this folder in place while the extension is installed.
4. Refresh any tabs you opened before installation.

The **Quick guide** opens on first install. You can practice offline without changing your wordbook or recording study time. Click the LumoraLingo toolbar icon to review saved words in **Learning history**, open **Settings** or revisit the guide.

To use your vocabulary across devices, see [Sync with LumoraLingo](../../README.md#sync-with-lumoralingo), including setup for self-hosted servers.

### Update an unpacked copy

If you haven’t edited the source, run `git pull --ff-only` in `lumoralingo-browser-extension` to get the latest changes. Repeat the two [build commands](#build-and-install), click **Reload** on the LumoraLingo card on the extensions page, then refresh open web pages.

## Look up and save words

- **On a web page**, double-click a word, then click the magnifying glass. Click **+** (Add to wordbook) to save it.
- **To save without a popup**, hold **Ctrl** (**Command** on macOS) and double-click a new word. Repeating the shortcut on a word you’re learning can mark it as known.
- **On YouTube**, turn on English captions. Click one or more words, then the magnifying glass. To look up a word you missed, hover over the current caption and select it in the **Previous** panel. If the controls are missing, check both site and caption highlighting in **Settings → Site access**.

## Import a word list

While signed out, you can keep one imported list in the browser. **A new import replaces the previous local import.** To import a list, open **Settings → Wordbooks**, choose a file and click **Import wordbook**.

- **TXT:** Put one word or phrase on each line. See the [sample wordbook](../examples/sample-wordbook.txt).
- **CSV:** Use a `word`, `term` or `phrase` column. If none of those headings is present, LumoraLingo uses the first column.

## Look up phrases

Free Dictionary handles individual words by default. To look up a phrase you select on a web page, choose either option:

- **Translation:** In **Settings → Lookup providers**, enable a translation service, set **Translation language** and enter any credentials the service requires.
- **Explanation:** [Choose an AI source](#ai-explanations-and-word-wise) to explain the phrase in context.

Select the phrase and click the magnifying glass. To save it without either service, hold **Ctrl** (**Command** on macOS) while dragging across it on a web page.

## AI explanations and Word Wise

In **Settings → AI explanations**, choose **Lookup explanation source** for the popup and **Word Wise source** for short English hints. You can choose different sources. If one is unavailable, the extension won’t switch automatically.

- **LumoraLingo account:** [Sign in](../../README.md#sync-with-lumoralingo), then turn on **Explain a phrase** under **Settings → AI permissions** on the LumoraLingo website. No separate API key is needed.
- **Active custom provider:** [Set up a provider profile](../llm-provider-profiles.md#set-up-a-custom-provider) for a service or local runtime such as Ollama or LM Studio.

For Word Wise, turn on **Hover for short meanings**. Both Word Wise and custom AI lookups require **Send sentence context** under **Settings → Lookup providers → Provider credentials and advanced settings**. This lets the selected service receive up to 280 characters of nearby text along with the term.

In a lookup, choose **Simple explanation** for easier English or **Deep explanation** for more detail. Choose the language for deep explanations under **Settings → Language → Detailed explanation language**. This doesn’t change the interface or translation language.
