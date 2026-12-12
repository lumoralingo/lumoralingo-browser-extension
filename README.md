<img src="apps/extension/src/icons/icon-128.png" alt="" width="64" align="right">

# LumoraLingo Browser Extension

[简体中文](README.zh-CN.md)

**Immerse yourself in what you love.** *Learn English naturally.*

> This extension takes [LumoraLingo](https://github.com/lumoralingo/lumoralingo) beyond books and podcasts. You can keep reading or watching without switching tabs to check a word.

Look up English words and phrases in context on webpages and in YouTube captions. Sync saved vocabulary across devices.

**No account, API key or local server needed to start.** Free Dictionary handles online word lookups by default. Save and highlight words locally in your browser, or sign in to review them later in your LumoraLingo learning history.

| ![Selecting “detour” and clicking the magnifying glass reveals that the walkers took a different route.](docs/examples/lookup.svg)<br>Look up a word in context | ![Holding Ctrl and double-clicking “improvise” saves it to the wordbook. It’s highlighted immediately and again in the next article.](docs/examples/wordbook.svg)<br>Ctrl + double-click to save and highlight |
| :---: | :---: |
| ![Hovering over “change of plans” shows “a switch to another plan.” Tapping Ctrl twice reveals all three hints.](docs/examples/word-wise.svg)<br>**See Word Wise hints** | ![Hovering over the current caption pauses the train and reveals the previous caption. The reader looks up “curious” there, then playback resumes.](docs/examples/captions.svg)<br>**Look up words in earlier YouTube captions** |

*These demos use the Quick guide’s sample articles, definitions and simulated YouTube captions. On real pages, [AI explanations and Word Wise need setup](docs/guides/extension-setup.md#ai-explanations-and-word-wise).*

## Setup guides

- **[Import a word list](docs/guides/extension-setup.md#import-a-word-list)** to highlight words you’re already studying. While signed out, a new import **replaces your previous local import**.
- **[Sync with LumoraLingo](#sync-with-lumoralingo)** to review saved vocabulary across devices, including on your own server.
- **[Set up Word Wise](docs/guides/extension-setup.md#ai-explanations-and-word-wise)** with your LumoraLingo account or a custom AI provider. It requires sentence sharing. Hover over a highlight for a short English meaning or tap <kbd>Ctrl</kbd> twice (<kbd>Command</kbd> on macOS) to show all visible hints. Press <kbd>Esc</kbd> to hide them.

## Installation

[Install from source](docs/guides/extension-setup.md) for desktop Chrome or Edge.

## Sync with LumoraLingo

Your local import and words saved while signed out sync to the **first account you connect**.

<details>
<summary><strong>Self-hosting?</strong> Enable extension sign-in on your server first.</summary>

Follow [Run your own server](https://github.com/lumoralingo/lumoralingo#run-your-own-server) to install LumoraLingo. When `sudo lumora install` finishes, copy the HTTPS address shown after `Server address:`.

Extension sign-in is disabled by default. Find LumoraLingo’s extension ID on `chrome://extensions` or `edge://extensions`. In `/opt/lumoralingo/shared/.env` on the server, replace `EXTENSION_ID` in this example with your ID:

```dotenv
AUTH_EXTENSION_CLIENTS='{"lumoralingo-extension":["https://EXTENSION_ID.chromiumapp.org/oauth/callback"]}'
```

Unpacked copies can have different IDs on different devices. Add each trusted callback URL to the same list without removing existing entries. Recreate the app container to load the change, then check its status:

```sh
sudo lumora compose up -d --no-build --no-deps --force-recreate app
sudo lumora status
```

</details>

1. Open **Settings → Account** in the extension.
2. In **LumoraLingo website address**, enter the HTTPS address including any port (for example, `https://learn.example.org:8443`). Don’t add `/api`.
3. Choose **Sign in on website**. Check that you’re signed in to the right account before approving the connection.

If the website rejects the sign-in callback, ask the server administrator to check the extension ID for this browser.

## Privacy and page access

**Why access to all sites?** LumoraLingo reads page text, including text inside frames, to find your saved words. Matching happens in your browser without uploading the page. Highlighting is on by default for all sites and YouTube captions. The switches in **Settings → Site access** change where it runs but **do not revoke** browser permission.

- **Lookups and hints:** Free Dictionary receives only the word. Other enabled services receive your selection and, if supported, up to 280 characters of nearby text when sentence sharing is on (the default). Showing all Word Wise hints can send new requests as you scroll.
- **Sync:** Saving a word can send the term, page URL, title and sentence context to your account. Loading your wordbook can reveal which site you’re visiting.
- **YouTube study time:** On by default, but only reported while signed in. LumoraLingo receives your local date and active playback time, not the video ID, URL, title or captions. Turn it off separately in **Settings → Site access**.

<details>
<summary>Browser permission details</summary>

The [extension manifest](apps/extension/src/manifest.json) uses static `content_scripts.matches` for `http://*/*` and `https://*/*` with `all_frames: true`.

</details>

[Full privacy notes](PRIVACY.md) cover data sharing, storage and retention.

## License

This extension’s source code is licensed under [AGPL-3.0-only](LICENSE) unless otherwise noted.

Third-party libraries, fonts and other assets retain their own licenses.
