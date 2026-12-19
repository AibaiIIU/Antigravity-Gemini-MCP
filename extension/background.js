'use strict';

const NATIVE_HOST_NAME = 'com.antigravity.gemini_bridge';
const ENSURE_COOLDOWN_MS = 5000;

const MAX_ATTACHMENT_PROXY_BYTES = 10 * 1024 * 1024;

const DEFAULT_CONFIG = {
  enabled: true,
  showOverlay: true,
  endpoint: 'http://127.0.0.1:47831',
  token: ''
};

let ensurePromise = null;
let lastEnsureFailedAt = 0;

async function getConfig() {
  const stored = await chrome.storage.local.get(['enabled', 'showOverlay', 'endpoint', 'token']);
  return {
    enabled: stored.enabled !== undefined ? Boolean(stored.enabled) : DEFAULT_CONFIG.enabled,
    showOverlay:
      stored.showOverlay !== undefined ? Boolean(stored.showOverlay) : DEFAULT_CONFIG.showOverlay,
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

async function setBadgeCount(count) {
  try {
    const safeCount = Number.isFinite(Number(count)) ? Math.max(0, Number(count)) : 0;
    const text = safeCount > 0 ? (safeCount > 99 ? '99+' : String(safeCount)) : '';
    await chrome.action.setBadgeBackgroundColor({ color: '#4c8dff' });
    await chrome.action.setBadgeText({ text });
  } catch {
    // Ignore badge API errors when action context is unavailable.
  }
}

async function refreshOutboxBadge() {
  const health = await checkDaemonHealth();
  if (health.ok && health.outboxUnreadCount !== undefined) {
    await setBadgeCount(health.outboxUnreadCount);
    return { ok: true, unreadCount: health.outboxUnreadCount };
  }
  return { ok: false, error: health.error || 'daemon offline' };
}

async function authedDaemonRequest(method, urlPath, bodyObj = undefined) {
  const cfg = await getConfig();
  if (!cfg.token) {
    return { ok: false, error: '未配置 X-Bridge-Token，请在扩展弹窗中填入 .env 的 Token' };
  }
  const headers = { 'X-Bridge-Token': cfg.token };
  const init = { method, headers };
  if (bodyObj !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(bodyObj);
  }
  try {
    const res = await fetch(`${cfg.endpoint}${urlPath}`, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      return { ok: false, statusCode: res.status, error: data.error || `HTTP ${res.status}` };
    }
    return { ok: true, ...data };
  } catch (err) {
    return { ok: false, error: `无法连接本地服务 (${cfg.endpoint}): ${err.message}` };
  }
}

async function testConnectionWithAutoStart() {
  const first = await checkDaemonHealth();
  if (first.ok) {
    if (first.outboxUnreadCount !== undefined) {
      await setBadgeCount(first.outboxUnreadCount);
    }
    return first;
  }
  const ensured = await ensureDaemonRunning();
  if (!ensured.ok) {
    return { ok: false, error: ensured.error || first.error };
  }
  const second = await checkDaemonHealth();
  if (second.ok && second.outboxUnreadCount !== undefined) {
    await setBadgeCount(second.outboxUnreadCount);
  }
  return second;
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function fetchAttachmentAsDataUrl(itemId, attId) {
  const cfg = await getConfig();
  if (!cfg.token) {
    return { ok: false, error: '未配置 X-Bridge-Token' };
  }
  const url = `${cfg.endpoint}/api/outbox/${encodeURIComponent(String(itemId || ''))}/attachment/${encodeURIComponent(String(attId || ''))}`;
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { 'X-Bridge-Token': cfg.token }
    });
    if (!res.ok) {
      return { ok: false, statusCode: res.status, error: `HTTP ${res.status}` };
    }
    const contentLen = Number(res.headers.get('content-length') || 0);
    if (contentLen > MAX_ATTACHMENT_PROXY_BYTES) {
      return { ok: false, error: '附件超过 10MB 预览上限，请点击「复制文件」或「定位」' };
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_ATTACHMENT_PROXY_BYTES) {
      return { ok: false, error: '附件超过 10MB 预览上限，请点击「复制文件」或「定位」' };
    }
    const mimeType = (res.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim();
    const base64 = arrayBufferToBase64(buf);
    return {
      ok: true,
      mimeType,
      dataUrl: `data:${mimeType};base64,${base64}`
    };
  } catch (err) {
    return { ok: false, error: `读取附件失败: ${err.message}` };
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'GEMINI_SYNC_SNAPSHOT') {
    syncSnapshotToDaemon(message.payload, Boolean(message.force))
      .then(async (res) => {
        if (res?.ok) refreshOutboxBadge();
        return res;
      })
      .then(sendResponse);
    return true;
  }
  if (message?.type === 'TEST_CONNECTION') {
    testConnectionWithAutoStart().then(sendResponse);
    return true;
  }
  if (message?.type === 'ENSURE_DAEMON') {
    getConfig()
      .then(async (cfg) => {
        if (!cfg.enabled) {
          return { ok: true, skipped: true, reason: 'auto-sync disabled' };
        }
        const ensured = await ensureDaemonRunning();
        if (ensured.ok) {
          refreshOutboxBadge();
        }
        return ensured;
      })
      .then(sendResponse);
    return true;
  }
  if (message?.type === 'REFRESH_OUTBOX_BADGE') {
    refreshOutboxBadge().then(sendResponse);
    return true;
  }
  if (message?.type === 'GET_OUTBOX') {
    const query = message.unreadOnly ? '?unreadOnly=true' : '';
    authedDaemonRequest('GET', `/api/outbox${query}`)
      .then(async (res) => {
        if (res.ok && res.unreadCount !== undefined) {
          await setBadgeCount(res.unreadCount);
        }
        return res;
      })
      .then(sendResponse);
    return true;
  }
  if (message?.type === 'MARK_OUTBOX_READ') {
    const itemId = encodeURIComponent(String(message.itemId || ''));
    authedDaemonRequest('POST', `/api/outbox/${itemId}/read`, { read: message.read !== false })
      .then(async (res) => {
        if (res.ok && res.unreadCount !== undefined) {
          await setBadgeCount(res.unreadCount);
        }
        return res;
      })
      .then(sendResponse);
    return true;
  }
  if (message?.type === 'DELETE_OUTBOX_ITEM') {
    const itemId = encodeURIComponent(String(message.itemId || ''));
    authedDaemonRequest('DELETE', `/api/outbox/${itemId}`)
      .then(async (res) => {
        if (res.ok && res.unreadCount !== undefined) {
          await setBadgeCount(res.unreadCount);
        }
        return res;
      })
      .then(sendResponse);
    return true;
  }
  if (message?.type === 'COPY_OUTBOX_FILES') {
    const itemId = encodeURIComponent(String(message.itemId || ''));
    const body = message.attId ? { attId: String(message.attId) } : {};
    authedDaemonRequest('POST', `/api/outbox/${itemId}/copy-files`, body).then(sendResponse);
    return true;
  }
  if (message?.type === 'REVEAL_OUTBOX_FILE') {
    const itemId = encodeURIComponent(String(message.itemId || ''));
    const body = message.attId ? { attId: String(message.attId) } : {};
    authedDaemonRequest('POST', `/api/outbox/${itemId}/reveal`, body).then(sendResponse);
    return true;
  }
  if (message?.type === 'GET_OUTBOX_ATTACHMENT_DATA') {
    fetchAttachmentAsDataUrl(message.itemId, message.attId).then(sendResponse);
    return true;
  }
  if (message?.type === 'GET_OVERLAY_PREF') {
    getConfig()
      .then((cfg) => ({ ok: true, showOverlay: cfg.showOverlay, hasToken: Boolean(cfg.token) }))
      .then(sendResponse);
    return true;
  }
  return false;
});
