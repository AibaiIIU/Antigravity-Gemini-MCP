'use strict';

const NATIVE_HOST_NAME = 'com.antigravity.gemini_bridge';
const ENSURE_COOLDOWN_MS = 5000;

const DEFAULT_CONFIG = {
  enabled: true,
  endpoint: 'http://127.0.0.1:47831',
  token: ''
};

let ensurePromise = null;
let lastEnsureFailedAt = 0;

async function getConfig() {
  const stored = await chrome.storage.local.get(['enabled', 'endpoint', 'token']);
  return {
    enabled: stored.enabled !== undefined ? Boolean(stored.enabled) : DEFAULT_CONFIG.enabled,
    endpoint: String(stored.endpoint || DEFAULT_CONFIG.endpoint).replace(/\/+$/, ''),
    token: String(stored.token || '').trim()
  };
}

async function setLastSync(statusObj) {
  await chrome.storage.local.set({
    lastSync: {
      ...statusObj,
      updatedAt: new Date().toISOString()
    }
  });
}

async function checkDaemonHealth() {
  const cfg = await getConfig();
  try {
    const res = await fetch(`${cfg.endpoint}/health`, { method: 'GET' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      return { ok: false, error: `HTTP ${res.status}` };
    }
    return { ok: true, ...data };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function sendEnsureNativeMessage() {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendNativeMessage(
        NATIVE_HOST_NAME,
        { action: 'ensure_daemon' },
        (response) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(response || { ok: false, error: 'Native host returned empty response' });
        }
      );
    } catch (err) {
      resolve({ ok: false, error: err.message });
    }
  });
}

async function ensureDaemonRunning() {
  const health = await checkDaemonHealth();
  if (health.ok) {
    return { ok: true, alreadyRunning: true };
  }

  if (ensurePromise) {
    return ensurePromise;
  }

  if (lastEnsureFailedAt && Date.now() - lastEnsureFailedAt < ENSURE_COOLDOWN_MS) {
    return { ok: false, error: '本地服务自启动冷却中，请稍候重试' };
  }

  ensurePromise = (async () => {
    const res = await sendEnsureNativeMessage();
    if (!res?.ok) {
      lastEnsureFailedAt = Date.now();
      return { ok: false, error: res?.error || 'Native Messaging 自启动失败' };
    }
    lastEnsureFailedAt = 0;
    return res;
  })().finally(() => {
    ensurePromise = null;
  });

  return ensurePromise;
}

async function postSyncSnapshot(cfg, payload) {
  const res = await fetch(`${cfg.endpoint}/api/sync`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Bridge-Token': cfg.token
    },
    body: JSON.stringify(payload)
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    return {
      ok: false,
      statusCode: res.status,
      error: data.error || `HTTP ${res.status}`
    };
  }

  return {
    ok: true,
    sessionId: data.sessionId,
    title: payload.title,
    turnCount: data.turnCount,
    isGenerating: data.isGenerating
  };
}

async function syncSnapshotToDaemon(payload, force = false) {
  const cfg = await getConfig();
  if (!cfg.enabled && !force) {
    return { ok: true, skipped: true, reason: 'auto-sync disabled' };
  }
  if (!cfg.token) {
    const errRes = { ok: false, error: '未配置 X-Bridge-Token，请在扩展弹窗中填入 .env 的 Token' };
    await setLastSync(errRes);
    return errRes;
  }

  try {
    const result = await postSyncSnapshot(cfg, payload);
    await setLastSync(result);
    return result;
  } catch (err) {
    const ensured = await ensureDaemonRunning();
    if (ensured.ok) {
      try {
        const retryResult = await postSyncSnapshot(cfg, payload);
        await setLastSync(retryResult);
        return retryResult;
      } catch (retryErr) {
        const errRes = {
          ok: false,
          error: `无法连接本地服务 (${cfg.endpoint}): ${retryErr.message}`
        };
        await setLastSync(errRes);
        return errRes;
      }
    }

    const errRes = {
      ok: false,
      error: `无法连接本地服务 (${cfg.endpoint}): ${ensured.error || err.message}`
    };
    await setLastSync(errRes);
    return errRes;
  }
}

async function testConnectionWithAutoStart() {
  const first = await checkDaemonHealth();
  if (first.ok) {
    return first;
  }
  const ensured = await ensureDaemonRunning();
  if (!ensured.ok) {
    return { ok: false, error: ensured.error || first.error };
  }
  return checkDaemonHealth();
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'GEMINI_SYNC_SNAPSHOT') {
    syncSnapshotToDaemon(message.payload, Boolean(message.force)).then(sendResponse);
    return true;
  }
  if (message?.type === 'TEST_CONNECTION') {
    testConnectionWithAutoStart().then(sendResponse);
    return true;
  }
  if (message?.type === 'ENSURE_DAEMON') {
    getConfig()
      .then((cfg) => {
        if (!cfg.enabled) {
          return { ok: true, skipped: true, reason: 'auto-sync disabled' };
        }
        return ensureDaemonRunning();
      })
      .then(sendResponse);
    return true;
  }
  return false;
});
