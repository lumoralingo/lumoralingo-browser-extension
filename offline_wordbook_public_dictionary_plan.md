# 离线词单与公开查词 API 方案

版本：v0.1 draft  
日期：2026-06-26  
适用范围：LumoraLingo Browser Word Highlighter 的离线词单高亮、双击查词、默认不懂词单与导出能力。

## 1. 背景

当前 V0.1 MVP 已完成可验证闭环：MV3 扩展、mock backend、bench site、diagnostics、Playwright E2E 和 benchmark 报告。当前产品运行时的词单和查词主要由 mock/backend 提供：

- `OWH_GET_WORDBOOK` 从后端 `/wordbook` 获取高亮词单。
- `OWH_LOOKUP` 从后端 `/lookup` 或 custom HTTP provider 获取释义。
- content script 只消费统一 wordbook，负责 DOM 扫描、高亮、hover popup 和 diagnostics。

下一阶段需要把产品能力改成“本地词单优先、无后端也能使用”：用户导入词单后即可离线高亮网页；查词使用公开免费 API；查到的单词可以加入全局默认不懂词单，并立即参与当前页面高亮。

## 2. 本阶段目标

- 不依赖自有后端即可完成核心使用流程。
- 支持导入一个本地词单，用它进行页面高亮。
- 支持 `.txt` 与 `.csv` 两种导入格式，均采用“一行一个单词”。
- 支持全局唯一的默认不懂词单。
- 支持双击网页单词后显示一个可点击查词图标。
- 点击图标后调用公开免费查词 API，展示英文释义。
- 查词结果支持加入默认不懂词单；加入后当前页面中该词立即高亮。
- 已高亮单词 hover 后展示释义，优先使用本地已缓存释义；没有缓存时可在线查词。
- 支持导出默认不懂词单为 `.txt` 与 `.json`。
- 继续保留 Agent 自动化验证能力，不把真实公网 API 作为 CI 的稳定依赖。

## 3. 非目标

- 本阶段不支持同时导入多个词单。
- 本阶段不做词形还原、stemming 或 lemmatization；加入词单时只加入当前原型/canonical。
- 本阶段不要求中文释义；公开 API 返回英文释义即可。
- 本阶段不做账号同步、云端备份或多设备同步。
- 本阶段不移除现有 mock backend 测试基础设施；mock backend 仍可作为自动化测试 fixture。
- 本阶段不引入远程 JavaScript provider，不执行用户提供的脚本。

## 4. 已确认产品决策

| 决策项 | 结论 |
| --- | --- |
| 导入格式 | `.txt` 和 `.csv`，一行一个单词。 |
| 导入词单数量 | 当前只支持导入一个词单。 |
| 默认不懂词单 | 全局唯一。 |
| 查词释义语言 | 英文释义。 |
| 加入词单内容 | 只加入当前原型/canonical，不自动添加 variants。 |
| 导出格式 | `.txt` 和 `.json` 都支持。 |
| 公开 API 权限 | 允许添加公开查词 API 的 host permission。 |

## 5. 用户流程

### 5.1 导入词单并高亮

1. 用户打开扩展 Options 页面。
2. 用户选择 `.txt` 或 `.csv` 文件。
3. 扩展解析文件，每个非空行作为一个英文单词。
4. 扩展替换当前导入词单，而不是追加为第二个词单。
5. 扩展保存导入词单到 `chrome.storage.local`。
6. 用户刷新或打开网页后，content script 从 service worker 获取有效词单并高亮。

有效高亮集合为：

```
importedWordList union defaultUnknownWordList
```

其中 `importedWordList` 当前最多一个；`defaultUnknownWordList` 全局唯一。

### 5.2 双击查词

1. 用户在网页正文双击一个英文单词。
2. content script 根据当前选择或双击位置提取 token。
3. 如果 token 合法，在单词附近显示一个小型浮动查词图标。
4. 用户点击图标。
5. content script 发送 `OWH_LOOKUP` 消息到 service worker。
6. service worker 调用公开查词 API。
7. content script 展示查词 popup，包括单词、音标、词性、英文释义、例句和来源。
8. popup 中展示“加入不懂词单”按钮。

### 5.3 加入默认不懂词单

1. 用户在查词 popup 中点击“加入不懂词单”。
2. content script 发送 `OWH_ADD_UNKNOWN_WORD` 消息。
3. service worker 将 canonical 单词和当前查词结果保存到默认不懂词单。
4. service worker 更新本地 wordbook revision。
5. content script 收到成功结果后，立即对当前页面重新扫描或增量扫描该词。
6. 当前页面里该词出现的位置立即变为高亮。

### 5.4 hover 已高亮词

1. 用户 hover 已高亮词。
2. content script 显示 popup。
3. popup 优先展示本地已缓存的释义。
4. 如果本地没有释义，service worker 可调用公开查词 API，并将结果缓存到本地。
5. 离线或 API 失败时，popup 显示明确错误，不影响高亮。

### 5.5 导出默认不懂词单

1. 用户在 Options 页面点击导出。
2. 扩展支持导出为 `.txt`：一行一个 canonical 单词。
3. 扩展支持导出为 `.json`：包含单词、释义、来源、加入时间和 revision。

## 6. 数据模型

### 6.1 本地词条

```ts
interface LocalWordEntry {
  id: string;
  surface: string;
  canonical: string;
  variants: string[];
  status: "learning";
  highlight: true;
  source: "imported" | "unknown";
  addedAt: string;
  definition?: CachedLookupResult;
}
```

本阶段 `variants` 默认为空数组。`surface` 保留用户导入或双击时看到的原始形态，`canonical` 使用英文小写归一化。

### 6.2 导入词单

```ts
interface ImportedWordList {
  id: "imported-default";
  name: string;
  importedAt: string;
  revision: string;
  words: LocalWordEntry[];
}
```

当前只保留一个导入词单。再次导入时替换旧导入词单。

### 6.3 默认不懂词单

```ts
interface UnknownWordList {
  id: "unknown-default";
  name: "Unknown Words";
  revision: string;
  words: LocalWordEntry[];
}
```

默认不懂词单全局唯一。查词后加入的词进入该词单，并参与所有已启用站点的高亮。

### 6.4 缓存查词结果

```ts
interface CachedLookupResult {
  word: string;
  phonetic?: string;
  definitions: Array<{
    pos?: string;
    meaning: string;
    translation?: string;
  }>;
  examples: string[];
  source: "free-dictionary-api" | "mock" | "custom-http";
  fetchedAt: string;
}
```

本阶段查词缓存放在 `chrome.storage.local`，用于 hover 已高亮词和离线查看历史查词结果。

## 7. 导入解析规则

### 7.1 TXT

- UTF-8 文本。
- 一行一个单词。
- 空行忽略。
- 行首行尾空白会被 trim。
- 重复单词按 canonical 去重。

示例：

```txt
resilient
context
study
```

### 7.2 CSV

- UTF-8 文本。
- 一行一个单词。
- 本阶段只读取每行第一列。
- 空行忽略。
- 如果第一行是 `word`，视为表头并忽略。

示例：

```csv
word
resilient
context
study
```

### 7.3 单词合法性

本阶段沿用现有英文 tokenizer 边界：

```js
/[A-Za-z]+(?:'[A-Za-z]+)?/
```

不符合该规则的行会被忽略，并在导入结果中显示 ignored count。

## 8. 公开查词 API

### 8.1 默认 provider

默认公开 provider 使用 Free Dictionary API：

```text
GET https://api.dictionaryapi.dev/api/v2/entries/en/<word>
```

选择原因：

- 不需要 API key。
- 返回结构包含 `word`、`phonetic`、`meanings`、`partOfSpeech`、`definitions` 和 `example`。
- 适合映射到当前 `NormalizedLookupResult`。
- 可以在自动化测试中用 mock route 或 mock server 固定响应，不依赖真实公网。

参考：

- https://dictionaryapi.dev/
- https://github.com/meetDeveloper/freeDictionaryAPI

### 8.2 结果归一化

Free Dictionary API 的返回结构需要映射到当前统一结构：

```ts
NormalizedLookupResult {
  word: entry.word,
  phonetic: entry.phonetic ?? firstPhoneticsText,
  definitions: entry.meanings.flatMap(meaning =>
    meaning.definitions.map(def => ({
      pos: meaning.partOfSpeech,
      meaning: def.definition
    }))
  ),
  examples: collectedExamples,
  source: "free-dictionary-api"
}
```

### 8.3 错误处理

| 场景 | UI 行为 |
| --- | --- |
| 404 / 未找到 | 显示 “No definition found.” |
| timeout | 显示 retry 按钮。 |
| network error | 显示网络错误，不加入词单。 |
| malformed response | 显示 provider error，并记录 diagnostics。 |

### 8.4 权限

Manifest 需要允许访问：

```json
"host_permissions": [
  "https://api.dictionaryapi.dev/*"
]
```

现有 `http://127.0.0.1/*` 和 `http://localhost/*` 可继续用于本地测试。广泛的 `http://*/*` / `https://*/*` 仍应保持 optional host permissions，用于用户显式启用站点高亮。

## 9. 技术方案

### 9.1 Service Worker

新增或调整消息：

| Message | 作用 |
| --- | --- |
| `OWH_GET_WORDBOOK` | 返回本地有效高亮词单，不再默认请求后端。 |
| `OWH_LOOKUP` | 使用默认公开 API 或测试 provider 查词。 |
| `OWH_ADD_UNKNOWN_WORD` | 将查词结果加入默认不懂词单。 |
| `OWH_IMPORT_WORDLIST` | 保存导入词单。 |
| `OWH_GET_WORDLIST_STATUS` | 返回导入词数、不懂词数、revision。 |
| `OWH_EXPORT_UNKNOWN_WORDS` | 返回 `.txt` 或 `.json` 导出内容。 |
| `OWH_CLEAR_LOOKUP_CACHE` | 清除本地查词缓存。 |

`OWH_GET_WORDBOOK` 的返回结构继续兼容当前 content script：

```json
{
  "ok": true,
  "diagnosticsEnabled": true,
  "wordbookFetchMs": 1.2,
  "wordbook": {
    "revision": "local-2026-06-26T10:00:00.000Z",
    "lang": "en",
    "words": []
  }
}
```

### 9.2 Content Script

需要新增：

- 双击英文 token 提取。
- 查词图标的创建、定位、关闭逻辑。
- 点击图标后触发 lookup popup。
- popup 中的“加入不懂词单”按钮。
- 加入成功后触发当前页面重新高亮。

当前已有能力可复用：

- 英文 tokenizer。
- DOM skip zones。
- span 高亮。
- hover popup。
- diagnostics。
- mutation observer。

需要注意：当前 `scannedTextNodes` 使用 `WeakSet` 防止重复扫描。加入新词后如果要立即高亮当前页面，需要提供一次“按新增词重扫”的路径，避免因为旧 text node 已进入 `WeakSet` 而跳过。

### 9.3 Options UI

当前 Options 页面以 backend/provider 配置为主。下一阶段需要改成离线词单管理优先：

- 导入词单文件 input。
- 显示当前导入词单统计：文件名、词数、导入时间。
- 显示默认不懂词单统计：词数、最后更新时间。
- 导出 `.txt` 按钮。
- 导出 `.json` 按钮。
- 清空默认不懂词单按钮。
- 保留站点启用策略：localhost、allowlist、enable all。
- 默认 provider 显示为 Free Dictionary API。
- backend URL / token 可降级为高级设置或后续保留项。

### 9.4 Provider SDK

新增内置 provider normalizer：

```ts
createFreeDictionaryProvider(fetchImpl)
```

职责：

- 构造 `GET /api/v2/entries/en/<word>`。
- 处理 timeout 和 abort。
- 将 Free Dictionary API 结构归一化为 `NormalizedLookupResult`。
- 单元测试使用 fake `fetchImpl`，不访问真实公网。

### 9.5 存储策略

使用 `chrome.storage.local`：

- `importedWordList`
- `unknownWordList`
- `lookupCacheByWord`
- `wordbookRevision`
- `providerId`
- `siteAllowlist`
- `enableAllSites`
- `enableLocalhostByDefault`
- `diagnosticsEnabled`

不使用 `chrome.storage.sync`，避免词单大小和隐私同步问题。

## 10. 自动化验证方案

### 10.1 Unit Tests

- TXT parser：空行、重复词、大小写、非法 token。
- CSV parser：表头、第一列、空行、重复词。
- local wordbook merge：导入词单 + 默认不懂词单。
- Free Dictionary normalizer：多个 meanings、多个 definitions、phonetic fallback、examples。
- export formatter：TXT 和 JSON。

### 10.2 E2E Tests

新增 Playwright E2E：

- 无 mock backend 启动时，导入词单后仍能高亮本地 bench 页面。
- 导入一个词单后再次导入，旧导入词单被替换。
- 双击未高亮词，出现查词图标。
- 点击查词图标后展示 mock 的 Free Dictionary API 响应。
- 点击“加入不懂词单”后，该词立即在当前页面高亮。
- reload 页面后，不懂词仍然高亮。
- hover 已高亮词展示本地缓存释义。
- 导出 `.txt` 内容一行一个词。
- 导出 `.json` 内容包含定义和元数据。

### 10.3 Benchmark

现有 correctness benchmark 继续运行。新增离线场景：

- `offline-import-basic`
- `offline-import-large-static`
- `double-click-lookup-add`
- `unknown-export`

CI 不直接访问真实 `api.dictionaryapi.dev`。测试中通过 mock route 或本地 stub 固定 API 响应，保证 deterministic。

## 11. 隐私与安全

- 高亮只使用本地词单，不上传网页全文。
- 默认查词请求只发送单词，不发送上下文句子。
- 公开 API 无 token，不保存密钥。
- 查词失败不阻塞高亮。
- 导出的 JSON 包含用户不懂词和释义，Options UI 需要明确这是用户数据。
- 不执行远程 JS，不允许用户输入 JavaScript provider。
- diagnostics 不包含完整用户词单内容；测试模式可以包含计数和 diff，但避免输出用户真实词表。

## 12. 兼容与迁移

- 现有 mock backend 保留为自动化测试 fixture。
- 当前 backend/custom HTTP provider 能力可保留为高级或后续能力，但默认产品路径切换为本地词单 + Free Dictionary API。
- 现有 content script 的高亮逻辑应尽量保持不变，降低 DOM 回归风险。
- 现有 `OWH_GET_WORDBOOK` 消息协议保持兼容，减少 E2E 和 benchmark 的改动面。

## 13. 初步实施顺序

1. 增加本地词单数据模型、parser、export formatter 的单元测试。
2. 在 service worker 中实现本地 wordbook store 和 `OWH_GET_WORDBOOK` 离线路径。
3. 更新 Options UI，支持导入单个 `.txt/.csv` 词单和导出不懂词单。
4. 实现 Free Dictionary provider normalizer 和权限配置。
5. 在 content script 中实现双击查词图标和加入不懂词单。
6. 实现加入后当前页面立即高亮。
7. 补齐 E2E：无后端导入高亮、双击查词、加入不懂词单、导出。
8. 更新 README、PRIVACY、completion audit。

## 14. Definition of Done

- 不启动 mock backend 时，导入词单仍可在 bench 页面完成高亮。
- `.txt` 和 `.csv` 导入均通过单元测试和 E2E。
- 默认不懂词单加入后立即高亮当前页面。
- hover 高亮词可展示释义；无缓存时可在线查词并缓存。
- `.txt` 和 `.json` 导出内容正确。
- Free Dictionary provider 不依赖真实公网完成 CI 测试。
- `pnpm run typecheck`、`pnpm test:unit`、`pnpm test:e2e`、`pnpm bench` 通过。
- benchmark budgets 未被修改，除非另有明确要求。
