'use strict';

const enabledEl = document.getElementById('enabled');
const endpointEl = document.getElementById('endpoint');
const tokenEl = document.getElementById('token');
const saveBtn = document.getElementById('saveBtn');
const testBtn = document.getElementById('testBtn');
const syncNowBtn = document.getElementById('syncNowBtn');
const statusBox = document.getElementById('statusBox');

function setStatus(text, type = '') {
  statusBox.textContent = text;
  statusBox.className = `status${type ? ` ${type}` : ''}`;
}

function formatLastSync(lastSync) {
  if (!lastSync) return '尚无同步记录。打开 gemini.google.com 对话页后会自动同步。';
  if (lastSync.ok) {
    const genState = lastSync.isGenerating ? '生成中' : '已完成';
    return `最近同步成功 (${lastSync.updatedAt?.slice(11, 19) || ''})\n会话: ${lastSync.title || lastSync.sessionId}\n轮数: ${lastSync.turnCount ?? 0} | 状态: ${genState}`;
  }
  return `同步失败: ${lastSync.error || '未知错误'}`;
}

async function init() {
  const data = await chrome.storage.local.get(['enabled', 'endpoint', 'token', 'lastSync']);
  enabledEl.checked = data.enabled !== undefined ? Boolean(data.enabled) : true;
  endpointEl.value = data.endpoint || 'http://127.0.0.1:47831';
  tokenEl.value = data.token || '';
  setStatus(formatLastSync(data.lastSync), data.lastSync ? (data.lastSync.ok ? 'ok' : 'err') : '');
}

saveBtn.addEventListener('click', async () => {
  const endpoint = endpointEl.value.trim().replace(/\/+$/, '') || 'http://127.0.0.1:47831';
  const token = tokenEl.value.trim();
  const enabled = enabledEl.checked;
  await chrome.storage.local.set({ enabled, endpoint, token });
  setStatus('配置已保存到本地浏览器存储。', 'ok');
});

enabledEl.addEventListener('change', async () => {
  await chrome.storage.local.set({ enabled: enabledEl.checked });
});

testBtn.addEventListener('click', () => {
  setStatus('正在检测本地桥接服务...');
  chrome.runtime.sendMessage({ type: 'TEST_CONNECTION' }, (res) => {
    if (chrome.runtime.lastError) {
      setStatus(`检测失败: ${chrome.runtime.lastError.message}`, 'err');
      return;
    }
    if (res?.ok) {
      setStatus(
        `本地服务在线 (${res.host}:${res.port})\n已缓存会话: ${res.sessionsCount} | 运行时长: ${res.uptimeSec}s`,
        'ok'
      );
    } else {
      setStatus(`本地服务未连接: ${res?.error || '请先运行 scripts/start_daemon.bat'}`, 'err');
    }
  });
});

syncNowBtn.addEventListener('click', async () => {
  setStatus('正在触发当前标签页只读采集...');
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const activeTab = tabs[0];
  if (!activeTab?.id) {
    setStatus('未找到当前活动标签页。', 'err');
    return;
  }
  chrome.tabs.sendMessage(activeTab.id, { type: 'FORCE_SYNC' }, (res) => {
    if (chrome.runtime.lastError) {
      setStatus('当前页面不是 gemini.google.com 或页面尚未刷新挂载扩展。', 'err');
      return;
    }
    if (res?.ok) {
      setStatus(
        `手动同步完成！会话: ${res.title || res.sessionId || '当前对话'} | 轮数: ${res.turnCount ?? 0}`,
        'ok'
      );
    } else {
      setStatus(`同步失败: ${res?.error || '未知错误'}`, 'err');
    }
  });
});

init();
