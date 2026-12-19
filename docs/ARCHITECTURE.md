# Architecture & Protocol Specification (`gemini-bridge`)

## 1. 数据流架构（单向只读）

```text
[Chrome: gemini.google.com]
   │  (1) content.js: MutationObserver (只读 DOM 提取)
   ▼
[Chrome Service Worker: background.js]
   │  (2) HTTP POST http://127.0.0.1:47831/api/sync (Header: X-Bridge-Token)
   ▼
[Local Daemon: server/bridge-daemon.mjs]
   │  (3) 内存 LRU 缓存 + 磁盘 JSON 快照 (D:\AntiGravity Project\Gemini_Bridge_Env\data\sessions\)
   ▼
[MCP Server: server/mcp-server.mjs (stdio JSON-RPC 2.0)]
   │  (4) Antigravity 调用只读工具读取思考过程与结论
   ▼
[Antigravity Agent]
```

> **设计原则**：即便 `bridge-daemon.mjs` 暂时未启动或刚重启，`mcp-server.mjs` 在 HTTP 请求失败时仍会自动降级为只读扫描 `GEMINI_BRIDGE_DATA_DIR\sessions\*.json`（并在返回字段 `source` 中明确标出 `daemon` 或 `disk-fallback`），提升日常可用性。

---

## 2. HTTP 本地接口契约 (`bridge-daemon.mjs`)

所有写/读业务接口均要求请求头 `X-Bridge-Token: <GEMINI_BRIDGE_TOKEN>`（`/health` 仅返回状态摘要，不返回对话内容）。

| Method | Path | Auth | 说明 |
| --- | --- | --- | --- |
| `GET` | `/health` | 无 | 返回 `{ ok, sessionsCount, uptimeSec, host, port }` |
| `POST` | `/api/sync` | 必须 | 接收扩展推送的会话快照并更新 LRU 缓存与磁盘文件 |
| `GET` | `/api/sessions` | 必须 | 返回按 `updatedAt` 倒序排列的会话摘要列表 |
| `GET` | `/api/sessions/latest` | 必须 | 返回最近更新的完整会话对象 |
| `GET` | `/api/sessions/:id` | 必须 | 按 `sessionId` 返回指定会话完整对象 |

### `/api/sync` 请求体结构
```json
{
  "sessionId": "abc123def456",
  "title": "架构讨论",
  "url": "https://gemini.google.com/app/abc123def456",
  "isGenerating": false,
  "turns": [
    {
      "role": "exchange",
      "prompt": "用户提问内容",
      "thinking": "Gemini Thinking Process 文本（若存在）",
      "answer": "Gemini 最终回答 Markdown/纯文本",
      "updatedAt": "2026-12-18T15:00:00.000Z"
    }
  ]
}
```

---

## 3. MCP 工具列表 (`mcp-server.mjs`)

通过 `stdin`/`stdout` 的换行分隔 JSON-RPC 2.0 协议暴露：

1. `gemini_bridge_status`：检查本地守护服务状态、数据源模式（`daemon` / `disk-fallback`）及已同步会话数量。
2. `list_gemini_sessions`：列出当前所有已同步的 Gemini 标签页/会话（含 `sessionId`、`title`、`turnCount`、`isGenerating`、`updatedAt`）。
3. `get_latest_gemini_response`：读取最新一轮的 `prompt`、`thinking`、`answer` 与 `isGenerating` 状态（支持可选 `sessionId`）。
4. `get_gemini_conversation`：读取指定会话最近 `N` 轮完整上下文（默认 `turns=5`，支持可选 `sessionId`）。
5. `wait_for_gemini_done`：当 `isGenerating === true` 时轮询等待生成结束（`timeoutSec` 默认 30，上限 120），返回完成后最新一轮结果。

---

## 4. Chrome 扩展 DOM 选择器维护说明 (`extension/content.js`)

由于 Google 会不定期更新 `gemini.google.com` 的 Web Components（如 `user-query`、`model-response`、`model-thoughts` 等）与类名，`content.js` 采用**多选择器回退栈 + 启发式文本提取**，所有选择器均集中定义在 `content.js` 顶部的 `SELECTORS` 常量中：

- **对话轮次容器**：优先匹配 `conversation-container`、`[data-test-id="conversation-turn"]`，并兼容按序配对 `user-query` 与 `model-response`。
- **思考过程（Thinking）**：优先匹配 `model-thoughts`、`[data-test-id*="thought"]`、`.thoughts-container`、`expansion-panel` 等语义化容器；若面板处于折叠状态且 DOM 中已有隐藏文本则直接通过 `textContent` 提取，绝不通过脚本自动点击展开按钮以外的高危交互。
- **生成中状态（isGenerating）**：仅通过观察停止生成按钮（`button[aria-label*="Stop"]` / `mat-icon[fonticon="stop"]` / 中文 `停止` 提示）或流式加载指示器判断，**绝不点击按钮**。

> **维护约定**：后续实际在 Chrome 中调试 `gemini.google.com` 时，如遇某版本页面结构变化导致提取为空，请只修改 `SELECTORS` 配置并把实测有效的 DOM 结构特征记录到本节及 `AGENTS.md`。
