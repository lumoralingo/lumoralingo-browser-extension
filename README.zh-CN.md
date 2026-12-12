<img src="apps/extension/src/icons/icon-128.png" alt="" width="64" align="right">

# LumoraLingo 浏览器扩展

[English](README.md)

**沉浸于你喜欢的内容，**_自然而然地掌握英语。_

> 这款扩展把 [LumoraLingo](https://github.com/lumoralingo/lumoralingo) 的学习体验从书籍和播客延伸到浏览器。读文章、看视频时，遇到生词也不用切换页面。

在网页和 YouTube 字幕中结合语境查询英语单词和短语，跨设备同步收藏的词汇。

**无需登录、配置 API 密钥或搭建服务器即可开始使用。** 扩展默认使用 Free Dictionary 在线查词。你可以在浏览器本地保存和高亮生词，也可以登录后在 LumoraLingo 的学习记录中复习。

| ![选中「detour」并点击放大镜，展开「深度讲解」，查看它在这句话里为什么是「绕道」的意思。](docs/examples/zh-CN/lookup.svg)<br>结合上下文查看中文讲解 | ![按住 Ctrl 双击「improvise」将它加入生词本。这个词立即高亮，在另一篇文章里也会高亮显示。](docs/examples/zh-CN/wordbook.svg)<br>按住 Ctrl 双击，保存并高亮生词 |
| :---: | :---: |
| ![将鼠标停在「change of plans」上，查看英文短释义「a switch to another plan」。连按两次 Ctrl，显示三处短释义。](docs/examples/zh-CN/word-wise.svg)<br>**用 Word Wise 查看英文短释义** | ![将鼠标停在当前字幕上，视频暂停并显示「上一条」。查完上一条字幕中的「curious」后，视频继续播放。](docs/examples/zh-CN/captions.svg)<br>**在之前的 YouTube 字幕中查词** |

*演示使用「快速引导」中的示例文章、释义和模拟 YouTube 字幕。在实际网页上使用 [AI 讲解和 Word Wise](docs/guides/extension-setup.md#ai-explanations-and-word-wise) 需要先完成设置。*

## 设置指南

- **[导入词书](docs/guides/extension-setup.md#import-a-word-list)**，让正在学习的单词和短语在网页上自动高亮。未登录时，**新导入的词书会替换上一次导入的本地词书**。
- **[与 LumoraLingo 同步](#与-lumoralingo-同步)**，在不同设备上复习生词。你也可以连接自己搭建的服务器。
- **[设置 Word Wise](docs/guides/extension-setup.md#ai-explanations-and-word-wise)**：选择 LumoraLingo 账户或自定义 AI 服务商，并开启「发送句子语境」。将鼠标停在高亮词上即可查看简短的英文释义。连按两次 <kbd>Ctrl</kbd>（macOS 上用 <kbd>Command</kbd>）可显示当前屏幕内的所有短释义，按 <kbd>Esc</kbd> 隐藏。

## 安装

在桌面版 Chrome 或 Edge 中[从源码安装扩展（英文指南）](docs/guides/extension-setup.md)。

## 与 LumoraLingo 同步

未登录时导入的词书和保存的生词都会同步到**你连接的第一个账户**。

<details>
<summary><strong>自己搭建服务器？</strong>请先在服务器上启用扩展登录。</summary>

按照[自建服务器指南（英文）](https://github.com/lumoralingo/lumoralingo#run-your-own-server)安装 LumoraLingo。运行 `sudo lumora install` 完成安装后，复制 `Server address:` 后面的 HTTPS 地址。

服务器默认不允许浏览器扩展登录。打开 `chrome://extensions` 或 `edge://extensions`，找到 LumoraLingo 的扩展 ID。在服务器的 `/opt/lumoralingo/shared/.env` 中设置 `AUTH_EXTENSION_CLIENTS`，将示例中的 `EXTENSION_ID` 替换为实际的扩展 ID：

```dotenv
AUTH_EXTENSION_CLIENTS='{"lumoralingo-extension":["https://EXTENSION_ID.chromiumapp.org/oauth/callback"]}'
```

以「加载已解压的扩展程序」方式安装时，不同设备上的扩展 ID 可能不同。请保留已有条目，将每个受信任的扩展 ID 对应的回调地址添加到同一列表中。然后重新创建应用容器，使配置生效，再检查运行状态：

```sh
sudo lumora compose up -d --no-build --no-deps --force-recreate app
sudo lumora status
```

</details>

1. 在扩展中打开**设置 → 账户**。
2. 在 **LumoraLingo 网站地址**中填写完整的 HTTPS 地址。如果有端口号，请一并填入，例如 `https://learn.example.org:8443`。不要在末尾加上 `/api`。
3. 点击**前往网站登录**。在网站上确认登录的是你要同步的账户，再授权连接。

如果网站拒绝登录回调，请联系服务器管理员，核对此浏览器中的扩展 ID 是否与服务器配置一致。

## 隐私与网站权限

**为什么需要访问所有网站？** LumoraLingo 会读取网页及其内嵌框架中的文字，查找你保存的词。匹配在浏览器本地完成，无需上传整个网页。所有网站和 YouTube 字幕默认开启高亮。你可以在**设置 → 网站权限**中调整高亮范围，但这些开关**不会撤销浏览器授予扩展的访问权限**。

- **查词和短释义：** Free Dictionary 只会收到你查询的单词。其他已启用的服务会收到你选中的文本。「发送句子语境」默认开启，支持此功能的服务还会收到选区附近最多 280 个字符的文本。显示全部 Word Wise 短释义时，滚动页面可能会触发新的请求。
- **词汇同步：** 保存生词时，扩展可能会将词条、网页地址、标题和所在句子同步到你的账户。加载词书时，服务器可能会得知你正在访问哪个网站。
- **YouTube 学习时长：** 默认开启，仅在登录后上报。统计时长时，LumoraLingo 只会收到本地日期和有效播放时长，不会收到视频 ID、网址、标题或字幕。你可以在**设置 → 网站权限**中单独关闭此功能。

<details>
<summary>浏览器权限详情</summary>

[扩展清单](apps/extension/src/manifest.json)通过 `content_scripts.matches` 静态声明匹配 `http://*/*` 和 `https://*/*`，并设置了 `all_frames: true`。

</details>

有关数据共享、存储和保留期限的详细信息，请参阅[完整隐私说明（英文）](PRIVACY.md)。

## 许可证

除非另有说明，本扩展的源代码采用 [AGPL-3.0-only](LICENSE) 许可证。

第三方库、字体等资源适用各自的许可证。
