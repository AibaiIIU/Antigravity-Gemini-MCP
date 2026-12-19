'use strict';

const enabledEl = document.getElementById('enabled');
const showOverlayEl = document.getElementById('showOverlay');
const endpointEl = document.getElementById('endpoint');
const tokenEl = document.getElementById('token');
const saveBtn = document.getElementById('saveBtn');
const testBtn = document.getElementById('testBtn');
const syncNowBtn = document.getElementById('syncNowBtn');
const statusBox = document.getElementById('statusBox');
const unreadBadgeEl = document.getElementById('unreadBadge');
const outboxListEl = document.getElementById('outboxList');
const outboxToastEl = document.getElementById('outboxToast');

let currentEndpoint = 'http://127.0.0.1:47831';
let currentToken = '';
const objectUrls = [];

function clearObjectUrls() {
  while (objectUrls.length > 0) {
    URL.revokeObjectURL(objectUrls.pop());
  }
}

window.addEventListener('unload', clearObjectUrls);

function setStatus(text, type = '') {
  statusBox.textContent = text;
  statusBox.className = `status${type ? ` ${type}` : ''}`;
}

function setToast(text, isError = false) {
  outboxToastEl.textContent = text;
  outboxToastEl.className = `outbox-toast${isError ? ' err' : ''}`;
}

function formatBytes(bytes) {
  const num = Number(bytes) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}

function formatLastSync(lastSync) {
  if (!lastSync) return '尚无同步记录。打开 gemini.google.com 对话页后会自动同步。';
  if (lastSync.ok) {
    const genState = lastSync.isGenerating ? '生成中' : '已完成';
    return `最近同步成功 (${lastSync.updatedAt?.slice(11, 19) || ''})\n会话: ${lastSync.title || lastSync.sessionId}\n轮数: ${lastSync.turnCount ?? 0} | 状态: ${genState}`;
  }
  return `同步失败: ${lastSync.error || '未知错误'}`;
}

function sendBgMessage(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(payload, (res) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(res || { ok: false, error: '无响应' });
    });
  });
}

async function fetchAttachmentBlob(itemId, attId) {
  const url = `${currentEndpoint}/api/outbox/${encodeURIComponent(itemId)}/attachment/${encodeURIComponent(attId)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { 'X-Bridge-Token': currentToken }
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.blob();
}

async function convertBlobToPngBlob(blob) {
  if (blob.type === 'image/png') return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0);
  return new Promise((resolve, reject) => {
    canvas.toBlob((pngBlob) => {
      if (!pngBlob) {
        reject(new Error('无法转换为 PNG 图片'));
        return;
      }
      resolve(pngBlob);
    }, 'image/png');
  });
}

async function copyImageAttachment(itemId, att) {
  try {
    const rawBlob = await fetchAttachmentBlob(itemId, att.id);
    const pngBlob = await convertBlobToPngBlob(rawBlob);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
    setToast(`已复制图片「${att.name}」，回到 Gemini 输入框按 Ctrl+V 即可粘贴。`);
  } catch (err) {
    setToast(`复制图片失败: ${err.message}`, true);
  }
}

async function renderOutbox() {
  clearObjectUrls();
  if (!currentToken) {
    unreadBadgeEl.textContent = '0 未读';
    unreadBadgeEl.className = 'badge';
    outboxListEl.textContent = '请先在下方填入 GEMINI_BRIDGE_TOKEN 并保存配置。';
    outboxListEl.className = 'outbox-empty';
    return;
  }

  const res = await sendBgMessage({ type: 'GET_OUTBOX' });
  if (!res.ok) {
    outboxListEl.textContent = `无法读取回传箱: ${res.error}`;
    outboxListEl.className = 'outbox-empty';
    return;
  }

  const unreadCount = res.unreadCount ?? 0;
  unreadBadgeEl.textContent = `${unreadCount} 未读`;
  unreadBadgeEl.className = `badge${unreadCount > 0 ? ' unread' : ''}`;

  const items = Array.isArray(res.items) ? res.items : [];
  if (items.length === 0) {
    outboxListEl.textContent = '暂无待发给 Gemini 的成果。在 Antigravity 说「推送成果给 Gemini」即可出现在这里。';
    outboxListEl.className = 'outbox-empty';
    return;
  }

  outboxListEl.className = '';
  outboxListEl.innerHTML = '';

  for (const item of items.slice(0, 6)) {
    const card = document.createElement('div');
    card.className = `outbox-item${item.read ? '' : ' unread'}`;

    const titleRow = document.createElement('div');
    titleRow.className = 'outbox-title';
    const titleText = document.createElement('span');
    titleText.textContent = `${item.read ? '' : '● '}${item.title}`;
    const metaText = document.createElement('span');
    metaText.className = 'outbox-meta';
    metaText.textContent = (item.createdAt || '').slice(11, 19);
    titleRow.appendChild(titleText);
    titleRow.appendChild(metaText);
    card.appendChild(titleRow);

    const preview = document.createElement('div');
    preview.className = 'outbox-preview';
    preview.textContent = item.markdown.length > 260 ? `${item.markdown.slice(0, 260)}...` : item.markdown;
    card.appendChild(preview);

    const atts = Array.isArray(item.attachments) ? item.attachments : [];
    if (atts.length > 0) {
      const attList = document.createElement('div');
      attList.className = 'att-list';

      for (const att of atts) {
        const row = document.createElement('div');
        row.className = 'att-row';

        if (att.kind === 'image') {
          const thumb = document.createElement('img');
          thumb.className = 'att-thumb';
          thumb.alt = att.name;
          fetchAttachmentBlob(item.id, att.id)
            .then((blob) => {
              const url = URL.createObjectURL(blob);
              objectUrls.push(url);
              thumb.src = url;
            })
            .catch(() => {
              thumb.alt = '加载失败';
            });
          row.appendChild(thumb);
        }

        const info = document.createElement('div');
        info.className = 'att-info';
        const nameEl = document.createElement('div');
        nameEl.className = 'att-name';
        nameEl.title = att.path || att.name;
        nameEl.textContent = `${att.kind === 'image' ? '🖼 ' : '📄 '}${att.name}`;
        const sizeEl = document.createElement('div');
        sizeEl.className = 'att-size';
        sizeEl.textContent = formatBytes(att.size);
        info.appendChild(nameEl);
        info.appendChild(sizeEl);
        row.appendChild(info);

        if (att.kind === 'image') {
          const copyImgBtn = document.createElement('button');
          copyImgBtn.className = 'compact';
          copyImgBtn.textContent = '复制图片';
          copyImgBtn.addEventListener('click', () => copyImageAttachment(item.id, att));
          row.appendChild(copyImgBtn);
        } else {
          const copyFileBtn = document.createElement('button');
          copyFileBtn.className = 'compact';
          copyFileBtn.textContent = '复制文件';
          copyFileBtn.addEventListener('click', async () => {
            const copyRes = await sendBgMessage({ type: 'COPY_OUTBOX_FILES', itemId: item.id, attId: att.id });
            if (copyRes.ok) {
              setToast(`已复制文件「${att.name}」到剪贴板，回到 Gemini 按 Ctrl+V。`);
            } else {
              setToast(`复制文件失败: ${copyRes.error}`, true);
            }
          });
          row.appendChild(copyFileBtn);
        }

        const revealBtn = document.createElement('button');
        revealBtn.className = 'compact';
        revealBtn.textContent = '定位';
        revealBtn.addEventListener('click', async () => {
          const revRes = await sendBgMessage({ type: 'REVEAL_OUTBOX_FILE', itemId: item.id, attId: att.id });
          if (!revRes.ok) {
            setToast(`定位失败: ${revRes.error}`, true);
          }
        });
        row.appendChild(revealBtn);

        attList.appendChild(row);
      }

      if (atts.length > 1) {
        const copyAllBtn = document.createElement('button');
        copyAllBtn.textContent = `📎 一键复制全部 ${atts.length} 个附件 (Ctrl+V)`;
        copyAllBtn.addEventListener('click', async () => {
          const copyRes = await sendBgMessage({ type: 'COPY_OUTBOX_FILES', itemId: item.id });
          if (copyRes.ok) {
            setToast(`已复制全部 ${copyRes.count} 个附件，回到 Gemini 输入框按 Ctrl+V。`);
          } else {
            setToast(`批量复制失败: ${copyRes.error}`, true);
          }
        });
        attList.appendChild(copyAllBtn);
      }

      card.appendChild(attList);
    }

    const actions = document.createElement('div');
    actions.className = 'btn-row';

    const copyTextBtn = document.createElement('button');
    copyTextBtn.className = 'primary';
    copyTextBtn.textContent = '📋 复制正文';
    copyTextBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(item.markdown);
        setToast(`已复制「${item.title}」正文，回到 Gemini 按 Ctrl+V 粘贴发送。`);
      } catch (err) {
        setToast(`复制正文失败: ${err.message}`, true);
      }
    });
    actions.appendChild(copyTextBtn);

    const toggleReadBtn = document.createElement('button');
    toggleReadBtn.className = 'compact';
    toggleReadBtn.textContent = item.read ? '标未读' : '✔ 已读';
    toggleReadBtn.addEventListener('click', async () => {
      const mRes = await sendBgMessage({ type: 'MARK_OUTBOX_READ', itemId: item.id, read: !item.read });
      if (mRes.ok) {
        await renderOutbox();
      } else {
        setToast(`操作失败: ${mRes.error}`, true);
      }
    });
    actions.appendChild(toggleReadBtn);

    const delBtn = document.createElement('button');
    delBtn.className = 'compact danger';
    delBtn.textContent = '🗑 删除';
    delBtn.addEventListener('click', async () => {
      const dRes = await sendBgMessage({ type: 'DELETE_OUTBOX_ITEM', itemId: item.id });
      if (dRes.ok) {
        setToast('已删除回传条目。');
        await renderOutbox();
      } else {
        setToast(`删除失败: ${dRes.error}`, true);
      }
    });
    actions.appendChild(delBtn);

    card.appendChild(actions);
    outboxListEl.appendChild(card);
  }
}

async function init() {
  const data = await chrome.storage.local.get(['enabled', 'showOverlay', 'endpoint', 'token', 'lastSync']);
  enabledEl.checked = data.enabled !== undefined ? Boolean(data.enabled) : true;
  showOverlayEl.checked = data.showOverlay !== undefined ? Boolean(data.showOverlay) : true;
  currentEndpoint = (data.endpoint || 'http://127.0.0.1:47831').replace(/\/+$/, '');
  currentToken = String(data.token || '').trim();
  endpointEl.value = currentEndpoint;
  tokenEl.value = currentToken;
  setStatus(formatLastSync(data.lastSync), data.lastSync ? (data.lastSync.ok ? 'ok' : 'err') : '');
  await renderOutbox();
}

saveBtn.addEventListener('click', async () => {
  currentEndpoint = endpointEl.value.trim().replace(/\/+$/, '') || 'http://127.0.0.1:47831';
  currentToken = tokenEl.value.trim();
  const enabled = enabledEl.checked;
  const showOverlay = showOverlayEl.checked;
  await chrome.storage.local.set({ enabled, showOverlay, endpoint: currentEndpoint, token: currentToken });
  setStatus('配置已保存到本地浏览器存储。', 'ok');
  await renderOutbox();
});

enabledEl.addEventListener('change', async () => {
  await chrome.storage.local.set({ enabled: enabledEl.checked });
});

showOverlayEl.addEventListener('change', async () => {
  await chrome.storage.local.set({ showOverlay: showOverlayEl.checked });
});

testBtn.addEventListener('click', async () => {
  setStatus('正在检测本地桥接服务...');
  const res = await sendBgMessage({ type: 'TEST_CONNECTION' });
  if (res?.ok) {
    setStatus(
      `本地服务在线 (${res.host}:${res.port})\n已缓存会话: ${res.sessionsCount} | 未读回传: ${res.outboxUnreadCount ?? 0} | 运行时长: ${res.uptimeSec}s`,
      'ok'
    );
    await renderOutbox();
  } else {
    setStatus(`本地服务未连接: ${res?.error || '请先运行 scripts/start_daemon.bat'}`, 'err');
  }
});

syncNowBtn.addEventListener('click', async () => {
  setStatus('正在触发当前标签页只读采集...');
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const activeTab = tabs[0];
  if (!activeTab?.id) {
    setStatus('未找到当前活动标签页。', 'err');
    return;
  }
  chrome.tabs.sendMessage(activeTab.id, { type: 'FORCE_SYNC' }, async (res) => {
    if (chrome.runtime.lastError) {
      setStatus('当前页面不是 gemini.google.com 或页面尚未刷新挂载扩展。', 'err');
      return;
    }
    if (res?.ok) {
      setStatus(
        `手动同步完成！会话: ${res.title || res.sessionId || '当前对话'} | 轮数: ${res.turnCount ?? 0}`,
        'ok'
      );
      await renderOutbox();
    } else {
      setStatus(`同步失败: ${res?.error || '未知错误'}`, 'err');
    }
  });
});

init();
