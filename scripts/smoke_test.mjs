import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const ENV_ROOT = process.env.GEMINI_BRIDGE_ENV_ROOT || 'D:\\AntiGravity Project\\Gemini_Bridge_Env';
const NODE_EXE = process.execPath;

const TEST_PORT = 47839;
const TEST_TOKEN = 'smoke-test-token-0123456789abcdef';
const TEST_DATA_DIR = path.join(ENV_ROOT, 'cache', 'tmp', `smoke_test_data_${process.pid}`);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth(port, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // Wait for server startup.
    }
    await sleep(100);
  }
  throw new Error(`bridge-daemon failed to become healthy within ${timeoutMs}ms`);
}

function createMcpClient(env) {
  const child = spawn(NODE_EXE, [path.join(PROJECT_ROOT, 'server', 'mcp-server.mjs')], {
    cwd: PROJECT_ROOT,
    env,
    stdio: ['pipe', 'pipe', 'pipe']
  });

  const pending = new Map();
  let stderrBuffer = '';
  const rl = readline.createInterface({ input: child.stdout, terminal: false });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(`Non-JSON line emitted to MCP stdout: "${trimmed}" (${err.message})`);
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });

  child.stderr.on('data', (chunk) => {
    stderrBuffer += chunk.toString('utf8');
  });

  function sendRequest(id, method, params = {}) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP request timed out: ${method} (stderr: ${stderrBuffer})`));
      }, 5000);

      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        }
      });

      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  function sendNotification(method, params = {}) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  return { child, sendRequest, sendNotification, getStderr: () => stderrBuffer };
}

async function run() {
  fs.mkdirSync(TEST_DATA_DIR, { recursive: true });

  const testEnv = {
    ...process.env,
    GEMINI_BRIDGE_HOST: '127.0.0.1',
    GEMINI_BRIDGE_PORT: String(TEST_PORT),
    GEMINI_BRIDGE_TOKEN: TEST_TOKEN,
    GEMINI_BRIDGE_DATA_DIR: TEST_DATA_DIR
  };

  let daemonProc = null;
  let mcpClient = null;

  try {
    console.log('[1/5] Verifying loopback-only host security guard...');
    const guardCheck = await new Promise((resolve) => {
      const p = spawn(
        NODE_EXE,
        [
          '-e',
          "import('./server/config.mjs').then(m => { try { m.loadConfig(); process.exit(1); } catch (e) { console.log(e.message); process.exit(0); } })"
        ],
        {
          cwd: PROJECT_ROOT,
          env: { ...testEnv, GEMINI_BRIDGE_HOST: '0.0.0.0' },
          stdio: ['ignore', 'pipe', 'pipe']
        }
      );
      let out = '';
      p.stdout.on('data', (d) => { out += d.toString(); });
      p.on('exit', (code) => resolve({ code, out }));
    });
    assert.equal(guardCheck.code, 0, '0.0.0.0 host must be rejected by config.mjs');

    console.log('[2/5] Starting bridge-daemon on 127.0.0.1:' + TEST_PORT + '...');
    daemonProc = spawn(NODE_EXE, [path.join(PROJECT_ROOT, 'server', 'bridge-daemon.mjs')], {
      cwd: PROJECT_ROOT,
      env: testEnv,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    const health = await waitForHealth(TEST_PORT);
    assert.equal(health.ok, true);
    assert.equal(health.host, '127.0.0.1');

    console.log('[3/5] Checking auth rejection and valid sync persistence...');
    const unauthRes = await fetch(`http://127.0.0.1:${TEST_PORT}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'bad', turns: [] })
    });
    assert.equal(unauthRes.status, 401, 'POST /api/sync without token must return 401');

    const samplePayload = {
      sessionId: 'smoke_session_01',
      title: '架构设计验证',
      url: 'https://gemini.google.com/app/smoke_session_01',
      isGenerating: false,
      turns: [
        {
          role: 'exchange',
          prompt: '请帮我设计一个只读本地桥接方案',
          thinking: '步骤1：确认 Chrome 扩展只读采集 DOM；步骤2：经由 127.0.0.1 带 Token 同步到本地。',
          answer: '建议使用 Chrome 扩展 + 本地 HTTP Daemon + stdio MCP Server。',
          updatedAt: new Date().toISOString()
        }
      ]
    };

    const syncRes = await fetch(`http://127.0.0.1:${TEST_PORT}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bridge-Token': TEST_TOKEN
      },
      body: JSON.stringify(samplePayload)
    });
    assert.equal(syncRes.status, 200, 'POST /api/sync with valid token must return 200');
    const syncData = await syncRes.json();
    assert.equal(syncData.ok, true);
    assert.equal(syncData.sessionId, 'smoke_session_01');

    const persistedFile = path.join(TEST_DATA_DIR, 'sessions', 'smoke_session_01.json');
    assert.equal(fs.existsSync(persistedFile), true, 'Session snapshot JSON must persist on disk');

    console.log('[3.5/5] Verifying Outbox API, sensitive file guard, and attachment stream...');
    const sampleAttPath = path.join(TEST_DATA_DIR, 'result_note.txt');
    fs.writeFileSync(sampleAttPath, 'smoke-attachment-content', 'utf8');
    const fakeEnvPath = path.join(TEST_DATA_DIR, '.env');
    fs.writeFileSync(fakeEnvPath, 'SECRET=should_never_be_exposed', 'utf8');

    const blockedRes = await fetch(`http://127.0.0.1:${TEST_PORT}/api/outbox`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bridge-Token': TEST_TOKEN
      },
      body: JSON.stringify({
        title: 'Sensitive test',
        markdown: 'Must reject .env',
        attachments: [fakeEnvPath]
      })
    });
    assert.equal(blockedRes.status, 400, '.env attachment must be blocked with 400');

    const outboxCreateRes = await fetch(`http://127.0.0.1:${TEST_PORT}/api/outbox`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bridge-Token': TEST_TOKEN
      },
      body: JSON.stringify({
        title: '冒烟回传测试',
        markdown: '已完成改动并附带测试结果文件。',
        sessionId: 'smoke_session_01',
        attachments: [sampleAttPath]
      })
    });
    assert.equal(outboxCreateRes.status, 200, 'POST /api/outbox must return 200');
    const outboxCreated = await outboxCreateRes.json();
    assert.equal(outboxCreated.ok, true);
    assert.equal(outboxCreated.unreadCount, 1);
    assert.equal(outboxCreated.item.attachments.length, 1);

    const attId = outboxCreated.item.attachments[0].id;
    const attRes = await fetch(
      `http://127.0.0.1:${TEST_PORT}/api/outbox/${encodeURIComponent(outboxCreated.item.id)}/attachment/${encodeURIComponent(attId)}`,
      { headers: { 'X-Bridge-Token': TEST_TOKEN } }
    );
    assert.equal(attRes.status, 200, 'Attachment stream must return 200');
    assert.equal(await attRes.text(), 'smoke-attachment-content');

    const markReadRes = await fetch(
      `http://127.0.0.1:${TEST_PORT}/api/outbox/${encodeURIComponent(outboxCreated.item.id)}/read`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Bridge-Token': TEST_TOKEN
        },
        body: JSON.stringify({ read: true })
      }
    );
    assert.equal(markReadRes.status, 200);
    const markReadJson = await markReadRes.json();
    assert.equal(markReadJson.unreadCount, 0);

    console.log('[4/5] Testing mcp-server JSON-RPC stdio tools...');
    mcpClient = createMcpClient(testEnv);

    const initRes = await mcpClient.sendRequest(1, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'smoke-test', version: '1.0.0' }
    });
    assert.equal(initRes.result?.serverInfo?.name, 'gemini-bridge');

    mcpClient.sendNotification('notifications/initialized');

    const listToolsRes = await mcpClient.sendRequest(2, 'tools/list');
    const toolNames = (listToolsRes.result?.tools || []).map((t) => t.name);
    assert.equal(toolNames.includes('gemini_bridge_status'), true);
    assert.equal(toolNames.includes('list_gemini_sessions'), true);
    assert.equal(toolNames.includes('get_latest_gemini_response'), true);
    assert.equal(toolNames.includes('get_gemini_conversation'), true);
    assert.equal(toolNames.includes('wait_for_gemini_done'), true);
    assert.equal(toolNames.includes('push_feedback_for_gemini'), true);
    assert.equal(toolNames.includes('list_gemini_outbox'), true);

    const statusCall = await mcpClient.sendRequest(3, 'tools/call', {
      name: 'gemini_bridge_status',
      arguments: {}
    });
    const statusJson = JSON.parse(statusCall.result.content[0].text);
    assert.equal(statusJson.daemonReachable, true);
    assert.equal(statusJson.sessionsCount, 1);

    const sessionsCall = await mcpClient.sendRequest(4, 'tools/call', {
      name: 'list_gemini_sessions',
      arguments: {}
    });
    const sessionsJson = JSON.parse(sessionsCall.result.content[0].text);
    assert.equal(sessionsJson.sessions.length, 1);
    assert.equal(sessionsJson.sessions[0].sessionId, 'smoke_session_01');

    const latestCall = await mcpClient.sendRequest(5, 'tools/call', {
      name: 'get_latest_gemini_response',
      arguments: {}
    });
    const latestJson = JSON.parse(latestCall.result.content[0].text);
    assert.equal(latestJson.ok, true);
    assert.equal(latestJson.latestTurn.thinking, samplePayload.turns[0].thinking);
    assert.equal(latestJson.latestTurn.answer, samplePayload.turns[0].answer);

    const pushCall = await mcpClient.sendRequest(6, 'tools/call', {
      name: 'push_feedback_for_gemini',
      arguments: {
        title: 'MCP 回传验证',
        markdown: 'Antigravity 通过 MCP 推送的回传正文。',
        attachments: [sampleAttPath]
      }
    });
    const pushJson = JSON.parse(pushCall.result.content[0].text);
    assert.equal(pushJson.ok, true);
    assert.equal(pushJson.unreadCount, 1);

    const outboxListCall = await mcpClient.sendRequest(7, 'tools/call', {
      name: 'list_gemini_outbox',
      arguments: { unreadOnly: true }
    });
    const outboxListJson = JSON.parse(outboxListCall.result.content[0].text);
    assert.equal(outboxListJson.ok, true);
    assert.equal(outboxListJson.items.length, 1);
    assert.equal(outboxListJson.items[0].title, 'MCP 回传验证');

    console.log('[5/5] Verifying runtime log and workspace cleanliness...');
    const logPath = path.join(PROJECT_ROOT, 'logs', 'runtime.log');
    assert.equal(fs.existsSync(logPath), true, 'logs/runtime.log must be created');
    assert.equal(fs.existsSync(path.join(PROJECT_ROOT, 'node_modules')), false);
    assert.equal(fs.existsSync(path.join(PROJECT_ROOT, '.venv')), false);

    console.log('ALL SMOKE TESTS PASSED.');
  } finally {
    if (mcpClient?.child && !mcpClient.child.killed) {
      mcpClient.child.kill();
    }
    if (daemonProc && !daemonProc.killed) {
      daemonProc.kill();
    }
    await sleep(200);
    if (fs.existsSync(TEST_DATA_DIR)) {
      fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
    }
  }
}

run().catch((err) => {
  console.error('SMOKE TEST FAILED:', err);
  process.exit(1);
});
