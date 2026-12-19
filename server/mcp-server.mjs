import http from 'node:http';
import readline from 'node:readline';
import { loadConfig } from './config.mjs';
import { createLogger } from './logger.mjs';
import { OutboxStore, readOutboxFromDisk } from './outbox.mjs';
import { readSessionsFromDisk } from './store.mjs';

const config = loadConfig();
const logger = createLogger({ logFile: config.logFile, component: 'mcp-server' });

// CRITICAL: Never write non-JSON-RPC text to stdout in MCP stdio mode.
function sendRpc(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function httpRequestJson(method, urlPath, bodyObj = undefined, timeoutMs = 2500) {
  return new Promise((resolve) => {
    const headers = config.token ? { 'X-Bridge-Token': config.token } : {};
    let bodyStr = '';
    if (bodyObj !== undefined) {
      bodyStr = JSON.stringify(bodyObj);
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(bodyStr);
    }

    const req = http.request(
      {
        hostname: config.host,
        port: config.port,
        path: urlPath,
        method,
        headers,
        timeout: timeoutMs
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          try {
            const parsed = raw ? JSON.parse(raw) : {};
            resolve({ reachable: true, statusCode: res.statusCode, data: parsed });
          } catch (err) {
            resolve({ reachable: true, statusCode: res.statusCode, error: err.message });
          }
        });
      }
    );
    req.on('error', (err) => resolve({ reachable: false, error: err.message }));
    req.on('timeout', () => {
      req.destroy();
      resolve({ reachable: false, error: 'timeout' });
    });
    if (bodyStr) {
      req.write(bodyStr);
    }
    req.end();
  });
}

function httpGetJson(urlPath, timeoutMs = 2000) {
  return httpRequestJson('GET', urlPath, undefined, timeoutMs);
}

function summarizeDiskSessions() {
  const list = readSessionsFromDisk(config.dataDir);
  return list.map((s) => {
    const turns = Array.isArray(s.turns) ? s.turns : [];
    const lastTurn = turns.length > 0 ? turns[turns.length - 1] : null;
    return {
      sessionId: s.sessionId,
      title: s.title,
      url: s.url,
      turnCount: turns.length,
      isGenerating: Boolean(s.isGenerating),
      latestHasThinking: Boolean(lastTurn && lastTurn.thinking),
      updatedAt: s.updatedAt
    };
  });
}

async function fetchStatus() {
  const health = await httpGetJson('/health');
  if (health.reachable && health.statusCode === 200 && health.data?.ok) {
    return {
      ok: true,
      daemonReachable: true,
      source: 'daemon',
      endpoint: `http://${config.host}:${config.port}`,
      sessionsCount: health.data.sessionsCount ?? 0,
      uptimeSec: health.data.uptimeSec ?? 0
    };
  }
  const diskSessions = summarizeDiskSessions();
  return {
    ok: true,
    daemonReachable: false,
    source: 'disk-fallback',
    endpoint: `http://${config.host}:${config.port}`,
    sessionsCount: diskSessions.length,
    latestSessionUpdatedAt: diskSessions[0]?.updatedAt || null,
    note: 'bridge-daemon is offline; returning read-only disk snapshots.'
  };
}

async function fetchSessionList() {
  const res = await httpGetJson('/api/sessions');
  if (res.reachable && res.statusCode === 200 && res.data?.ok) {
    return { ok: true, source: 'daemon', sessions: res.data.sessions || [] };
  }
  if (res.reachable && res.statusCode === 401) {
    return { ok: false, error: 'Daemon rejected X-Bridge-Token (check .env)' };
  }
  return {
    ok: true,
    source: 'disk-fallback',
    sessions: summarizeDiskSessions()
  };
}

async function fetchSession(sessionId) {
  const targetPath = sessionId
    ? `/api/sessions/${encodeURIComponent(sessionId)}`
    : '/api/sessions/latest';
  const res = await httpGetJson(targetPath);
  if (res.reachable) {
    if (res.statusCode === 200 && res.data?.ok) {
      return { ok: true, source: 'daemon', session: res.data.session };
    }
    if (res.statusCode === 401) {
      return { ok: false, error: 'Daemon rejected X-Bridge-Token (check .env)' };
    }
    if (res.statusCode === 404) {
      return { ok: false, source: 'daemon', error: res.data?.error || 'Session not found' };
    }
  }

  const disk = readSessionsFromDisk(config.dataDir);
  const found = sessionId ? disk.find((s) => s.sessionId === sessionId) : disk[0];
  if (!found) {
    return { ok: false, source: 'disk-fallback', error: 'No matching synced Gemini session found' };
  }
  return { ok: true, source: 'disk-fallback', session: found };
}

async function pushOutboxFeedback(args) {
  const payload = {
    title: String(args.title || '').trim(),
    markdown: String(args.markdown || ''),
    sessionId: args.sessionId ? String(args.sessionId).trim() : undefined,
    attachments: Array.isArray(args.attachments) ? args.attachments : undefined
  };

  const res = await httpRequestJson('POST', '/api/outbox', payload, 3500);
  if (res.reachable) {
    if (res.statusCode === 200 && res.data?.ok) {
      return {
        ok: true,
        source: 'daemon',
        item: res.data.item,
        unreadCount: res.data.unreadCount
      };
    }
    if (res.statusCode === 401) {
      return { ok: false, error: 'Daemon rejected X-Bridge-Token (check .env)' };
    }
    return {
      ok: false,
      source: 'daemon',
      statusCode: res.statusCode,
      error: res.data?.error || `HTTP ${res.statusCode}`
    };
  }

  // Offline fallback: write directly to local disk outbox directory.
  try {
    const fallbackStore = new OutboxStore({ dataDir: config.dataDir, maxItems: 20, logger });
    const item = fallbackStore.createItem(payload);
    return {
      ok: true,
      source: 'disk-fallback',
      item,
      unreadCount: fallbackStore.getUnreadCount()
    };
  } catch (err) {
    return { ok: false, source: 'disk-fallback', error: err.message || String(err) };
  }
}

async function fetchOutboxList(unreadOnly = false) {
  const query = unreadOnly ? '?unreadOnly=true' : '';
  const res = await httpGetJson(`/api/outbox${query}`);
  if (res.reachable) {
    if (res.statusCode === 200 && res.data?.ok) {
      return {
        ok: true,
        source: 'daemon',
        unreadCount: res.data.unreadCount ?? 0,
        items: res.data.items || []
      };
    }
    if (res.statusCode === 401) {
      return { ok: false, error: 'Daemon rejected X-Bridge-Token (check .env)' };
    }
  }

  const all = readOutboxFromDisk(config.dataDir);
  const unreadCount = all.filter((x) => !x.read).length;
  return {
    ok: true,
    source: 'disk-fallback',
    unreadCount,
    items: unreadOnly ? all.filter((x) => !x.read) : all
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const TOOLS = [
  {
    name: 'gemini_bridge_status',
    description:
      '检查本地 Gemini Bridge 守护进程连接状态、数据源模式（daemon 或 disk-fallback）与已同步会话数量。',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'list_gemini_sessions',
    description:
      '列出当前已从 Chrome 同步到本地的 Gemini 对话标签页列表（含 sessionId、标题、轮数、是否仍在生成与更新时间）。',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'get_latest_gemini_response',
    description:
      '只读获取 Gemini 最新一轮的提问（prompt）、深度思考过程（thinking）和最终回答（answer），以及 isGenerating 状态。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: {
          type: 'string',
          description: '可选，指定会话 ID；不传则自动读取最近活跃的 Gemini 对话'
        }
      }
    }
  },
  {
    name: 'get_gemini_conversation',
    description: '只读获取指定 Gemini 会话最近 N 轮完整对话（含思考过程与回答）。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: {
          type: 'string',
          description: '可选，指定会话 ID；不传则读取最近活跃的 Gemini 对话'
        },
        turns: {
          type: 'number',
          description: '返回最近几轮对话（默认 5，范围 1~50）'
        }
      }
    }
  },
  {
    name: 'wait_for_gemini_done',
    description:
      '若 Gemini 正在思考或流式生成中（isGenerating=true），轮询等待其完成后返回最新一轮的思考过程与回答。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: {
          type: 'string',
          description: '可选，指定会话 ID；不传则监听最近活跃的 Gemini 对话'
        },
        timeoutSec: {
          type: 'number',
          description: '最大等待秒数（默认 30，最大 120）'
        },
        pollIntervalMs: {
          type: 'number',
          description: '轮询间隔毫秒数（默认 800，范围 300~5000）'
        }
      }
    }
  },
  {
    name: 'push_feedback_for_gemini',
    description:
      '将 Antigravity 的最新成果（改动摘要、关键代码/测试结果、待评审问题）以及本地新建的文件/图片附件路径推送到本地回传箱（Outbox），供 Edge 扩展弹窗角标提醒并一键复制回传给网页版 Gemini（严格不自动操作网页）。',
    inputSchema: {
      type: 'object',
      required: ['title', 'markdown'],
      properties: {
        title: {
          type: 'string',
          description: '回传条目简短标题，例如「v0.2.0 双向回传箱已完成」'
        },
        markdown: {
          type: 'string',
          description: '结构化 Markdown 正文，供用户一键复制粘贴给 Gemini'
        },
        sessionId: {
          type: 'string',
          description: '可选，关联的 Gemini 会话 ID'
        },
        attachments: {
          type: 'array',
          description: '可选，附加的本地文件或图片绝对路径列表（最多 12 个，自动拦截 .env/私钥等敏感文件）',
          items: { type: 'string' }
        }
      }
    }
  },
  {
    name: 'list_gemini_outbox',
    description:
      '列出本地回传箱（Outbox）中等待发给 Gemini 的 Antigravity 成果条目及附件信息。',
    inputSchema: {
      type: 'object',
      properties: {
        unreadOnly: {
          type: 'boolean',
          description: '可选，设为 true 时仅返回未读条目'
        }
      }
    }
  }
];

async function handleToolCall(name, args) {
  if (name === 'gemini_bridge_status') {
    return await fetchStatus();
  }

  if (name === 'list_gemini_sessions') {
    return await fetchSessionList();
  }

  if (name === 'get_latest_gemini_response') {
    const sid = args.sessionId ? String(args.sessionId).trim() : '';
    const res = await fetchSession(sid);
    if (!res.ok) return res;
    const session = res.session;
    const turns = Array.isArray(session.turns) ? session.turns : [];
    const latestTurn = turns.length > 0 ? turns[turns.length - 1] : null;
    return {
      ok: true,
      source: res.source,
      sessionId: session.sessionId,
      title: session.title,
      url: session.url,
      isGenerating: Boolean(session.isGenerating),
      turnCount: turns.length,
      updatedAt: session.updatedAt,
      latestTurn
    };
  }

  if (name === 'get_gemini_conversation') {
    const sid = args.sessionId ? String(args.sessionId).trim() : '';
    const limit = Math.min(50, Math.max(1, Number(args.turns) || 5));
    const res = await fetchSession(sid);
    if (!res.ok) return res;
    const session = res.session;
    const allTurns = Array.isArray(session.turns) ? session.turns : [];
    return {
      ok: true,
      source: res.source,
      sessionId: session.sessionId,
      title: session.title,
      url: session.url,
      isGenerating: Boolean(session.isGenerating),
      totalTurns: allTurns.length,
      returnedTurns: Math.min(limit, allTurns.length),
      turns: allTurns.slice(-limit),
      updatedAt: session.updatedAt
    };
  }

  if (name === 'wait_for_gemini_done') {
    const sid = args.sessionId ? String(args.sessionId).trim() : '';
    const timeoutSec = Math.min(120, Math.max(1, Number(args.timeoutSec) || 30));
    const pollIntervalMs = Math.min(5000, Math.max(300, Number(args.pollIntervalMs) || 800));
    const deadline = Date.now() + timeoutSec * 1000;

    let latestRes = await fetchSession(sid);
    while (latestRes.ok && latestRes.session?.isGenerating && Date.now() < deadline) {
      await sleep(pollIntervalMs);
      latestRes = await fetchSession(sid);
    }

    if (!latestRes.ok) return latestRes;
    const session = latestRes.session;
    const turns = Array.isArray(session.turns) ? session.turns : [];
    return {
      ok: true,
      source: latestRes.source,
      timedOut: Boolean(session.isGenerating),
      sessionId: session.sessionId,
      title: session.title,
      url: session.url,
      isGenerating: Boolean(session.isGenerating),
      turnCount: turns.length,
      updatedAt: session.updatedAt,
      latestTurn: turns.length > 0 ? turns[turns.length - 1] : null
    };
  }

  if (name === 'push_feedback_for_gemini') {
    return await pushOutboxFeedback(args);
  }

  if (name === 'list_gemini_outbox') {
    return await fetchOutboxList(Boolean(args.unreadOnly));
  }

  return { ok: false, error: `Unknown tool: ${name}` };
}

logger.info('MCP server starting', { host: config.host, port: config.port });

const rl = readline.createInterface({ input: process.stdin, terminal: false });

rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch (err) {
    logger.warn('Ignored malformed JSON-RPC line', { error: err.message });
    return;
  }

  const { id, method, params } = msg;
  if (method === 'initialize') {
    sendRpc({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'gemini-bridge', version: '0.2.0' }
      }
    });
    return;
  }

  if (method === 'notifications/initialized') {
    return;
  }

  if (method === 'ping') {
    if (id !== undefined) sendRpc({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'tools/list') {
    sendRpc({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }

  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments || {};
    let resultPayload;
    try {
      resultPayload = await handleToolCall(name, args);
    } catch (err) {
      logger.error('Tool call failed', { name, error: err.message, stack: err.stack });
      resultPayload = { ok: false, error: err.message || String(err) };
    }
    if (id !== undefined) {
      sendRpc({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(resultPayload, null, 2) }]
        }
      });
    }
    return;
  }

  if (id !== undefined) {
    sendRpc({ jsonrpc: '2.0', id, result: {} });
  }
});
