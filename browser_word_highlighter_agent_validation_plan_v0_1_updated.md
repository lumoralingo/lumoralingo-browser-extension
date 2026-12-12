# 开源浏览器单词高亮插件

**实现方案与 Agent 自动化验证 / Benchmark 设计**

Chrome / Edge Manifest V3 · 普通网页高亮优先 · 后续扩展 YouTube 字幕

版本：v0.1.1  |  日期：2026-06-25  |  更新：V0.1 范围决策补充

> 核心结论：本方案的核心不是简单做一个网页高亮插件，而是从第一天开始把插件设计成“可被 Agent 验证、可被 Agent 优化”的工程系统。插件每次运行都输出机器可读诊断数据，测试站点提供精确 ground truth，Playwright 加载真实 MV3 扩展执行 E2E，Benchmark 同时采集功能正确性、插件自埋点、页面流畅度与 CDP 性能指标。

> 落地策略：MVP 应先完成“本地 mock 后端 + 确定性测试网页 + 高亮诊断节点 + Playwright 自动验证 + benchmark JSON 报告”的闭环，然后再迭代复杂词典 provider、动态页面、性能优化和 YouTube 字幕。

| 目标产品 | 开源浏览器插件：根据用户词单高亮网页中的待学习单词，hover 时查词。 |
| --- | --- |
| 首批目标浏览器 | Chrome / Edge，Manifest V3。 |
| 首批目标页面 | 普通网页；YouTube 字幕作为后续 adapter 扩展。 |
| 后端关系 | 支持内置默认后端，也支持自定义后端、认证信息和第三方词典 API 配置。 |
| 重点 | Agent 自动化验证：能够判断是否高亮成功、功能是否正确、hover 是否成功、性能是否退化。 |
| 交付形态 | 开源 monorepo，包含 extension、mock backend、bench site、test harness、benchmark schema。 |

# 0. V0.1 范围决策（本次新增）

> 本节根据第二轮讨论补充，用来收窄第一版实现边界，并把这些边界直接转化为 Agent 可验证的测试条件。建议将本节作为 V0.1 里程碑、GitHub issues 和 benchmark gate 的共同依据。

| 决策项 | V0.1 建议 | 原因 | 对 Agent 验证的影响 |
| --- | --- | --- | --- |
| 分词与变体 | 只做英文；大小写不敏感；不做 stemming / lemmatization；变体完全依赖后端 variants。 | 降低语言学歧义，避免插件端规则过早复杂化。 | ground truth 简单稳定；false positive / missing diff 更容易定位。 |
| 站点启用策略 | test 构建默认启用 localhost / 127.0.0.1 benchmark；dev 构建默认支持 localhost 并可手动全局启用；prod 构建默认 allowlist / 用户主动启用站点。 | 兼顾自动化测试效率、用户隐私和权限体验。 | Agent 不需要每次配置权限即可跑本地 benchmark；生产行为仍可被单独测试。 |
| 诊断数据 | __owh_diagnostics__ 在 test 构建默认开启；dev 构建可配置开启；prod 构建关闭；诊断数据不得包含 token、API key 或敏感配置。 | Agent 需要机器可读状态，但普通网页不应暴露调试信息。 | Playwright 可直接读取 expected / actual / diff / perf；安全边界清晰。 |
| 性能预算 | 第一版采用相对 baseline + smoke 阈值；暂不设过硬绝对数字。baseline 至少包括 no-extension、extension-loaded-but-disabled、highlight-enabled。 | CI、Agent 沙箱、开发机差异较大，绝对阈值容易误报。 | Agent 可以根据 regression ratio 与阶段耗时定位优化方向。 |
| Options 与 popup | 第一版只要求功能完整、状态稳定、样式简洁；不要求产品级视觉稿。 | 优先保证验证闭环和核心交互，不被视觉设计阻塞。 | Agent 重点断言表单保存、连接测试、hover popup 状态和错误处理。 |

## 0.1 分词范围：英文优先，变体由后端负责

V0.1 的 tokenizer 只承诺英文词边界、大小写归一化和后端 variants 映射。插件端不判断 running 是否属于 run，也不判断 better 是否属于 good。后端返回 variants 后，插件只构建 surface -> canonical 的确定性索引。

示例词单：

```
{
  "surface": "study",
  "variants": ["study", "studies", "studied", "studying"],
  "status": "learning"
}
```

高亮节点同时保存原始命中词与 canonical：

```
<span class="owh-highlight" data-owh-word="studies" data-owh-canonical="study">studies</span>
```

> 对应测试规则：art 不应命中 article；run 不应命中 running，除非后端 variants 显式包含 running；Resilient、resilient、RESILIENT 都应命中同一个 canonical。

## 0.2 站点启用策略：测试便利与生产隐私分开

建议把权限范围、注入范围和启用范围分开：插件可以申请可选 host 权限，但生产版不默认扫描所有 http/https 页面。用户可以在当前站点启用、当前域名启用，或显式打开全局启用。测试构建则默认启用本地 benchmark 页面，保证 Agent 能零配置运行。

推荐环境策略：

```
test: auto-enable localhost / 127.0.0.1 benchmark pages
dev: enable localhost by default, optional global enable-all
prod: allowlist / explicit user activation by default
```

## 0.3 Diagnostics 策略：Agent 可读，生产关闭

__owh_diagnostics__ 是 Agent 自动化验证的关键接口，但不应作为产品能力暴露。test 构建默认开启；dev 构建可通过 options、URL flag 或本地配置打开；prod 构建关闭。诊断 JSON 应包含 revision、highlight diff、timing、workload、errors 等信息，但不得包含认证信息、API key、用户 token 或完整敏感上下文。

> 建议同时提供 DOM diagnostics 与 runtime message diagnostics：DOM 节点方便 Playwright 直接读页面结果；runtime message 方便测试 service worker、options 和缓存状态。

## 0.4 性能预算：先可比较，再绝对化

第一版 benchmark 应先建立相对比较能力，而不是追求跨机器固定数字。每个性能 case 至少跑三种状态：no-extension、extension-loaded-but-highlight-disabled、highlight-enabled。报告以 median、regression ratio、阶段耗时和 smoke fail 为主。

```
{
  "smoke": {
    "consoleErrors": 0,
    "unhandledRejections": 0,
    "pageStillResponsive": true,
    "maxSingleLongFrameMs": 500
  },
  "relativeBudget": {
    "highlightTotalMsRegressionRatio": 1.3,
    "scrollRafP95RegressionRatio": 1.25,
    "heapUsedRegressionRatio": 1.3
  }
}
```

当 benchmark 历史数据足够稳定后，再为典型页面规模引入绝对阈值。

## 0.5 Options 与 hover popup：功能先于视觉

Options 第一版需要覆盖默认后端、自定义后端、认证信息、连接测试、站点 allowlist、provider 配置、清空缓存和 diagnostics 开关。hover popup 第一版需要覆盖 loading、success、empty、error、unauthorized、retry 和 provider 来源。样式要求是简洁、可读、结构稳定、便于测试，不要求产品级视觉稿。

> V0.1 UI 验收重点：hover 后 popup 可见；popup 包含 mock definition；401 显示认证提示；超时显示 retry；重复 hover 命中缓存；滚动后 popup 不超出 viewport。

## 0.6 V0.1 验收标准

- 英文高亮 synthetic corpus 正确率 100%，missing / false positive / wrong container 均为 0。

- Playwright 能在 headless Chromium 中加载 MV3 插件并跑完 basic、punctuation、skip-zones、large-static、hover-lookup 五类 case。

- test 构建默认输出 __owh_diagnostics__，并包含 correctness diff、timing、workload 和 errors。

- mock backend 能验证 /wordbook、/lookup、认证 header、401、timeout、retry、cache 命中。

- benchmark 报告输出 JSON 和人类可读摘要，Agent 能根据 failures[].hint 定位下一步优化方向。

- prod 构建默认不暴露 diagnostics，且不在未授权站点主动扫描全文。

# 目录

0. V0.1 范围决策（本次新增）

1. 背景、目标与非目标

2. 总体架构

3. Manifest V3 插件设计

4. 后端与词典 Provider 设计

5. 单词高亮引擎设计

6. Agent 自动化验证体系

7. Benchmark 指标与报告格式

8. 测试网页语料库设计

9. Agent 自主开发闭环

10. 安全、隐私与开源策略

11. YouTube 字幕后续扩展路线

12. 分阶段路线图

13. 风险清单与应对

14. 参考资料

# 1. 背景、目标与非目标

## 1.1 背景

你们已有另一个正在开发中的产品，能够在用户输入过程中结合上下文查询需要的单词，并计划部署统一后端。浏览器插件可以复用这套后端能力：拉取用户词单、判断单词掌握状态、调用词典或自定义查词接口。

竞品方向类似 Relingo 一类网页语言学习插件：在用户浏览网页时，将需要学习或未掌握的词高亮，并在 hover 时展示解释、音标、例句、翻译或上下文学习信息。

## 1.2 目标

- 支持配置后端，默认内置一个官方后端，也允许用户填写自定义 API 与认证信息。

- 根据词单高亮当前网页中对应单词，并能根据掌握状态、优先级、语言等规则决定是否高亮。

- hover 高亮单词时触发查词，支持第三方词典 API、你们统一后端 API 和后续自定义 API。

- 插件开源，架构清晰，核心高亮算法与 provider adapter 可以独立复用。

- 重点建设 Agent 自动化测试和 benchmark，使 Agent 能自己运行、观察、判断、优化。

- 后续支持 YouTube 等视频媒体字幕，但初期不阻塞普通网页能力。

## 1.3 非目标

- MVP 不优先支持 Firefox、Safari 或 Manifest V2。

- MVP 不优先支持复杂视频字幕、PDF 阅读器、Canvas 文本、闭合 Shadow DOM 等难场景。

- MVP 不把任意远程 JavaScript 作为 provider 插件执行；provider 以声明式配置或内置 adapter 实现。

- MVP 不依赖真实互联网网页作为核心 benchmark；核心 benchmark 使用本地可控页面。

> 原则：“先做自动化验证闭环，再做复杂功能”是本方案的主线。只要 Agent 能稳定获得 expected/actual/diff/perf/trace，后续功能就可以在自动反馈下持续迭代。

# 2. 总体架构

## 2.1 Monorepo 结构

```
word-highlighter/
  apps/
    extension/             # Chrome/Edge MV3 插件
    bench-site/            # 本地测试网页与大页面生成器
    mock-backend/          # 词单、查词、认证的确定性 mock API
  packages/
    core-highlighter/      # 纯算法：分词、匹配、DOM Range/包裹计划
    provider-sdk/          # 词典/后端 provider adapter 接口
    test-harness/          # Playwright fixtures、诊断读取、性能采集
    benchmark-schema/      # JSON report schema 与 compare 工具
  tests/
    e2e/
    benchmark/
  reports/
```

## 2.2 插件内部模块

| 模块 | 职责 | 可测试性设计 |
| --- | --- | --- |
| Options UI | 配置后端、认证、词典 provider、启用站点规则、隐私选项。 | 用 Playwright 直接打开 extension options 页面，断言配置写入 storage。 |
| Service Worker | 统一处理词单同步、provider 调用、认证、缓存、消息路由。 | mock backend 记录请求；测试读取请求头、路径、响应与错误处理。 |
| Content Script | 扫描 DOM、执行高亮、监听 hover、展示 popup、输出诊断数据。 | 在页面 DOM 中暴露 test-mode diagnostics 节点，供 Agent 读取。 |
| Core Highlighter | 纯函数：tokenize、match、生成 DOM 操作计划。 | 用单元测试和 fuzz test 快速定位边界 bug。 |
| Provider SDK | 把不同词典 API 统一成 NormalizedLookupResult。 | 每个 provider adapter 独立契约测试。 |
| Benchmark Harness | 启动浏览器、加载扩展、访问测试页、采集指标、输出报告。 | 输出 JSON diff 与性能 hint，供 Agent 直接决策。 |

## 2.3 推荐数据流

```
用户打开网页
  -> content script 启动
  -> service worker 拉取/读取词单缓存
  -> content script 构建词表索引
  -> 扫描可见文本节点并高亮
  -> hover 高亮词
  -> content script 发送 lookup 消息
  -> service worker 调用 provider API
  -> content script 渲染 popup
  -> test mode 输出 diagnostics + performance marks
```

> 验证设计约束：Chrome content script 可以读写网页 DOM，但处于 isolated world，页面脚本无法直接访问 content script 的 JS 变量；因此自动化验证不要依赖 content script 内存变量，而要使用 DOM 诊断节点、postMessage bridge 或 service worker 消息读取测试状态。[R1]

# 3. Manifest V3 插件设计

## 3.1 manifest 初版

```
{
  "manifest_version": 3,
  "name": "Open Word Highlighter",
  "version": "0.1.0",
  "permissions": ["storage", "scripting", "activeTab"],
  "optional_host_permissions": ["http://*/*", "https://*/*"],
  "host_permissions": ["https://your-default-backend.example/*"],
  "background": {
    "service_worker": "service-worker.js",
    "type": "module"
  },
  "content_scripts": [
    {
      "matches": ["http://*/*", "https://*/*"],
      "js": ["content-script.js"],
      "css": ["content-style.css"],
      "run_at": "document_idle"
    }
  ],
  "options_page": "options.html"
}
```

Chrome / Edge 均采用 Chromium 扩展体系；Edge 文档也将 Manifest V3 描述为 Chromium 项目的一部分，并列出从 MV2 到 MV3 的结构性变化。[R7]

Manifest V3 中 background page 被 service worker 替代，service worker 是事件驱动并可能被浏览器终止；因此不能依赖全局内存保存关键状态，词单 revision、配置、认证状态与缓存应持久化到 storage 或 IndexedDB。[R5]

Chrome 权限设计建议把非核心能力做成可选权限；第三方词典 API 和特定站点访问可通过 optional permissions / optional host permissions 在用户启用时再请求。[R2]

## 3.2 Service Worker 与 Content Script 边界

| 职责 | 放在 Content Script | 放在 Service Worker |
| --- | --- | --- |
| DOM 操作 | 是：扫描页面文本、插入高亮 span、定位 popup。 | 否。 |
| 认证信息读取 | 尽量否：只拿临时能力或通过消息请求。 | 是：集中读取 token、refresh、provider 配置。 |
| 跨域 API 请求 | 不建议：content script 请求仍受页面 origin 影响。 | 建议：声明 host permissions 后统一 fetch。 |
| 缓存 | 只保留页面级短缓存，如已扫描节点 WeakMap。 | 保存词单、provider 结果、认证状态。 |
| 测试诊断 | 输出页面级 diagnostics、DOM diff、性能 marks。 | 输出请求日志、provider 状态、缓存状态。 |

Chrome 文档说明，content script 发起跨域请求时仍按页面环境处理；扩展 service worker 或扩展页面在声明 host permissions 后更适合执行跨域请求。[R3]

## 3.3 远程代码限制

Manifest V3 不允许扩展执行远程托管代码；因此“自定义词典 API”不能设计成用户输入一段远程 JS adapter 后由插件执行。推荐方案是：内置 adapter、声明式 HTTP provider 配置、或通过你们后端代理。[R4]

```
可接受：
  - 内置 provider adapter
  - 声明式 HTTP provider JSON 配置
  - 后端代理不同第三方词典
  - 插件包内静态代码
避免：
  - 从远程 URL 下载 JS 后 eval
  - 用户上传任意 JS adapter 在扩展中执行
  - 通过 script tag 注入远程扩展逻辑
```

# 4. 后端与词典 Provider 设计

## 4.1 词单接口

```
GET /v1/wordbook?lang=en&site=https%3A%2F%2Fexample.com
Authorization: Bearer <token>
{
  "revision": "2026-06-25T12:00:00Z",
  "lang": "en",
  "words": [
    {
      "id": "w_001",
      "surface": "resilient",
      "variants": ["resilience", "resiliency"],
      "status": "learning",
      "priority": 0.82,
      "highlight": true
    },
    {
      "id": "w_002",
      "surface": "context",
      "status": "mastered",
      "highlight": false
    }
  ]
}
```

| 字段 | 说明 | 测试断言 |
| --- | --- | --- |
| revision | 词单版本。用于缓存、增量同步和诊断输出。 | 切换 revision 后页面应重建高亮或按增量更新。 |
| surface | 单词主显示形态。 | DOM 中 data-owh-word 应一致。 |
| variants | 变体、派生词或后端预计算 forms。 | 变体是否高亮由词单控制，不应硬编码。 |
| status | learning/mastered/ignored 等掌握状态。 | mastered 默认不高亮，除非配置覆盖。 |
| priority | 排序或视觉强度的依据。 | 测试可断言 class 或 data-priority。 |
| highlight | 后端直接控制是否高亮。 | false 时必须不高亮。 |

## 4.2 查词接口

```
POST /v1/lookup
Authorization: Bearer <token>
Content-Type: application/json
{
  "word": "resilient",
  "lang": "en",
  "sentence": "The system is resilient under load.",
  "provider": "builtin"
}
{
  "word": "resilient",
  "phonetic": "/rɪˈzɪliənt/",
  "definitions": [
    {
      "pos": "adjective",
      "meaning": "able to recover quickly",
      "translation": "有韧性的；能恢复的"
    }
  ],
  "examples": ["The system is resilient under load."],
  "source": "builtin"
}
```

## 4.3 Provider SDK

```
interface DictionaryProvider {
  id: string;
  displayName: string;
  requiresAuth: boolean;
  lookup(input: {
    word: string;
    lang: string;
    context?: string;
    signal?: AbortSignal;
  }): Promise<NormalizedLookupResult>;
}
```

所有第三方词典和自定义后端都应该先 normalize 到统一结构，popup 只消费统一结构。这样 E2E 测试可以替换 provider，而无需修改 UI 断言。

## 4.4 自定义 HTTP Provider 配置

```
{
  "id": "custom-http",
  "baseUrl": "https://api.example.com",
  "auth": {
    "type": "bearer",
    "tokenStorageKey": "customApiToken"
  },
  "lookup": {
    "method": "POST",
    "path": "/lookup",
    "body": {
      "word": "$word",
      "lang": "$lang",
      "context": "$context"
    },
    "responseMapping": {
      "definitions": "$.definitions",
      "phonetic": "$.phonetic"
    }
  }
}
```

> 实现建议：这里的自定义能力是“声明式 HTTP 映射”，不是执行用户提供的远程 JS。这样既能开放生态，也更符合 MV3 的安全约束。

## 4.5 认证与存储

普通配置可以放 chrome.storage.sync 或 chrome.storage.local；短期 access token 优先放 chrome.storage.session；长期 refresh token 如必须保存，应限制 content script 访问并通过 service worker 代理。Chrome storage 文档说明 storage.session 是内存存储，浏览器重启或扩展 reload/update 后会清除，且默认不暴露给 content script；local/sync 也可通过 access level 限制访问。[R6]

| 数据 | 推荐位置 | 说明 |
| --- | --- | --- |
| 后端 URL、provider 选择 | storage.sync 或 storage.local | 可跨设备同步或仅本地保存，取决于隐私策略。 |
| access token | storage.session | 重启后失效，降低泄漏风险。 |
| refresh token | storage.local + accessLevel 限制 | 尽量只由 service worker 读取。 |
| 词单缓存 | storage.local 或 IndexedDB | 按 revision 保存，支持离线与快速启动。 |
| 查词缓存 | storage.session + LRU | 避免重复 hover 打爆 API。 |

# 5. 单词高亮引擎设计

## 5.1 MVP 推荐：span 包裹高亮

MVP 推荐用 span 包裹命中词，而不是一开始使用 CSS Custom Highlight API。CSS Custom Highlight API 可以在不改 DOM 的情况下高亮任意文本范围，MDN 标注其为 Baseline 2025 以来的能力；但本产品需要 hover 事件、Agent 可读数据、精确 occurrence 断言，span 更适合作为 MVP。[R9]

```
<span
  class="owh-highlight"
  data-owh-word-id="w_001"
  data-owh-word="resilient"
  data-owh-occurrence="article-3-p-2-token-17"
>
  resilient
</span>
```

## 5.2 扫描与高亮流程

1. service worker 获取词单，返回 revision 与 words。

2. content script 构建 normalized vocabulary 与匹配索引。

3. TreeWalker 扫描文本节点。

4. 跳过 script/style/input/textarea/select/code/pre/contenteditable 等禁区。

5. 对文本节点分词、匹配词单、生成 DOM 操作计划。

6. 将命中范围 split 并包裹 span，写入 data 属性。

7. 事件代理监听 mouseenter/mouseleave/focus，对 hover 单词发起 lookup。

8. MutationObserver 监听 SPA 与动态内容，进行 debounce 后增量扫描。

9. test mode 持续输出 diagnostics。

## 5.3 分词与边界规则

| 场景 | 规则 | 测试样例 |
| --- | --- | --- |
| 大小写 | 默认 case-insensitive，但保留原文显示。 | Resilient / resilient 均命中。 |
| 单词边界 | 不能做简单 substring match。 | art 不应命中 article。 |
| 标点 | 标点不属于 token 主体。 | resilient, 仍命中 resilient。 |
| 连字符 | 按语言策略处理。 | user-generated 可作为复合词或分词。 |
| 变体 | 优先由后端词单提供 variants。 | resilience 是否命中由词单控制。 |
| 禁区 | 代码、输入框、可编辑区域默认跳过。 | code/pre/input 不高亮。 |

## 5.4 性能策略

- 首屏优先：先扫描 viewport 附近文本，再处理长页面尾部内容。

- 分片执行：每批控制在 8-16ms 左右，避免长任务。

- 增量扫描：MutationObserver 收集变更，debounce 后处理新增节点。

- 缓存：WeakMap<TextNode, ScanResult>、Map<word, lookupResult>、wordbook revision cache。

- 降级：超大页面可以只高亮可见区域，滚动时懒加载。

- 恢复：词单更新或插件关闭时可移除 span 并恢复原文本结构。

> Agent 友好性：高亮引擎必须把“扫描耗时、包裹耗时、访问节点数、命中数、插入 DOM 节点数”等指标输出给测试系统。否则 Agent 很难判断应该优化 tokenizer、DOM traversal、wrap 阶段还是 mutation 阶段。

# 6. Agent 自动化验证体系

## 6.1 总体设计

自动化验证不应依赖视觉猜测，而应依赖机器可读证据。每个测试页面提供 expected ground truth；插件 test build 输出实际 diagnostics；Playwright 对比 expected、DOM、diagnostics、mock backend 请求日志与性能指标。

```
expected.json
  + DOM: span[data-owh-word]
  + diagnostics JSON
  + mock backend request log
  + PerformanceObserver / LoAF / RAF
  + CDP metrics / trace
  -> benchmark report
  -> Agent reads failure hints
  -> Agent modifies code
  -> rerun same case
```

## 6.2 Playwright 加载真实插件

Playwright 官方文档支持测试 Chrome extension：通过 chromium.launchPersistentContext 加载 persistent context，并用 --disable-extensions-except 与 --load-extension 指向 unpacked extension。文档同时提示 extension 只能在 persistent context 中工作，并建议使用 Playwright bundled Chromium，因为 Chrome/Edge 已移除测试所需的 side-load flags。[R8]

```
import { test as base, chromium, BrowserContext } from "@playwright/test";
import path from "node:path";
export const test = base.extend<{
  context: BrowserContext;
  extensionId: string;
}>({
  context: async ({}, use) => {
    const pathToExtension = path.join(__dirname, "../../apps/extension/dist");
    const userDataDir = path.join(__dirname, "../../.pw-user-data");
    const context = await chromium.launchPersistentContext(userDataDir, {
      channel: "chromium",
      headless: true,
      args: [
        `--disable-extensions-except=${pathToExtension}`,
        `--load-extension=${pathToExtension}`
      ]
    });
    await use(context);
    await context.close();
  },
  extensionId: async ({ context }, use) => {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent("serviceworker");
    await use(sw.url().split("/")[2]);
  }
});
```

## 6.3 Test-mode Diagnostics DOM 节点

插件 test build 应把诊断数据写入页面隐藏节点，供 Playwright 和 Agent 稳定读取。生产版本不暴露该节点。

```
<open-word-highlighter-diagnostics
  id="__owh_diagnostics__"
  data-ready="true"
  style="display:none"
>
{
  "revision": "abc123",
  "pageUrl": "http://127.0.0.1:4173/cases/basic.html",
  "wordbook": {
    "revision": "mock-v1",
    "totalWords": 30
  },
  "highlight": {
    "status": "done",
    "textNodesVisited": 183,
    "textNodesSkipped": 12,
    "matches": 128,
    "wrapped": 128,
    "byWord": {
      "resilient": 7,
      "context": 13
    }
  },
  "timing": {
    "fetchWordbookMs": 14.2,
    "scanMs": 37.8,
    "wrapMs": 22.1,
    "totalMs": 81.6
  },
  "errors": []
}
</open-word-highlighter-diagnostics>
async function readDiagnostics(page) {
  await page.waitForSelector("#__owh_diagnostics__[data-ready='true']");
  const raw = await page.locator("#__owh_diagnostics__").textContent();
  return JSON.parse(raw!);
}
```

> 关键设计：诊断数据应包含 diff 和 reasonHint，例如 missing、falsePositive、wrongContainer、duplicateWrap。这样 Agent 不只知道“失败”，还知道更可能是 token 边界、DOM 跳过策略、包裹逻辑还是异步时序问题。

## 6.4 E2E 功能测试矩阵

| 测试项 | 验证方式 | 失败时 Agent 应获得的信息 |
| --- | --- | --- |
| 高亮数量 | expected.json vs DOM span vs diagnostics.wrapped。 | missing/falsePositive 列表与 occurrenceId。 |
| 高亮位置 | span 的 data-owh-occurrence 对齐 ground truth。 | 具体段落、token index、原始文本片段。 |
| 禁区跳过 | code/pre/input/textarea/contenteditable 内不得有 span。 | wrongContainer 类型与 CSS selector。 |
| hover 查词 | hover 第一个高亮词，断言 popup 可见且内容正确。 | 请求日志、响应、popup DOM、错误状态。 |
| 认证 | mock backend 断言 Authorization header。 | 缺失 header、过期 token、refresh 是否触发。 |
| 缓存 | 重复 hover 不应重复请求。 | request count 与 cache hit/miss。 |
| 动态内容 | appendChild 后新增文本被增量高亮。 | mutation 队列大小、处理耗时、漏高亮节点。 |
| 错误恢复 | provider 超时/401/500 后 UI 状态正确。 | 错误类型、retry 状态、用户提示。 |

## 6.5 hover 查词测试示例

```
test("hover highlighted word opens dictionary popup", async ({ context }) => {
  const page = await context.newPage();
  await page.goto("http://127.0.0.1:4173/cases/basic-article.html");
  await page.waitForSelector("[data-owh-word='resilient']");
  await page.locator("[data-owh-word='resilient']").first().hover();
  const popup = page.locator("[data-owh-popup]");
  await expect(popup).toBeVisible();
  await expect(popup).toContainText("有韧性的");
  const requests = await fetchMockBackendLog();
  expect(requests.lookup[0].headers.authorization).toBe("Bearer test-token");
});
```

# 7. Benchmark 指标与报告格式

## 7.1 指标分层

| 层级 | 指标 | 目的 |
| --- | --- | --- |
| 正确性 | expected、actual、missing、falsePositive、wrongContainer、duplicateWrap。 | 判断功能是否正确。 |
| 插件自埋点 | fetchWordbookMs、vocabBuildMs、scanMs、wrapMs、mutationScanP95Ms、hoverLookupP95Ms。 | 定位插件内部瓶颈。 |
| 页面流畅度 | RAF p95、LoAF count/max、scroll event delay。 | 判断用户滚动与交互是否卡顿。 |
| 浏览器级指标 | CDP Performance.getMetrics、trace、JS heap、layout/recalc style。 | 分析更底层的性能变化。 |
| 回归对比 | baseline-no-extension、extension-loaded-disabled、highlight-enabled。 | 区分浏览器噪声、扩展开销和高亮开销。 |

## 7.2 插件自埋点

```
performance.mark("owh:scan:start");
// scan text nodes
performance.mark("owh:scan:end");
performance.measure("owh:scan", "owh:scan:start", "owh:scan:end");
{
  "timing": {
    "wordbookFetchMs": 14.2,
    "vocabBuildMs": 2.7,
    "initialScanMs": 37.8,
    "wrapMs": 22.1,
    "mutationScanP95Ms": 9.4,
    "hoverLookupP95Ms": 86.2,
    "popupRenderP95Ms": 12.3
  },
  "work": {
    "textNodesVisited": 10023,
    "charactersScanned": 812002,
    "matches": 3021,
    "domNodesInserted": 3021
  }
}
```

## 7.3 页面流畅度采集

PerformanceObserver 可观察浏览器性能时间线中的性能事件；Long Animation Frames API 可以观察超过 50ms 的长动画帧，更适合发现 UI 更新、动画和滚动卡顿。[R10][R11]

```
await page.addInitScript(() => {
  window.__owhPerf = {
    loafs: [],
    rafDeltas: [],
    scrollEvents: []
  };
  if (PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame")) {
    const observer = new PerformanceObserver((list) => {
      window.__owhPerf.loafs.push(
        ...list.getEntries().map((e) => ({
          startTime: e.startTime,
          duration: e.duration,
          blockingDuration: e.blockingDuration
        }))
      );
    });
    observer.observe({ type: "long-animation-frame", buffered: true });
  }
  let last = performance.now();
  function raf(now) {
    window.__owhPerf.rafDeltas.push(now - last);
    last = now;
    requestAnimationFrame(raf);
  }
  requestAnimationFrame(raf);
});
```

> 注意：LoAF 对 extension isolated world 的 script attribution 可能不完整，因此必须同时看页面侧 LoAF/RAF 与插件内部 performance marks。

## 7.4 CDP/Trace 指标

Chrome DevTools Protocol 允许工具 instrument、inspect、debug 和 profile Chromium/Chrome/Blink；benchmark 可通过 CDP 读取 Performance metrics 或录制 trace。[R12]

```
const client = await context.newCDPSession(page);
await client.send("Performance.enable");
const before = await client.send("Performance.getMetrics");
await runScenario(page);
const after = await client.send("Performance.getMetrics");
```

## 7.5 Benchmark JSON 报告示例

```
{
  "status": "fail",
  "caseId": "large-static-100k",
  "browser": "chromium",
  "extensionVersion": "0.1.0",
  "correctness": {
    "expected": 3021,
    "actual": 3021,
    "missing": 0,
    "falsePositive": 0,
    "wrongContainer": 0,
    "duplicateWrap": 0
  },
  "performance": {
    "initialScanMs": 912.4,
    "wrapMs": 77.4,
    "maxLoafMs": 128.2,
    "scrollRafP95Ms": 31.7,
    "jsHeapUsedDeltaBytes": 2481000
  },
  "budgets": {
    "initialScanMs": 600,
    "maxLoafMs": 100,
    "scrollRafP95Ms": 24
  },
  "failures": [
    {
      "type": "performance-budget",
      "metric": "initialScanMs",
      "actual": 912.4,
      "budget": 600,
      "phase": "scan",
      "hint": "Consider viewport-first scanning, chunking, or reducing TreeWalker scope."
    }
  ],
  "artifacts": {
    "screenshot": "reports/large-static-100k/screenshot.png",
    "trace": "reports/large-static-100k/trace.zip",
    "diff": "reports/large-static-100k/diff.json"
  }
}
```

## 7.6 初版通过标准

| 类别 | 指标 | 初版标准 |
| --- | --- | --- |
| 高亮正确性 | expected vs actual | Synthetic 页面 100% 一致。 |
| 边界正确性 | substring false positive | 0。 |
| 禁区正确性 | code/input/textarea/contenteditable | 0 wrong highlight。 |
| DOM 安全 | duplicate wrap / nested wrap | 0。 |
| 初始性能 | total highlight time | 与 baseline 比较，超过预算 fail。 |
| 大页面性能 | scanMs / wrapMs / nodesVisited | 分阶段预算。 |
| 滚动流畅度 | RAF p95、LoAF count/max | 与 no-extension baseline 比较。 |
| hover 功能 | popup visible、内容正确 | 100%。 |
| hover 性能 | mocked lookup p95 | 固定 mock 下设预算。 |
| 网络正确性 | auth header、provider route | mock backend request log 断言。 |
| 稳定性 | console error、unhandled rejection | 0。 |
| 动态内容 | mutation 后新增词高亮 | 100%。 |
| 缓存 | repeated hover request count | 命中缓存时不重复查。 |

> 预算策略：性能预算不要一开始写成所有机器绝对一致的数字。建议同时使用硬预算、相对 baseline 的 overhead ratio、以及与 main 分支 benchmark 的 regression 百分比。

# 8. 测试网页语料库设计

## 8.1 为什么不要依赖真实网站作为核心 benchmark

真实网站存在广告、A/B test、内容更新、反爬策略、网络波动、登录墙和动态脚本变化。它们适合做 smoke test，不适合作为核心 correctness benchmark。核心 benchmark 应该使用本地生成页面，页面内容和 expected ground truth 完全确定。

## 8.2 本地测试页面矩阵

| 页面 | 覆盖能力 | 预期断言 |
| --- | --- | --- |
| basic-article.html | 普通文章、段落、链接、粗斜体。 | 基础高亮数量和位置 100% 正确。 |
| nested-inline.html | strong/em/a/span 混合嵌套。 | 跨 inline 元素时不破坏 DOM。 |
| punctuation.html | 标点、大小写、连字符、缩写。 | token 边界正确。 |
| skip-zones.html | code/pre/input/textarea/contenteditable。 | 禁区不高亮。 |
| large-static-10k.html | 中型静态页面。 | 正确性 + 初步性能。 |
| large-static-100k.html | 大型静态页面。 | scan/wrap 性能预算。 |
| large-static-1m.html | 超大页面压力测试。 | 降级策略、分片、首屏优先。 |
| dynamic-spa.html | setTimeout、appendChild、路由切换。 | MutationObserver 增量高亮。 |
| infinite-scroll.html | 滚动触发新增内容。 | 滚动不卡顿，新内容被高亮。 |
| shadow-open.html | open shadow DOM。 | 可选支持，至少不崩溃。 |
| iframe-same-origin.html | 同源 iframe。 | 可选支持，明确策略。 |
| hostile-css.html | 页面 CSS 污染。 | 高亮和 popup 样式不被破坏。 |
| mutation-heavy.html | 高频 DOM mutation。 | debounce 正确，不卡死。 |
| long-page-scroll.html | 长页面滚动。 | RAF/LoAF 指标达标。 |

## 8.3 expected.json 格式

```
{
  "caseId": "basic-article",
  "expectedHighlights": [
    {
      "word": "resilient",
      "occurrenceId": "p1-token-8",
      "text": "resilient"
    }
  ],
  "mustNotHighlight": [
    {
      "container": "code",
      "word": "context"
    }
  ]
}
```

测试页面生成器应该同时生成 HTML 与 expected.json。HTML 内可以包含 data-case-id 和 data-occurrence-id，方便诊断系统把 actual span 与 ground truth 对齐。

## 8.4 失败 artifacts

```
reports/basic-article/
  expected.json
  actual-highlights.json
  diagnostics.json
  diff.json
  screenshot.png
  trace.zip
  console.log
  backend-requests.json
```

# 9. Agent 自主开发闭环

## 9.1 命令设计

```
pnpm build:extension
pnpm test:unit
pnpm test:e2e
pnpm bench
pnpm bench --case large-static-100k
pnpm bench:compare reports/baseline.json reports/current.json
```

## 9.2 Agent 读取失败摘要

```
FAIL large-static-100k
Correctness:
  expected: 3021
  actual:   3021
  missing:  0
  false+:   0
Performance:
  initialScanMs: 912.4  budget: 600.0
  maxLoafMs:     128.2  budget: 100.0
  scrollRafP95:  31.7   budget: 24.0
Likely cause:
  scan phase dominates; textNodesVisited=104233; viewportOnly=false.
Artifacts:
  reports/large-static-100k/current.json
  reports/large-static-100k/trace.zip
  reports/large-static-100k/screenshot.png
```

这个摘要的目的不是给人看得漂亮，而是让 Agent 能马上判断下一步：如果 correctness fail，先看 diff；如果 performance fail，先看 topPhases；如果 hover fail，先看 backend request log 和 popup DOM；如果稳定性 fail，先看 console.log 和 unhandled rejection。

## 9.3 Agent 诊断流程

```
if missing > 0:
  inspect diff.missing
  if reasonHint == "token-boundary": fix tokenizer or match boundary
  if reasonHint == "dom-skip": fix skip policy or traversal
  if reasonHint == "async-not-ready": fix readiness signal
else if falsePositive > 0:
  inspect actualText and expected token
  fix substring matching or normalization
else if wrongContainer > 0:
  expand skip-zone rules and add regression fixture
else if initialScanMs > budget:
  inspect topPhases
  add chunking / viewport-first / TreeWalker pruning
else if scrollRafP95 > budget:
  inspect mutation cadence and lazy highlighter
  throttle scroll-related scanning
else if hover fails:
  inspect provider request log, auth state, popup DOM
  fix message route or provider adapter
```

## 9.4 CI 流水线建议

| 阶段 | 命令 | 失败处理 |
| --- | --- | --- |
| PR 快速检查 | pnpm lint && pnpm test:unit | 阻塞合并。 |
| PR E2E | pnpm build:extension && pnpm test:e2e | 阻塞合并，上传 trace 与 screenshot。 |
| Nightly benchmark | pnpm bench --runs 5 | 生成趋势报告，不一定阻塞。 |
| Release gate | pnpm bench:compare main current | 超过回归阈值阻塞发布。 |
| Provider contract | pnpm test:provider | 第三方 provider adapter 必须独立通过。 |

## 9.5 Agent 可读 README 片段

仓库根目录应提供 AGENTS.md 或 CONTRIBUTING_AGENT.md，明确告诉 Agent 如何构建、运行、看报告和定位问题。

```
# Agent workflow
1. Run `pnpm build:extension`.
2. Run `pnpm test:e2e --reporter=line`.
3. If correctness fails, open `reports/<case>/diff.json` first.
4. If performance fails, open `reports/<case>/current.json` and inspect `topPhases`.
5. Re-run only the failing case with `pnpm bench --case <caseId>`.
6. Do not update budgets unless the benchmark owner explicitly asks.
7. Add a regression fixture for every correctness bug fixed.
```

# 10. 安全、隐私与开源策略

## 10.1 隐私默认值

- 默认不上传网页全文。

- 默认只在 hover 时发送当前单词；是否发送上下文句子由用户配置。

- 词单只用于本地高亮，不把当前网页所有 token 上传给后端。

- 第三方 provider key 不内置在仓库，也不写入测试报告。

- benchmark 数据不包含用户真实网页内容，只使用本地 synthetic corpus。

- popup 中展示来源 source，用户可知道查词来自哪个 provider。

## 10.2 开源仓库策略

| 主题 | 建议 |
| --- | --- |
| License | 已选用 `AGPL-3.0-only`，与 LumoraLingo 主应用一致。详见 [LICENSE](LICENSE)。 |
| Provider 生态 | 用 packages/provider-* 拆分，社区可贡献 adapter。 |
| 安全边界 | 不执行远程 JS；自定义能力走声明式 HTTP mapping。 |
| 隐私文档 | README 明确说明何时请求后端、发送哪些字段、如何关闭上下文发送。 |
| 测试数据 | mock backend 与 synthetic pages 完全开源，便于复现实验。 |
| Benchmark 公信力 | 报告 schema、运行命令、基线环境、预算阈值公开。 |

## 10.3 权限最小化

插件应尽量少申请权限。页面注入、高亮和 activeTab 是基础；第三方词典 API、特定站点、YouTube 字幕等能力尽量在用户启用时再申请。权限变化要有 UI 解释，并在测试中覆盖“未授权、授权、撤销授权”的状态。

# 11. YouTube 字幕后续扩展路线

YouTube 字幕不要写进核心 highlighter，而要抽象为 TextSourceAdapter。普通 DOM 网页和视频字幕只是不同文本来源。

```
interface TextSourceAdapter {
  id: string;
  canHandle(location: Location): boolean;
  observe(callback: (segments: TextSegment[]) => void): Unsubscribe;
  highlight(segmentId: string, ranges: MatchRange[]): void;
}
```

| Adapter | 职责 | Benchmark 方式 |
| --- | --- | --- |
| DOMTextSourceAdapter | 普通网页 TreeWalker 扫描文本节点。 | 本地 HTML cases。 |
| YouTubeCaptionAdapter | 监听字幕 DOM 或字幕数据变化，按 segment 高亮。 | 本地 mock video/caption 页面，固定时间轴。 |
| Future PDF/Reader Adapter | 读取阅读器 DOM 或文本层。 | 本地 PDF viewer fixture。 |

YouTube 阶段的测试仍然沿用同一套思路：mock caption 页面生成固定字幕和 expected.json，Playwright 控制播放时间或直接驱动 caption segment，断言当前字幕高亮、hover 查词、字幕切换后旧 popup 关闭。

# 12. 分阶段路线图

## 12.1 第一阶段：可验证 MVP 闭环

| 任务 | 产物 | 验收标准 |
| --- | --- | --- |
| MV3 extension skeleton | apps/extension 可加载。 | Playwright 能拿到 extensionId。 |
| mock backend | /wordbook、/lookup、请求日志。 | E2E 可断言 auth header。 |
| bench-site | basic、punctuation、skip-zones、large-static。 | 每页有 expected.json。 |
| span 高亮 | content script 高亮网页单词。 | basic correctness 100%。 |
| diagnostics | __owh_diagnostics__ 节点。 | Agent 可读 matches/timing/errors。 |
| hover popup | 查词浮层。 | mock lookup 内容正确。 |
| bench report | JSON + human summary。 | 失败时给 reasonHint。 |

## 12.2 第二阶段：性能与动态页面

- viewport-first scanning。

- requestIdleCallback / chunked traversal。

- MutationObserver 增量高亮。

- lookup cache 与 abort previous request。

- popup Shadow DOM 样式隔离。

- benchmark regression gate。

## 12.3 第三阶段：生态与产品化

- provider SDK 与多个 provider adapter。

- options page 支持多后端、多词典、自定义 HTTP provider。

- 认证流程与 token refresh。

- 开源文档、隐私文档、贡献指南。

- CI benchmark dashboard。

- YouTube caption adapter。

# 13. 风险清单与应对

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| 复杂网页 DOM 被破坏 | 页面布局错乱或交互异常。 | span 包裹前做 DOM operation plan；对禁区和特殊标签严格跳过；失败 case 固化成 fixture。 |
| 大页面卡顿 | 用户滚动和输入体验下降。 | 首屏优先、分片扫描、可见区域懒加载、LoAF/RAF 预算。 |
| 动态 SPA 漏高亮 | 功能不稳定。 | MutationObserver + debounce + 增量扫描；动态页面专门 benchmark。 |
| 第三方 API 不稳定 | hover 查询失败。 | provider adapter 超时、重试、缓存、错误 UI；mock contract test。 |
| 认证信息泄漏 | 安全事故。 | service worker 代理请求，storage.session 保存短 token，报告脱敏。 |
| MV3 service worker 生命周期 | 缓存和状态丢失。 | 不依赖全局变量，关键状态持久化，测试覆盖 restart 场景。 |
| Benchmark 不稳定 | Agent 误判优化方向。 | 本地 deterministic pages，多次运行取 median，区分 no-extension baseline。 |
| 开源贡献质量参差 | 回归 bug 增加。 | CI gate、provider contract、AGENTS.md、每个 bug 加 fixture。 |

# 14. 参考资料

[R1] Chrome Extensions - Content scripts - content script 的 isolated world、DOM 访问与消息边界。

[R2] Chrome Extensions - Declare permissions - permissions、host_permissions、optional permissions。

[R3] Chrome Extensions - Cross-origin network requests - content script 与 extension context 的跨域请求差异。

[R4] Chrome Extensions - Manifest V3 / Remote hosted code - MV3 不再允许执行远程托管代码。

[R5] Chrome Extensions - Extension service worker lifecycle - MV3 service worker 生命周期与持久化建议。

[R6] Chrome Extensions - chrome.storage API - storage.local/sync/session 与 access level。

[R7] Microsoft Edge Extensions - Manifest V3 overview - Edge 对 MV3 的说明与 Chromium 关系。

[R8] Playwright - Chrome extensions - 使用 Playwright 加载和测试 Chrome extensions。

[R9] MDN - CSS Custom Highlight API - 不改 DOM 的 Range 高亮能力与兼容性说明。

[R10] MDN - PerformanceObserver - 浏览器性能事件观察接口。

[R11] Chrome Web Platform - Long Animation Frames API - LoAF 用于检测长动画帧和滚动/交互卡顿。

[R12] Chrome DevTools Protocol - 用于 instrument、inspect、debug 和 profile Chromium/Chrome/Blink。

# 附录 A：最小可执行任务拆分

| 编号 | 任务 | 说明 | 可验证输出 |
| --- | --- | --- | --- |
| A1 | 初始化 monorepo | pnpm workspace + apps/packages 目录。 | pnpm -r build 可运行。 |
| A2 | 搭建 mock backend | 返回固定词单和查词结果。 | backend-requests.json 可读。 |
| A3 | 生成 basic 测试页 | HTML + expected.json。 | expectedHighlights 不为空。 |
| A4 | 构建 MV3 skeleton | manifest、service worker、content script。 | Playwright 成功加载 extensionId。 |
| A5 | 词单拉取 | service worker 调用 mock /wordbook。 | 请求头与 revision 被记录。 |
| A6 | 高亮基础词 | content script 插入 span。 | DOM span 数量等于 expected。 |
| A7 | 诊断节点 | 输出 matches/timing/errors。 | readDiagnostics 返回 JSON。 |
| A8 | hover 查词 | popup 展示 mock result。 | popup 可见，包含翻译。 |
| A9 | 禁区规则 | skip-zones case。 | wrongContainer 为 0。 |
| A10 | 大页面 benchmark | large-static-100k。 | 输出 scanMs/wrapMs/LoAF。 |
| A11 | 失败 hint | report 中 topPhases 与 reasonHint。 | Agent 能据此定位下一步。 |

# 附录 B：核心测试用例样例

```
test("basic article highlights exactly expected words", async ({ context }) => {
  const page = await context.newPage();
  const expected = await loadExpected("basic-article");
  await page.goto("http://127.0.0.1:4173/cases/basic-article.html");
  const diag = await readDiagnostics(page);
  const actual = await page.locator("[data-owh-word]").evaluateAll(nodes =>
    nodes.map(n => ({
      word: n.getAttribute("data-owh-word"),
      occurrenceId: n.getAttribute("data-owh-occurrence"),
      text: n.textContent
    }))
  );
  expect(diag.errors).toEqual([]);
  expect(compareHighlights(expected, actual)).toEqual({
    missing: [],
    falsePositive: [],
    wrongText: []
  });
});
```

# 附录 C：建议的 Definition of Done

- 任何新高亮规则必须有 core-highlighter 单元测试。

- 任何修复过的页面 bug 必须固化为 bench-site case。

- 任何新增 provider 必须有 mock contract test，不得依赖真实 API 密钥。

- 任何性能优化必须有 benchmark 前后对比报告。

- 任何新增权限必须有说明文档和 options UI 中的用户解释。

- 任何会上传上下文的功能必须有隐私开关，并在文档中说明发送字段。

- release 前必须通过 E2E correctness、hover、认证、动态内容和大页面 benchmark gate。

> 最终建议：这份方案建议先把“Agent 能证明功能是否正确、性能是否退化”的基础设施做扎实。只要 diagnostics、expected、diff、perf、trace 都是机器可读的，Agent 就能在开发过程中不断运行、观察、定位和优化，而不是靠人工主观检查。

# 修订记录

v0.1.1（2026-06-25）：补充 V0.1 范围决策，包括英文分词边界、站点启用策略、diagnostics 开关、性能预算策略、Options/popup 第一版视觉边界与验收标准。
