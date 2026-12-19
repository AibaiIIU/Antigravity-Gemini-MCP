# Project Engineering Rules & Boundaries (`gemini-bridge`)

本项目（`D:\AntiGravity Project\gemini-bridge\`）是将浏览器端 `gemini.google.com` 的用户对话与思考过程（Thinking Process）安全、只读、实时同步给本地 Antigravity 的桥接工具（方案一：Chrome 扩展 + 本地守护服务 + MCP Server）。

本规则文档综合本工作区各项目（`video-workflow`、`quant_bot_v2`、`Document Reading`、`AibaiIIU_Pet`）最高工程标准与 Google 服务条款安全边界制定，所有后续开发与运行必须严格遵守：

---

## 1. 零 C 盘写入铁律与 D 盘环境隔离
- **统一环境入口**：运行任何 Node.js 脚本、启动服务或执行测试，必须统一调用 `D:\AntiGravity Project\Gemini_Bridge_Env\scripts\run_node.bat`（或在 PowerShell 中点源加载 `D:\AntiGravity Project\Gemini_Bridge_Env\scripts\activate_env.ps1`）。**严禁**在项目源码目录下生成 `.venv/` 或非必要的 `node_modules/`。
- **零 C 盘写入与无痕规范**：严禁向 `C:` 盘安装软件、修改系统/用户 `PATH`、产生 `C:` 盘缓存或擅自写入注册表。所有缓存、临时文件与本地会话快照必须锁定在 `D:\AntiGravity Project\Gemini_Bridge_Env\` 对应子目录（`TEMP`、`TMP`、`NPM_CONFIG_CACHE`、`XDG_CACHE_HOME`、`GEMINI_BRIDGE_DATA_DIR`）。
  - **已授权豁免项（唯一注册表项）**：为实现打开 `gemini.google.com` 时通过 Edge Native Messaging 自动静默拉起本地守护服务，经用户明确确认，允许写入唯一的用户级注册表项 `HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.antigravity.gemini_bridge`，指向 `D:\AntiGravity Project\Gemini_Bridge_Env\native-messaging\com.antigravity.gemini_bridge.json`，且已同步支持通过 `uninstall.ps1` 一键清除。
- **跨项目优先复用已有工具**：需要新增运行时或 CLI 工具时，必须优先检索并直接复用 `D:\AntiGravity Project\*_Env` 已有工具，避免重复下载安装：
  - Node.js v22 LTS：`D:\AntiGravity Project\AibaiIIU_Pet_Env\nodejs\node.exe`（本项目主力运行时，优先坚持零外部依赖、纯 Node 内置模块）
  - Python 3.11.9 便携运行时：`D:\AntiGravity Project\Zemax_Tutor_Env\python\py311\python.exe`
  - Python 3.13 与 `uv`：`D:\AntiGravity Project\Rush_For_Tickets_Env\bin\uv.exe`
- **依赖与工具同步登记**：新增或变更任何依赖、外部工具、端口、环境变量或持久化目录时，必须同步更新 `D:\AntiGravity Project\Gemini_Bridge_Env\环境与清理清单.md`（必要时同步 `uninstall.ps1`），确保随时可查并支持一键卸载。

## 2. 严禁硬编码凭证与本地接口安全
- **严禁硬编码凭证**：严禁在任何源码、文档、脚本或提交记录中硬编码 `GEMINI_BRIDGE_TOKEN` 或任何 API Key / Cookie / 密码。
- **配置文件隔离**：服务端端口、绑定地址、认证 Token 与容量上限必须通过项目根目录 `.env` 读取（参见 `.env.example`）；`.env` 已纳入 `.gitignore`，严禁提交至版本控制或回显真实 Token。
- **强制仅监听回环地址**：服务端代码在加载配置时必须执行代码级校验——仅允许绑定 `127.0.0.1` 或 `localhost`，一旦检测到 `0.0.0.0` 或公网绑定立即抛出异常并退出，杜绝局域网暴露。
- **接口鉴权与最小 CORS**：除健康检查 `/health` 外，所有数据同步与查询接口必须强制校验 `X-Bridge-Token` 请求头；CORS `Access-Control-Allow-Origin` 仅允许 `chrome-extension://*` 与 `https://gemini.google.com`（本地工具调用不依赖浏览器 CORS）。

## 3. 严格只读与合规红线（方案一核心边界）
- **对 `gemini.google.com` 严格只读**：Chrome 扩展只允许监听页面 DOM 变化、解析用户与 Gemini 已经渲染出的提问、思考过程与回答。**严禁**加入自动填充输入框、模拟点击发送按钮、自动新建/删除对话、高频轮询接口或尝试绕过人机验证（CAPTCHA）/风控的任何逻辑，以免违反 Google 服务条款或触发账号安全锁。
- **扩展最小权限原则**：`extension/manifest.json` 仅允许申请 `storage`、`nativeMessaging`（仅用于向本地注册的 `com.antigravity.gemini_bridge` 发送 `ensure_daemon` 指令以按需拉起回环守护服务）权限及 `https://gemini.google.com/*`、`http://127.0.0.1:47831/*`（或配置的本地回环端口）站点权限，严禁使用 `<all_urls>`、`tabs`（除非明确有刚需且经用户确认）、`cookies`、`webRequestBlocking` 等高危权限。
- **纯本地数据流**：所有对话内容仅在「Chrome 扩展 ↔ `127.0.0.1` 本地服务 ↔ `Gemini_Bridge_Env\data\` ↔ Antigravity MCP」之间流转，严禁向任何第三方服务器发送任何数据或遥测信息。

## 4. 低内存占用、只读快照与双向回传箱（Outbox）安全边界
- **会话与轮数硬上限**：内存缓存与磁盘持久化必须受 `GEMINI_BRIDGE_MAX_SESSIONS`（默认 `20`）和 `GEMINI_BRIDGE_MAX_TURNS_PER_SESSION`（默认 `50`）约束，超出上限自动按 LRU 淘汰最旧记录；单个请求体大小受限（默认 `4MB`），防止超长对话或异常载荷撑爆内存。
- **MCP 查询与回传边界**：`server/mcp-server.mjs` 读取类工具必须为严格只读，不得修改或破坏扩展同步来的原始快照内容；新增回传类工具（`push_feedback_for_gemini` / `list_gemini_outbox`）仅允许写入本地 `data/outbox/` 目录（上限 `20` 条，每条最多 `12` 个附件、单文件 `20MB`），强制拦截 `.env`、私钥与凭证文件，且绝不自动写入或提交 `gemini.google.com` 网页。

## 5. 精简终端输出、MCP stdio 纯净与滚动日志
- **MCP stdio 通道纯净铁律**：`server/mcp-server.mjs` 通过标准输入输出（`stdin`/`stdout`）与 Antigravity 通信，**严禁**向 `stdout` 打印任何非 JSON-RPC 2.0 报文（包括 `console.log`、启动 banner、调试信息）；异常与诊断一律写入日志文件（必要时仅写最小化错误到 `stderr`）。
- **精简终端输出**：`bridge-daemon.mjs` 与各类 CLI/测试脚本的终端输出仅保留清晰的步骤进度与状态摘要。
- **滚动日志规范**：所有详细运行日志、DOM 同步摘要、鉴权拦截与完整异常堆栈统一写入 `logs/runtime.log`（滚动策略：单文件上限 `5MB`，保留 `3` 份备份 `runtime.log.1`~`runtime.log.3`）。

## 6. 持续沉淀规则与改动后必验
- 每次修复 `gemini.google.com` 前端 DOM 改版适配坑点、新增 MCP 工具或接收用户新规则后，必须同步更新本文件（`AGENTS.md`）与 `docs/ARCHITECTURE.md` 中的选择器说明。
- 每次修改 `server/` 或 `extension/` 核心逻辑后，必须运行 `D:\AntiGravity Project\Gemini_Bridge_Env\scripts\run_node.bat "D:\AntiGravity Project\gemini-bridge\scripts\smoke_test.mjs"` 验证鉴权、本地同步、MCP JSON-RPC 通信与滚动日志均正常通过。
