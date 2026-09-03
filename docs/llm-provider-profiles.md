# LLM Provider Profiles

LumoraLingo can keep multiple independent LLM configurations and switch the active configuration without overwriting another provider's API key, endpoint, model, timeout, or prompt.

The Options page stores the interface locale and detailed-explanation locale independently. The interface locale controls extension UI only; the explanation locale controls the `## LOCAL` AI stage; translation providers continue to use their separate translation-language setting. New installations resolve both locale defaults once from the browser language and then persist them.

## Quick setup

1. Open the extension Options page and expand **AI context explanations**.
2. Choose a preset under **Add from preset**, then select **Add provider**.
3. Enter the API key and confirm the model ID. Local runtimes such as Ollama, LM Studio, and vLLM do not require a key by default.
4. Check the readiness message above the fields. It identifies missing URLs, placeholder values, missing keys, invalid custom headers, and insecure non-local HTTP endpoints.
5. Select **Test active provider**. This sends one small contextual-explanation request and can consume a small amount of provider quota.
6. Enable AI context explanations. A lookup uses AI only when sentence context is available and the active profile passes local validation.

The provider cards in the left column are a quick switcher. The active card changes immediately, and each card retains its own configuration. **Duplicate** is useful when two models share the same gateway. Deletion requires a second confirmation click.

## Included presets

Presets are editable starting points, not a remotely updated model catalog. A provider can change model availability independently of the extension, so the model field always accepts a manually entered ID.

| Group | Presets |
| --- | --- |
| Official request protocols | OpenAI, Anthropic Claude, Google Gemini |
| OpenAI-compatible clouds | Azure OpenAI, OpenRouter, DeepSeek, Groq, xAI, Mistral AI, Together AI, Perplexity, Fireworks AI, NVIDIA NIM, Cerebras, SiliconFlow, Moonshot AI, Zhipu GLM |
| Local runtimes | Ollama, LM Studio, vLLM |
| Custom | Blank OpenAI-compatible server profile |

The runtime uses Vercel AI SDK Core for one `generateText` / `streamText` execution path across three request protocols:

- **OpenAI Chat Completions**: the official OpenAI and DeepSeek AI SDK providers are selected for those presets; other cloud and local presets use the OpenAI-compatible provider. Profiles retain configurable `max_tokens` or `max_completion_tokens`, Bearer/custom-header/query authentication, and string or text-block response compatibility.
- **Anthropic Messages**: the official Anthropic AI SDK provider handles native message and streaming response formats, `x-api-key` authentication, API versioning, and the required direct-browser access header.
- **Gemini generateContent**: the official Google AI SDK provider handles native `systemInstruction`, `contents`, `generationConfig`, and `{model}` endpoint substitution.

Reasoning defaults to **Off**. AI SDK maps this portable setting to `thinking.type=disabled` for Anthropic and DeepSeek and `thinkingBudget=0` for Gemini 2.5. Models that cannot fully disable reasoning may coerce it to their lowest supported level; Gemini 3 uses `minimal`. OpenAI-compatible services that do not advertise a portable reasoning control safely retain their normal non-reasoning behavior.

The AI SDK and provider adapters are bundled into the MV3 extension. Requests still go directly from the service worker to the configured provider; this integration does not route traffic through Vercel AI Gateway, load remote scripts, or enable AI SDK telemetry.

Context explanations use three fixed Markdown headings: `## EN`, `## SE`, and `## LOCAL`. Streaming adapters retain only the longest possible marker prefix when a heading crosses response chunks. The `LOCAL` stage uses the independently stored explanation locale. Valid JSON and unstructured text responses remain supported as compatibility fallbacks.

Most third-party and self-hosted providers implement the OpenAI-compatible protocol. Choose that protocol even when the provider itself is not OpenAI.

## Advanced compatibility settings

Every profile supports:

- An absolute base URL and a relative or absolute endpoint path.
- `{model}` substitution in endpoint paths, primarily for Gemini-compatible gateways.
- API keys sent as `Authorization: Bearer`, a configurable header, a configurable query parameter, or not sent at all.
- Optional API-key validation, useful for local servers or a gateway that authenticates through another header.
- Additional request headers entered as `Header: value` lines or a JSON object.
- Initial/idle timeout, temperature, maximum output tokens, portable reasoning level, OpenAI token-field selection, and a custom explanation instruction.

The extension rejects browser-forbidden custom headers such as `Cookie`, `Host`, `Origin`, `Referer`, `Content-Length`, `Proxy-*`, and `Sec-*`. It does not execute provider-supplied JavaScript or accept remote request-transform code.

### Azure OpenAI example

The Azure preset starts with placeholders:

```text
Base URL: https://YOUR-RESOURCE.openai.azure.com/openai/deployments/YOUR-DEPLOYMENT
Endpoint: chat/completions?api-version=2024-10-21
Authentication: api-key header
```

Replace both uppercase placeholders. Azure deployments commonly ignore the request-body model field, but LumoraLingo still requires a non-empty value so the same normalized provider contract can be used everywhere.

### Local server example

Ollama defaults to:

```text
Base URL: http://127.0.0.1:11434/v1
Endpoint: chat/completions
Authentication: none
```

The local server must be running and expose its OpenAI-compatible endpoint. A network failure can mean the process is stopped, the configured port is wrong, or the server is bound to an interface the browser cannot reach.

## Host permissions and privacy

The manifest contains narrow required permissions for the built-in OpenAI, Anthropic, and Gemini hosts and optional HTTP/HTTPS host permissions for user-configured providers. When a profile points to another host, Chrome asks the user to grant that origin before the extension sends requests. Denying the request keeps the profile saved but prevents that host from working.

Profiles and API keys are stored in `chrome.storage.local` for the extension. They are not included in the public configuration sent to content scripts. Local extension storage is not a password vault or encrypted secret manager; avoid saving production credentials in a shared browser profile and use provider keys with the smallest practical quota and scope.

## Upgrade compatibility

Older releases stored one global set of `llmProviderType`, `llmBaseUrl`, `llmApiKey`, `llmModel`, `llmPrompt`, and `llmTimeoutMs` fields. The Options page migrates those values into a matching profile the first time it loads. It also mirrors the active profile back to the legacy fields on save, preserving compatibility with older builds and existing automation while the runtime uses `llmProfiles` and `activeLlmProfileId` as the authoritative profile configuration.
