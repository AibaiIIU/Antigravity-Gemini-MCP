# 🌉 Antigravity-Gemini-MCP (v0.2.1)

**[English](README.md) | [简体中文](README_ZH.md)**

在严格保持对 `gemini.google.com` **只读零风控**前提下，打通 **网页版 Gemini ↔ 本地 Google Antigravity 双向协同**的零依赖桥接工具。由 Chrome/Edge **Manifest V3** 扩展、仅监听回环地址的纯 **Node.js** 守护服务、**Edge Native Messaging** 进网页自启动宿主、本地成果回传箱（Outbox）与 **stdio MCP Server** 组成。

---

## ✨ 核心特性 (v0.2.1)

1. **严格只读 & 零风险合规**
   - 扩展仅通过 `MutationObserver` 只读监听 `gemini.google.com` 已经渲染出的对话 DOM。
   - **严禁**自动填词、模拟点击发送、新建/删除对话、高频轮询私有接口或干预任何页面交互/风控验证。
   - 纯本地数据流：`浏览器扩展 ↔ 127.0.0.1 本地服务 ↔ 本地 JSON 快照 ↔ Antigravity MCP`，不向任何第三方服务器发送数据或遥测信息。

2. **兼容 Edge 与 Chrome（Chromium Manifest V3）**
   - 严格遵循最小权限原则：仅申请 `storage` 与 `nativeMessaging`（仅用于按需静默拉起本地回环服务）权限。
   - 自动采集用户提问（`prompt`）、思考过程块（`thinking` / `model-thoughts`）、最终回答（`answer`）及生成状态（`isGenerating`）。
   - 内置防抖与断线自动唤醒重试机制。

3. **Edge Native Messaging 进网页自启动（WMI 脱离进程树）**
   - 打开 `https://gemini.google.com` 时，扩展自动向本地注册的 `com.antigravity.gemini_bridge` 发送 `{ action: "ensure_daemon" }` 预热拉起服务。
   - 底层通过 **WMI `Win32_Process.Create`**（`ShowWindow = 0`）无黑框静默启动，彻底脱离浏览器宿主与 Windows Job Object，保证原生消息调用结束后守护进程持续常驻。
   - 提供 `scripts/register_native_host.ps1`，可自动识别 Edge 中已加载的扩展 ID 并写入唯一用户级 `HKCU` 注册表项（支持通过 `uninstall.ps1` 一键清除）。

4. **零 npm 依赖 & 本地回环安全加固**
   - 服务端纯使用 Node.js 内置模块（`http`、`crypto`、`fs`、`path`、`readline`、`child_process`）。
   - `server/config.mjs` 内置代码级校验：一旦检测到绑定 `0.0.0.0` 或公网地址立即拒绝启动。
   - 除 `/health` 健康检查外，所有接口强制通过 `crypto.timingSafeEqual` 校验 `X-Bridge-Token` 请求头。
   - 最小化 CORS 白名单（仅允许 `chrome-extension://*` 与 `https://gemini.google.com`），限制单请求体 `4 MB`，按 LRU 管理会话与轮数上限。

5. **7 个 MCP 工具、本地成果回传箱（Outbox）与离线回退**
   - **只读读取（`Gemini → Antigravity`）**：`gemini_bridge_status`、`list_gemini_sessions`、`get_latest_gemini_response`、`get_gemini_conversation`、`wait_for_gemini_done`。
   - **安全成果回传（`Antigravity → Gemini`，方案 A）**：`push_feedback_for_gemini`、`list_gemini_outbox`。支持将结构化 Markdown 正文及本地新建的图片/文件附件推送至 `data/outbox/`（强制拦截 `.env`、私钥与凭证文件）。
   - Edge 扩展同时提供**工具栏弹窗**与**页面内 Shadow DOM 悬浮胶囊与实时通知抽屉（`extension/overlay.js`）**，隔离挂载于 `document.documentElement`（零干扰 Gemini 页面 DOM），支持未读数字角标、新成果自动浮出提示条、缩略图预览、**一键复制正文**、**复制图片（PNG 剪贴板）**、**复制文件/批量复制附件（Windows `CF_HDROP`，回 Gemini 按 `Ctrl+V` 直接粘贴）**、**资源管理器定位**及弹窗显隐开关。
   - 即使守护进程临时离线，`mcp-server.mjs` 也会自动回退读写本地 D 盘快照。
   - 运行日志统一滚动写入 `logs/runtime.log`（`5 MB × 3` 份备份）。

---

## 📁 目录结构

```text
gemini-bridge/
├── AGENTS.md                       # 项目工程规范、隔离与安全边界
├── LICENSE                         # MIT 开源协议
├── README.md                       # 英文说明文档
├── README_ZH.md                    # 简体中文说明文档（本文档）
├── mcp_config.json                 # Antigravity MCP 配置模板
├── .env.example                    # 环境变量模板（本地复制为 .env）
├── .gitignore
├── docs/
│   └── ARCHITECTURE.md             # 架构设计、协议契约与 DOM 选择器维护说明
├── extension/                      # Chrome / Edge Manifest V3 扩展（只读采集）
│   ├── manifest.json
│   ├── background.js
│   ├── content.js
│   ├── overlay.js
│   ├── popup.html
│   └── popup.js
├── server/                         # 纯 Node.js 回环守护服务、Native Host 与 MCP Server
│   ├── config.mjs
│   ├── logger.mjs
│   ├── store.mjs
│   ├── bridge-daemon.mjs
│   ├── native-host.mjs
│   └── mcp-server.mjs
├── scripts/
│   ├── start_daemon.bat            # 手动启动守护服务脚本
│   ├── register_native_host.ps1    # 注册 Edge Native Messaging 宿主脚本
│   └── smoke_test.mjs              # 端到端冒烟测试
└── logs/
    └── .gitkeep                    # 运行日志目录（日志文件已加入 .gitignore）
```

---

## 🚀 快速上手（4 步完成连接）

### 1. 配置本地 `.env`
将 `.env.example` 复制为 `.env`，填入自定义随机令牌：
```text
GEMINI_BRIDGE_HOST=127.0.0.1
GEMINI_BRIDGE_PORT=47831
GEMINI_BRIDGE_TOKEN=<你的随机32位Token>
```
> **严禁提交 `.env` 或公开真实 Token。**

### 2. 加载 Edge / Chrome 扩展
1. 打开 `edge://extensions/`（或 `chrome://extensions/`），开启「开发人员模式 / 开发者模式」。
2. 点击「加载解压缩的扩展」，选择本项目的 `extension/` 目录。
3. 点击浏览器右上角扩展图标，填入 `.env` 中的 `GEMINI_BRIDGE_TOKEN`，保持「自动同步」开启并点击「保存配置」。

> **Edge 实用建议**：在「设置 → 系统和性能」中，将 `gemini.google.com` 加入**「永不使这些站点进入休眠状态」**，避免后台生成时标签页休眠中断同步。

### 3. 启动守护服务（手动或进网页自启）
- **手动启动**：双击运行 `scripts/start_daemon.bat`，默认监听 `http://127.0.0.1:47831`。
- **Edge 进网页自动拉起（推荐）**：如本地环境路径与 `D:\AntiGravity Project\Gemini_Bridge_Env\` 不同，请先调整 `scripts/register_native_host.ps1` 中的路径，运行一次完成注册，并在 `edge://extensions/` 刷新扩展。此后每次打开 `gemini.google.com` 都会无感拉起本地服务。

### 4. 接入 Antigravity MCP
将 `mcp_config.json` 中的 `"gemini-bridge"` 节点合并到 Antigravity 全局 MCP 配置（`~/.gemini/config/mcp_config.json`）。Antigravity 会自动热加载全部 5 个只读工具。

---

## 🛠️ MCP 工具与使用样例

| 工具名 | 功能说明 | 在 Antigravity 中的自然语言样例 |
| --- | --- | --- |
| `gemini_bridge_status` | 检查守护服务在线状态与缓存会话数（离线自动回退读盘） | 「检查一下 gemini-bridge 是否在线」 |
| `list_gemini_sessions` | 列出已同步会话的标题、轮数与状态 | 「列出最近同步过来的 Gemini 会话」 |
| `get_latest_gemini_response` | 读取最新会话最后一轮的 `prompt`、`thinking` 与 `answer` | 「读取 Gemini 最新的思考过程和回答，按方案帮我搭代码」 |
| `get_gemini_conversation` | 按 `sessionId` 读取指定会话的完整多轮对话 | 「读取指定会话 `<id>` 的完整内容」 |
| `wait_for_gemini_done` | 轮询等待 `isGenerating` 变为 `false` 后返回最终结果 | 「网页里的 Gemini 还在生成，等它写完后总结给我」 |
| `push_feedback_for_gemini` | 将 Antigravity 成果摘要与新建图片/文件附件推送至本地回传箱 | 「把测试结果和生成的图表推送到 Gemini 回传箱」 |
| `list_gemini_outbox` | 列出本地回传箱中待发给 Gemini 的成果条目 | 「看看 Gemini 回传箱里有哪些未读条目」 |

---

## 🧪 运行冒烟测试

验证回环地址安全拦截、无令牌 `401` 拒绝、会话落盘持久化、MCP JSON-RPC `stdio` 纯净度及目录洁净度：

```bat
node scripts\smoke_test.mjs
```

预期输出：`ALL SMOKE TESTS PASSED.`

---

## 🔒 安全与合规边界

- **严格只读**：扩展不对 `gemini.google.com` 进行任何 DOM 篡改、自动填词或模拟点击。
- **仅监听回环地址**：`config.mjs` 强制校验仅允许绑定 `127.0.0.1` 或 `localhost`。
- **零硬编码凭证**：`.env` 与 `logs/*.log*` 均已纳入 `.gitignore`。
- **MCP 通道纯净**：`server/mcp-server.mjs` 严禁向 `stdout` 输出任何非 JSON-RPC 文本。

---

## 📄 开源协议

基于 [MIT License](LICENSE) 开源。
