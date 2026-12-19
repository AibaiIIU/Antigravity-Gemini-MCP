# 🌉 Antigravity-Gemini-MCP (v0.2.1)

**[English](README.md) | [简体中文](README_ZH.md)**

A strict **read-only on `gemini.google.com`**, **zero-dependency** bidirectional bridge between `gemini.google.com` and **Google Antigravity** — built with a Chrome/Edge **Manifest V3** extension, a loopback-only **Node.js** daemon, **Edge Native Messaging** auto-start, a local **Feedback Outbox** (text + images + files), and a **stdio MCP Server**.

---

## ✨ Key Features (v0.2.1)

1. **Strict Read-Only & Account-Safe Compliance**
   - Observes only already-rendered DOM nodes on `gemini.google.com` via `MutationObserver`.
   - **Never** fills input boxes, clicks send buttons, creates/deletes chats, polls private APIs, or interferes with page interactions or anti-bot checks.
   - Pure local data flow: `Browser Extension ↔ 127.0.0.1 Daemon ↔ Local Snapshot JSON ↔ Antigravity MCP`. Zero telemetry or third-party servers.

2. **Chrome & Microsoft Edge (Chromium) MV3 Compatible**
   - Full Manifest V3 support using minimal permissions: `storage` and `nativeMessaging` (strictly for launching the local loopback daemon on demand).
   - Captures user prompts, Thinking Process blocks (`model-thoughts`), final answers, and generation state (`isGenerating`).
   - Built-in debounce and automatic retry when the local daemon wakes up.

3. **Edge Native Messaging Auto-Start (WMI Detached Process)**
   - Opening `https://gemini.google.com` automatically sends `{ action: "ensure_daemon" }` to the registered local Native Messaging host (`com.antigravity.gemini_bridge`).
   - Uses **WMI `Win32_Process.Create`** (`ShowWindow = 0`) so the daemon launches silently with zero console flash and **escapes Windows Job Objects** to stay alive after the browser finishes the native message call.
   - Includes `scripts/register_native_host.ps1` to auto-detect your unpacked Edge extension ID and register the single authorized `HKCU` host key (cleanly removable via `uninstall.ps1`).

4. **Zero npm Dependencies & Loopback Security**
   - Pure Node.js built-in modules (`http`, `crypto`, `fs`, `path`, `readline`, `child_process`).
   - Hard-coded loopback guard in `server/config.mjs`: refuses to start on `0.0.0.0` or any non-`127.0.0.1` / `localhost` host.
   - All endpoints except `/health` require constant-time `X-Bridge-Token` authentication (`crypto.timingSafeEqual`).
   - Minimal CORS allowlist (`chrome-extension://*` and `https://gemini.google.com`), 4 MB body cap, and LRU caps on sessions/turns.

5. **7 MCP Tools with Local Feedback Outbox & Offline Disk Fallback**
   - **Read-only sync (`Gemini → Antigravity`)**: `gemini_bridge_status`, `list_gemini_sessions`, `get_latest_gemini_response`, `get_gemini_conversation`, and `wait_for_gemini_done`.
   - **Safe feedback Outbox (`Antigravity → Gemini`, Option A)**: `push_feedback_for_gemini` and `list_gemini_outbox`. Pushes structured Markdown summaries plus local image/file attachments (with automatic blocking of `.env`, private keys, and credentials) to `data/outbox/`.
   - Edge extension provides both a **toolbar popup** and an **in-page Shadow DOM floating capsule (`extension/overlay.js`)** mounted on `document.documentElement` (zero interference with Gemini's DOM), featuring live unread toast notifications, Markdown preview, **Copy Text**, **Copy Image** (PNG clipboard), **Copy File(s)** (`CF_HDROP` Windows clipboard for `Ctrl+V`), **Reveal in Explorer**, and a popup toggle.
   - If the daemon is temporarily offline, `mcp-server.mjs` transparently falls back to local disk storage.
   - Rolling log file at `logs/runtime.log` (`5 MB × 3` backups).

---

## 📁 Project Structure

```text
gemini-bridge/
├── AGENTS.md                       # Engineering rules, isolation & security boundaries
├── LICENSE                         # MIT License
├── README.md                       # English documentation (this file)
├── README_ZH.md                    # Simplified Chinese documentation
├── mcp_config.json                 # Antigravity MCP configuration template
├── .env.example                    # Environment variable template (copy to .env)
├── .gitignore
├── docs/
│   └── ARCHITECTURE.md             # Architecture, protocol contract & DOM selectors
├── extension/                      # Chrome / Edge Manifest V3 extension (read-only)
│   ├── manifest.json
│   ├── background.js
│   ├── content.js
│   ├── overlay.js
│   ├── popup.html
│   └── popup.js
├── server/                         # Pure Node.js loopback daemon, Native Host & MCP Server
│   ├── config.mjs
│   ├── logger.mjs
│   ├── store.mjs
│   ├── bridge-daemon.mjs
│   ├── native-host.mjs
│   └── mcp-server.mjs
├── scripts/
│   ├── start_daemon.bat            # Manual daemon launcher
│   ├── register_native_host.ps1    # Register Edge Native Messaging host
│   └── smoke_test.mjs              # End-to-end smoke test suite
└── logs/
    └── .gitkeep                    # Runtime logs (ignored by git)
```

---

## 🚀 Quick Start (4 Steps)

### 1. Configure Local `.env`
Copy `.env.example` to `.env` and set a strong random token:
```text
GEMINI_BRIDGE_HOST=127.0.0.1
GEMINI_BRIDGE_PORT=47831
GEMINI_BRIDGE_TOKEN=<your-random-32-char-token>
```
> **Never commit `.env` or share your real token.**

### 2. Load the Extension in Edge / Chrome
1. Open `edge://extensions/` (or `chrome://extensions/`) and enable **Developer mode**.
2. Click **Load unpacked** and select the `extension/` folder.
3. Click the extension icon, paste the `GEMINI_BRIDGE_TOKEN` from `.env`, keep **Auto-sync** enabled, and click **Save**.

> **Tip for Edge users**: In **Settings → System and performance**, add `gemini.google.com` to **"Never put these sites to sleep"** so background generation syncs never pause.

### 3. Start the Daemon (Manual or Auto-Start)
- **Manual launch**: Run `scripts/start_daemon.bat` (listens on `http://127.0.0.1:47831`).
- **Auto-start on Edge (recommended)**: Adapt the paths in `scripts/register_native_host.ps1` if your Node/env directory differs from `D:\AntiGravity Project\Gemini_Bridge_Env\`, run it once, then reload the extension in `edge://extensions/`. Opening `gemini.google.com` will silently start the daemon in the background.

### 4. Connect to Antigravity MCP
Merge the `"gemini-bridge"` entry from `mcp_config.json` into your Antigravity global MCP configuration (`~/.gemini/config/mcp_config.json`). Antigravity will hot-load the 5 read-only tools automatically.

---

## 🛠️ MCP Tools Reference & Usage Examples

| Tool | Description | Example Prompt in Antigravity |
| --- | --- | --- |
| `gemini_bridge_status` | Check daemon health, endpoint, and cached session count (falls back to disk) | *"Check whether gemini-bridge is online."* |
| `list_gemini_sessions` | List all synced Gemini sessions with title, turn count, and status | *"List my recently synced Gemini sessions."* |
| `get_latest_gemini_response` | Read the latest turn (`prompt`, `thinking`, `answer`) from the newest session | *"Read Gemini's latest thinking process and answer, then scaffold the code."* |
| `get_gemini_conversation` | Retrieve full multi-turn history for a given `sessionId` | *"Load the full conversation for session `<id>`."* |
| `wait_for_gemini_done` | Poll until `isGenerating` becomes `false` and return the final response | *"Wait for Gemini in the browser to finish generating, then summarize it."* |
| `push_feedback_for_gemini` | Push Antigravity Markdown feedback + local image/file attachments into the Outbox | *"Send the test summary and generated chart to Gemini's outbox."* |
| `list_gemini_outbox` | List queued feedback items waiting to be copied/sent to Gemini | *"Show unread items in the Gemini outbox."* |

---

## 🧪 Smoke Test

Verify loopback security guards, token rejection (`401`), session persistence, MCP JSON-RPC `stdio` purity, and workspace cleanliness:

```bat
node scripts\smoke_test.mjs
```

Expected output: `ALL SMOKE TESTS PASSED.`

---

## 🔒 Security & Compliance Boundaries

- **Read-only on `gemini.google.com`**: No DOM mutation, no auto-typing, no synthetic clicks.
- **Loopback-only binding**: `config.mjs` throws immediately if `GEMINI_BRIDGE_HOST` is not `127.0.0.1` or `localhost`.
- **No hardcoded credentials**: `.env` and `logs/*.log*` are excluded via `.gitignore`.
- **Clean stdio channel**: `server/mcp-server.mjs` never writes non-JSON-RPC output to `stdout`.

---

## 📄 License

Licensed under the [MIT License](LICENSE).
